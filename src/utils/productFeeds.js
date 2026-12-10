import { load } from '@tauri-apps/plugin-store';
import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { getSetting, setSetting } from '../db/Database';

export const SHOPIFY_API_VERSION = '2026-10';
const SHOPIFY_TOKEN_REFRESH_BUFFER_MS = 30 * 60 * 1000; // Refresh 30 min before 24h expiry

const normalizeShopifyDomain = (domain) =>
    (domain || '').replace(/^https?:\/\//i, '').replace(/\/+$/, '').trim();

const extractLegacyId = (val) => {
    if (val === null || val === undefined) return '';
    const str = String(val).trim();
    if (!str) return '';
    if (/^\d+$/.test(str)) return str;
    const match = str.match(/(\d+)$/);
    return match ? match[1] : str;
};

/**
 * Retrieve cached 24-hour Shopify Admin API token (shpat_...) from DB `settings` table,
 * or exchange Client ID + Client Secret (shpss_...) via Client Credentials Grant if expired/missing.
 */
export const getShopifyAccessToken = async (domain, clientId, clientSecret, { forceRefresh = false } = {}) => {
    const cleanDomain = normalizeShopifyDomain(domain);
    const cleanClientId = (clientId || '').trim();
    const cleanClientSecret = (clientSecret || '').trim();

    if (!cleanDomain || !cleanClientId || !cleanClientSecret) {
        throw new Error("Shopify Store Domain, Client ID, and Client Secret are required.");
    }

    if (!forceRefresh) {
        try {
            const [cachedToken, cachedExpiresAt, cachedDomain, cachedClientId] = await Promise.all([
                getSetting('cht_shopify_cached_token', ''),
                getSetting('cht_shopify_cached_token_expires_at', ''),
                getSetting('cht_shopify_cached_token_domain', ''),
                getSetting('cht_shopify_cached_token_client_id', '')
            ]);

            const expiresAtMs = Number(cachedExpiresAt || 0);
            if (
                cachedToken &&
                cachedDomain === cleanDomain &&
                cachedClientId === cleanClientId &&
                expiresAtMs > Date.now() + SHOPIFY_TOKEN_REFRESH_BUFFER_MS
            ) {
                return cachedToken;
            }
        } catch (cacheErr) {
            console.warn("Could not read cached Shopify token from DB:", cacheErr);
        }
    }

    const tokenUrl = `https://${cleanDomain}/admin/oauth/access_token`;
    const formBody = new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: cleanClientId,
        client_secret: cleanClientSecret
    }).toString();

    const res = await tauriFetch(tokenUrl, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'Accept': 'application/json'
        },
        body: formBody
    });

    if (!res.ok) {
        let errDetail = '';
        try {
            errDetail = await res.text();
        } catch (_) { }
        throw new Error(`Failed to obtain Shopify access token (HTTP ${res.status})${errDetail ? ': ' + errDetail.slice(0, 200) : ''}`);
    }

    const data = await res.json();
    const accessToken = (data?.access_token || '').trim();
    if (!accessToken) {
        throw new Error("Shopify token endpoint did not return an access_token.");
    }

    const expiresInSec = Number(data?.expires_in) || 86400;
    const expiresAtMs = Date.now() + expiresInSec * 1000;

    try {
        await Promise.all([
            setSetting('cht_shopify_cached_token', accessToken),
            setSetting('cht_shopify_cached_token_expires_at', String(expiresAtMs)),
            setSetting('cht_shopify_cached_token_domain', cleanDomain),
            setSetting('cht_shopify_cached_token_client_id', cleanClientId)
        ]);
    } catch (saveErr) {
        console.warn("Could not cache Shopify token in DB settings table:", saveErr);
    }

    return accessToken;
};

export const testShopifyConnection = async (domain, clientId, clientSecret) => {
    const cleanDomain = normalizeShopifyDomain(domain);
    const accessToken = await getShopifyAccessToken(cleanDomain, clientId, clientSecret, { forceRefresh: true });

    const graphqlUrl = `https://${cleanDomain}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`;
    const res = await tauriFetch(graphqlUrl, {
        method: 'POST',
        headers: {
            'X-Shopify-Access-Token': accessToken,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            query: `query { shop { name myshopifyDomain } }`
        })
    });

    if (!res.ok) {
        let errDetail = '';
        try { errDetail = await res.text(); } catch (_) { }
        throw new Error(`Shopify GraphQL API error (HTTP ${res.status})${errDetail ? ': ' + errDetail.slice(0, 200) : ''}`);
    }

    const json = await res.json();
    if (Array.isArray(json?.errors) && json.errors.length > 0) {
        throw new Error(json.errors.map(e => e.message).join('; '));
    }

    const expiresAtStr = await getSetting('cht_shopify_cached_token_expires_at', '');
    return {
        shopName: json?.data?.shop?.name || cleanDomain,
        myshopifyDomain: json?.data?.shop?.myshopifyDomain || cleanDomain,
        expiresAt: Number(expiresAtStr || 0)
    };
};

export const fetchShopifyVariants = async (domain, clientId, clientSecret) => {
    const cleanDomain = normalizeShopifyDomain(domain);
    if (!cleanDomain || !clientId || !clientSecret) return [];

    let accessToken;
    try {
        accessToken = await getShopifyAccessToken(cleanDomain, clientId, clientSecret);
    } catch (tokenErr) {
        console.error("Failed to acquire Shopify access token:", tokenErr);
        return [];
    }

    const graphqlUrl = `https://${cleanDomain}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`;
    const query = `
        query FetchProductVariants($cursor: String) {
            productVariants(first: 250, after: $cursor) {
                pageInfo {
                    hasNextPage
                    endCursor
                }
                nodes {
                    id
                    legacyResourceId
                    title
                    sku
                    price
                    product {
                        id
                        legacyResourceId
                        title
                    }
                    inventoryItem {
                        id
                        legacyResourceId
                    }
                }
            }
        }
    `;

    const allVariants = [];
    let cursor = null;
    let hasNextPage = true;
    let pageCount = 0;
    const maxPages = 40; // safety ceiling: up to 10,000 variants
    let refreshedOn401 = false;

    while (hasNextPage && pageCount < maxPages) {
        pageCount++;
        try {
            let res = null;
            let json = null;

            for (let attempt = 0; attempt < 3; attempt++) {
                res = await tauriFetch(graphqlUrl, {
                    method: 'POST',
                    headers: {
                        'X-Shopify-Access-Token': accessToken,
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({
                        query,
                        variables: { cursor }
                    })
                });

                if (res.status === 401 && !refreshedOn401) {
                    refreshedOn401 = true;
                    accessToken = await getShopifyAccessToken(cleanDomain, clientId, clientSecret, { forceRefresh: true });
                    continue;
                }

                if (res.status === 429) {
                    const retryAfter = parseFloat(res.headers?.get?.('retry-after') || '1');
                    await new Promise(r => setTimeout(r, Math.max(500, (isNaN(retryAfter) ? 1 : retryAfter) * 1000)));
                    continue;
                }

                if (!res.ok) break;

                json = await res.json();
                const isThrottled = Array.isArray(json?.errors) && json.errors.some(e => e?.extensions?.code === 'THROTTLED');
                if (isThrottled && attempt < 2) {
                    await new Promise(r => setTimeout(r, 1000));
                    continue;
                }
                break;
            }

            if (!res || !res.ok || !json) {
                console.error("HTTP error fetching Shopify variants:", res?.status, graphqlUrl);
                break;
            }

            if (Array.isArray(json.errors) && json.errors.length > 0) {
                console.error("Shopify GraphQL errors:", json.errors);
                break;
            }

            const conn = json?.data?.productVariants;
            const nodes = conn?.nodes || [];
            for (const v of nodes) {
                const prodTitle = (v.product?.title || '').trim();
                const vTitle = (v.title || '').trim();
                const fullName = vTitle && vTitle !== 'Default Title'
                    ? (prodTitle ? `${prodTitle} - ${vTitle}` : vTitle)
                    : prodTitle;

                allVariants.push({
                    id: extractLegacyId(v.legacyResourceId || v.id),
                    product_id: extractLegacyId(v.product?.legacyResourceId || v.product?.id),
                    inventory_item_id: extractLegacyId(v.inventoryItem?.legacyResourceId || v.inventoryItem?.id),
                    name: fullName,
                    sku: v.sku || '',
                    price: v.price || '',
                    source: 'shopify'
                });
            }

            hasNextPage = Boolean(conn?.pageInfo?.hasNextPage);
            cursor = conn?.pageInfo?.endCursor || null;
            if (!cursor) hasNextPage = false;
        } catch (err) {
            console.error("Failed to fetch Shopify variants page:", err);
            break;
        }
    }

    return allVariants;
};

export const fetchProductFeeds = async () => {
    try {
        const store = await load('settings.json', { autoSave: false });
        const chtShopifyDomain = (await store.get('cht_shopify_domain') || '').trim();
        const chtShopifyClientId = (await store.get('cht_shopify_client_id') || '').trim();
        const chtShopifyClientSecret = (await store.get('cht_shopify_client_secret') || '').trim();
        const gtoUrl = await store.get('gto_feed');
        const stUrl = await store.get('st_feed');

        if (!window.productFeeds) {
            window.productFeeds = { cht: [], gto: [], st: [] };
        }

        const fetchFeed = async (url) => {
            if (!url) return [];
            try {
                const res = await tauriFetch(url);
                if (!res.ok) {
                    console.error("HTTP error when fetching feed:", res.status, url);
                    return [];
                }
                const data = await res.json();
                return data.map(item => {
                    const match = item.name?.match(/(.+)\s*\(Code:(.+)\)/i);
                    let parsedName = item.name || '';
                    let parsedCode = '';
                    if (match) {
                        parsedName = match[1].trim();
                        parsedCode = match[2].trim();
                    }
                    return { ...item, parsedName, parsedCode };
                });
            } catch (e) {
                console.error("Failed to fetch feed", url, e);
                return [];
            }
        };

        const fetchStFeed = async (url) => {
            if (!url) return [];
            try {
                const res = await tauriFetch(url);
                if (!res.ok) {
                    console.error("HTTP error when fetching ST feed:", res.status, url);
                    return [];
                }
                const data = await res.json();
                if (data && data.posts) {
                    return data.posts;
                }
                return [];
            } catch (e) {
                console.error("Failed to fetch ST feed", url, e);
                return [];
            }
        };

        const fetchCht = async () => {
            if (chtShopifyDomain && chtShopifyClientId && chtShopifyClientSecret) {
                return await fetchShopifyVariants(chtShopifyDomain, chtShopifyClientId, chtShopifyClientSecret);
            }
            return [];
        };

        const [cht, gto, st] = await Promise.all([
            fetchCht(),
            fetchFeed(gtoUrl),
            fetchStFeed(stUrl)
        ]);

        window.productFeeds = { cht, gto, st };
        return window.productFeeds;
    } catch (e) {
        console.error("Error loading product feeds:", e);
        return window.productFeeds || { cht: [], gto: [], st: [] };
    }
};

if (typeof window !== 'undefined') {
    window.fetchProductFeeds = fetchProductFeeds;
}

export const buildStPriceUpdateItem = (product) => ({
    product_id: String(product.st_id),
    product_code: (product.showtile_product_code || '').toString().trim(),
    finish: (product.finish || '').toString(),
    size: (product.size || '').toString(),
    price: product.showtile_price !== null && product.showtile_price !== undefined && product.showtile_price !== ''
        ? product.showtile_price.toString()
        : '',
    suffix: (product.suffix || '').toString()
});

export const updateStPricesOnline = async (updates, { batchSize = 50 } = {}) => {
    if (!Array.isArray(updates) || updates.length === 0) {
        return { total: 0, successCount: 0, failCount: 0, results: [], errors: [] };
    }

    const store = await load('settings.json', { autoSave: false });
    const stEndpoint = await store.get('st_endpoint');
    const stKey = await store.get('st_key');

    if (!stEndpoint || !stKey) {
        throw new Error("Please configure ST Endpoint and Key in Settings first.");
    }

    let successCount = 0;
    let failCount = 0;
    const allResults = [];
    const errors = [];

    for (let i = 0; i < updates.length; i += batchSize) {
        const chunk = updates.slice(i, i + batchSize);
        try {
            const res = await tauriFetch(stEndpoint, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-api-key': stKey
                },
                body: JSON.stringify({ updates: chunk })
            });

            if (res.ok) {
                const data = await res.json();
                const chunkResults = Array.isArray(data?.results) ? data.results : [];
                allResults.push(...chunkResults);

                if (chunkResults.length > 0) {
                    for (const r of chunkResults) {
                        if (r && r.status === 'success') {
                            successCount++;
                        } else {
                            failCount++;
                            if (r?.message) errors.push(r.message);
                        }
                    }
                    if (chunkResults.length < chunk.length) {
                        failCount += chunk.length - chunkResults.length;
                    }
                } else {
                    failCount += chunk.length;
                    errors.push(data?.message || 'Empty response results from server.');
                }
            } else {
                failCount += chunk.length;
                errors.push(`HTTP status: ${res.status}`);
            }
        } catch (err) {
            failCount += chunk.length;
            errors.push(err?.message || 'Error connecting to online API.');
        }
    }

    return {
        total: updates.length,
        successCount,
        failCount,
        results: allResults,
        errors
    };
};

