import { invoke } from '@tauri-apps/api/core';
import { load } from '@tauri-apps/plugin-store';
import { appDataDir, join } from '@tauri-apps/api/path';
import { exists, mkdir } from '@tauri-apps/plugin-fs';
import { ulid } from 'ulid';
import { scheduleDebouncedSync, triggerFullSync } from '../utils/syncService';

let dbPromise = null;
const queryCache = new Map();
const inFlightQueries = new Map();

export const generateId = () => ulid();

export const updateDirtyFields = async (table, dirtyFields, whereCondition, whereArgs = []) => {
    const keys = Object.keys(dirtyFields);
    if (keys.length === 0) return 0;

    const setClause = keys.map((k, i) => `${k} = $${i + 1}`).join(', ');
    const values = keys.map(k => dirtyFields[k]);

    let whereClause = whereCondition;
    if (whereArgs.length > 0) {
        whereClause = whereClause.replace(/\$(\d+)/g, (_, num) => `$${parseInt(num, 10) + keys.length}`);
    }

    const query = `UPDATE ${table} SET ${setClause} WHERE ${whereClause}`;
    const allArgs = [...values, ...whereArgs];

    const db = await getDb();
    return await db.execute(query, allArgs);
};

export const getDbPath = async () => {
    const store = await load('settings.json', { autoSave: false });
    const customPath = await store.get('customDbPath');
    return customPath || null;
};

export const getSetting = async (key, defaultValue) => {
    try {
        const db = await getDb();
        const res = await db.select("SELECT value FROM settings WHERE key = $1", [key]);
        if (res.length > 0) return res[0].value;
        return defaultValue;
    } catch (e) {
        return defaultValue;
    }
};

export const setSetting = async (key, value) => {
    try {
        const db = await getDb();
        await db.execute("INSERT OR REPLACE INTO settings (key, value) VALUES ($1, $2)", [key, value]);
    } catch (e) {
        console.error("Failed to set setting:", e);
    }
};

export const getDb = async () => {
    if (!dbPromise) {
        dbPromise = (async () => {
            const store = await load('settings.json', { autoSave: false });
            const dbType = await store.get('db_type');
            
            if (dbType === 'turso') {
                const url = await store.get('turso_url');
                const authToken = await store.get('turso_token');
                
                if (!url || !authToken) {
                    console.error("Turso database configured but missing URL or Token.");
                    alert("Database connection failed. Please check Turso configuration in settings.");
                    throw new Error("Missing Turso configuration");
                }
                
                const appDir = await appDataDir();
                if (!(await exists(appDir))) {
                    await mkdir(appDir, { recursive: true });
                }
                const replicaPath = await join(appDir, 'turso_replica.db');
                const mirrorPath = await join(appDir, 'mirror.db');
                const queuePath = await join(appDir, 'queue.db');
                
                try {
                    await invoke('init_sync_architecture', { 
                        replicaPath, 
                        mirrorPath, 
                        queuePath, 
                        url, 
                        token: authToken 
                    });
                } catch (e) {
                    console.error("Failed to initialize Turso 3-DB sync architecture:", e);
                    throw e;
                }
                
                const dbProxy = {
                    select: async (query, args = []) => {
                        if (/^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(query)) {
                            console.error("[Database] CRITICAL WARNING: Mutating query called via db.select() instead of db.execute()! It will NOT be queued into offline_queue for Turso sync:", query);
                            queryCache.clear();
                        }
                        const safeQuery = query.replace(/\$\d+/g, '?');
                        const cacheKey = safeQuery + '|' + JSON.stringify(args);

                        if (queryCache.has(cacheKey)) {
                            const cached = queryCache.get(cacheKey);
                            if (Date.now() - cached.timestamp < 15000) {
                                return cached.data;
                            } else {
                                queryCache.delete(cacheKey);
                            }
                        }

                        if (inFlightQueries.has(cacheKey)) {
                            return await inFlightQueries.get(cacheKey);
                        }

                        const fetchPromise = (async () => {
                            const data = await invoke('mirror_select', { query: safeQuery, args });
                            queryCache.set(cacheKey, { data, timestamp: Date.now() });
                            return data;
                        })();

                        inFlightQueries.set(cacheKey, fetchPromise);
                        try {
                            const result = await fetchPromise;
                            return result;
                        } finally {
                            inFlightQueries.delete(cacheKey);
                        }
                    },
                    execute: async (query, args = []) => {
                        const safeQuery = query.replace(/\$\d+/g, '?');
                        queryCache.clear();
                        const result = await invoke('mirror_execute', { query: safeQuery, args });
                        // Debounce push to worker after writes
                        scheduleDebouncedSync();
                        return result;
                    },
                    sync: async () => {
                        try {
                            await triggerFullSync();
                        } catch (e) {
                            console.error("Turso sync error:", e);
                        }
                    },
                    close: async () => {}
                };
                
                console.log('Turso 3-Database Sync Architecture initialized successfully.');
                return dbProxy;
            } else {
                const customPath = await store.get('customDbPath');
                let localDbPath;
                if (customPath) {
                    localDbPath = customPath;
                } else {
                    const appDir = await appDataDir();
                    if (!(await exists(appDir))) {
                        await mkdir(appDir, { recursive: true });
                    }
                    localDbPath = await join(appDir, 'inventory.db');
                }

                try {
                    await invoke('init_local', { path: localDbPath });
                } catch (e) {
                    console.error("Failed to initialize local SQLite database:", e);
                    throw e;
                }
                
                const dbProxy = {
                    select: async (query, args = []) => {
                        if (/^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(query)) {
                            console.error("[Database] CRITICAL WARNING: Mutating query called via db.select() instead of db.execute()! It will NOT be queued into offline_queue for Turso sync:", query);
                            queryCache.clear();
                        }
                        const safeQuery = query.replace(/\$\d+/g, '?');
                        const cacheKey = safeQuery + '|' + JSON.stringify(args);

                        if (queryCache.has(cacheKey)) {
                            const cached = queryCache.get(cacheKey);
                            if (Date.now() - cached.timestamp < 15000) {
                                return cached.data;
                            } else {
                                queryCache.delete(cacheKey);
                            }
                        }

                        if (inFlightQueries.has(cacheKey)) {
                            return await inFlightQueries.get(cacheKey);
                        }

                        const fetchPromise = (async () => {
                            const data = await invoke('mirror_select', { query: safeQuery, args });
                            queryCache.set(cacheKey, { data, timestamp: Date.now() });
                            return data;
                        })();

                        inFlightQueries.set(cacheKey, fetchPromise);
                        try {
                            const result = await fetchPromise;
                            return result;
                        } finally {
                            inFlightQueries.delete(cacheKey);
                        }
                    },
                    execute: async (query, args = []) => {
                        const safeQuery = query.replace(/\$\d+/g, '?');
                        queryCache.clear();
                        return await invoke('mirror_execute', { query: safeQuery, args });
                    },
                    sync: async () => {},
                    close: async () => {}
                };

                window.dispatchEvent(new CustomEvent('init-progress', { detail: 'Setting up database tables...' }));
                await initializeTables(dbProxy);
                
                window.dispatchEvent(new CustomEvent('init-progress', { detail: 'Upgrading database schema...' }));
                try { await dbProxy.execute('ALTER TABLE containers ADD COLUMN deposit TEXT'); } catch(e) {}
                try { await dbProxy.execute('ALTER TABLE containers ADD COLUMN balance TEXT'); } catch(e) {}
                try { await dbProxy.execute('ALTER TABLE containers ADD COLUMN payment_date TEXT'); } catch(e) {}
                try { await dbProxy.execute('ALTER TABLE reports ADD COLUMN ignore INTEGER DEFAULT 0'); } catch(e) {}
                try { await dbProxy.execute('ALTER TABLE collections ADD COLUMN collection_description TEXT'); } catch(e) {}
                try { await dbProxy.execute('ALTER TABLE products ADD COLUMN st_finish TEXT'); } catch(e) {}
                try { await dbProxy.execute('ALTER TABLE products ADD COLUMN st_size TEXT'); } catch(e) {}
                try { await dbProxy.execute('ALTER TABLE products ADD COLUMN slip_rate TEXT'); } catch(e) {}
                try { await dbProxy.execute('ALTER TABLE products ADD COLUMN cht_suffix TEXT'); } catch(e) {}
                try { await dbProxy.execute('ALTER TABLE products ADD COLUMN gto_suffix TEXT'); } catch(e) {}
                
                console.log('SQLite Database initialized successfully.');
                return dbProxy;
            }
        })();
    }
    return dbPromise;
};

export const closeDb = async () => {
    if (dbPromise) {
        try {
            const db = await dbPromise;
            await db.close();
        } catch (e) {
            console.error("Error closing db", e);
        }
        dbPromise = null;
    }
};

const initializeTables = async (db) => {
    await db.execute(`
        CREATE TABLE IF NOT EXISTS inventory (
            product_id INTEGER PRIMARY KEY AUTOINCREMENT,
            sku TEXT UNIQUE,
            stock_no TEXT,
            sales_description TEXT,
            supplier TEXT,
            available REAL,
            holding REAL,
            so_qty REAL,
            total_qty REAL,
            rrp REAL,
            cost REAL,
            online_name TEXT,
            showtile_name TEXT,
            pallet_qty REAL,
            box_qty REAL,
            piece_qty REAL,
            m2_per_box REAL,
            pcs_per_box REAL,
            box_per_pallet REAL,
            stk TEXT,
            days REAL,
            x_inactive TEXT,
            batch TEXT,
            location TEXT,
            extracted_name TEXT,
            extracted_finish TEXT,
            extracted_size TEXT,
            extracted_colour TEXT,
            backorder INTEGER DEFAULT 0,
            backorder_amount REAL DEFAULT 0
        )
    `);

    await db.execute(`
        CREATE TABLE IF NOT EXISTS collections (
            collection_id INTEGER PRIMARY KEY AUTOINCREMENT,
            collection_name TEXT,
            shipper_id INTEGER,
            collection_description TEXT
        )
    `);
    try { await db.execute("ALTER TABLE collections ADD COLUMN collection_description TEXT"); } catch (e) { }

    await db.execute(`
        CREATE TABLE IF NOT EXISTS products (
            product_id INTEGER PRIMARY KEY AUTOINCREMENT,
            product_name TEXT,
            product_description TEXT,
            collection_id INTEGER,
            shipper_id INTEGER,
            color TEXT,
            finish TEXT,
            size TEXT,
            showtile_name TEXT,
            showtile_product_code TEXT,
            showtile_price REAL,
            gto_id TEXT,
            gto_product_code TEXT,
            gto_name TEXT,
            gto_regular_price REAL,
            gto_sales_price REAL,
            cht_id TEXT,
            cht_product_code TEXT,
            cht_name TEXT,
            cht_regular_price REAL,
            cht_sales_price REAL,
            cht_and_gto_stock_status TEXT,
            m2_per_box REAL,
            pcs_per_box REAL,
            box_per_pallet REAL,
            st_id TEXT,
            st_name TEXT,
            suffix TEXT,
            cht_shopify_id TEXT,
            cht_shopify_name TEXT,
            cht_shopify_inventory_item_id TEXT,
            st_finish TEXT,
            st_size TEXT,
            slip_rate TEXT,
            cht_suffix TEXT,
            gto_suffix TEXT
        )
    `);

    try { await db.execute("ALTER TABLE products ADD COLUMN st_id TEXT"); } catch (e) { }
    try { await db.execute("ALTER TABLE products ADD COLUMN st_name TEXT"); } catch (e) { }
    try { await db.execute("ALTER TABLE products ADD COLUMN suffix TEXT"); } catch (e) { }
    try { await db.execute("ALTER TABLE products ADD COLUMN cht_shopify_id TEXT"); } catch (e) { }
    try { await db.execute("ALTER TABLE products ADD COLUMN cht_shopify_name TEXT"); } catch (e) { }
    try { await db.execute("ALTER TABLE products ADD COLUMN cht_shopify_inventory_item_id TEXT"); } catch (e) { }
    try { await db.execute("ALTER TABLE products ADD COLUMN st_finish TEXT"); } catch (e) { }
    try { await db.execute("ALTER TABLE products ADD COLUMN st_size TEXT"); } catch (e) { }
    try { await db.execute("ALTER TABLE products ADD COLUMN slip_rate TEXT"); } catch (e) { }
    try { await db.execute("ALTER TABLE products ADD COLUMN cht_suffix TEXT"); } catch (e) { }
    try { await db.execute("ALTER TABLE products ADD COLUMN gto_suffix TEXT"); } catch (e) { }

    await db.execute(`
        CREATE TABLE IF NOT EXISTS attributes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            type TEXT, -- 'finish', 'colour'
            value TEXT
        )
    `);

    await db.execute(`
        CREATE TABLE IF NOT EXISTS reports (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT,
            start_date TEXT,
            end_date TEXT,
            data TEXT
        )
    `);

    await db.execute(`
        CREATE TABLE IF NOT EXISTS cost_reports (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT,
            shipment_id INTEGER,
            data TEXT,
            created_at TEXT
        )
    `);

    await db.execute(`
        CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT
        )
    `);

    await db.execute(`
        CREATE TABLE IF NOT EXISTS sales (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            date TEXT,
            time TEXT,
            sales_person TEXT,
            customer TEXT,
            invoice_no TEXT,
            sku TEXT,
            description TEXT,
            qty REAL,
            total_ex_tax REAL,
            cost_ex_tax REAL
        )
    `);

    try {
        await db.execute('CREATE INDEX IF NOT EXISTS idx_sales_invoice_sku_search ON sales(invoice_no, sku)');
        await db.execute('CREATE INDEX IF NOT EXISTS idx_inventory_parent_id ON inventory(product_parent_id)');
        await db.execute('CREATE INDEX IF NOT EXISTS idx_inventory_extracted_features ON inventory(extracted_name, extracted_colour, extracted_finish, extracted_size)');
    } catch (e) {
        console.warn("Could not create index on sales/inventory.", e);
    }

    await db.execute(`
        CREATE TABLE IF NOT EXISTS shippers (
            shipper_id INTEGER PRIMARY KEY AUTOINCREMENT,
            shipper_name TEXT,
            payment_term TEXT,
            payment_period INTEGER,
            deposit INTEGER DEFAULT 0
        )
    `);

    await db.execute(`
        CREATE TABLE IF NOT EXISTS ocean_shippers (
            ocean_shipper_id INTEGER PRIMARY KEY AUTOINCREMENT,
            ocean_shipper_name TEXT,
            ocean_shipper_colour TEXT
        )
    `);

    await db.execute(`
        CREATE TABLE IF NOT EXISTS shipments (
            shipment_id INTEGER PRIMARY KEY AUTOINCREMENT,
            invoice_no TEXT,
            shipper TEXT,
            products TEXT,
            est_date TEXT,
            hbl_no TEXT,
            note TEXT,
            status TEXT DEFAULT 'open'
        )
    `);

    await db.execute(`
        CREATE TABLE IF NOT EXISTS containers (
            container_id INTEGER PRIMARY KEY AUTOINCREMENT,
            year INTEGER,
            seq INTEGER,
            shipper TEXT,
            invoice_no TEXT,
            payment TEXT,
            doc TEXT,
            contents TEXT,
            hbl_no TEXT,
            cntr_no TEXT,
            pol TEXT,
            etd TEXT,
            eta TEXT,
            delivery TEXT,
            info TEXT,
            internal_memo TEXT,
            last_free_dtn TEXT,
            deposit TEXT,
            balance TEXT,
            payment_date TEXT,
            freight_cost REAL
        )
    `);

    // Check if theme setting exists, if not set to system or dark
    const result = await db.select("SELECT value FROM settings WHERE key = 'theme'");
    if (result.length === 0) {
        await db.execute("INSERT INTO settings (key, value) VALUES ('theme', 'system')");
    }

    await db.execute(`
        CREATE TABLE IF NOT EXISTS invoice (
            invoice_id INTEGER PRIMARY KEY,
            invoice_no TEXT,
            invoice_date TEXT,
            proforma_invoice_no TEXT,
            customer_id INTEGER,
            sale_item_ids TEXT
        )
    `);

    await db.execute(`
        CREATE TABLE IF NOT EXISTS pro_forma_invoice (
            pro_forma_invoice_id INTEGER PRIMARY KEY,
            invoice_date TEXT,
            quotation_invoice_no TEXT,
            customer_id INTEGER,
            sale_item_ids TEXT,
            pro_forma_invoice_no TEXT
        )
    `);

    try { await db.execute('CREATE INDEX IF NOT EXISTS idx_invoice_no ON invoice (invoice_no)'); } catch (e) {}
    try { await db.execute('CREATE INDEX IF NOT EXISTS idx_invoice_proforma_no ON invoice (proforma_invoice_no)'); } catch (e) {}
    try { await db.execute('CREATE INDEX IF NOT EXISTS idx_invoice_customer_id ON invoice (customer_id)'); } catch (e) {}
    try { await db.execute('CREATE INDEX IF NOT EXISTS idx_invoice_no ON invoice (invoice_no)'); } catch (e) {}
    try { await db.execute('CREATE INDEX IF NOT EXISTS idx_invoice_proforma_no ON invoice (proforma_invoice_no)'); } catch (e) {}
    try { await db.execute('CREATE INDEX IF NOT EXISTS idx_invoice_customer_id ON invoice (customer_id)'); } catch (e) {}
    try { await db.execute('CREATE INDEX IF NOT EXISTS idx_pro_forma_invoice_no ON pro_forma_invoice (pro_forma_invoice_no)'); } catch (e) {}

    await db.execute(`
        CREATE TABLE IF NOT EXISTS purchase_orders (
            order_id INTEGER PRIMARY KEY AUTOINCREMENT,
            shipper_id INTEGER,
            invoice_no TEXT,
            products TEXT,
            note TEXT,
            status TEXT DEFAULT 'open',
            deposit_amount REAL,
            deposit_exchange_rate REAL,
            deposit_paid_date TEXT,
            created_at TEXT
        )
    `);

    await db.execute(`
        CREATE TABLE IF NOT EXISTS shipping_order (
            shipping_order_id INTEGER PRIMARY KEY AUTOINCREMENT,
            order_id INTEGER,
            hbl_no TEXT,
            forwarder_id INTEGER,
            est_date TEXT,
            created_date TEXT,
            container_id INTEGER,
            note TEXT
        )
    `);

    await db.execute(`
        CREATE TABLE IF NOT EXISTS order_batch (
            order_batch_id INTEGER PRIMARY KEY AUTOINCREMENT,
            product_id INTEGER,
            sku TEXT UNIQUE,
            description TEXT,
            amount REAL,
            created_date TEXT,
            status TEXT DEFAULT 'pending'
        )
    `);

    try { await db.execute('CREATE INDEX IF NOT EXISTS idx_purchase_orders_status ON purchase_orders (status)'); } catch (e) {}
    try { await db.execute('CREATE INDEX IF NOT EXISTS idx_purchase_orders_shipper ON purchase_orders (shipper_id)'); } catch (e) {}
    try { await db.execute('CREATE INDEX IF NOT EXISTS idx_shipping_order_order_id ON shipping_order (order_id)'); } catch (e) {}
    try { await db.execute('CREATE INDEX IF NOT EXISTS idx_shipping_order_hbl_no ON shipping_order (hbl_no)'); } catch (e) {}
    try { await db.execute('CREATE UNIQUE INDEX IF NOT EXISTS idx_order_batch_sku ON order_batch (sku)'); } catch (e) {}

    await db.execute(`
        CREATE TABLE IF NOT EXISTS container_order_batch (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            container_id INTEGER NOT NULL,
            shipping_order_id INTEGER,
            order_batch_id INTEGER NOT NULL,
            amount REAL,
            weight REAL
        )
    `);

    try { await db.execute('CREATE INDEX IF NOT EXISTS idx_cob_container ON container_order_batch (container_id)'); } catch (e) {}
    try { await db.execute('CREATE INDEX IF NOT EXISTS idx_cob_batch ON container_order_batch (order_batch_id)'); } catch (e) {}
    try { await db.execute('CREATE INDEX IF NOT EXISTS idx_cob_shipping ON container_order_batch (shipping_order_id)'); } catch (e) {}

    // Seed order_batch from inventory backorders if missing
    try {
        await db.execute(`
            INSERT OR IGNORE INTO order_batch (product_id, sku, description, amount, created_date, status)
            SELECT 
                product_parent_id, 
                sku, 
                sales_description, 
                COALESCE(backorder_amount, 0), 
                strftime('%Y-%m-%d', 'now'), 
                'pending'
            FROM inventory
            WHERE backorder = 1 AND sku IS NOT NULL AND sku != ''
        `);
    } catch (e) {}

    // order_batch purchase order & balance migrations
    try { await db.execute('ALTER TABLE order_batch ADD COLUMN order_id INTEGER'); } catch (e) {}
    try { await db.execute('ALTER TABLE order_batch ADD COLUMN balance REAL'); } catch (e) {}
    try { await db.execute('ALTER TABLE order_batch ADD COLUMN balance_exchange_rate REAL'); } catch (e) {}
    try { await db.execute('ALTER TABLE order_batch ADD COLUMN balance_paid_date TEXT'); } catch (e) {}
    try { await db.execute('CREATE INDEX IF NOT EXISTS idx_order_batch_order_id ON order_batch (order_id)'); } catch (e) {}
    try { await db.execute('CREATE INDEX IF NOT EXISTS idx_order_batch_status ON order_batch (status)'); } catch (e) {}
    try { await db.execute('ALTER TABLE cost_reports ADD COLUMN order_id INTEGER'); } catch (e) {}
    try { await db.execute('CREATE INDEX IF NOT EXISTS idx_cost_reports_order_id ON cost_reports (order_id)'); } catch (e) {}

    // Migrations
    try {
        await db.execute('ALTER TABLE inventory ADD COLUMN backorder INTEGER DEFAULT 0');
    } catch (e) {}

    try {
        await db.execute('ALTER TABLE inventory ADD COLUMN backorder_amount REAL DEFAULT 0');
    } catch (e) {}

    try {
        await db.execute('ALTER TABLE shippers ADD COLUMN payment_period INTEGER');
    } catch (e) {}

    try {
        await db.execute('ALTER TABLE reports ADD COLUMN start_date TEXT');
    } catch (e) {}

    // Container migrations
    const containerCols = ['original_eta', 'product_sku', 'origin', 'destination', 'warehouse_received', 'track_status', 'shippment', 'subscription_id', 'ocean_shipper', 'memo', 'shipping_order_detail'];
    try {
        await db.execute("ALTER TABLE order_batch ADD COLUMN status TEXT DEFAULT 'pending'");
    } catch (e) {}
    for (const col of containerCols) {
        try {
            await db.execute(`ALTER TABLE containers ADD COLUMN ${col} TEXT`);
        } catch (e) {}
    }

    // Shipper and Shipment new columns
    try {
        await db.execute('ALTER TABLE shippers ADD COLUMN deposit INTEGER DEFAULT 0');
    } catch (e) {}

    const shipmentCols = ['deposit', 'balance'];
    for (const col of shipmentCols) {
        try {
            await db.execute(`ALTER TABLE shipments ADD COLUMN ${col} INTEGER`);
        } catch (e) {}
    }
    try {
        await db.execute('ALTER TABLE shipments ADD COLUMN payment_date TEXT');
    } catch (e) {}

    try {
        await db.execute('ALTER TABLE shipments ADD COLUMN deposit_paid_date TEXT');
    } catch (e) {}

    try {
        await db.execute('ALTER TABLE shipments ADD COLUMN deposit_amount REAL');
    } catch (e) {}
    
    try {
        await db.execute('ALTER TABLE shipments ADD COLUMN deposit_currency REAL');
    } catch (e) {}

    try {
        await db.execute('ALTER TABLE ocean_shippers ADD COLUMN extra_charges TEXT');
    } catch (e) {}

    try {
        await db.execute('ALTER TABLE ocean_shippers ADD COLUMN duty REAL');
    } catch (e) {}

    try {
        await db.execute('ALTER TABLE shippers ADD COLUMN duty REAL');
    } catch (e) {}

    try {
        await db.execute('ALTER TABLE shipments ADD COLUMN duty REAL');
    } catch (e) {}


    
    // Container mark_record migration
    try {
        await db.execute('ALTER TABLE containers ADD COLUMN mark_record INTEGER DEFAULT 0');
    } catch (e) {}

    try {
        await db.execute('ALTER TABLE containers ADD COLUMN freight_cost REAL');
    } catch (e) {}

    
    try {
        await db.execute('ALTER TABLE inventory ADD COLUMN product_parent_id INTEGER');
    } catch (e) {}

    // Shipper contact info and Report shipper_id migrations
    try {
        await db.execute('ALTER TABLE shippers ADD COLUMN contact_name TEXT');
        await db.execute('ALTER TABLE shippers ADD COLUMN contact_number TEXT');
    } catch (e) {}

    try {
        await db.execute('ALTER TABLE reports ADD COLUMN shipper_id INTEGER');
    } catch (e) {}

    try {
        await db.execute('ALTER TABLE reports ADD COLUMN template TEXT');
    } catch (e) {}

    // Drop unused columns from containers
    const dropCols = ['payment', 'seq', 'shipper', 'invoice_no', 'hbl_no'];
    for (const col of dropCols) {
        try {
            await db.execute(`ALTER TABLE containers DROP COLUMN ${col}`);
        } catch (e) {
            console.warn(`Could not drop column ${col} from containers. Older SQLite version?`, e);
        }
    }

    try {
        await db.execute('DROP TRIGGER IF EXISTS trg_inventory_ai');
        await db.execute(`
            CREATE TRIGGER trg_inventory_ai
            AFTER INSERT ON inventory
            BEGIN
                UPDATE products 
                SET cht_and_gto_stock_status = json_set(
                    COALESCE(cht_and_gto_stock_status, '{"force_in_stock":false,"backorder":false,"max_stock":0}'),
                    '$.max_stock', COALESCE((
                        SELECT MAX(available) FROM inventory 
                        WHERE product_parent_id = products.product_id 
                        OR (
                            lower(COALESCE(extracted_name, '')) = lower(COALESCE((SELECT collection_name FROM collections WHERE collection_id = products.collection_id), ''))
                            AND lower(COALESCE(extracted_colour, '')) = lower(COALESCE(products.color, ''))
                            AND lower(COALESCE(extracted_finish, '')) = lower(COALESCE(products.finish, ''))
                            AND lower(COALESCE(extracted_size, '')) = lower(COALESCE(products.size, ''))
                        )
                    ), 0),
                    '$.backorder', CASE WHEN EXISTS(
                        SELECT 1 FROM inventory 
                        WHERE (
                            product_parent_id = products.product_id 
                            OR (
                                lower(COALESCE(extracted_name, '')) = lower(COALESCE((SELECT collection_name FROM collections WHERE collection_id = products.collection_id), ''))
                                AND lower(COALESCE(extracted_colour, '')) = lower(COALESCE(products.color, ''))
                                AND lower(COALESCE(extracted_finish, '')) = lower(COALESCE(products.finish, ''))
                                AND lower(COALESCE(extracted_size, '')) = lower(COALESCE(products.size, ''))
                            )
                        ) AND backorder = 1
                    ) THEN json('true') ELSE json('false') END
                )
                WHERE product_id = NEW.product_parent_id 
                OR (
                    lower(COALESCE((SELECT collection_name FROM collections WHERE collection_id = products.collection_id), '')) = lower(COALESCE(NEW.extracted_name, ''))
                    AND lower(COALESCE(products.color, '')) = lower(COALESCE(NEW.extracted_colour, ''))
                    AND lower(COALESCE(products.finish, '')) = lower(COALESCE(NEW.extracted_finish, ''))
                    AND lower(COALESCE(products.size, '')) = lower(COALESCE(NEW.extracted_size, ''))
                );
            END;
        `);
    } catch(e) { console.warn('trg_inventory_ai failed', e); }

    try {
        await db.execute('DROP TRIGGER IF EXISTS trg_inventory_au');
        await db.execute(`
            CREATE TRIGGER trg_inventory_au
            AFTER UPDATE ON inventory
            BEGIN
                UPDATE products 
                SET cht_and_gto_stock_status = json_set(
                    COALESCE(cht_and_gto_stock_status, '{"force_in_stock":false,"backorder":false,"max_stock":0}'),
                    '$.max_stock', COALESCE((
                        SELECT MAX(available) FROM inventory 
                        WHERE product_parent_id = products.product_id 
                        OR (
                            lower(COALESCE(extracted_name, '')) = lower(COALESCE((SELECT collection_name FROM collections WHERE collection_id = products.collection_id), ''))
                            AND lower(COALESCE(extracted_colour, '')) = lower(COALESCE(products.color, ''))
                            AND lower(COALESCE(extracted_finish, '')) = lower(COALESCE(products.finish, ''))
                            AND lower(COALESCE(extracted_size, '')) = lower(COALESCE(products.size, ''))
                        )
                    ), 0),
                    '$.backorder', CASE WHEN EXISTS(
                        SELECT 1 FROM inventory 
                        WHERE (
                            product_parent_id = products.product_id 
                            OR (
                                lower(COALESCE(extracted_name, '')) = lower(COALESCE((SELECT collection_name FROM collections WHERE collection_id = products.collection_id), ''))
                                AND lower(COALESCE(extracted_colour, '')) = lower(COALESCE(products.color, ''))
                                AND lower(COALESCE(extracted_finish, '')) = lower(COALESCE(products.finish, ''))
                                AND lower(COALESCE(extracted_size, '')) = lower(COALESCE(products.size, ''))
                            )
                        ) AND backorder = 1
                    ) THEN json('true') ELSE json('false') END
                )
                WHERE product_id = NEW.product_parent_id 
                OR (
                    lower(COALESCE((SELECT collection_name FROM collections WHERE collection_id = products.collection_id), '')) = lower(COALESCE(NEW.extracted_name, ''))
                    AND lower(COALESCE(products.color, '')) = lower(COALESCE(NEW.extracted_colour, ''))
                    AND lower(COALESCE(products.finish, '')) = lower(COALESCE(NEW.extracted_finish, ''))
                    AND lower(COALESCE(products.size, '')) = lower(COALESCE(NEW.extracted_size, ''))
                );
            END;
        `);
    } catch(e) { console.warn('trg_inventory_au failed', e); }

    try {
        await db.execute('DROP TRIGGER IF EXISTS trg_inventory_ad');
        await db.execute(`
            CREATE TRIGGER trg_inventory_ad
            AFTER DELETE ON inventory
            BEGIN
                UPDATE products 
                SET cht_and_gto_stock_status = json_set(
                    COALESCE(cht_and_gto_stock_status, '{"force_in_stock":false,"backorder":false,"max_stock":0}'),
                    '$.max_stock', COALESCE((
                        SELECT MAX(available) FROM inventory 
                        WHERE product_parent_id = products.product_id 
                        OR (
                            lower(COALESCE(extracted_name, '')) = lower(COALESCE((SELECT collection_name FROM collections WHERE collection_id = products.collection_id), ''))
                            AND lower(COALESCE(extracted_colour, '')) = lower(COALESCE(products.color, ''))
                            AND lower(COALESCE(extracted_finish, '')) = lower(COALESCE(products.finish, ''))
                            AND lower(COALESCE(extracted_size, '')) = lower(COALESCE(products.size, ''))
                        )
                    ), 0),
                    '$.backorder', CASE WHEN EXISTS(
                        SELECT 1 FROM inventory 
                        WHERE (
                            product_parent_id = products.product_id 
                            OR (
                                lower(COALESCE(extracted_name, '')) = lower(COALESCE((SELECT collection_name FROM collections WHERE collection_id = products.collection_id), ''))
                                AND lower(COALESCE(extracted_colour, '')) = lower(COALESCE(products.color, ''))
                                AND lower(COALESCE(extracted_finish, '')) = lower(COALESCE(products.finish, ''))
                                AND lower(COALESCE(extracted_size, '')) = lower(COALESCE(products.size, ''))
                            )
                        ) AND backorder = 1
                    ) THEN json('true') ELSE json('false') END
                )
                WHERE product_id = OLD.product_parent_id 
                OR (
                    lower(COALESCE((SELECT collection_name FROM collections WHERE collection_id = products.collection_id), '')) = lower(COALESCE(OLD.extracted_name, ''))
                    AND lower(COALESCE(products.color, '')) = lower(COALESCE(OLD.extracted_colour, ''))
                    AND lower(COALESCE(products.finish, '')) = lower(COALESCE(OLD.extracted_finish, ''))
                    AND lower(COALESCE(products.size, '')) = lower(COALESCE(OLD.extracted_size, ''))
                );
            END;
        `);
    } catch(e) { console.warn('trg_inventory_ad failed', e); }

    // Customers
    await db.execute(`
        CREATE TABLE IF NOT EXISTS customer (
            customer_id INTEGER PRIMARY KEY AUTOINCREMENT,
            abn TEXT,
            company TEXT,
            first_name TEXT,
            last_name TEXT,
            contact TEXT,
            email TEXT,
            tel1 TEXT,
            tel2 TEXT,
            street TEXT,
            city TEXT,
            state TEXT,
            postcode TEXT,
            st_login_name TEXT,
            st_login_pass TEXT
        )
    `);

    // Auth System
    await db.execute(`
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT UNIQUE,
            password TEXT,
            permissions TEXT
        )
    `);

    const usersCount = await db.select("SELECT COUNT(*) as count FROM users");
    if (usersCount[0].count === 0) {
        const fullPermissions = JSON.stringify({
            admin: true,
            inventory: { read: true, write: true },
            sales: { read: true, write: true },
            reports: { read: true, write: true },
            settings: { read: true, write: true },
            containerDashboard: { read: true, write: true },
            shipmentOrders: { read: true, write: true },
            containerList: { read: true, write: true },
            shippers: { read: true, write: true },
            oceanShippers: { read: true, write: true },
            costReport: { read: true, write: true },
            products: { read: true, write: true }
        });
        await db.execute(
            "INSERT INTO users (username, password, permissions) VALUES ($1, $2, $3)",
            ['showtile', 'showtile123', fullPermissions]
        );
    } else {
        // Migration to add containers permissions and admin role to existing users
        const allUsers = await db.select("SELECT id, permissions, username FROM users");
        for (const user of allUsers) {
            try {
                const p = JSON.parse(user.permissions || '{}');
                let updated = false;
                
                if (p.containers) {
                    p.containerDashboard = p.containers;
                    p.shipmentOrders = p.containers;
                    p.containerList = p.containers;
                    p.shippers = p.containers;
                    delete p.containers;
                    updated = true;
                }
                
                if (!p.containerDashboard) {
                    p.containerDashboard = { read: true, write: true };
                    p.shipmentOrders = { read: true, write: true };
                    p.containerList = { read: true, write: true };
                    p.shippers = { read: true, write: true };
                    updated = true;
                }
                
                
                if (!p.products) {
                    if (p.admin || user.id === 1 || user.username === 'showtile' || user.username === 'admin') {
                        p.products = { read: true, write: true };
                        updated = true;
                    }
                }

                if (p.admin === undefined && (user.id === 1 || user.username === 'showtile' || user.username === 'admin')) {
                    p.admin = true;
                    updated = true;
                }

                if (updated) {
                    await db.execute("UPDATE users SET permissions = $1 WHERE id = $2", [JSON.stringify(p), user.id]);
                }
            } catch (e) {
                console.error("Failed to migrate permissions for user", user.id);
            }
        }
    }
};
