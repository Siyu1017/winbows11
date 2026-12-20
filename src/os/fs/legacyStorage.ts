import type { LegacyStorageRecord } from '../users/legacyProfileImport';

const DATABASE = 'WINBOWS_STORAGE';
const STORE = 'MAIN';
const TABLE_PREFIX = '$_FILETABLE_';
const CACHE_PREFIX = `${DATABASE}_${TABLE_PREFIX}`;
const ARCHIVE_PREFIX = '__WINBOWS_ARCHIVE_';
const CACHE_RECEIPT = '__WINBOWS_ARCHIVED_CACHE__';

type Row = { k: string; v: unknown };
type Cache = Record<string, string>;
type LegacyEntry = LegacyStorageRecord['entry'] & { type?: number; id?: string };
interface Snapshot {
    version: number;
    rows: Row[];
    cache: Cache;
}

function request<T>(req: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

function readCache(): Cache {
    const cache: Cache = {};
    for (const disk of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
        const key = `${CACHE_PREFIX}${disk}:`;
        const value = localStorage.getItem(key);
        if (value !== null) cache[key] = value;
    }
    return cache;
}

function invalidateCache(cache: Cache) {
    const removed: string[] = [];
    for (const [key, value] of Object.entries(cache)) {
        if (!key.startsWith(CACHE_PREFIX) || !/^[A-Z]:$/.test(key.slice(CACHE_PREFIX.length)) || typeof value !== 'string') continue;
        // A legacy writer may have reopened MAIN and updated its index already.
        if (localStorage.getItem(key) === value) {
            localStorage.removeItem(key);
            removed.push(key);
        }
    }
    if (removed.length) window.dispatchEvent(new CustomEvent('winbows-legacy-cache-retired', { detail: removed }));
}

async function openExisting(): Promise<IDBDatabase> {
    const open = indexedDB.open(DATABASE);
    open.onupgradeneeded = () => open.transaction!.abort(); // Do not recreate a missing source.
    const db = await request(open);
    db.onversionchange = () => db.close();
    return db;
}

export async function legacyDataToBytes(data: unknown): Promise<Uint8Array> {
    if (data instanceof Uint8Array) return data.slice();
    if (typeof data === 'string') return new TextEncoder().encode(data);
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
    if (typeof Blob !== 'undefined' && data instanceof Blob) return new Uint8Array(await data.arrayBuffer());
    throw new TypeError(`Unsupported legacy file data: ${Object.prototype.toString.call(data)}`);
}

async function readSnapshot(): Promise<Snapshot> {
    const db = await openExisting();
    try {
        if (!db.objectStoreNames.contains(STORE)) throw new Error('Legacy filesystem object store is missing.');
        const rows: Row[] = await request(db.transaction(STORE).objectStore(STORE).getAll());
        // Recover cache invalidation if a previous page closed just after archiving.
        if (!rows.length) {
            const archives = Array.from(db.objectStoreNames).filter(name => name.startsWith(ARCHIVE_PREFIX));
            const latest = archives.sort((a, b) => Number(b.slice(ARCHIVE_PREFIX.length)) - Number(a.slice(ARCHIVE_PREFIX.length)))[0];
            if (latest) {
                const receipt = await request(db.transaction(latest).objectStore(latest).get(CACHE_RECEIPT));
                if (receipt?.v) invalidateCache(receipt.v as Cache);
            }
        }
        return { version: db.version, rows, cache: readCache() };
    } finally {
        db.close();
    }
}

export async function hasPendingLegacyStorage(): Promise<boolean> {
    const databases = await indexedDB.databases();
    if (!databases.some(database => database.name === DATABASE)) return false;
    const snapshot = await readSnapshot();
    return snapshot.rows.length > 0 || Object.keys(snapshot.cache).length > 0;
}

/** Read the old index without opening IDBFS, which can rewrite a cached table. */
export async function snapshotLegacyStorage() {
    const snapshot = await readSnapshot();
    const rows = new Map(snapshot.rows.map(row => [row.k, row.v]));
    const records: LegacyStorageRecord[] = [];
    const files = new Map<string, unknown>();
    let hasIndex = false;
    function parseTable(table: unknown, disk: string): Record<string, LegacyEntry> {
        if (table === undefined) return {};
        if (!table || typeof table !== 'object' || Array.isArray(table) || !Object.hasOwn(table, '/')) {
            throw new Error(`Invalid legacy index for ${disk}:`);
        }
        hasIndex = true;
        return table as Record<string, LegacyEntry>;
    }
    for (const disk of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
        const key = `${TABLE_PREFIX}${disk}:`;
        const cached = snapshot.cache[`${DATABASE}_${key}`];
        const persisted = parseTable(rows.get(key), disk);
        const current = cached === undefined ? persisted : parseTable(JSON.parse(cached), disk);
        // The legacy cache is updated before its debounced persisted index.
        // Preserve additional still-backed records from the persisted index too,
        // including a different blob ID at the same path from another client.
        const additional = Object.entries(persisted).filter(([name, entry]) => {
            const active = Object.hasOwn(current, name) ? current[name] : undefined;
            if (entry?.type === 1 && !rows.has(entry.id!)) return false; // Outdated, deleted blob reference.
            return !active || active.type !== entry?.type || (entry?.type === 1 && active.id !== entry.id);
        });
        const indexed = [...Object.entries(current).map(([name, entry]) => ({ name, entry, persistedOnly: false })),
            ...additional.map(([name, entry]) => ({ name, entry, persistedOnly: true }))];
        for (const { name, entry, persistedOnly } of indexed) {
            if (name === '/') {
                if (entry?.type !== 0) throw new Error(`Invalid legacy root for ${disk}:`);
                continue;
            }
            const isDirectory = entry?.type === 0;
            const isFile = entry?.type === 1;
            if (!name.startsWith('/') || (!isDirectory && !isFile)) throw new Error(`Invalid legacy record: ${disk}:${name}`);
            const originalPath = `${disk}:${name}`;
            const source = originalPath;
            const lookupKey = persistedOnly ? `${originalPath}\0persisted-index` : originalPath;
            records.push({ source, lookupKey, path: isDirectory ? originalPath.replace(/\/$/, '') : originalPath, isDirectory, isFile, entry });
            if (isFile) {
                if (typeof entry.id !== 'string' || !rows.has(entry.id)) throw new Error(`Legacy file data is missing: ${source}`);
                files.set(lookupKey, rows.get(entry.id));
            }
        }
    }
    if (snapshot.rows.length && !hasIndex) throw new Error('Legacy storage has records but no readable filesystem index.');
    return {
        records,
        read: (source: string) => legacyDataToBytes(files.get(source)),
        archive: () => archiveSnapshot(snapshot)
    };
}

async function sameRows(before: Row[], after: Row[]) {
    if (before.length !== after.length) return false;
    for (const [index, row] of before.entries()) {
        const other = after[index];
        if (row.k !== other.k) return false;
        const a = row.v, b = other.v;
        if (a instanceof Blob || a instanceof ArrayBuffer || ArrayBuffer.isView(a)) {
            if (a instanceof Blob && (!(b instanceof Blob) || a.type !== b.type)) return false;
            const left = await legacyDataToBytes(a);
            const right = await legacyDataToBytes(b);
            if (left.length !== right.length || !left.every((byte, offset) => byte === right[offset])) return false;
        } else if (JSON.stringify(a) !== JSON.stringify(b)) return false;
    }
    return true;
}

/**
 * A version-change transaction is exclusive across all connections. Archive the
 * verified store atomically and leave an empty MAIN for old clients. This keeps
 * the original bytes recoverable and avoids the uncancellable deleteDatabase
 * request (which could destroy writes made after an onblocked notification).
 */
function archiveSnapshot(snapshot: Snapshot): Promise<void> {
    return new Promise((resolve, reject) => {
        const open = indexedDB.open(DATABASE, snapshot.version + 1);
        let blocked = false;
        let archived = false;
        let failure: unknown;
        open.onblocked = () => {
            blocked = true;
            reject(new Error('Close other Winbows tabs before migration can finish.'));
        };
        open.onupgradeneeded = event => {
            const tx = open.transaction!;
            if (blocked || event.oldVersion !== snapshot.version) {
                tx.abort(); // A formerly blocked request must never retire the source later.
                return;
            }
            const db = open.result;
            const source = tx.objectStore(STORE);
            const all = source.getAll();
            all.onsuccess = () => {
                let comparison: boolean | undefined;
                void sameRows(snapshot.rows, all.result).then(equal => { comparison = equal; }, error => {
                    failure = error;
                    comparison = false;
                });
                // Blob comparison can yield outside an IDB event. Keep this
                // exclusive transaction alive and perform schema changes from
                // an active request callback only after comparison finishes.
                const check = () => {
                    const pending = source.get(CACHE_RECEIPT);
                    pending.onsuccess = () => {
                        if (comparison === undefined) { check(); return; }
                        if (!comparison || JSON.stringify(readCache()) !== JSON.stringify(snapshot.cache) || pending.result !== undefined) {
                            failure ??= new Error('Legacy filesystem changed during migration. Retry to import the latest source.');
                            tx.abort();
                            return;
                        }
                        try {
                            source.name = `${ARCHIVE_PREFIX}${db.version}`;
                            source.add({ k: CACHE_RECEIPT, v: snapshot.cache });
                            db.createObjectStore(STORE, { keyPath: 'k' }).createIndex('k', 'k', { unique: true });
                            archived = true;
                        } catch (error) {
                            failure = error;
                            tx.abort();
                        }
                    };
                };
                check();
            };
        };
        open.onerror = () => reject(failure ?? open.error);
        open.onsuccess = () => {
            open.result.close();
            if (!archived || blocked) {
                reject(new Error('Legacy filesystem changed during migration. Retry to import the latest source.'));
                return;
            }
            try {
                invalidateCache(snapshot.cache);
                resolve();
            } catch (error) {
                // The durable archive receipt allows the next boot to retry cache cleanup.
                reject(error);
            }
        };
    });
}
