/**
 * Local persistence on IndexedDB.
 *
 * Why IndexedDB instead of localStorage:
 *   - results can be several MB (localStorage caps at ~5 MB, synchronous);
 *   - the "already seen" index grows with every search;
 *   - it is asynchronous, so it does not block the UI on mobile.
 *
 * Nothing here leaves the device. If IndexedDB is unavailable (some
 * private-browsing modes), the store falls back to memory and the UI
 * says that data will not be kept.
 */

const DB_NAME = 'djen-consultor';
const DB_VERSION = 1;
const STORES = {
    searches: { keyPath: 'id' },   // saved searches
    history: { keyPath: 'id' },    // last runs, with results, for offline reading
    seen: { keyPath: 'key' },      // communication ids already shown -> "new" badge
    settings: { keyPath: 'key' }
};
const HISTORY_LIMIT = 15;
const SEEN_LIMIT = 20000;

let dbPromise = null;
let memory = null;

function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
        if (!globalThis.indexedDB) return reject(new Error('IndexedDB indisponível'));
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
            const db = req.result;
            for (const [name, opts] of Object.entries(STORES)) {
                if (!db.objectStoreNames.contains(name)) {
                    const store = db.createObjectStore(name, opts);
                    if (name === 'history' || name === 'seen') store.createIndex('createdAt', 'createdAt');
                }
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
        req.onblocked = () => reject(new Error('IndexedDB bloqueado por outra aba'));
    }).catch((err) => {
        memory = Object.fromEntries(Object.keys(STORES).map((k) => [k, new Map()]));
        console.warn('[storage] usando memória:', err.message);
        return null;
    });
    return dbPromise;
}

function tx(db, store, mode, fn) {
    return new Promise((resolve, reject) => {
        const t = db.transaction(store, mode);
        const s = t.objectStore(store);
        let result;
        Promise.resolve(fn(s)).then((r) => { result = r; });
        t.oncomplete = () => resolve(result);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
    });
}

const req2promise = (req) => new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
});

export async function isPersistent() {
    return Boolean(await openDb());
}

export async function getAll(store) {
    const db = await openDb();
    if (!db) return [...memory[store].values()];
    return tx(db, store, 'readonly', (s) => req2promise(s.getAll()));
}

export async function get(store, key) {
    const db = await openDb();
    if (!db) return memory[store].get(key);
    return tx(db, store, 'readonly', (s) => req2promise(s.get(key)));
}

export async function put(store, value) {
    const db = await openDb();
    if (!db) { memory[store].set(value[STORES[store].keyPath], value); return; }
    return tx(db, store, 'readwrite', (s) => req2promise(s.put(value)));
}

export async function remove(store, key) {
    const db = await openDb();
    if (!db) { memory[store].delete(key); return; }
    return tx(db, store, 'readwrite', (s) => req2promise(s.delete(key)));
}

export async function clear(store) {
    const db = await openDb();
    if (!db) { memory[store].clear(); return; }
    return tx(db, store, 'readwrite', (s) => req2promise(s.clear()));
}

const newId = () => (globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`);

/* ---------------- Saved searches ---------------- */

export async function listSearches() {
    const all = await getAll('searches');
    return all.sort((a, b) => b.createdAt - a.createdAt);
}

export async function saveSearch(name, query) {
    const item = { id: newId(), name: String(name).slice(0, 120), query, createdAt: Date.now(), lastRunAt: null };
    await put('searches', item);
    return item;
}

export async function touchSearch(id) {
    const item = await get('searches', id);
    if (item) await put('searches', { ...item, lastRunAt: Date.now() });
}

/** One-time import of searches saved by the previous version (localStorage "savedSearches"). */
export async function migrateLegacy() {
    try {
        const raw = localStorage.getItem('savedSearches');
        if (!raw) return 0;
        const legacy = JSON.parse(raw);
        if (!Array.isArray(legacy)) return 0;
        for (const s of legacy) {
            if (s && typeof s.query === 'string') {
                await put('searches', {
                    id: newId(), name: String(s.name || 'Busca salva').slice(0, 120),
                    query: s.query, createdAt: Number(s.date) || Date.now(), lastRunAt: null
                });
            }
        }
        localStorage.removeItem('savedSearches');
        return legacy.length;
    } catch {
        return 0;
    }
}

/* ---------------- History ---------------- */

export async function addHistory(entry) {
    const item = { id: newId(), createdAt: Date.now(), ...entry };
    await put('history', item);
    const all = (await getAll('history')).sort((a, b) => b.createdAt - a.createdAt);
    for (const old of all.slice(HISTORY_LIMIT)) await remove('history', old.id);
    return item;
}

export async function listHistory() {
    return (await getAll('history')).sort((a, b) => b.createdAt - a.createdAt);
}

/* ---------------- Seen index ---------------- */

/**
 * Marks communications as seen and returns the keys that were new.
 * @param {string[]} keys
 */
export async function markSeen(keys) {
    const db = await openDb();
    const fresh = [];
    const now = Date.now();
    if (!db) {
        for (const k of keys) if (!memory.seen.has(k)) { fresh.push(k); memory.seen.set(k, { key: k, createdAt: now }); }
        return new Set(fresh);
    }
    await tx(db, 'seen', 'readwrite', async (s) => {
        for (const k of keys) {
            const existing = await req2promise(s.get(k));
            if (!existing) { fresh.push(k); s.put({ key: k, createdAt: now }); }
        }
    });
    pruneSeen().catch(() => {});
    return new Set(fresh);
}

async function pruneSeen() {
    const db = await openDb();
    if (!db) return;
    const total = await tx(db, 'seen', 'readonly', (s) => req2promise(s.count()));
    if (total <= SEEN_LIMIT) return;
    let toDelete = total - SEEN_LIMIT;
    await tx(db, 'seen', 'readwrite', (s) => new Promise((resolve) => {
        const cursorReq = s.index('createdAt').openCursor();
        cursorReq.onsuccess = () => {
            const cursor = cursorReq.result;
            if (!cursor || toDelete <= 0) return resolve();
            cursor.delete();
            toDelete -= 1;
            cursor.continue();
        };
    }));
}

/* ---------------- Settings ---------------- */

export async function getSetting(key, fallback = null) {
    const row = await get('settings', key);
    return row ? row.value : fallback;
}

export async function setSetting(key, value) {
    return put('settings', { key, value });
}

/** Removes everything this app stored on the device. */
export async function wipeAll() {
    for (const store of Object.keys(STORES)) await clear(store);
    try {
        for (const k of Object.keys(localStorage)) if (k.startsWith('djen.')) localStorage.removeItem(k);
    } catch { /* ignore */ }
}
