import { Driver, RawData, DriverOptions, DriverState, StorageTransactionMode, StorageTransaction, type TransactionTimings } from "./driver";
import { WinbowsDebugLog } from "../../runtime/debugLog.js";

const dbName = "winbows_fs";
function reportBlocked(phase: string, event: IDBVersionChangeEvent) {
    WinbowsDebugLog.append({ module: 'IndexedDB', level: 'warn', args: [
        { event: 'database-open-blocked', phase, oldVersion: event.oldVersion, newVersion: event.newVersion }
    ] });
}

function openDB(dbName: string, version?: number): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(dbName, version);
        request.onblocked = event => reportBlocked('open', event);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => resolve(request.result);
        request.onupgradeneeded = event => {
            console.info(`Upgrading DB ${dbName}: ${event.oldVersion} to ${event.newVersion}`);
        };
    });
}

async function ensureStore(dbName: string, db: IDBDatabase, storeName: string): Promise<IDBDatabase> {
    if (db.objectStoreNames.contains(storeName)) return db;

    const newVersion = db.version + 1;
    db.close();

    return new Promise((resolve, reject) => {
        const request = indexedDB.open(dbName, newVersion);
        request.onblocked = event => reportBlocked('ensure-store', event);
        request.onupgradeneeded = () => {
            const db2 = request.result;
            if (!db2.objectStoreNames.contains(storeName)) {
                console.info(`Creating store: ${storeName}`);
                const store = db2.createObjectStore(storeName, { keyPath: "k" });
                store.createIndex("k", "k", { unique: true });
            }
        };
        request.onerror = () => reject(request.error);
        request.onsuccess = () => resolve(request.result);
    });
}

function request<T>(operation: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        operation.onsuccess = () => resolve(operation.result);
        operation.onerror = () => reject(operation.error ?? new Error("IndexedDB request failed"));
    });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
    return new Promise((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB transaction aborted"));
    });
}

const _label = Symbol("IDBDriver.label");
const _state = Symbol("IDBDriver.state");
const _db = Symbol("IDBDriver.db");
const _storeName = Symbol("IDBDriver.storeName");
const _capacity = Symbol("IDBDriver.capacity");
const _opening = Symbol("IDBDriver.opening");

export class IndexedDBDriver extends Driver {
    private [_label]: string = "IndexedDB Driver";
    private [_state]: DriverState = DriverState.Uninitialized;
    private [_db]: IDBDatabase | null = null;
    private [_storeName]: string = "files";
    private [_opening]: Promise<IDBDatabase> | null = null;
    private initialization: Promise<void> | null = null;
    private [_capacity]: { used: number; total?: number } = { used: 0, total: undefined };

    readonly capabilities = {
        writable: true,
        deletable: true,
        persistent: true
    };

    get volume() {
        return {
            label: this[_label],
            capacity: this[_capacity]
        };
    }

    get state(): DriverState {
        return this[_state];
    }

    get storeName(): string {
        return this[_storeName];
    }

    constructor(opts: DriverOptions) {
        super(opts);
        this[_storeName] = opts.storeName ?? "files";
        this[_label] = `IndexedDB (${this[_storeName]})`;
    }

    private bindDB(db: IDBDatabase) {
        db.onversionchange = () => {
            if (this[_db] === db) this[_db] = null;
            db.close();
        };

        db.onclose = () => {
            if (this[_db] === db) this[_db] = null;
        };
    }

    private async open(): Promise<IDBDatabase> {
        let db = await openDB(dbName);
        // Another connection may upgrade to the same version for a different store.
        while (!db.objectStoreNames.contains(this[_storeName])) {
            try {
                db = await ensureStore(dbName, db, this[_storeName]);
            } catch (error) {
                if (!(error instanceof DOMException) || error.name !== 'VersionError') throw error;
                db = await openDB(dbName);
            }
        }
        this.bindDB(db);
        return db;
    }

    private async getDB(): Promise<IDBDatabase> {
        if (this[_db]) return this[_db];
        if (this[_opening]) return this[_opening];

        this[_opening] = this.open();

        try {
            const db = await this[_opening];
            this[_db] = db;
            return db;
        } finally {
            this[_opening] = null;
        }
    }

    private async transaction(mode: IDBTransactionMode): Promise<IDBTransaction> {
        if (this[_state] !== DriverState.Operational) throw new Error("The driver is not available");

        let db = await this.getDB();

        try {
            return db.transaction(this[_storeName], mode);
        } catch (err) {
            if (!(err instanceof DOMException) || err.name !== "InvalidStateError") throw err;
            if (this[_db] === db) this[_db] = null;
            db = await this.getDB();
            return db.transaction(this[_storeName], mode);
        }
    }

    async init() {
        if (this[_state] === DriverState.Operational) return;
        if (this.initialization) return this.initialization;

        this[_state] = DriverState.Initializing;
        this.initialization = (async () => {
            try {
                this[_db] = await this.getDB();
                this[_state] = DriverState.Operational;
            } catch (err) {
                this[_state] = DriverState.Error;
                console.error("Failed to initialize IndexedDBDriver: ", err);
                throw err;
            }
        })();
        try { await this.initialization; } finally { this.initialization = null; }
    }

    async dispose() {
        const db = this[_db];
        this[_db] = null;
        db?.close();
        this[_state] = DriverState.Closed;
    }

    async transact<T>(mode: StorageTransactionMode, operation: (storage: StorageTransaction) => Promise<T>,
        timings?: TransactionTimings): Promise<T> {
        const transaction = await this.transaction(mode);
        const started = timings ? performance.now() : 0;
        const done = transactionDone(transaction);
        // Observe aborts even while the callback is awaiting an individual request.
        void done.catch(() => {});
        const store = transaction.objectStore(this[_storeName]);
        function track<T>(kind: keyof TransactionTimings['requests'], operation: IDBRequest<T>): Promise<T> {
            if (!timings) return request(operation);
            const start = performance.now();
            const stats = timings.requests[kind];
            stats.count++;
            return request(operation).then(result => {
                const end = performance.now();
                timings.firstResponseMs ??= end - started;
                stats.waitMs += end - start;
                return result;
            });
        }
        const storage: StorageTransaction = {
            async read(key) {
                const entry = await track('read', store.get(key));
                return entry?.v ? new Uint8Array(entry.v) : null;
            },
            async write(key, data) { await track('write', store.put({ k: key, v: data.slice() })); },
            async delete(key) { await track('delete', store.delete(key)); },
            async exists(key) { return await track('exists', store.getKey(key)) !== undefined; },
            async isEmpty() { return await request(store.count()) === 0; },
            async clear() { await request(store.clear()); }
        };
        try {
            const result = await operation(storage);
            const commitStart = timings ? performance.now() : 0;
            await done;
            if (timings) timings.commitWaitMs = performance.now() - commitStart;
            return result;
        } catch (error) {
            // Aborting rolls back all successful requests in this operation.
            try { transaction.abort(); } catch { /* Already aborted or completed. */ }
            await done.catch(() => {});
            throw error;
        }
    }

    async read(key: string) {
        return this.transact('readonly', storage => storage.read(key));
    }

    async write(key: string, data: RawData) {
        return this.transact('readwrite', storage => storage.write(key, data));
    }

    async delete(key: string) {
        return this.transact('readwrite', storage => storage.delete(key));
    }

    async exists(key: string) {
        return this.transact('readonly', storage => storage.exists(key));
    }

    async clear() {
        return this.transact('readwrite', storage => storage.clear());
    }

    async getCapacity() {
        const transaction = await this.transaction("readonly");
        const done = transactionDone(transaction);
        void done.catch(() => {});
        const entries = await request(transaction.objectStore(this[_storeName]).getAll()) as Array<{ v?: ArrayBuffer | Uint8Array }>;
        await done;

        this[_capacity].used = entries.reduce((total, entry) => total + (entry.v?.byteLength ?? 0), 0);
        let estimate;
        try {
            estimate = await globalThis.navigator?.storage?.estimate?.();
        } catch (error) {
            console.warn('Storage estimate failed:', error);
        }
        this[_capacity].total = estimate?.quota;
        return { ...this[_capacity] };
    }
}
