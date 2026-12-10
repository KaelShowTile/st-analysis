import { useState, useEffect } from 'react';
import { getDb, getDbPath, getSetting, setSetting, closeDb } from '../db/Database';
import { save, open, confirm } from '@tauri-apps/plugin-dialog';
import { writeTextFile } from '@tauri-apps/plugin-fs';
import './Settings.css';
import { Trash2, Plus, Download, Upload, DatabaseBackup, RotateCcw, FolderOpen, Edit3, X, UserCog, Save, RefreshCw, Copy, Check, Link2, AlertTriangle } from 'lucide-react';
import { appDataDir, join, dirname } from '@tauri-apps/api/path';
import { readDir, copyFile, exists, mkdir } from '@tauri-apps/plugin-fs';
import { load } from '@tauri-apps/plugin-store';
import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { getSyncConfig, saveSyncConfig, getQueueStats, triggerFullSync, testWorkerConnection, forceResetDatabase } from '../utils/syncService';
import { fetchProductFeeds, testShopifyConnection } from '../utils/productFeeds';
import { normalizeSize } from '../utils/featureExtractor';

export default function Settings({ currentUser, isActive }) {
    const [attributes, setAttributes] = useState([]);
    const [newType, setNewType] = useState('colour');
    const [newValue, setNewValue] = useState('');
    const [backups, setBackups] = useState([]);
    const [isRestoring, setIsRestoring] = useState(false);
    const [currentDbPath, setCurrentDbPath] = useState('');
    const [dbType, setDbType] = useState('sqlite');
    const [tursoUrl, setTursoUrl] = useState('');
    const [tursoToken, setTursoToken] = useState('');
    const [syncWorkerUrl, setSyncWorkerUrl] = useState('');
    const [syncWorkerSecret, setSyncWorkerSecret] = useState('');
    const [deviceId, setDeviceId] = useState('');
    const [copiedDeviceId, setCopiedDeviceId] = useState(false);
    const [queueStats, setQueueStats] = useState({ pending_count: 0, failed_count: 0 });
    const [isSyncing, setIsSyncing] = useState(false);
    const [lastSyncInfo, setLastSyncInfo] = useState({ time: null, success: null, error: null });
    const [savingWorker, setSavingWorker] = useState(false);
    const [testingWorker, setTestingWorker] = useState(false);
    const [workerTestResult, setWorkerTestResult] = useState(null);
    const [maxContainerTracking, setMaxContainerTracking] = useState(50);
    const [timezone, setTimezone] = useState(Intl.DateTimeFormat().resolvedOptions().timeZone);
    const [findTeuApi, setFindTeuApi] = useState('https://findteu.showtile-apis.workers.dev/api');
    const [findTeuApiKey, setFindTeuApiKey] = useState('TAURI_API_KEY');
    const [storageFee, setStorageFee] = useState('');
    const [defaultUsdAudRate, setDefaultUsdAudRate] = useState('1');
    const [printColsContainer, setPrintColsContainer] = useState(['cntr_no', 'hbl_no', 'shipper', 'invoice_no', 'payment', 'doc', 'contents', 'tracking', 'pol', 'etd', 'eta', 'original_eta', 'delivery', 'info', 'last_free_dtn']);
    const [printColsShipment, setPrintColsShipment] = useState(['invoice_no', 'hbl_no', 'shipper_name', 'est_date', 'cntr_no', 'products', 'note', 'deposit', 'balance']);
    
    const [chtEndpoint, setChtEndpoint] = useState('');
    const [chtKey, setChtKey] = useState('');
    const [chtFeed, setChtFeed] = useState('');
    const [chtShopifyDomain, setChtShopifyDomain] = useState('');
    const [chtShopifyClientId, setChtShopifyClientId] = useState('');
    const [chtShopifyClientSecret, setChtShopifyClientSecret] = useState('');
    const [chtShopifyTokenExpiry, setChtShopifyTokenExpiry] = useState(0);
    const [isTestingShopify, setIsTestingShopify] = useState(false);
    const [stEndpoint, setStEndpoint] = useState('');
    const [stKey, setStKey] = useState('');
    const [stFeed, setStFeed] = useState('');

    const [gtoEndpoint, setGtoEndpoint] = useState('');
    const [gtoKey, setGtoKey] = useState('');
    const [gtoFeed, setGtoFeed] = useState('');

    const isAdmin = currentUser?.permissions?.admin === true;
    const canResetData = isAdmin || currentUser?.permissions?.settings?.write === true;
    const [isResettingParentIds, setIsResettingParentIds] = useState(false);
    const [isRelinkingInventory, setIsRelinkingInventory] = useState(false);
    const [users, setUsers] = useState([]);
    const [showUserModal, setShowUserModal] = useState(false);
    const [editingUserId, setEditingUserId] = useState(null);
    const [userForm, setUserForm] = useState({
        username: '', password: '',
        permissions: {
            inventory: { read: false, write: false },
            sales: { read: false, write: false },
            reports: { read: false, write: false },
            settings: { read: false, write: false },
            containerDashboard: { read: false, write: false },
            shipmentOrders: { read: false, write: false },
            containerList: { read: false, write: false },
            shippers: { read: false, write: false },
            oceanShippers: { read: false, write: false },
            comingProducts: { read: false, write: false },
            comingContainer: { read: false, write: false },
            orderBatches: { read: false, write: false },
            costReport: { read: false, write: false }
        }
    });

    const loadDbPath = async () => {
        try {
            const store = await load('settings.json', { autoSave: false });

            const type = await store.get('db_type');
            setDbType(type || 'sqlite');
            const url = await store.get('turso_url');
            setTursoUrl(url || '');
            const token = await store.get('turso_token');
            setTursoToken(token || '');

            const path = await getDbPath();
            if (path) {
                setCurrentDbPath(path);
            } else {
                const appDir = await appDataDir();
                setCurrentDbPath(await join(appDir, 'inventory.db'));
            }

            const maxTracking = await store.get('max_container_tracking');
            if (maxTracking !== undefined) {
                setMaxContainerTracking(parseInt(maxTracking, 10));
            }
            
            setChtEndpoint(await store.get('cht_endpoint') || '');
            setChtKey(await store.get('cht_key') || '');
            setChtFeed(await store.get('cht_feed') || '');
            setChtShopifyDomain(await store.get('cht_shopify_domain') || '');
            setChtShopifyClientId(await store.get('cht_shopify_client_id') || '');
            setChtShopifyClientSecret(await store.get('cht_shopify_client_secret') || '');
            const cachedExp = await getSetting('cht_shopify_cached_token_expires_at', '');
            setChtShopifyTokenExpiry(Number(cachedExp || 0));

            setStEndpoint(await store.get('st_endpoint') || '');
            setStKey(await store.get('st_key') || '');
            setStFeed(await store.get('st_feed') || '');

            setGtoEndpoint(await store.get('gto_endpoint') || '');
            setGtoKey(await store.get('gto_key') || '');
            setGtoFeed(await store.get('gto_feed') || '');

            const syncConf = await getSyncConfig();
            setSyncWorkerUrl(syncConf.workerUrl || '');
            setSyncWorkerSecret(syncConf.workerSecret || '');
            setDeviceId(syncConf.deviceId || '');

            const qStats = await getQueueStats();
            setQueueStats(qStats);
        } catch (err) {
            console.error("Failed to load DB settings in Settings.jsx:", err);
        }
    };

    useEffect(() => {
        if (isActive) {
            loadDbPath();
            loadDbSettings();
            getQueueStats().then(setQueueStats);
        }
    }, [isActive]);

    useEffect(() => {
        const handleSyncStatus = (e) => {
            const d = e.detail || {};
            setIsSyncing(!!d.isSyncing);
            if (d.lastSyncTime) {
                setLastSyncInfo({
                    time: d.lastSyncTime,
                    success: !d.lastSyncError,
                    error: d.lastSyncError
                });
            }
            getQueueStats().then(setQueueStats);
        };

        const handleSynced = (e) => {
            const d = e.detail || {};
            setLastSyncInfo({
                time: d.timestamp || Date.now(),
                success: true,
                error: null
            });
            getQueueStats().then(setQueueStats);
        };

        window.addEventListener('database-sync-status', handleSyncStatus);
        window.addEventListener('database-synced', handleSynced);

        return () => {
            window.removeEventListener('database-sync-status', handleSyncStatus);
            window.removeEventListener('database-synced', handleSynced);
        };
    }, []);

    const handleSaveDatabaseBackend = async () => {
        try {
            const store = await load('settings.json', { autoSave: false });
            const oldUrl = await store.get('turso_url');
            await store.set('db_type', dbType);
            await store.set('turso_url', tursoUrl);
            await store.set('turso_token', tursoToken);
            await store.save();

            await saveSyncConfig({
                workerUrl: syncWorkerUrl,
                workerSecret: syncWorkerSecret
            });

            if (oldUrl && oldUrl.trim() !== tursoUrl.trim()) {
                alert("Turso database URL changed. The application will now restart and download a clean copy from the new database.");
            } else {
                alert("Database backend configuration saved. The application will now restart to apply changes.");
            }
            window.location.reload();
        } catch (e) {
            console.error("Failed to save database backend:", e);
            alert("Failed to save configuration.");
        }
    };

    const handleResetAllInventoryParentIds = async () => {
        if (!canResetData) return;
        const ok1 = await confirm(
            "WARNING: This will clear product_parent_id (set to NULL) for ALL records in the inventory table.\n\n" +
            "Use this only when you want to wipe incorrect inventory-to-product bindings and re-link them cleanly.\n\n" +
            "Are you sure you want to continue?"
        );
        if (!ok1) return;

        setIsResettingParentIds(true);
        try {
            const db = await getDb();
            const countRes = await db.select("SELECT COUNT(*) as cnt FROM inventory WHERE product_parent_id IS NOT NULL");
            const affectedBefore = countRes?.[0]?.cnt || 0;

            await db.execute("UPDATE inventory SET product_parent_id = NULL WHERE product_parent_id IS NOT NULL");
            if (db.sync) {
                await db.sync();
            }
            window.dispatchEvent(new CustomEvent('database-synced', { detail: { timestamp: Date.now() } }));
            alert(`Reset complete! Cleared product_parent_id on ${affectedBefore} inventory record(s).`);
        } catch (e) {
            console.error("Failed to reset inventory product_parent_id:", e);
            alert("Failed to reset inventory product_parent_id: " + (e?.message || e));
        } finally {
            setIsResettingParentIds(false);
        }
    };

    const handleRelinkAllInventoryToProducts = async () => {
        if (!canResetData) return;
        const ok = await confirm(
            "Re-link all active inventory records to valid products (with collection_id) using (Collection Name, Colour, Finish, normalized Size)?\n\n" +
            "Any inventory record whose product_parent_id is empty or mismatched will be updated to the matching product."
        );
        if (!ok) return;

        setIsRelinkingInventory(true);
        try {
            const db = await getDb();
            const [cols, prods, invRows] = await Promise.all([
                db.select("SELECT collection_id, collection_name FROM collections"),
                db.select("SELECT product_id, collection_id, color, finish, size FROM products WHERE collection_id IS NOT NULL AND TRIM(CAST(collection_id AS TEXT)) != '' ORDER BY product_id DESC"),
                db.select("SELECT product_id, extracted_name, extracted_colour, extracted_finish, extracted_size, product_parent_id FROM inventory WHERE x_inactive IS NULL OR x_inactive != 1")
            ]);

            const colNameMap = new Map(
                (cols || []).map(c => [String(c.collection_id), (c.collection_name || '').trim().toLowerCase()])
            );

            const productLookup = new Map();
            for (const p of (prods || [])) {
                const colName = colNameMap.get(String(p.collection_id));
                if (!colName) continue;
                const key = [
                    colName,
                    (p.color || '').trim().toLowerCase(),
                    (p.finish || '').trim().toLowerCase(),
                    normalizeSize((p.size || '').trim()).toLowerCase()
                ].join('\u0000');
                if (!productLookup.has(key)) {
                    productLookup.set(key, p.product_id);
                }
            }

            const updatesByTarget = new Map();
            let alreadyCorrect = 0;
            let unmatchedCount = 0;

            for (const inv of (invRows || [])) {
                const key = [
                    (inv.extracted_name || '').trim().toLowerCase(),
                    (inv.extracted_colour || '').trim().toLowerCase(),
                    (inv.extracted_finish || '').trim().toLowerCase(),
                    normalizeSize((inv.extracted_size || '').trim()).toLowerCase()
                ].join('\u0000');

                const targetProductId = productLookup.get(key);
                if (!targetProductId) {
                    unmatchedCount++;
                    continue;
                }

                if (inv.product_parent_id != null && String(inv.product_parent_id) === String(targetProductId)) {
                    alreadyCorrect++;
                    continue;
                }

                if (!updatesByTarget.has(targetProductId)) {
                    updatesByTarget.set(targetProductId, []);
                }
                updatesByTarget.get(targetProductId).push(inv.product_id);
            }

            let updatedCount = 0;
            const chunkSize = 200;
            for (const [targetProductId, invIds] of updatesByTarget.entries()) {
                for (let i = 0; i < invIds.length; i += chunkSize) {
                    const chunk = invIds.slice(i, i + chunkSize);
                    const placeholders = chunk.map((_, idx) => `$${idx + 2}`).join(', ');
                    await db.execute(
                        `UPDATE inventory SET product_parent_id = $1 WHERE product_id IN (${placeholders})`,
                        [targetProductId, ...chunk]
                    );
                    updatedCount += chunk.length;
                }
            }

            if (updatedCount > 0 && db.sync) {
                await db.sync();
            }
            window.dispatchEvent(new CustomEvent('database-synced', { detail: { timestamp: Date.now() } }));
            alert(
                `Inventory re-linking complete!\n` +
                `Updated / Linked: ${updatedCount} record(s)\n` +
                `Already Correct: ${alreadyCorrect} record(s)\n` +
                `Unmatched: ${unmatchedCount} record(s)`
            );
        } catch (e) {
            console.error("Failed to re-link inventory to products:", e);
            alert("Failed to re-link inventory to products: " + (e?.message || e));
        } finally {
            setIsRelinkingInventory(false);
        }
    };

    const handleSaveWorkerSettings = async () => {
        setSavingWorker(true);
        setWorkerTestResult(null);
        try {
            const saved = await saveSyncConfig({
                workerUrl: syncWorkerUrl,
                workerSecret: syncWorkerSecret
            });
            setSyncWorkerUrl(saved.workerUrl);
            setSyncWorkerSecret(saved.workerSecret);

            try {
                const res = await testWorkerConnection(saved.workerUrl, saved.workerSecret);
                setWorkerTestResult({
                    success: true,
                    message: `Settings saved successfully! Connected to Worker (${res.health?.service || 'st-erp-sync'}). Turso Cloud: ${res.health?.turso || 'connected'}. Auth verified.`
                });
            } catch (testErr) {
                setWorkerTestResult({
                    success: false,
                    message: `Settings saved to disk, but connection test failed: ${testErr?.message || testErr}`
                });
            }
        } catch (e) {
            console.error("Failed to save worker configuration:", e);
            alert("Failed to save worker configuration: " + (e?.message || e));
        } finally {
            setSavingWorker(false);
            const stats = await getQueueStats();
            setQueueStats(stats);
        }
    };

    const handleTestWorkerConnection = async () => {
        setTestingWorker(true);
        setWorkerTestResult(null);
        try {
            const res = await testWorkerConnection(syncWorkerUrl, syncWorkerSecret);
            setWorkerTestResult({
                success: true,
                message: `Connection Verified! Worker (${res.health?.service || 'st-erp-sync'}) reachable. Turso Cloud: ${res.health?.turso || 'connected'}. Auth token valid.`
            });
        } catch (e) {
            setWorkerTestResult({
                success: false,
                message: e?.message || String(e)
            });
        } finally {
            setTestingWorker(false);
        }
    };

    const [isResetting, setIsResetting] = useState(false);

    const handleForceResetDatabase = async () => {
        const confirmed = window.confirm("Are you sure you want to re-download the database from Turso Cloud? Any unpushed local changes will be replaced with the cloud copy.");
        if (!confirmed) return;
        setIsResetting(true);
        try {
            await forceResetDatabase();
            alert("Database re-downloaded successfully from Turso Cloud! The application will now reload.");
            window.location.reload();
        } catch (e) {
            console.error("Failed to reset database from cloud:", e);
            alert("Failed to reset database from cloud: " + (e?.message || e));
        } finally {
            setIsResetting(false);
        }
    };

    const handleManualSync = async () => {
        setIsSyncing(true);
        try {
            const res = await triggerFullSync(true);
            if (res.success) {
                alert(`Sync completed successfully! (Replayed: ${res.result?.replayed_count || 0}, Pending left: ${res.result?.remaining_pending || 0})`);
            } else if (res.skipped) {
                alert("Sync skipped: " + res.reason);
            } else {
                alert("Sync failed: " + (res.error || 'Unknown error'));
            }
        } catch (e) {
            alert("Sync failed: " + e);
        } finally {
            setIsSyncing(false);
            const stats = await getQueueStats();
            setQueueStats(stats);
        }
    };

    const handleCopyDeviceId = () => {
        if (deviceId) {
            navigator.clipboard.writeText(deviceId);
            setCopiedDeviceId(true);
            setTimeout(() => setCopiedDeviceId(false), 2000);
        }
    };

    const handleSaveMaxTracking = async () => {
        try {
            const store = await load('settings.json', { autoSave: false });
            await store.set('max_container_tracking', maxContainerTracking);
            await store.save();
            alert("Maximum container tracking amount saved successfully.");
        } catch (err) {
            console.error("Failed to save max tracking limit", err);
        }
    };

    const handleSaveTimezone = async () => {
        await setSetting('timezone', timezone);
        alert("Timezone settings saved successfully.");
    };

    const handleSaveStorageFee = async () => {
        await setSetting('storage_fee', storageFee);
        alert("Storage Fee saved successfully.");
    };

    const handleSaveFindTeuSettings = async () => {
        await setSetting('findteu_api_url', findTeuApi);
        await setSetting('findteu_api_key', findTeuApiKey);
        alert("findTEU API settings saved successfully.");
    };

    const handleSavePrintSettings = async () => {
        await setSetting('print_cols_container', JSON.stringify(printColsContainer));
        await setSetting('print_cols_shipment', JSON.stringify(printColsShipment));
        alert("Export & Print settings saved successfully.");
    };

    const handleSaveWooSettings = async () => {
        try {
            const store = await load('settings.json', { autoSave: false });
            await store.set('cht_endpoint', chtEndpoint);
            await store.set('cht_key', chtKey);
            await store.set('cht_feed', chtFeed);
            await store.set('cht_shopify_domain', (chtShopifyDomain || '').trim());
            await store.set('cht_shopify_client_id', (chtShopifyClientId || '').trim());
            await store.set('cht_shopify_client_secret', (chtShopifyClientSecret || '').trim());

            await store.set('st_endpoint', stEndpoint);
            await store.set('st_key', stKey);
            await store.set('st_feed', stFeed);
            
            await store.set('gto_endpoint', gtoEndpoint);
            await store.set('gto_key', gtoKey);
            await store.set('gto_feed', gtoFeed);

            await store.save();
            fetchProductFeeds()
                .then(async () => {
                    const exp = await getSetting('cht_shopify_cached_token_expires_at', '');
                    setChtShopifyTokenExpiry(Number(exp || 0));
                })
                .catch(err => console.warn("Background feed refresh after saving settings failed:", err));
            alert("Website API settings saved successfully.");
        } catch (e) {
            console.error("Failed to save Website settings:", e);
            alert("Failed to save configuration.");
        }
    };

    const handleTestShopify = async () => {
        const domain = (chtShopifyDomain || '').trim();
        const clientId = (chtShopifyClientId || '').trim();
        const clientSecret = (chtShopifyClientSecret || '').trim();
        if (!domain || !clientId || !clientSecret) {
            alert("Please enter Shopify Store Domain, Client ID, and Client Secret (shpss_...) before testing.");
            return;
        }
        setIsTestingShopify(true);
        try {
            const info = await testShopifyConnection(domain, clientId, clientSecret);
            setChtShopifyTokenExpiry(info.expiresAt || 0);
            const expiryText = info.expiresAt ? `\n24h access token cached in database until: ${new Date(info.expiresAt).toLocaleString()}` : '';
            alert(`Connected to Shopify (API 2026-10) successfully!\nStore: ${info.shopName}${expiryText}`);
        } catch (err) {
            console.error("Shopify test connection error:", err);
            alert("Failed to connect to Shopify: " + (err?.message || err));
        } finally {
            setIsTestingShopify(false);
        }
    };

    const handleMoveDatabase = async () => {
        try {
            const newPath = await save({
                filters: [{ name: 'SQLite Database', extensions: ['db'] }],
                defaultPath: 'inventory.db'
            });

            if (newPath) {
                const appDir = await appDataDir();
                const currentCustomPath = await getDbPath();
                const sourcePath = currentCustomPath ? currentCustomPath : await join(appDir, 'inventory.db');

                // Determine backup directories
                let sourceBackupDir;
                if (currentCustomPath) {
                    const dbDir = await dirname(currentCustomPath);
                    sourceBackupDir = await join(dbDir, 'backups');
                } else {
                    sourceBackupDir = await join(appDir, 'backups');
                }

                const newDbDir = await dirname(newPath);
                const targetBackupDir = await join(newDbDir, 'backups');

                // Close DB connection to release lock on Windows
                await closeDb();

                if (await exists(sourcePath)) {
                    await copyFile(sourcePath, newPath);
                }

                // Move backups
                if (await exists(sourceBackupDir)) {
                    if (!(await exists(targetBackupDir))) {
                        await mkdir(targetBackupDir, { recursive: true });
                    }
                    const files = await readDir(sourceBackupDir);
                    for (const file of files) {
                        if (file.name && file.name.endsWith('.db')) {
                            const srcFile = await join(sourceBackupDir, file.name);
                            const destFile = await join(targetBackupDir, file.name);
                            await copyFile(srcFile, destFile);
                        }
                    }
                }

                // Save new path to Store
                const store = await load('settings.json', { autoSave: false });
                await store.set('customDbPath', newPath);
                await store.save();

                alert("Database successfully moved! The application will now restart to apply changes.");
                window.location.reload();
            }
        } catch (err) {
            console.error("Failed to move database:", err);
            alert("Failed to move database. Please check permissions and try again.");
        }
    };

    const handleConnectDatabase = async () => {
        try {
            const newPath = await open({
                filters: [{ name: 'SQLite Database', extensions: ['db'] }],
                defaultPath: 'inventory.db'
            });

            if (newPath) {
                // Save new path to Store
                const store = await load('settings.json', { autoSave: false });
                await store.set('customDbPath', newPath);
                await store.save();

                alert("Successfully connected to the database! The application will now restart.");
                window.location.reload();
            }
        } catch (err) {
            console.error("Failed to connect database:", err);
            alert("Failed to connect database. Please check permissions and try again.");
        }
    };

    const loadAttributes = async () => {
        const db = await getDb();
        const results = await db.select('SELECT * FROM attributes ORDER BY type, value');
        setAttributes(results);
    };

    const loadBackups = async () => {
        try {
            const appDir = await appDataDir();
            const customDb = await getDbPath();
            let backupDir;
            if (customDb) {
                const dbDir = await dirname(customDb);
                backupDir = await join(dbDir, 'backups');
            } else {
                backupDir = await join(appDir, 'backups');
            }
            if (!(await exists(backupDir))) return;
            const files = await readDir(backupDir);
            const backupFiles = files.filter(f => f.name && f.name.startsWith('inventory_backup_') && f.name.endsWith('.db'));
            backupFiles.sort((a, b) => b.name.localeCompare(a.name));

            const formatted = backupFiles.map(f => {
                const tsStr = f.name.replace('inventory_backup_', '').replace('.db', '');
                const ts = parseInt(tsStr, 10);
                const date = new Date(ts);
                return {
                    name: f.name,
                    time: date.toLocaleString()
                };
            });
            setBackups(formatted);
        } catch (err) {
            console.error("Could not load backups", err);
        }
    };

    const loadUsers = async () => {
        if (!isAdmin) return;
        try {
            const db = await getDb();
            const results = await db.select('SELECT id, username, password, permissions FROM users ORDER BY id ASC');
            setUsers(results.map(u => ({ ...u, permissions: JSON.parse(u.permissions) })));
        } catch (err) {
            console.error("Could not load users", err);
        }
    };

    const loadDbSettings = async () => {
        const url = await getSetting('findteu_api_url', 'https://findteu.showtile-apis.workers.dev/api');
        const key = await getSetting('findteu_api_key', 'TAURI_API_KEY');
        const tz = await getSetting('timezone', Intl.DateTimeFormat().resolvedOptions().timeZone);
        const sf = await getSetting('storage_fee', '');
        const rate = await getSetting('default_usd_aud_rate', '1');
        setFindTeuApi(url);
        setFindTeuApiKey(key);
        setTimezone(tz);
        setStorageFee(sf);
        setDefaultUsdAudRate(rate);

        const pcStr = await getSetting('print_cols_container', '');
        if (pcStr) {
            try { setPrintColsContainer(JSON.parse(pcStr)); } catch (e) { }
        }
        const psStr = await getSetting('print_cols_shipment', '');
        if (psStr) {
            try { setPrintColsShipment(JSON.parse(psStr)); } catch (e) { }
        }
    };

    useEffect(() => {
        loadAttributes();
        loadBackups();
        loadDbPath();
        loadUsers();
        loadDbSettings();
    }, []);

    const handleAdd = async (e) => {
        e.preventDefault();
        if (!newValue.trim()) return;
        try {
            const db = await getDb();
            await db.execute('INSERT INTO attributes (type, value) VALUES ($1, $2)', [newType, newValue.trim()]);
            setNewValue('');
            loadAttributes();
        } catch (err) {
            console.error('Failed to add attribute', err);
        }
    };

    const handleDelete = async (id) => {
        try {
            const db = await getDb();
            await db.execute('DELETE FROM attributes WHERE id = $1', [id]);
            loadAttributes();
        } catch (err) {
            console.error('Failed to delete attribute', err);
        }
    };

    const handleSaveUser = async () => {
        if (!userForm.username || !userForm.password) return alert("Username and password are required.");

        const db = await getDb();
        const perms = JSON.stringify(userForm.permissions);

        try {
            if (editingUserId) {
                await db.execute('UPDATE users SET username = $1, password = $2, permissions = $3 WHERE id = $4',
                    [userForm.username, userForm.password, perms, editingUserId]);
            } else {
                await db.execute('INSERT INTO users (username, password, permissions) VALUES ($1, $2, $3)',
                    [userForm.username, userForm.password, perms]);
            }
            setShowUserModal(false);
            loadUsers();
        } catch (err) {
            console.error("Failed to save user", err);
            alert("Failed to save user (username might already exist).");
        }
    };

    const handleDeleteUser = async (id) => {
        if (id === 1) return alert("Cannot delete the admin account.");
        if (!window.confirm("Are you sure you want to delete this user?")) return;
        try {
            const db = await getDb();
            await db.execute('DELETE FROM users WHERE id = $1', [id]);
            loadUsers();
        } catch (err) {
            console.error("Failed to delete user", err);
        }
    };

    const handleRestore = async (backupName) => {
        if (!window.confirm("WARNING: Restoring a backup will overwrite your current database. Any changes made since this backup will be permanently lost. Are you sure you want to proceed?")) return;
        try {
            setIsRestoring(true);
            const appDir = await appDataDir();
            const customDb = await getDbPath();
            const dbPath = customDb ? customDb : await join(appDir, 'inventory.db');

            let backupDir;
            if (customDb) {
                const dbDir = await dirname(customDb);
                backupDir = await join(dbDir, 'backups');
            } else {
                backupDir = await join(appDir, 'backups');
            }

            const backupPath = await join(backupDir, backupName);
            await copyFile(backupPath, dbPath);
            alert("Database restored successfully! Please restart the app.");
            window.location.reload();
        } catch (err) {
            console.error("Restore failed", err);
            alert("Failed to restore database");
        } finally {
            setIsRestoring(false);
        }
    };

    const exportCSV = async () => {
        try {
            const header = "Type,Value\n";
            const rows = attributes.map(a => `${a.type},${a.value}`).join("\n");
            const csvContent = header + rows;

            const filePath = await save({
                filters: [{
                    name: 'CSV File',
                    extensions: ['csv']
                }],
                defaultPath: 'product_parameters.csv',
            });

            if (filePath) {
                await writeTextFile(filePath, csvContent);
                alert("File exported successfully!");
            }
        } catch (e) {
            console.error('Failed to export file:', e);
            alert("Failed to export file.");
        }
    };

    const importCSV = async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        try {
            const text = await file.text();
            const lines = text.split('\n').map(l => l.trim()).filter(l => l);
            const db = await getDb();
            let addedCount = 0;

            // Start from 1 to skip header
            for (let i = 1; i < lines.length; i++) {
                const parts = lines[i].split(',');
                if (parts.length >= 2) {
                    const type = parts[0].toLowerCase().trim();
                    const value = parts[1].trim();

                    if ((type === 'finish' || type === 'colour') && value) {
                        const exists = await db.select('SELECT id FROM attributes WHERE type = $1 AND value = $2', [type, value]);
                        if (exists.length === 0) {
                            await db.execute('INSERT INTO attributes (type, value) VALUES ($1, $2)', [type, value]);
                            addedCount++;
                        }
                    }
                }
            }
            alert(`Successfully imported ${addedCount} new parameters!`);
            loadAttributes();
        } catch (err) {
            console.error('Failed to import CSV', err);
            alert('Failed to import CSV. Please ensure it is a valid CSV file with Type,Value columns.');
        }
        e.target.value = ''; // Reset file input
    };

    return (
        <div className="settings-container">
            <div className="settings-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '16px' }}>
                    <div>
                        <h3 style={{ margin: '0 0 4px 0' }}>Manage Product Parameters</h3>
                        <p className="subtitle" style={{ margin: 0 }}>Add or remove standard finishes and colours.</p>
                    </div>
                    <div style={{ display: 'flex', gap: '8px' }}>
                        <label className="btn-primary" style={{ cursor: 'pointer', backgroundColor: 'var(--bg-color)', color: 'var(--text-color)', border: '1px solid var(--border-color)', padding: '6px 12px', fontSize: '0.85rem' }}>
                            <Upload size={14} style={{ marginRight: '6px' }} /> Import CSV
                            <input type="file" accept=".csv" style={{ display: 'none' }} onChange={importCSV} />
                        </label>
                        <button className="btn-primary" onClick={exportCSV} style={{ backgroundColor: 'var(--bg-color)', color: 'var(--text-color)', border: '1px solid var(--border-color)', padding: '6px 12px', fontSize: '0.85rem' }}>
                            <Download size={14} style={{ marginRight: '6px' }} /> Export CSV
                        </button>
                    </div>
                </div>

                <form className="add-form" onSubmit={handleAdd}>
                    <select value={newType} onChange={e => setNewType(e.target.value)} className="form-select">
                        <option value="colour">Colour</option>
                        <option value="finish">Finish</option>
                    </select>
                    <input
                        type="text"
                        value={newValue}
                        onChange={e => setNewValue(e.target.value)}
                        placeholder="e.g. red, matt..."
                        className="form-input"
                    />
                    <button type="submit" className="btn-primary">
                        <Plus size={16} /> Add
                    </button>
                </form>

                <div className="attributes-list product-parameters-list">
                    {attributes.map(attr => (
                        <div key={attr.id} className="attribute-item">
                            <span className={`badge ${attr.type}`}>{attr.type}</span>
                            <span className="attr-value">{attr.value}</span>
                            <button onClick={() => handleDelete(attr.id)} className="btn-icon danger">
                                <Trash2 size={16} />
                            </button>
                        </div>
                    ))}
                    {attributes.length === 0 && <p className="empty-text">No parameters added yet.</p>}
                </div>
            </div>

            <div className="settings-card" style={{ marginTop: '24px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '16px' }}>
                    <div>
                        <h3 style={{ margin: '0 0 4px 0' }}>Database Backend</h3>
                        <p className="subtitle" style={{ margin: 0 }}>Choose between Local SQLite and Turso Cloud Database.</p>
                    </div>
                </div>
                
                <div style={{ marginBottom: '16px' }}>
                    <label style={{ marginRight: '16px', display: 'inline-flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                        <input type="radio" name="dbType" value="sqlite" checked={dbType === 'sqlite'} onChange={() => setDbType('sqlite')} />
                        Local SQLite
                    </label>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                        <input type="radio" name="dbType" value="turso" checked={dbType === 'turso'} onChange={() => setDbType('turso')} />
                        Turso Cloud Database
                    </label>
                </div>

                {dbType === 'turso' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', marginBottom: '16px' }}>
                        {/* Turso Connection Parameters */}
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', background: 'var(--surface-color)', padding: '16px', borderRadius: '6px', border: '1px solid var(--border-color)' }}>
                            <h4 style={{ margin: '0 0 4px 0', fontSize: '0.95rem' }}>Turso Replica Credentials</h4>
                            <div>
                                <label className="form-label" style={{ fontWeight: 'bold' }}>Turso Database URL</label>
                                <input
                                    type="text"
                                    className="form-input"
                                    value={tursoUrl}
                                    onChange={e => setTursoUrl(e.target.value)}
                                    placeholder="libsql://your-db-url.turso.io"
                                />
                            </div>
                            <div>
                                <label className="form-label" style={{ fontWeight: 'bold' }}>Auth Token</label>
                                <input
                                    type="password"
                                    className="form-input"
                                    value={tursoToken}
                                    onChange={e => setTursoToken(e.target.value)}
                                    placeholder="ey..."
                                />
                            </div>
                        </div>

                        {/* Cloudflare Worker Sync Parameters */}
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', background: 'var(--surface-color)', padding: '16px', borderRadius: '6px', border: '1px solid var(--border-color)' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <div>
                                    <h4 style={{ margin: 0, fontSize: '0.95rem' }}>Cloudflare Worker Sync Settings</h4>
                                    <p className="subtitle" style={{ margin: '2px 0 0 0', fontSize: '0.8rem' }}>
                                        Push local offline queue events to cloud gateway for batch commit to Turso
                                    </p>
                                </div>
                            </div>
                            <div>
                                <label className="form-label" style={{ fontWeight: 'bold' }}>Worker Endpoint URL</label>
                                <input
                                    type="text"
                                    className="form-input"
                                    value={syncWorkerUrl}
                                    onChange={e => setSyncWorkerUrl(e.target.value)}
                                    placeholder="https://st-erp-sync.showtile-apis.workers.dev/api/sync/push"
                                />
                                <span style={{ fontSize: '0.75rem', color: '#64748b' }}>
                                    Default endpoint: <code>https://st-erp-sync.showtile-apis.workers.dev/api/sync/push</code>
                                </span>
                            </div>
                            <div>
                                <label className="form-label" style={{ fontWeight: 'bold' }}>Worker Secret Token / API Key</label>
                                <input
                                    type="password"
                                    className="form-input"
                                    value={syncWorkerSecret}
                                    onChange={e => setSyncWorkerSecret(e.target.value)}
                                    placeholder="Secret token for Worker authentication"
                                />
                            </div>
                            <div>
                                <label className="form-label" style={{ fontWeight: 'bold' }}>Device ID (Client ULID)</label>
                                <div style={{ display: 'flex', gap: '8px' }}>
                                    <input
                                        type="text"
                                        className="form-input"
                                        value={deviceId}
                                        readOnly
                                        style={{ backgroundColor: 'var(--surface-hover, #f1f5f9)', cursor: 'default' }}
                                    />
                                    <button
                                        type="button"
                                        onClick={handleCopyDeviceId}
                                        className="btn-secondary"
                                        style={{ padding: '0 14px', display: 'flex', alignItems: 'center', gap: '6px' }}
                                        title="Copy Device ID"
                                    >
                                        {copiedDeviceId ? <Check size={16} color="green" /> : <Copy size={16} />}
                                        {copiedDeviceId ? 'Copied' : 'Copy'}
                                    </button>
                                </div>
                            </div>

                            {/* Action Buttons: Save & Test Connection */}
                            <div style={{ display: 'flex', gap: '10px', alignItems: 'center', marginTop: '4px' }}>
                                <button
                                    type="button"
                                    onClick={handleSaveWorkerSettings}
                                    disabled={savingWorker}
                                    className="btn-primary"
                                    style={{ padding: '7px 16px', fontSize: '0.85rem', display: 'flex', alignItems: 'center', gap: '6px' }}
                                >
                                    <Save size={15} /> {savingWorker ? 'Saving...' : 'Save Worker Settings'}
                                </button>
                                <button
                                    type="button"
                                    onClick={handleTestWorkerConnection}
                                    disabled={testingWorker}
                                    className="btn-secondary"
                                    style={{ padding: '7px 16px', fontSize: '0.85rem', display: 'flex', alignItems: 'center', gap: '6px' }}
                                >
                                    <Check size={15} /> {testingWorker ? 'Testing...' : 'Test Connection'}
                                </button>
                            </div>

                            {workerTestResult && (
                                <div style={{
                                    padding: '10px 14px',
                                    borderRadius: '6px',
                                    fontSize: '0.85rem',
                                    background: workerTestResult.success ? '#dcfce7' : '#fee2e2',
                                    color: workerTestResult.success ? '#15803d' : '#b91c1c',
                                    border: `1px solid ${workerTestResult.success ? '#86efac' : '#fca5a5'}`
                                }}>
                                    <strong>{workerTestResult.success ? '✓ Connection Verified:' : '✗ Connection Failed:'}</strong> {workerTestResult.message}
                                </div>
                            )}
                        </div>

                        {/* Sync Status & Offline Queue Monitoring */}
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', background: 'var(--surface-color)', padding: '16px', borderRadius: '6px', border: '1px solid var(--border-color)' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <h4 style={{ margin: 0, fontSize: '0.95rem' }}>Sync & Offline Queue Status</h4>
                                <div style={{ display: 'flex', gap: '8px' }}>
                                    <button
                                        type="button"
                                        onClick={handleForceResetDatabase}
                                        disabled={isResetting || isSyncing}
                                        className="btn-secondary"
                                        style={{ padding: '6px 14px', fontSize: '0.85rem', display: 'flex', alignItems: 'center', gap: '4px' }}
                                        title="Re-download the entire database from Turso Cloud"
                                    >
                                        <RotateCcw size={14} className={isResetting ? 'spin-animation' : ''} />
                                        {isResetting ? 'Re-downloading...' : 'Re-download Cloud DB'}
                                    </button>
                                    <button
                                        type="button"
                                        onClick={handleManualSync}
                                        disabled={isSyncing || isResetting}
                                        className="btn-primary"
                                        style={{ padding: '6px 14px', fontSize: '0.85rem', display: 'flex', alignItems: 'center', gap: '4px' }}
                                    >
                                        <RefreshCw size={14} className={isSyncing ? 'spin-animation' : ''} />
                                        {isSyncing ? 'Syncing...' : 'Sync Now'}
                                    </button>
                                </div>
                            </div>

                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px' }}>
                                <div style={{ padding: '10px 14px', borderRadius: '6px', background: 'var(--bg-color)', border: '1px solid var(--border-color)' }}>
                                    <div style={{ fontSize: '0.8rem', color: '#64748b' }}>Pending Actions</div>
                                    <div style={{ fontSize: '1.2rem', fontWeight: 600, color: queueStats.pending_count > 0 ? '#3b82f6' : 'var(--text-color)' }}>
                                        {queueStats.pending_count}
                                    </div>
                                </div>
                                <div style={{ padding: '10px 14px', borderRadius: '6px', background: 'var(--bg-color)', border: '1px solid var(--border-color)' }}>
                                    <div style={{ fontSize: '0.8rem', color: '#64748b' }}>Failed Actions</div>
                                    <div style={{ fontSize: '1.2rem', fontWeight: 600, color: queueStats.failed_count > 0 ? '#ef4444' : 'var(--text-color)' }}>
                                        {queueStats.failed_count}
                                    </div>
                                </div>
                                <div style={{ padding: '10px 14px', borderRadius: '6px', background: 'var(--bg-color)', border: '1px solid var(--border-color)' }}>
                                    <div style={{ fontSize: '0.8rem', color: '#64748b' }}>Last Synchronized</div>
                                    <div style={{ fontSize: '0.85rem', fontWeight: 500, marginTop: '4px' }}>
                                        {lastSyncInfo.time ? new Date(lastSyncInfo.time).toLocaleTimeString() : 'Not yet synced'}
                                    </div>
                                </div>
                            </div>

                            {lastSyncInfo.error && (
                                <div style={{ padding: '8px 12px', borderRadius: '6px', background: '#fee2e2', color: '#b91c1c', fontSize: '0.85rem' }}>
                                    <strong>Last Sync Warning:</strong> {lastSyncInfo.error}
                                </div>
                            )}
                        </div>
                    </div>
                )}

                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <button onClick={handleSaveDatabaseBackend} className="btn-primary">
                        Save & Restart
                    </button>
                </div>
            </div>

            {canResetData && (
                <div className="settings-card" style={{ marginTop: '24px', borderColor: '#fecaca' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '16px' }}>
                        <div>
                            <h3 style={{ margin: '0 0 4px 0', display: 'flex', alignItems: 'center', gap: '8px', color: '#991b1b' }}>
                                <AlertTriangle size={18} color="#dc2626" />
                                Reset Data
                            </h3>
                            <p className="subtitle" style={{ margin: 0 }}>
                                Maintenance tools for clearing or rebuilding broken database relationships. Use with caution.
                            </p>
                        </div>
                    </div>

                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'center' }}>
                        <button
                            type="button"
                            onClick={handleResetAllInventoryParentIds}
                            disabled={isResettingParentIds || isRelinkingInventory}
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '8px',
                                padding: '9px 16px',
                                borderRadius: '6px',
                                border: '1px solid #dc2626',
                                backgroundColor: '#fef2f2',
                                color: '#b91c1c',
                                fontWeight: 600,
                                fontSize: '0.88rem',
                                cursor: (isResettingParentIds || isRelinkingInventory) ? 'not-allowed' : 'pointer',
                                opacity: (isResettingParentIds || isRelinkingInventory) ? 0.6 : 1
                            }}
                        >
                            <Trash2 size={16} />
                            {isResettingParentIds ? 'Resetting...' : 'Reset All Inventory Product Parent ID'}
                        </button>

                        <button
                            type="button"
                            onClick={handleRelinkAllInventoryToProducts}
                            disabled={isResettingParentIds || isRelinkingInventory}
                            className="btn-secondary"
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '8px',
                                padding: '9px 16px',
                                borderRadius: '6px',
                                fontWeight: 600,
                                fontSize: '0.88rem'
                            }}
                        >
                            <Link2 size={16} />
                            {isRelinkingInventory ? 'Re-linking...' : 'Re-link All Inventory to Products'}
                        </button>
                    </div>
                </div>
            )}

            <div className="settings-card" style={{ marginTop: '24px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '16px' }}>
                    <div>
                        <h3 style={{ margin: '0 0 4px 0' }}>Website API Sync</h3>
                        <p className="subtitle" style={{ margin: 0 }}>Configure API keys and feeds for ST, CHT and GTO websites.</p>
                    </div>
                </div>

                <div style={{ display: 'flex', gap: '24px' }}>
                                        {/* ST Settings */}
                    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '12px', background: 'var(--surface-color)', padding: '16px', borderRadius: '6px', border: '1px solid var(--border-color)' }}>
                        <h4 style={{ margin: '0 0 8px 0', borderBottom: '1px solid #e2e8f0', paddingBottom: '8px' }}>ST Website</h4>
                        <div>
                            <label className="form-label" style={{ fontWeight: 'bold' }}>Endpoint URL</label>
                            <input type="text" className="form-input" value={stEndpoint} onChange={e => setStEndpoint(e.target.value)} placeholder="https://st.example.com/wp-json/st/v1" />
                        </div>
                        <div>
                            <label className="form-label" style={{ fontWeight: 'bold' }}>API Key</label>
                            <input type="text" className="form-input" value={stKey} onChange={e => setStKey(e.target.value)} placeholder="API Key" />
                        </div>
                        <div>
                            <label className="form-label" style={{ fontWeight: 'bold' }}>Product Feed URL</label>
                            <input type="text" className="form-input" value={stFeed} onChange={e => setStFeed(e.target.value)} placeholder="https://st.example.com/feed.json" />
                        </div>
                    </div>
                    {/* CHT Settings */}
                    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '12px', background: 'var(--surface-color)', padding: '16px', borderRadius: '6px', border: '1px solid var(--border-color)' }}>
                        <h4 style={{ margin: '0 0 8px 0', borderBottom: '1px solid #e2e8f0', paddingBottom: '8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span>CHT Website (Shopify)</span>
                            <span style={{ fontSize: '0.75rem', color: '#10b981', fontWeight: 'normal' }}>API 2026-10</span>
                        </h4>
                        <div>
                            <label className="form-label" style={{ fontWeight: 'bold' }}>Shopify Store Domain</label>
                            <input
                                type="text"
                                className="form-input"
                                value={chtShopifyDomain}
                                onChange={e => setChtShopifyDomain(e.target.value)}
                                placeholder="your-store.myshopify.com"
                            />
                        </div>
                        <div>
                            <label className="form-label" style={{ fontWeight: 'bold' }}>Client ID</label>
                            <input
                                type="text"
                                className="form-input"
                                value={chtShopifyClientId}
                                onChange={e => setChtShopifyClientId(e.target.value)}
                                placeholder="Shopify Dev Dashboard Client ID"
                            />
                        </div>
                        <div>
                            <label className="form-label" style={{ fontWeight: 'bold' }}>Client Secret</label>
                            <input
                                type="password"
                                className="form-input"
                                value={chtShopifyClientSecret}
                                onChange={e => setChtShopifyClientSecret(e.target.value)}
                                placeholder="shpss_..."
                            />
                        </div>
                        <div style={{ fontSize: '0.75rem', color: chtShopifyTokenExpiry > Date.now() ? '#15803d' : '#64748b' }}>
                            {chtShopifyTokenExpiry > Date.now()
                                ? `24h Token cached until ${new Date(chtShopifyTokenExpiry).toLocaleString()}`
                                : '24h access token will be fetched automatically when needed.'}
                        </div>
                        <div>
                            <button
                                type="button"
                                className="btn-secondary"
                                onClick={handleTestShopify}
                                disabled={isTestingShopify}
                                style={{ width: '100%', padding: '6px 12px', fontSize: '0.8rem' }}
                            >
                                {isTestingShopify ? 'Testing Connection...' : 'Test Shopify Connection & Refresh Token'}
                            </button>
                        </div>
                        <details style={{ marginTop: '4px', fontSize: '0.8rem', color: '#64748b' }}>
                            <summary style={{ cursor: 'pointer', userSelect: 'none' }}>Legacy WooCommerce Settings</summary>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '8px' }}>
                                <div>
                                    <label className="form-label">Endpoint URL</label>
                                    <input type="text" className="form-input" value={chtEndpoint} onChange={e => setChtEndpoint(e.target.value)} placeholder="https://cht.example.com/wp-json/wc/v3" />
                                </div>
                                <div>
                                    <label className="form-label">API Key</label>
                                    <input type="text" className="form-input" value={chtKey} onChange={e => setChtKey(e.target.value)} placeholder="ck_..." />
                                </div>
                                <div>
                                    <label className="form-label">Product Feed URL</label>
                                    <input type="text" className="form-input" value={chtFeed} onChange={e => setChtFeed(e.target.value)} placeholder="https://cht.example.com/feed.json" />
                                </div>
                            </div>
                        </details>
                    </div>

                    {/* GTO Settings */}
                    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '12px', background: 'var(--surface-color)', padding: '16px', borderRadius: '6px', border: '1px solid var(--border-color)' }}>
                        <h4 style={{ margin: '0 0 8px 0', borderBottom: '1px solid #e2e8f0', paddingBottom: '8px' }}>GTO Website</h4>
                        <div>
                            <label className="form-label" style={{ fontWeight: 'bold' }}>Endpoint URL</label>
                            <input type="text" className="form-input" value={gtoEndpoint} onChange={e => setGtoEndpoint(e.target.value)} placeholder="https://gto.example.com/wp-json/wc/v3" />
                        </div>
                        <div>
                            <label className="form-label" style={{ fontWeight: 'bold' }}>API Key</label>
                            <input type="text" className="form-input" value={gtoKey} onChange={e => setGtoKey(e.target.value)} placeholder="ck_..." />
                        </div>
                        <div>
                            <label className="form-label" style={{ fontWeight: 'bold' }}>Product Feed URL</label>
                            <input type="text" className="form-input" value={gtoFeed} onChange={e => setGtoFeed(e.target.value)} placeholder="https://gto.example.com/feed.json" />
                        </div>
                    </div>
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '16px' }}>
                    <button onClick={handleSaveWooSettings} className="btn-primary">
                        <Save size={16} style={{ marginRight: '6px' }} /> Save Settings
                    </button>
                </div>
            </div>

            <div className="settings-card" style={{ marginTop: '24px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '16px' }}>
                    <div>
                        <h3 style={{ margin: '0 0 4px 0' }}>Database Management</h3>
                        <p className="subtitle" style={{ margin: 0 }}>The system automatically backs up your database on startup (max 10 versions).</p>
                    </div>
                </div>

                <div className="attributes-list">
                    {backups.map(b => (
                        <div key={b.name} className="attribute-item" style={{ display: 'flex', justifyContent: 'space-between', padding: '12px 16px', background: 'var(--surface-color)', borderRadius: '6px', marginBottom: '8px', border: '1px solid var(--border-color)' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                                <DatabaseBackup size={18} style={{ color: '#3b82f6' }} />
                                <div>
                                    <div style={{ fontWeight: 500 }}>{b.time}</div>
                                    <div style={{ fontSize: '0.8rem', color: '#64748b' }}>{b.name}</div>
                                </div>
                            </div>
                            <button onClick={() => handleRestore(b.name)} disabled={isRestoring} className="btn-primary" style={{ backgroundColor: isRestoring ? '#fee2e2' : '#fef2f2', color: isRestoring ? '#9ca3af' : '#ef4444', border: '1px solid #fca5a5', cursor: isRestoring ? 'not-allowed' : 'pointer' }}>
                                <RotateCcw size={16} style={{ marginRight: '6px' }} /> {isRestoring ? 'Restoring...' : 'Restore'}
                            </button>
                        </div>
                    ))}
                    {backups.length === 0 && <p className="empty-text">No backups available yet. Restart the app to create one.</p>}
                </div>
            </div>

            <div className="settings-card" style={{ marginTop: '24px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '16px' }}>
                    <div>
                        <h3 style={{ margin: '0 0 4px 0' }}>Database Storage Location</h3>
                        <p className="subtitle" style={{ margin: 0 }}>Move your database to a custom folder (e.g. Google Drive) for backup or sharing.</p>
                    </div>
                </div>

                <div className="attribute-item" style={{ display: 'flex', justifyContent: 'space-between', padding: '12px 16px', background: 'var(--surface-color)', borderRadius: '6px', border: '1px solid var(--border-color)', alignItems: 'center' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flex: 1, overflow: 'hidden' }}>
                        <FolderOpen size={18} style={{ color: '#3b82f6', flexShrink: 0 }} />
                        <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            <div style={{ fontWeight: 500 }}>Current Location</div>
                            <div style={{ fontSize: '0.8rem', color: '#64748b', overflow: 'hidden', textOverflow: 'ellipsis' }} title={currentDbPath}>{currentDbPath}</div>
                        </div>
                    </div>
                    <div style={{ display: 'flex', gap: '8px', flexShrink: 0, marginLeft: '16px' }}>
                        <button onClick={handleConnectDatabase} className="btn-secondary" style={{ padding: '0 15px' }}>
                            Re-Connect
                        </button>
                        <button onClick={handleMoveDatabase} className="btn-primary">
                            Move
                        </button>
                    </div>
                </div>
            </div>

            <div className="settings-card" style={{ marginTop: '24px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '16px' }}>
                    <div>
                        <h3 style={{ margin: '0 0 4px 0' }}>Container Tracking API</h3>
                        <p className="subtitle" style={{ margin: 0 }}>Set the maximum number of containers that can be tracked concurrently.</p>
                    </div>
                </div>

                <div className="attribute-item" style={{ display: 'flex', justifyContent: 'space-between', padding: '12px 16px', background: 'var(--surface-color)', borderRadius: '6px', border: '1px solid var(--border-color)', alignItems: 'center' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flex: 1, overflow: 'hidden' }}>
                        <div style={{ fontWeight: 500 }}>Maximum Container Tracking Amount</div>
                    </div>
                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                        <input
                            type="number"
                            className="form-input"
                            style={{ width: '80px', margin: 0 }}
                            value={maxContainerTracking}
                            onChange={(e) => setMaxContainerTracking(e.target.value)}
                        />
                        <button onClick={handleSaveMaxTracking} className="btn-primary" style={{ flexShrink: 0 }}>
                            Save Limit
                        </button>
                    </div>
                </div>

                <div className="attribute-item" style={{ display: 'flex', justifyContent: 'space-between', padding: '12px 16px', background: 'var(--surface-color)', borderRadius: '6px', border: '1px solid var(--border-color)', alignItems: 'center', marginTop: '12px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flex: 1, overflow: 'hidden' }}>
                        <div style={{ fontWeight: 500 }}>System Timezone</div>
                    </div>
                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                        <select 
                            className="form-input" 
                            style={{ margin: 0, padding: '6px' }}
                            value={timezone}
                            onChange={(e) => setTimezone(e.target.value)}
                        >
                            {Intl.supportedValuesOf('timeZone').map(tz => (
                                <option key={tz} value={tz}>{tz}</option>
                            ))}
                        </select>
                        <button onClick={handleSaveTimezone} className="btn-primary" style={{ flexShrink: 0 }}>
                            Save
                        </button>
                    </div>
                </div>

                <div className="attribute-item" style={{ display: 'flex', justifyContent: 'space-between', padding: '12px 16px', background: 'var(--surface-color)', borderRadius: '6px', border: '1px solid var(--border-color)', alignItems: 'center', marginTop: '12px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flex: 1, overflow: 'hidden' }}>
                        <div style={{ fontWeight: 500 }}>Storage Fee (per sqm)</div>
                    </div>
                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                        <input
                            type="number"
                            className="form-input"
                            style={{ width: '80px', margin: 0 }}
                            value={storageFee}
                            onChange={(e) => setStorageFee(e.target.value)}
                            placeholder="e.g. 5.50"
                        />
                        <button onClick={async () => {
                            await setSetting('storage_fee', storageFee);
                            alert("Storage Fee saved successfully.");
                        }} className="btn-primary" style={{ flexShrink: 0 }}>
                            Save
                        </button>
                    </div>
                </div>

                <div className="attribute-item" style={{ display: 'flex', justifyContent: 'space-between', padding: '12px 16px', background: 'var(--surface-color)', borderRadius: '6px', border: '1px solid var(--border-color)', alignItems: 'center', marginTop: '12px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flex: 1, overflow: 'hidden' }}>
                        <div style={{ fontWeight: 500 }}>Default AUD/USD Exchange Rate</div>
                    </div>
                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                        <input
                            type="number"
                            step="0.0001"
                            className="form-input"
                            style={{ width: '100px', margin: 0 }}
                            value={defaultUsdAudRate}
                            onChange={(e) => setDefaultUsdAudRate(e.target.value)}
                            placeholder="e.g. 1.5200"
                        />
                        <button onClick={async () => {
                            await setSetting('default_usd_aud_rate', defaultUsdAudRate);
                            alert("Exchange Rate saved successfully.");
                        }} className="btn-primary" style={{ flexShrink: 0 }}>
                            Save
                        </button>
                    </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '16px', marginTop: '12px' }}>
                    <div>
                        <label className="form-label" style={{ fontWeight: 'bold' }}>FindTEU API URL</label>
                        <input
                            type="text"
                            className="form-input"
                            value={findTeuApi}
                            onChange={e => setFindTeuApi(e.target.value)}
                            placeholder="https://..."
                        />
                    </div>
                    <div>
                        <label className="form-label" style={{ fontWeight: 'bold' }}>API Key</label>
                        <input
                            type="text"
                            className="form-input"
                            value={findTeuApiKey}
                            onChange={e => setFindTeuApiKey(e.target.value)}
                        />
                    </div>
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '12px' }}>
                    <button onClick={handleSaveFindTeuSettings} className="btn-primary">
                        Save API Settings
                    </button>
                </div>
            </div>

            <div className="settings-card" style={{ marginTop: '24px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '16px' }}>
                    <div>
                        <h3 style={{ margin: '0 0 4px 0' }}>Export & Print Columns</h3>
                        <p className="subtitle" style={{ margin: 0 }}>Configure which columns appear in the print and PDF exports.</p>
                    </div>
                    <button className="btn-primary" onClick={handleSavePrintSettings} style={{ padding: '6px 12px', fontSize: '0.85rem' }}>
                        <Save size={14} style={{ marginRight: '6px' }} /> Save Print Settings
                    </button>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '32px' }}>
                    <div>
                        <h4 style={{ marginBottom: '12px' }}>Container List</h4>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '250px', overflowY: 'auto', padding: '12px', border: '1px solid var(--border-color)', borderRadius: '6px', background: 'var(--surface-color)' }}>
                            {['cntr_no', 'hbl_no', 'shipper', 'invoice_no', 'payment', 'doc', 'contents', 'tracking', 'pol', 'etd', 'eta', 'original_eta', 'delivery', 'info', 'last_free_dtn', 'ocean_shipper'].map(col => (
                                <label key={col} style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', textTransform: 'capitalize' }}>
                                    <input
                                        type="checkbox"
                                        checked={printColsContainer.includes(col)}
                                        onChange={(e) => {
                                            if (e.target.checked) setPrintColsContainer([...printColsContainer, col]);
                                            else setPrintColsContainer(printColsContainer.filter(c => c !== col));
                                        }}
                                    />
                                    {col === 'ocean_shipper' ? 'Forwarder' : col.replace(/_/g, ' ')}
                                </label>
                            ))}
                        </div>
                    </div>
                    <div>
                        <h4 style={{ marginBottom: '12px' }}>Shipment Orders</h4>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '250px', overflowY: 'auto', padding: '12px', border: '1px solid var(--border-color)', borderRadius: '6px', background: 'var(--surface-color)' }}>
                            {['invoice_no', 'hbl_no', 'shipper_name', 'est_date', 'cntr_no', 'products', 'note', 'deposit', 'balance'].map(col => (
                                <label key={col} style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', textTransform: 'capitalize' }}>
                                    <input
                                        type="checkbox"
                                        checked={printColsShipment.includes(col)}
                                        onChange={(e) => {
                                            if (e.target.checked) setPrintColsShipment([...printColsShipment, col]);
                                            else setPrintColsShipment(printColsShipment.filter(c => c !== col));
                                        }}
                                    />
                                    {col.replace(/_/g, ' ')}
                                </label>
                            ))}
                        </div>
                    </div>
                </div>
            </div>

            {isAdmin && (
                <div className="settings-card" style={{ marginTop: '24px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '16px' }}>
                        <div>
                            <h3 style={{ margin: '0 0 4px 0' }}>User Management</h3>
                            <p className="subtitle" style={{ margin: 0 }}>Create users and configure page-level read/write permissions.</p>
                        </div>
                        <button className="btn-primary" onClick={() => {
                            setEditingUserId(null);
                            setUserForm({
                                username: '', password: '',
                                permissions: {
                                    inventory: { read: false, write: false },
                                    sales: { read: false, write: false },
                                    reports: { read: false, write: false },
                                    settings: { read: false, write: false },
                                    containerDashboard: { read: false, write: false },
                                    shipmentOrders: { read: false, write: false },
                                    containerList: { read: false, write: false },
                                    shippers: { read: false, write: false },
                                    oceanShippers: { read: false, write: false },
                                    comingProducts: { read: false, write: false },
                                    comingContainer: { read: false, write: false },
                                    orderBatches: { read: false, write: false },
                                    costReport: { read: false, write: false },
                                    admin: false
                                }
                            });
                            setShowUserModal(true);
                        }} style={{ backgroundColor: 'var(--primary-color)' }}>
                            <Plus size={14} style={{ marginRight: '6px' }} /> Add User
                        </button>
                    </div>

                    <div className="attributes-list">
                        {users.map(u => (
                            <div key={u.id} className="attribute-item" style={{ display: 'flex', justifyContent: 'space-between', padding: '12px 16px', background: 'var(--surface-color)', borderRadius: '6px', marginBottom: '8px', border: '1px solid var(--border-color)', alignItems: 'center' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                                    <UserCog size={18} style={{ color: '#8b5cf6' }} />
                                    <div>
                                        <div style={{ fontWeight: 500 }}>{u.username}</div>
                                        <div style={{ fontSize: '0.8rem', color: '#64748b' }}>
                                            Password: {u.password}
                                        </div>
                                    </div>
                                </div>
                                <div style={{ display: 'flex', gap: '8px' }}>
                                    <button onClick={() => {
                                        setEditingUserId(u.id);
                                        setUserForm({
                                            username: u.username,
                                            password: u.password,
                                            permissions: {
                                                inventory: { read: false, write: false },
                                                sales: { read: false, write: false },
                                                reports: { read: false, write: false },
                                                settings: { read: false, write: false },
                                                containerDashboard: { read: false, write: false },
                                                shipmentOrders: { read: false, write: false },
                                                containerList: { read: false, write: false },
                                                shippers: { read: false, write: false },
                                                oceanShippers: { read: false, write: false },
                                                comingProducts: { read: false, write: false },
                                                comingContainer: { read: false, write: false },
                                                orderBatches: { read: false, write: false },
                                                costReport: { read: false, write: false },
                                                admin: false,
                                                ...u.permissions
                                            }
                                        });
                                        setShowUserModal(true);
                                    }} className="btn-icon">
                                        <Edit3 size={16} />
                                    </button>
                                    <button onClick={() => handleDeleteUser(u.id)} disabled={u.id === 1} className="btn-icon danger" style={{ opacity: u.id === 1 ? 0.3 : 1 }}>
                                        <Trash2 size={16} />
                                    </button>
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {showUserModal && (
                <div className="modal-overlay" onClick={() => setShowUserModal(false)}>
                    <div className="modal-content" style={{ width: '500px' }} onClick={e => e.stopPropagation()}>
                        <div className="modal-header">
                            <h3>{editingUserId ? 'Edit User' : 'New User'}</h3>
                            <X size={20} style={{ cursor: 'pointer' }} onClick={() => setShowUserModal(false)} />
                        </div>
                        <div className="modal-body">
                            <div style={{ marginBottom: '16px' }}>
                                <label style={{ display: 'block', marginBottom: '4px', fontWeight: 'bold' }}>Username</label>
                                <input
                                    type="text"
                                    className="form-input"
                                    value={userForm.username}
                                    onChange={e => setUserForm({ ...userForm, username: e.target.value })}
                                    disabled={editingUserId === 1}
                                />
                            </div>
                            <div style={{ marginBottom: '16px' }}>
                                <label style={{ display: 'block', marginBottom: '4px', fontWeight: 'bold' }}>Password (Plain text)</label>
                                <input
                                    type="text"
                                    className="form-input"
                                    value={userForm.password}
                                    onChange={e => setUserForm({ ...userForm, password: e.target.value })}
                                />
                            </div>

                            <div style={{ marginBottom: '16px' }}>
                                <label style={{ display: 'block', marginBottom: '8px', fontWeight: 'bold' }}>Permissions</label>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px', borderBottom: '1px solid #e2e8f0', background: '#f8fafc' }}>
                                    <div style={{ fontWeight: 'bold' }}>Admin Role</div>
                                    <label style={{ display: 'flex', alignItems: 'center', gap: '4px', cursor: editingUserId === 1 ? 'not-allowed' : 'pointer', opacity: editingUserId === 1 ? 0.5 : 1 }}>
                                        <input
                                            type="checkbox"
                                            checked={userForm.permissions.admin || false}
                                            disabled={editingUserId === 1}
                                            onChange={e => setUserForm(prev => ({
                                                ...prev,
                                                permissions: { ...prev.permissions, admin: e.target.checked }
                                            }))}
                                        />
                                        Enable Admin Access
                                    </label>
                                </div>
                                {Object.keys(userForm.permissions).filter(k => k !== 'admin').map(page => (
                                    <div key={page} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px', borderBottom: '1px solid #e2e8f0' }}>
                                        <div style={{ textTransform: 'capitalize', fontWeight: '500' }}>
                                            {page.replace(/([A-Z])/g, ' $1').replace(/^./, str => str.toUpperCase())}
                                        </div>
                                        <div style={{ display: 'flex', gap: '16px' }}>
                                            <label style={{ display: 'flex', alignItems: 'center', gap: '4px', cursor: editingUserId === 1 ? 'not-allowed' : 'pointer', opacity: editingUserId === 1 ? 0.5 : 1 }}>
                                                <input
                                                    type="checkbox"
                                                    checked={userForm.permissions[page].read}
                                                    disabled={editingUserId === 1}
                                                    onChange={e => {
                                                        const val = e.target.checked;
                                                        setUserForm(prev => ({
                                                            ...prev,
                                                            permissions: {
                                                                ...prev.permissions,
                                                                [page]: { ...prev.permissions[page], read: val, write: val ? prev.permissions[page].write : false }
                                                            }
                                                        }));
                                                    }}
                                                />
                                                Read
                                            </label>
                                            <label style={{ display: 'flex', alignItems: 'center', gap: '4px', cursor: editingUserId === 1 ? 'not-allowed' : 'pointer', opacity: editingUserId === 1 ? 0.5 : 1 }}>
                                                <input
                                                    type="checkbox"
                                                    checked={userForm.permissions[page].write}
                                                    disabled={editingUserId === 1 || !userForm.permissions[page].read}
                                                    onChange={e => setUserForm(prev => ({
                                                        ...prev,
                                                        permissions: {
                                                            ...prev.permissions,
                                                            [page]: { ...prev.permissions[page], write: e.target.checked }
                                                        }
                                                    }))}
                                                />
                                                Write
                                            </label>
                                        </div>
                                    </div>
                                ))}
                                {editingUserId === 1 && <p style={{ fontSize: '0.8rem', color: '#ef4444', marginTop: '8px' }}>Admin permissions cannot be modified.</p>}
                            </div>

                            <button className="btn-primary" onClick={handleSaveUser} style={{ width: '100%', marginTop: '16px', textAlign: 'center', display: 'inline-block' }}>
                                Save User
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
