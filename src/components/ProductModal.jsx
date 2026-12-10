import React, { useState, useEffect } from 'react';
import { X } from 'lucide-react';
import { getDb } from '../db/Database';
import { fetchProductFeeds, buildStPriceUpdateItem, updateStPricesOnline } from '../utils/productFeeds';
import { normalizeSize } from '../utils/featureExtractor';
import { extractAutoFillFromMatchedInventory } from '../utils/inventoryAutoFill';

const overlayStyle = {
    position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.5)', zIndex: 1000,
    display: 'flex', alignItems: 'center', justifyContent: 'center'
};
const contentStyle = {
    background: 'white', borderRadius: '8px', padding: '24px',
    width: '80%', maxWidth: '900px', boxShadow: '0 4px 6px rgba(0,0,0,0.1)',
    maxHeight: '90vh', display: 'flex', flexDirection: 'column'
};

function getInitialProductState() {
    return {
        id: null,
        product_name: '',
        product_description: '',
        collection_id: '',
        shipper_id: '',
        size: '',
        slip_rate: '',
        m2_per_box: '',
        pcs_per_box: '',
        box_per_pallet: '',
        showtile_name: '',
        showtile_product_code: '',
        showtile_price: '',
        suffix: '',
        cht_name: '',
        cht_regular_price: '',
        cht_sales_price: '',
        cht_suffix: '',
        gto_id: '',
        gto_product_code: '',
        gto_name: '',
        gto_regular_price: '',
        gto_sales_price: '',
        gto_suffix: '',
        st_id: '',
        st_name: '',
        st_finish: '',
        st_size: '',
        cht_shopify_id: '',
        cht_shopify_name: '',
        cht_shopify_inventory_item_id: ''
    };
}

export default function ProductModal({
    isOpen,
    onClose,
    product,
    collections,
    shippers,
    attributes,
    onSaveSuccess
}) {
    const [productTab, setProductTab] = useState('info');
    const [productFormData, setProductFormData] = useState(getInitialProductState());
    const [colorInput, setColorInput] = useState('');
    const [finishInput, setFinishInput] = useState('');
    const [showColorSuggestions, setShowColorSuggestions] = useState(false);
    const [showFinishSuggestions, setShowFinishSuggestions] = useState(false);
    const [productInventory, setProductInventory] = useState([]);
    const [stFeedPosts, setStFeedPosts] = useState([]);
    const [showStSuggestions, setShowStSuggestions] = useState(false);
    const [chtFeedItems, setChtFeedItems] = useState([]);
    const [showChtSuggestions, setShowChtSuggestions] = useState(false);
    const [gtoFeedItems, setGtoFeedItems] = useState([]);
    const [showGtoSuggestions, setShowGtoSuggestions] = useState(false);

    useEffect(() => {
        if (isOpen) {
            const initialShopifyCht = (window.productFeeds?.cht || []).filter(i => i.source === 'shopify');
            setStFeedPosts(window.productFeeds?.st || []);
            setChtFeedItems(initialShopifyCht);
            setGtoFeedItems(window.productFeeds?.gto || []);

            // If any feed is not yet loaded or stale non-Shopify CHT items exist, load/refresh them
            if (!initialShopifyCht.length || !window.productFeeds?.st?.length || !window.productFeeds?.gto?.length) {
                fetchProductFeeds().then(feeds => {
                    setStFeedPosts(feeds?.st || []);
                    setChtFeedItems((feeds?.cht || []).filter(i => i.source === 'shopify'));
                    setGtoFeedItems(feeds?.gto || []);
                });
            }

            if (product) {
                const targetId = product.product_id || product.id;
                setProductFormData({
                    ...product,
                    id: targetId,
                    product_id: targetId,
                    suffix: product.suffix || '',
                    slip_rate: product.slip_rate || '',
                    st_finish: product.st_finish || '',
                    st_size: product.st_size || '',
                    gto_id: product.gto_id || '',
                    gto_product_code: product.gto_product_code || '',
                    cht_suffix: product.cht_suffix || '',
                    gto_suffix: product.gto_suffix || '',
                    cht_shopify_id: product.cht_shopify_id || '',
                    cht_shopify_name: product.cht_shopify_name || '',
                    cht_shopify_inventory_item_id: product.cht_shopify_inventory_item_id || ''
                });
                setColorInput(product.color || '');
                setFinishInput(product.finish || '');
                setProductTab('info');
                setProductInventory([]);
                loadProductInventory(product.product_id, product.collection_id, product.color, product.finish, product.size);
            } else {
                setProductFormData(getInitialProductState());
                setColorInput('');
                setFinishInput('');
                setProductTab('info');
                setProductInventory([]);
                loadProductInventory(null, '', '', '', '');
            }
        }
    }, [isOpen, product]);

    const loadProductInventory = async (pId, colId, color, finish, size) => {
        try {
            const db = await getDb();
            if (pId) {
                const col = collections.find(c => c.collection_id.toString() === (colId || '').toString());
                const colName = (col ? col.collection_name : '').trim();
                const sizeNorm = normalizeSize((size || '').trim()).toLowerCase();

                let candidates = [];
                if (colName) {
                    candidates = await db.select(`
                        SELECT product_id, product_parent_id, sku, sales_description, extracted_size, available, holding, so_qty, total_qty, cost, backorder, backorder_amount 
                        FROM inventory 
                        WHERE product_parent_id = $1
                        OR (
                            lower(trim(COALESCE(extracted_name, ''))) = lower(trim($2))
                            AND lower(trim(COALESCE(extracted_colour, ''))) = lower(trim($3))
                            AND lower(trim(COALESCE(extracted_finish, ''))) = lower(trim($4))
                        )
                        ORDER BY product_id DESC
                    `, [pId, colName, color || '', finish || '']);
                } else {
                    candidates = await db.select(`
                        SELECT product_id, product_parent_id, sku, sales_description, extracted_size, available, holding, so_qty, total_qty, cost, backorder, backorder_amount 
                        FROM inventory 
                        WHERE product_parent_id = $1
                        ORDER BY product_id DESC
                    `, [pId]);
                }

                const invs = (candidates || []).filter(row => {
                    if (row.product_parent_id != null && String(row.product_parent_id) === String(pId)) return true;
                    if (!sizeNorm) return true;
                    return normalizeSize(row.extracted_size || '').toLowerCase() === sizeNorm;
                });
                setProductInventory(invs);
            } else {
                setProductInventory([]);
            }
        } catch (e) {
            console.error(e);
        }
    };

    const handleUpdatePriceOnline = async () => {
        try {
            if (!productFormData.st_id) {
                alert("This product does not have an ST ID mapped.");
                return;
            }
            const hasPrice = productFormData.showtile_price !== '' && productFormData.showtile_price !== null && productFormData.showtile_price !== undefined;
            const hasMatchKeys = (productFormData.finish && productFormData.size) || productFormData.showtile_product_code;
            if (!hasMatchKeys || !hasPrice) {
                alert("Missing showtile_price or matching keys (finish & size / showtile_product_code) to update online.");
                return;
            }

            const item = buildStPriceUpdateItem(productFormData);
            const summary = await updateStPricesOnline([item]);
            const firstResult = summary.results?.[0];

            if (summary.successCount > 0) {
                alert("Price updated online successfully.");
            } else {
                alert("Failed to update price online: " + (firstResult?.message || summary.errors?.[0] || 'Unknown error'));
            }
        } catch (err) {
            console.error("Failed to update online price", err);
            alert(err?.message || "Error connecting to online API.");
        }
    };

    const handleAutoFillShowtile = async () => {
        try {
            const db = await getDb();
            const targetProductId = productFormData.product_id || productFormData.id || null;
            const colIdStr = (productFormData.collection_id || '').toString();
            const col = collections.find(c => c.collection_id.toString() === colIdStr);
            const colName = (col ? col.collection_name : '').trim();
            const color = (colorInput || productFormData.color || '').trim();
            const finish = (finishInput || productFormData.finish || '').trim();
            const sizeNorm = normalizeSize((productFormData.size || '').trim()).toLowerCase();

            let candidates = [];
            if (targetProductId && colName) {
                candidates = await db.select(
                    `SELECT * FROM inventory
                     WHERE product_parent_id = $1
                     OR (
                         lower(trim(COALESCE(extracted_name, ''))) = lower(trim($2))
                         AND lower(trim(COALESCE(extracted_colour, ''))) = lower(trim($3))
                         AND lower(trim(COALESCE(extracted_finish, ''))) = lower(trim($4))
                     )
                     ORDER BY product_id DESC`,
                    [targetProductId, colName, color, finish]
                );
            } else if (targetProductId) {
                candidates = await db.select(
                    `SELECT * FROM inventory WHERE product_parent_id = $1 ORDER BY product_id DESC`,
                    [targetProductId]
                );
            } else if (colName) {
                candidates = await db.select(
                    `SELECT * FROM inventory
                     WHERE lower(trim(COALESCE(extracted_name, ''))) = lower(trim($1))
                       AND lower(trim(COALESCE(extracted_colour, ''))) = lower(trim($2))
                       AND lower(trim(COALESCE(extracted_finish, ''))) = lower(trim($3))
                     ORDER BY product_id DESC`,
                    [colName, color, finish]
                );
            }

            const matched = (candidates || []).filter(row => {
                if (targetProductId && row.product_parent_id != null && String(row.product_parent_id) === String(targetProductId)) return true;
                if (!sizeNorm) return true;
                return normalizeSize(row.extracted_size || '').toLowerCase() === sizeNorm;
            });

            const extracted = extractAutoFillFromMatchedInventory(matched);
            if (extracted) {
                setProductFormData(prev => ({
                    ...prev,
                    showtile_product_code: extracted.showtile_product_code || prev.showtile_product_code,
                    showtile_name: extracted.showtile_name || prev.showtile_name,
                    showtile_price: extracted.showtile_price || prev.showtile_price,
                    m2_per_box: extracted.m2_per_box || prev.m2_per_box,
                    pcs_per_box: extracted.pcs_per_box || prev.pcs_per_box,
                    box_per_pallet: extracted.box_per_pallet || prev.box_per_pallet
                }));
                alert("Auto-filled from inventory successfully.");
            } else {
                alert("No matching inventory records found.");
            }
        } catch (e) {
            console.error(e);
            alert("Error fetching inventory data.");
        }
    };

    const handleSaveProduct = async () => {
        try {
            const db = await getDb();
            const finalColor = colorInput.trim();
            const finalFinish = finishInput.trim();
            const targetProductId = productFormData.product_id || productFormData.id;

            if (targetProductId) {
                await db.execute(`
                    UPDATE products SET 
                        product_name = $1, product_description = $2, collection_id = $3, shipper_id = $4,
                        color = $5, finish = $6, size = $7, m2_per_box = $8, pcs_per_box = $9, box_per_pallet = $10,
                        showtile_name = $11, showtile_product_code = $12, showtile_price = $13, suffix = $14,
                        cht_name = $15, cht_regular_price = $16, cht_sales_price = $17, gto_name = $18, gto_regular_price = $19, gto_sales_price = $20, st_id = $21, st_name = $22,
                        cht_shopify_id = $23, cht_shopify_name = $24, cht_shopify_inventory_item_id = $25,
                        st_finish = $26, st_size = $27, gto_id = $28, gto_product_code = $29, slip_rate = $30,
                        cht_suffix = $31, gto_suffix = $32
                    WHERE product_id = $33
                `, [
                    productFormData.product_name, productFormData.product_description, productFormData.collection_id, productFormData.shipper_id || null,
                    finalColor, finalFinish, productFormData.size,
                    productFormData.m2_per_box || null, productFormData.pcs_per_box || null, productFormData.box_per_pallet || null,
                    productFormData.showtile_name, productFormData.showtile_product_code, productFormData.showtile_price || null, productFormData.suffix || null,
                    productFormData.cht_name, productFormData.cht_regular_price || null, productFormData.cht_sales_price || null, productFormData.gto_name, productFormData.gto_regular_price || null, productFormData.gto_sales_price || null,
                    productFormData.st_id, productFormData.st_name,
                    productFormData.cht_shopify_id || null, productFormData.cht_shopify_name || null, productFormData.cht_shopify_inventory_item_id || null,
                    productFormData.st_finish || null, productFormData.st_size || null,
                    productFormData.gto_id || null, productFormData.gto_product_code || null,
                    productFormData.slip_rate || null,
                    productFormData.cht_suffix || null, productFormData.gto_suffix || null,
                    targetProductId
                ]);
            } else {
                await db.execute(`
                    INSERT INTO products (
                        product_name, product_description, collection_id, shipper_id,
                        color, finish, size, m2_per_box, pcs_per_box, box_per_pallet,
                        showtile_name, showtile_product_code, showtile_price, suffix,
                        cht_name, cht_regular_price, cht_sales_price, gto_name, gto_regular_price, gto_sales_price, st_id, st_name,
                        cht_shopify_id, cht_shopify_name, cht_shopify_inventory_item_id,
                        st_finish, st_size, gto_id, gto_product_code, slip_rate,
                        cht_suffix, gto_suffix
                    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31, $32)
                `, [
                    productFormData.product_name, productFormData.product_description, productFormData.collection_id, productFormData.shipper_id || null,
                    finalColor, finalFinish, productFormData.size,
                    productFormData.m2_per_box || null, productFormData.pcs_per_box || null, productFormData.box_per_pallet || null,
                    productFormData.showtile_name, productFormData.showtile_product_code, productFormData.showtile_price || null, productFormData.suffix || null,
                    productFormData.cht_name, productFormData.cht_regular_price || null, productFormData.cht_sales_price || null, productFormData.gto_name, productFormData.gto_regular_price || null, productFormData.gto_sales_price || null,
                    productFormData.st_id, productFormData.st_name,
                    productFormData.cht_shopify_id || null, productFormData.cht_shopify_name || null, productFormData.cht_shopify_inventory_item_id || null,
                    productFormData.st_finish || null, productFormData.st_size || null,
                    productFormData.gto_id || null, productFormData.gto_product_code || null,
                    productFormData.slip_rate || null,
                    productFormData.cht_suffix || null, productFormData.gto_suffix || null
                ]);
            }

            // Sync attributes table if new color/finish added
            if (finalColor && !attributes.some(a => a.type === 'colour' && a.value.toLowerCase() === finalColor.toLowerCase())) {
                await db.execute("INSERT INTO attributes (type, value) VALUES ('colour', $1)", [finalColor]);
            }
            if (finalFinish && !attributes.some(a => a.type === 'finish' && a.value.toLowerCase() === finalFinish.toLowerCase())) {
                await db.execute("INSERT INTO attributes (type, value) VALUES ('finish', $1)", [finalFinish]);
            }

            if (onSaveSuccess) onSaveSuccess();
        } catch (err) {
            console.error(err);
            alert("Failed to save product.");
        }
    };

    if (!isOpen) return null;

    const hasVariants = productFormData.id || ((colorInput || '').trim() !== '' && (finishInput || '').trim() !== '' && (productFormData.size || '').trim() !== '');

    return (
        <div style={overlayStyle}>
            <div style={contentStyle}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                    <h2 style={{ margin: 0, fontSize: '1.25rem', color: '#0f172a' }}>{productFormData.id ? 'Edit Product' : 'Add Product'}</h2>
                    <button className="btn-icon" onClick={onClose}><X size={20} /></button>
                </div>

                <div style={{ display: 'flex', gap: '24px', borderBottom: '1px solid #e2e8f0', marginBottom: '24px' }}>
                    <div
                        style={{ paddingBottom: '12px', cursor: 'pointer', fontWeight: 500, color: productTab === 'info' ? '#3b82f6' : '#64748b', borderBottom: productTab === 'info' ? '2px solid #3b82f6' : 'none' }}
                        onClick={() => setProductTab('info')}
                    >
                        Info
                    </div>
                    {hasVariants && (
                        <>
                            <div
                                style={{ paddingBottom: '12px', cursor: 'pointer', fontWeight: 500, color: productTab === 'inventory' ? '#3b82f6' : '#64748b', borderBottom: productTab === 'inventory' ? '2px solid #3b82f6' : 'none' }}
                                onClick={() => setProductTab('inventory')}
                            >
                                Inventory
                            </div>
                            <div
                                style={{ paddingBottom: '12px', cursor: 'pointer', fontWeight: 500, color: productTab === 'backorder' ? '#3b82f6' : '#64748b', borderBottom: productTab === 'backorder' ? '2px solid #3b82f6' : 'none' }}
                                onClick={() => setProductTab('backorder')}
                            >
                                Backorder
                            </div>
                        </>
                    )}
                    <div
                        style={{ paddingBottom: '12px', cursor: 'pointer', fontWeight: 500, color: productTab === 'website' ? '#3b82f6' : '#64748b', borderBottom: productTab === 'website' ? '2px solid #3b82f6' : 'none' }}
                        onClick={() => setProductTab('website')}
                    >
                        Websites
                    </div>
                </div>

                <div style={{ flex: 1, overflowY: 'auto', paddingRight: '8px', minHeight: '300px' }}>
                    {productTab === 'info' && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px', minHeight: '300px' }}>
                            {/* General Section */}
                            <div style={{ background: '#f8fafc', padding: '20px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                                <h3 style={{ margin: '0 0 16px 0', fontSize: '1rem', color: '#0f172a' }}>General</h3>
                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '20px' }}>
                                    <div className="form-group" style={{ margin: 0 }}>
                                        <label style={{ display: 'block', marginBottom: '6px', fontSize: '0.85rem', color: '#475569' }}>Product Name</label>
                                        <input type="text" className="form-control" value={productFormData.product_name || ''} onChange={e => setProductFormData({ ...productFormData, product_name: e.target.value })} style={{ width: '100%', padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '4px' }} />
                                    </div>
                                    <div className="form-group" style={{ margin: 0 }}>
                                        <label style={{ display: 'block', marginBottom: '6px', fontSize: '0.85rem', color: '#475569' }}>Product Description</label>
                                        <input type="text" className="form-control" value={productFormData.product_description || ''} onChange={e => setProductFormData({ ...productFormData, product_description: e.target.value })} style={{ width: '100%', padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '4px' }} />
                                    </div>
                                    <div className="form-group" style={{ margin: 0 }}>
                                        <label style={{ display: 'block', marginBottom: '6px', fontSize: '0.85rem', color: '#475569' }}>Collection</label>
                                        <select className="form-control" value={productFormData.collection_id || ''} onChange={e => {
                                            const cId = e.target.value;
                                            const col = collections.find(c => c.collection_id.toString() === cId);
                                            setProductFormData({ ...productFormData, collection_id: cId, shipper_id: col ? col.shipper_id : productFormData.shipper_id });
                                        }} style={{ width: '100%', padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '4px' }}>
                                            <option value="">Select Collection...</option>
                                            {collections.map(c => <option key={c.collection_id} value={c.collection_id}>{c.collection_name}</option>)}
                                        </select>
                                    </div>
                                    <div className="form-group" style={{ margin: 0 }}>
                                        <label style={{ display: 'block', marginBottom: '6px', fontSize: '0.85rem', color: '#475569' }}>Shipper</label>
                                        <select className="form-control" value={productFormData.shipper_id || ''} onChange={e => setProductFormData({ ...productFormData, shipper_id: e.target.value })} style={{ width: '100%', padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '4px' }}>
                                            <option value="">Select Shipper...</option>
                                            {shippers.map(s => <option key={s.shipper_id} value={s.shipper_id}>{s.shipper_name}</option>)}
                                        </select>
                                    </div>
                                    <div className="form-group" style={{ margin: 0, position: 'relative' }}>
                                        <label style={{ display: 'block', marginBottom: '6px', fontSize: '0.85rem', color: '#475569' }}>Colour</label>
                                        <input
                                            type="text"
                                            className="form-control"
                                            value={colorInput || ''}
                                            onChange={e => { setColorInput(e.target.value); setShowColorSuggestions(true); }}
                                            onFocus={() => setShowColorSuggestions(true)}
                                            onBlur={() => setTimeout(() => setShowColorSuggestions(false), 200)}
                                            style={{ width: '100%', padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '4px' }}
                                        />
                                        {showColorSuggestions && attributes.filter(a => a.type === 'colour').length > 0 && (
                                            <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, background: 'white', border: '1px solid #e2e8f0', borderRadius: '4px', zIndex: 10, maxHeight: '150px', overflowY: 'auto', boxShadow: '0 4px 6px rgba(0,0,0,0.1)' }}>
                                                {attributes.filter(a => a.type === 'colour' && a.value.toLowerCase().includes(colorInput.toLowerCase())).map((attr, idx) => (
                                                    <div key={idx} style={{ padding: '8px 12px', cursor: 'pointer', borderBottom: '1px solid #f1f5f9' }} onClick={() => { setColorInput(attr.value); setShowColorSuggestions(false); }}>
                                                        {attr.value}
                                                    </div>
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                    <div className="form-group" style={{ margin: 0, position: 'relative' }}>
                                        <label style={{ display: 'block', marginBottom: '6px', fontSize: '0.85rem', color: '#475569' }}>Finish</label>
                                        <input
                                            type="text"
                                            className="form-control"
                                            value={finishInput || ''}
                                            onChange={e => { setFinishInput(e.target.value); setShowFinishSuggestions(true); }}
                                            onFocus={() => setShowFinishSuggestions(true)}
                                            onBlur={() => setTimeout(() => setShowFinishSuggestions(false), 200)}
                                            style={{ width: '100%', padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '4px' }}
                                        />
                                        {showFinishSuggestions && attributes.filter(a => a.type === 'finish').length > 0 && (
                                            <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, background: 'white', border: '1px solid #e2e8f0', borderRadius: '4px', zIndex: 10, maxHeight: '150px', overflowY: 'auto', boxShadow: '0 4px 6px rgba(0,0,0,0.1)' }}>
                                                {attributes.filter(a => a.type === 'finish' && a.value.toLowerCase().includes(finishInput.toLowerCase())).map((attr, idx) => (
                                                    <div key={idx} style={{ padding: '8px 12px', cursor: 'pointer', borderBottom: '1px solid #f1f5f9' }} onClick={() => { setFinishInput(attr.value); setShowFinishSuggestions(false); }}>
                                                        {attr.value}
                                                    </div>
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                    <div className="form-group" style={{ margin: 0 }}>
                                        <label style={{ display: 'block', marginBottom: '6px', fontSize: '0.85rem', color: '#475569' }}>Size</label>
                                        <input type="text" className="form-control" value={productFormData.size || ''} onChange={e => setProductFormData({ ...productFormData, size: e.target.value })} style={{ width: '100%', padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '4px' }} />
                                    </div>
                                    <div className="form-group" style={{ margin: 0 }}>
                                        <label style={{ display: 'block', marginBottom: '6px', fontSize: '0.85rem', color: '#475569' }}>Slip Rate</label>
                                        <input type="text" className="form-control" placeholder="e.g. P3, P4, P5" value={productFormData.slip_rate || ''} onChange={e => setProductFormData({ ...productFormData, slip_rate: e.target.value })} style={{ width: '100%', padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '4px' }} />
                                    </div>
                                </div>
                            </div>

                            {/* Showtile Section */}
                            <div style={{ background: '#f8fafc', padding: '20px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                                    <h3 style={{ margin: 0, fontSize: '1rem', color: '#0f172a' }}>Showtile Specifics</h3>
                                    <div style={{ display: 'flex', gap: '10px' }}>
                                        <button className="btn-secondary" onClick={handleUpdatePriceOnline} style={{ padding: '4px 8px', fontSize: '0.8rem', background: '#3b82f6', color: 'white', border: 'none' }}>Update Price Online</button>
                                        <button className="btn-secondary" onClick={handleAutoFillShowtile} style={{ padding: '4px 8px', fontSize: '0.8rem' }}>Auto Fill from Inventory</button>
                                    </div>
                                </div>
                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '20px' }}>
                                    {/* Showtile Name temporarily hidden */}
                                    <div className="form-group" style={{ margin: 0 }}>
                                        <label style={{ display: 'block', marginBottom: '6px', fontSize: '0.85rem', color: '#475569' }}>Showtile Product Code</label>
                                        <input type="text" className="form-control" value={productFormData.showtile_product_code || ''} onChange={e => setProductFormData({ ...productFormData, showtile_product_code: e.target.value })} style={{ width: '100%', padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '4px' }} />
                                    </div>
                                    <div className="form-group" style={{ margin: 0 }}>
                                        <label style={{ display: 'block', marginBottom: '6px', fontSize: '0.85rem', color: '#475569' }}>Showtile Price</label>
                                        <input type="number" step="0.01" className="form-control" value={productFormData.showtile_price || ''} onChange={e => setProductFormData({ ...productFormData, showtile_price: e.target.value })} style={{ width: '100%', padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '4px' }} />
                                    </div>
                                    <div className="form-group" style={{ margin: 0 }}>
                                        <label style={{ display: 'block', marginBottom: '6px', fontSize: '0.85rem', color: '#475569' }}>Unit Suffix</label>
                                        <input type="text" className="form-control" placeholder="e.g. box, m2" value={productFormData.suffix || ''} onChange={e => setProductFormData({ ...productFormData, suffix: e.target.value })} style={{ width: '100%', padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '4px' }} />
                                    </div>
                                    <div className="form-group" style={{ margin: 0 }}>
                                        <label style={{ display: 'block', marginBottom: '6px', fontSize: '0.85rem', color: '#475569' }}>m2 / box</label>
                                        <input type="number" step="0.01" className="form-control" value={productFormData.m2_per_box || ''} onChange={e => setProductFormData({ ...productFormData, m2_per_box: e.target.value })} style={{ width: '100%', padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '4px' }} />
                                    </div>
                                    <div className="form-group" style={{ margin: 0 }}>
                                        <label style={{ display: 'block', marginBottom: '6px', fontSize: '0.85rem', color: '#475569' }}>pcs / box</label>
                                        <input type="number" step="0.01" className="form-control" value={productFormData.pcs_per_box || ''} onChange={e => setProductFormData({ ...productFormData, pcs_per_box: e.target.value })} style={{ width: '100%', padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '4px' }} />
                                    </div>
                                    <div className="form-group" style={{ margin: 0 }}>
                                        <label style={{ display: 'block', marginBottom: '6px', fontSize: '0.85rem', color: '#475569' }}>box / pallet</label>
                                        <input type="number" step="0.01" className="form-control" value={productFormData.box_per_pallet || ''} onChange={e => setProductFormData({ ...productFormData, box_per_pallet: e.target.value })} style={{ width: '100%', padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '4px' }} />
                                    </div>
                                </div>
                            </div>

                        </div>
                    )}

                    {productTab === 'inventory' && (
                        <div>
                            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                                <thead>
                                    <tr style={{ borderBottom: '2px solid #e2e8f0', textAlign: 'left' }}>
                                        <th style={{ padding: '12px 8px', color: '#64748b', fontWeight: 600, fontSize: '0.85rem' }}>SKU</th>
                                        <th style={{ padding: '12px 8px', color: '#64748b', fontWeight: 600, fontSize: '0.85rem' }}>Description</th>
                                        <th style={{ padding: '12px 8px', color: '#64748b', fontWeight: 600, fontSize: '0.85rem' }}>Available</th>
                                        <th style={{ padding: '12px 8px', color: '#64748b', fontWeight: 600, fontSize: '0.85rem' }}>Holding</th>
                                        <th style={{ padding: '12px 8px', color: '#64748b', fontWeight: 600, fontSize: '0.85rem' }}>SO Qty</th>
                                        <th style={{ padding: '12px 8px', color: '#64748b', fontWeight: 600, fontSize: '0.85rem' }}>Total Qty</th>
                                        <th style={{ padding: '12px 8px', color: '#64748b', fontWeight: 600, fontSize: '0.85rem' }}>Cost</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {productInventory.filter(inv => Number(inv.backorder) !== 1).length === 0 ? (
                                        <tr><td colSpan="7" style={{ padding: '24px', textAlign: 'center', color: '#94a3b8' }}>No inventory mapping found.</td></tr>
                                    ) : (
                                        productInventory.filter(inv => Number(inv.backorder) !== 1).map((inv, idx) => (
                                            <tr key={inv.product_id || idx} style={{ borderBottom: '1px solid #f1f5f9' }}>
                                                <td style={{ padding: '12px 8px', fontSize: '0.9rem' }}><span className="sku-badge">{inv.sku}</span></td>
                                                <td style={{ padding: '12px 8px', fontSize: '0.9rem', color: '#334155', maxWidth: '280px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={inv.sales_description || ''}>{inv.sales_description || '-'}</td>
                                                <td style={{ padding: '12px 8px', fontSize: '0.9rem' }}>{Number(inv.available) < 0 ? 0 : inv.available}</td>
                                                <td style={{ padding: '12px 8px', fontSize: '0.9rem' }}>{inv.holding}</td>
                                                <td style={{ padding: '12px 8px', fontSize: '0.9rem' }}>{inv.so_qty}</td>
                                                <td style={{ padding: '12px 8px', fontSize: '0.9rem' }}>{inv.total_qty}</td>
                                                <td style={{ padding: '12px 8px', fontSize: '0.9rem' }}>${Number(inv.cost || 0).toFixed(2)}</td>
                                            </tr>
                                        ))
                                    )}
                                </tbody>
                            </table>
                        </div>
                    )}

                    {productTab === 'backorder' && (
                        <div>
                            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                                <thead>
                                    <tr style={{ borderBottom: '2px solid #e2e8f0', textAlign: 'left' }}>
                                        <th style={{ padding: '12px 8px', color: '#64748b', fontWeight: 600, fontSize: '0.85rem' }}>SKU</th>
                                        <th style={{ padding: '12px 8px', color: '#64748b', fontWeight: 600, fontSize: '0.85rem' }}>Total BO Qty</th>
                                        <th style={{ padding: '12px 8px', color: '#64748b', fontWeight: 600, fontSize: '0.85rem' }}>Cost</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {productInventory.filter(inv => Number(inv.backorder) === 1).length === 0 ? (
                                        <tr><td colSpan="3" style={{ padding: '24px', textAlign: 'center', color: '#94a3b8' }}>No backorders found.</td></tr>
                                    ) : (
                                        productInventory.filter(inv => Number(inv.backorder) === 1).map((inv, idx) => (
                                            <tr key={inv.product_id || idx} style={{ borderBottom: '1px solid #f1f5f9' }}>
                                                <td style={{ padding: '12px 8px', fontSize: '0.9rem' }}><span className="sku-badge">{inv.sku}</span></td>
                                                <td style={{ padding: '12px 8px', fontSize: '0.9rem' }}>{inv.backorder_amount || 0}</td>
                                                <td style={{ padding: '12px 8px', fontSize: '0.9rem' }}>${Number(inv.cost || 0).toFixed(2)}</td>
                                            </tr>
                                        ))
                                    )}
                                </tbody>
                            </table>
                        </div>
                    )}

                    {productTab === 'website' && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
                            <div style={{ background: '#f8fafc', padding: '20px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                                <h3 style={{ margin: '0 0 16px 0', fontSize: '1rem', color: '#0f172a' }}>ST Website Binding</h3>
                                <div className="form-group" style={{ margin: 0, position: 'relative' }}>
                                    <label style={{ display: 'block', marginBottom: '6px', fontSize: '0.85rem', color: '#475569' }}>ST Name</label>
                                    <input
                                        type="text"
                                        className="form-control"
                                        value={productFormData.st_name || ''}
                                        onChange={e => {
                                            setProductFormData({ ...productFormData, st_name: e.target.value, st_id: null });
                                            setShowStSuggestions(true);
                                        }}
                                        onFocus={() => setShowStSuggestions(true)}
                                        onBlur={() => setTimeout(() => setShowStSuggestions(false), 200)}
                                        style={{ width: '100%', padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '4px' }}
                                    />
                                    {showStSuggestions && stFeedPosts.length > 0 && (
                                        <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, background: 'white', border: '1px solid #cbd5e1', borderRadius: '4px', marginTop: '4px', zIndex: 10, maxHeight: '200px', overflowY: 'auto', boxShadow: '0 4px 6px -1px rgba(0,0,0,0.1)' }}>
                                            {stFeedPosts.filter(p => p.post_title.toLowerCase().includes((productFormData.st_name || '').toLowerCase())).map(p => (
                                                <div
                                                    key={p.post_id}
                                                    style={{ padding: '8px 12px', cursor: 'pointer', borderBottom: '1px solid #f1f5f9', fontSize: '0.9rem' }}
                                                    onMouseDown={() => {
                                                        setProductFormData({ ...productFormData, st_name: p.post_title, st_id: p.post_id });
                                                        setShowStSuggestions(false);
                                                    }}
                                                >
                                                    {p.post_title}
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>
                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '20px', marginTop: '16px' }}>
                                    <div className="form-group" style={{ margin: 0 }}>
                                        <label style={{ display: 'block', marginBottom: '6px', fontSize: '0.85rem', color: '#475569' }}>ST Finish</label>
                                        <input
                                            type="text"
                                            className="form-control"
                                            value={productFormData.st_finish || ''}
                                            onChange={e => setProductFormData({ ...productFormData, st_finish: e.target.value })}
                                            style={{ width: '100%', padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '4px' }}
                                        />
                                    </div>
                                    <div className="form-group" style={{ margin: 0 }}>
                                        <label style={{ display: 'block', marginBottom: '6px', fontSize: '0.85rem', color: '#475569' }}>ST Size</label>
                                        <input
                                            type="text"
                                            className="form-control"
                                            value={productFormData.st_size || ''}
                                            onChange={e => setProductFormData({ ...productFormData, st_size: e.target.value })}
                                            style={{ width: '100%', padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '4px' }}
                                        />
                                    </div>
                                </div>
                            </div>

                            <div style={{ background: '#f8fafc', padding: '20px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                                    <h3 style={{ margin: 0, fontSize: '1rem', color: '#0f172a' }}>CHT Website Binding(Shopify)</h3>
                                    {productFormData.cht_shopify_id && (
                                        <span style={{ fontSize: '0.75rem', color: '#10b981', background: '#ecfdf5', padding: '2px 8px', borderRadius: '4px', border: '1px solid #a7f3d0' }}>
                                            Bound ID: {productFormData.cht_shopify_id}
                                        </span>
                                    )}
                                </div>
                                <div className="form-group" style={{ margin: 0, position: 'relative' }}>
                                    <label style={{ display: 'block', marginBottom: '6px', fontSize: '0.85rem', color: '#475569' }}>CHT Name</label>
                                    <input
                                        type="text"
                                        className="form-control"
                                        placeholder="Search product - variant or SKU..."
                                        value={productFormData.cht_shopify_name || ''}
                                        onChange={e => {
                                            setProductFormData({
                                                ...productFormData,
                                                cht_shopify_name: e.target.value,
                                                cht_shopify_id: null,
                                                cht_shopify_inventory_item_id: null
                                            });
                                            setShowChtSuggestions(true);
                                        }}
                                        onFocus={() => setShowChtSuggestions(true)}
                                        onBlur={() => setTimeout(() => setShowChtSuggestions(false), 200)}
                                        style={{ width: '100%', padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '4px' }}
                                    />
                                    {showChtSuggestions && chtFeedItems.length > 0 && (
                                        <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, background: 'white', border: '1px solid #cbd5e1', borderRadius: '4px', marginTop: '4px', zIndex: 10, maxHeight: '200px', overflowY: 'auto', boxShadow: '0 4px 6px -1px rgba(0,0,0,0.1)' }}>
                                            {chtFeedItems.filter(p => {
                                                const term = (productFormData.cht_shopify_name || '').trim().toLowerCase();
                                                if (!term) return true;
                                                return (p.name || '').toLowerCase().includes(term) || (p.sku || '').toLowerCase().includes(term);
                                            }).map(p => (
                                                <div
                                                    key={p.id}
                                                    style={{ padding: '8px 12px', cursor: 'pointer', borderBottom: '1px solid #f1f5f9', fontSize: '0.9rem' }}
                                                    onMouseDown={() => {
                                                        setProductFormData(prev => ({
                                                            ...prev,
                                                            cht_shopify_name: p.name,
                                                            cht_shopify_id: p.id,
                                                            cht_shopify_inventory_item_id: p.inventory_item_id || null,
                                                            cht_regular_price: prev.cht_regular_price || p.price || ''
                                                        }));
                                                        setShowChtSuggestions(false);
                                                    }}
                                                >
                                                    <div style={{ fontWeight: 500 }}>{p.name}</div>
                                                    {p.sku && <div style={{ fontSize: '0.75rem', color: '#64748b' }}>SKU: {p.sku}</div>}
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>
                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '20px', marginTop: '16px' }}>
                                    <div className="form-group" style={{ margin: 0 }}>
                                        <label style={{ display: 'block', marginBottom: '6px', fontSize: '0.85rem', color: '#475569' }}>Regular Price</label>
                                        <input type="number" step="0.01" className="form-control" value={productFormData.cht_regular_price || ''} onChange={e => setProductFormData({ ...productFormData, cht_regular_price: e.target.value })} style={{ width: '100%', padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '4px' }} />
                                    </div>
                                    <div className="form-group" style={{ margin: 0 }}>
                                        <label style={{ display: 'block', marginBottom: '6px', fontSize: '0.85rem', color: '#475569' }}>Sales Price</label>
                                        <input type="number" step="0.01" className="form-control" value={productFormData.cht_sales_price || ''} onChange={e => setProductFormData({ ...productFormData, cht_sales_price: e.target.value })} style={{ width: '100%', padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '4px' }} />
                                    </div>
                                    <div className="form-group" style={{ margin: 0 }}>
                                        <label style={{ display: 'block', marginBottom: '6px', fontSize: '0.85rem', color: '#475569' }}>Suffix</label>
                                        <input type="text" className="form-control" placeholder="e.g. box, m2, pcs" value={productFormData.cht_suffix || ''} onChange={e => setProductFormData({ ...productFormData, cht_suffix: e.target.value })} style={{ width: '100%', padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '4px' }} />
                                    </div>
                                </div>
                            </div>

                            <div style={{ background: '#f8fafc', padding: '20px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                                    <h3 style={{ margin: 0, fontSize: '1rem', color: '#0f172a' }}>GTO Website Binding</h3>
                                    {productFormData.gto_id && (
                                        <span style={{ fontSize: '0.75rem', color: '#10b981', background: '#ecfdf5', padding: '2px 8px', borderRadius: '4px', border: '1px solid #a7f3d0' }}>
                                            Bound ID: {productFormData.gto_id}
                                        </span>
                                    )}
                                </div>
                                <div className="form-group" style={{ margin: 0, position: 'relative' }}>
                                    <label style={{ display: 'block', marginBottom: '6px', fontSize: '0.85rem', color: '#475569' }}>GTO Name</label>
                                    <input
                                        type="text"
                                        className="form-control"
                                        value={productFormData.gto_name || ''}
                                        onChange={e => {
                                            setProductFormData({ ...productFormData, gto_name: e.target.value, gto_id: null });
                                            setShowGtoSuggestions(true);
                                        }}
                                        onFocus={() => setShowGtoSuggestions(true)}
                                        onBlur={() => setTimeout(() => setShowGtoSuggestions(false), 200)}
                                        style={{ width: '100%', padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '4px' }}
                                    />
                                    {showGtoSuggestions && gtoFeedItems.length > 0 && (
                                        <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, background: 'white', border: '1px solid #cbd5e1', borderRadius: '4px', marginTop: '4px', zIndex: 10, maxHeight: '200px', overflowY: 'auto', boxShadow: '0 4px 6px -1px rgba(0,0,0,0.1)' }}>
                                            {gtoFeedItems.filter(p => (p.name || '').toLowerCase().includes((productFormData.gto_name || '').toLowerCase())).map(p => (
                                                <div
                                                    key={p.id}
                                                    style={{ padding: '8px 12px', cursor: 'pointer', borderBottom: '1px solid #f1f5f9', fontSize: '0.9rem' }}
                                                    onMouseDown={() => {
                                                        setProductFormData(prev => ({
                                                            ...prev,
                                                            gto_name: p.name,
                                                            gto_id: p.id ? String(p.id) : null,
                                                            gto_product_code: p.parsedCode || prev.gto_product_code || null
                                                        }));
                                                        setShowGtoSuggestions(false);
                                                    }}
                                                >
                                                    {p.name}
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>
                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '20px', marginTop: '16px' }}>
                                    <div className="form-group" style={{ margin: 0 }}>
                                        <label style={{ display: 'block', marginBottom: '6px', fontSize: '0.85rem', color: '#475569' }}>Regular Price</label>
                                        <input type="number" step="0.01" className="form-control" value={productFormData.gto_regular_price || ''} onChange={e => setProductFormData({ ...productFormData, gto_regular_price: e.target.value })} style={{ width: '100%', padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '4px' }} />
                                    </div>
                                    <div className="form-group" style={{ margin: 0 }}>
                                        <label style={{ display: 'block', marginBottom: '6px', fontSize: '0.85rem', color: '#475569' }}>Sales Price</label>
                                        <input type="number" step="0.01" className="form-control" value={productFormData.gto_sales_price || ''} onChange={e => setProductFormData({ ...productFormData, gto_sales_price: e.target.value })} style={{ width: '100%', padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '4px' }} />
                                    </div>
                                    <div className="form-group" style={{ margin: 0 }}>
                                        <label style={{ display: 'block', marginBottom: '6px', fontSize: '0.85rem', color: '#475569' }}>Suffix</label>
                                        <input type="text" className="form-control" placeholder="e.g. box, m2, pcs" value={productFormData.gto_suffix || ''} onChange={e => setProductFormData({ ...productFormData, gto_suffix: e.target.value })} style={{ width: '100%', padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '4px' }} />
                                    </div>
                                </div>
                            </div>
                        </div>
                    )}
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px', marginTop: '24px', paddingTop: '16px', borderTop: '1px solid #e2e8f0' }}>
                    <button className="btn-secondary" onClick={onClose} style={{ padding: '8px 16px', borderRadius: '6px' }}>Cancel</button>
                    <button className="btn-primary" onClick={handleSaveProduct} style={{ padding: '8px 16px', borderRadius: '6px' }}>Save</button>
                </div>
            </div>
        </div>
    );
}
