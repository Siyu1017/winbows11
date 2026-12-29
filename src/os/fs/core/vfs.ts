import { Driver, DriverState, StorageTransaction, StorageTransactionMode, type TransactionTimings } from "../drivers/driver";
import { DirTable, GenericInode, IError, InodeType, type InodeTimestamps, type FileVersionGuard, type MigrationCreation } from "./types";
import { formatVolumePath, resolveVolumePath } from "../volume";

const INVALID_PATH_SEGMENT_CHARACTERS = /[<>:"|?*\u0000-\u001F]/;

function validatePathSegment(segment: string, path: string, operation: string) {
    if (typeof segment !== 'string' || INVALID_PATH_SEGMENT_CHARACTERS.test(segment)) {
        throwVFSError(ErrorCodes.INVALID_ARGUMENT, operation, path, `Invalid filename character in '${segment}'`);
    }
}

function normalizePath(path: string): string[] {
    if (typeof path !== 'string' || !path.startsWith("/")) {
        throw new Error("Only absolute paths supported");
    }
    const normalized: string[] = [];
    for (const part of path.replaceAll('\\', '/').split('/')) {
        if (!part || part === '.') continue;
        if (part === '..') {
            normalized.pop();
            continue;
        }
        validatePathSegment(part, path, 'path');
        normalized.push(part);
    }
    return normalized;
}

function isValidInodeId(id: unknown): id is number {
    return typeof id === 'number' && Number.isSafeInteger(id) && id > 0;
}

function createDirTable(): DirTable {
    return Object.create(null);
}

function getDirEntry(table: DirTable, name: string): number | undefined {
    return Object.hasOwn(table, name) ? table[name] : undefined;
}

function encodeJSON(obj: any): Uint8Array {
    return new TextEncoder().encode(JSON.stringify(obj));
}

function decodeJSON(data: Uint8Array): any {
    return JSON.parse(new TextDecoder().decode(data));
}

function encodeUint64(n: number): Uint8Array {
    const buf = new ArrayBuffer(8);
    const view = new DataView(buf);
    view.setBigUint64(0, BigInt(n), true);
    return new Uint8Array(buf);
}

function decodeUint64(arr: Uint8Array): number {
    return Number(new DataView(arr.buffer).getBigUint64(0, true));
}

function createInode(
    id: number,
    type: InodeType,
    now: number = Date.now()
): GenericInode {
    const inode: any = {
        id,
        type,
        atime: now,
        mtime: now,
        ctime: now,
        btime: now,
        links: 1
    }

    if (type === 'dir') {
        inode.entries = new Map();
    } else if (type === 'file') {
        inode.size = 0;
        inode.blocks = [];
    } else {
        throw new Error(`Invalid inode type: ${type}`);
    }

    return inode;
}

function applyTimestamps(inode: GenericInode, timestamps: InodeTimestamps) {
    for (const key of ['atime', 'mtime', 'ctime', 'btime'] as const) {
        if (!Number.isFinite(timestamps[key]) || timestamps[key] < 0) throw new TypeError('Invalid inode timestamp');
        inode[key] = timestamps[key];
    }
}

const ErrorCodes = {
    PATH_NOT_FOUND: "ENOENT",
    ALREADY_EXISTS: "EEXIST",
    NOT_A_DIRECTORY: "ENOTDIR",
    IS_A_DIRECTORY: "EISDIR",
    DIRECTORY_NOT_EMPTY: "ENOTEMPTY",
    INVALID_ARGUMENT: "EINVAL",
    PERMISSION_DENIED: "EPERM",
    ACCESS_DENIED: "EACCES",
    NAME_TOO_LONG: "ENAMETOOLONG",
    SYMLINK_LOOP: "ELOOP",
    FILE_TABLE_FULL: "ENFILE",
    TOO_MANY_OPEN_FILES: "EMFILE",
    IO_ERROR: "EIO",
    NO_SPACE_LEFT: "ENOSPC",
    READ_ONLY_FS: "EROFS",
    RESOURCE_BUSY: "EBUSY",
    TEXT_FILE_BUSY: "ETXTBSY",
    UNLINK_DIR: "EISDIR",
    RMDIR_NONEMPTY: "ENOTEMPTY",
    RMDIR_NOTDIR: "ENOTDIR"
};

const VFS_ERROR_MESSAGES: Record<string, string> = {
    ENOENT: "no such file or directory",
    EEXIST: "file already exists",
    ENOTDIR: "not a directory",
    EISDIR: "illegal operation on a directory",
    ENOTEMPTY: "directory not empty",
    EINVAL: "invalid argument",
    EPERM: "operation not permitted",
    EACCES: "permission denied",
    ENAMETOOLONG: "name too long",
    ELOOP: "too many symbolic links encountered",
    ENFILE: "file table overflow",
    EMFILE: "too many open files",
    EIO: "i/o error",
    ENOSPC: "no space left on device",
    EROFS: "read-only file system",
    EBUSY: "resource busy or locked",
    ETXTBSY: "text file busy"
}

const ROOT_INODE_ID = 2;
const IDENTIFIER: {
    signature: string;
    version: number;
    rootInodeId: number;
} = {
    signature: "__WINBOWS_FS__",
    version: 1,
    rootInodeId: ROOT_INODE_ID
};

export class VFSError extends Error {
    code: string;
    syscall: string;
    path?: string;

    constructor(code: string, syscall: string, path?: string, message = VFS_ERROR_MESSAGES[code]) {
        super(`${code}${message ? `: ${message},` : ":"} ${syscall}${path ? ` '${path}'` : ""}`);
        this.name = "VFSError";
        this.code = code;
        this.syscall = syscall;
        this.path = path;
    }
}
export class VFSCorruptionError extends Error {
    readonly code = 'EVFSCORRUPT';
    constructor(message: string, readonly cause?: unknown) {
        super(message);
        this.name = 'VFSCorruptionError';
        this.message = message;
    }
}

function throwVFSError(code: string, syscall: string, path?: string, message?: string): never {
    const err = new VFSError(code, syscall, path, message);
    // logger.error(err);
    throw err;
}

const MOUNT_INODE_BATCH_SIZE = 32;

type WriteOptions = {
    append?: boolean;
    exclusive?: boolean;
    timestamps?: InodeTimestamps;
    migration?: MigrationCreation;
};

function createMountProfile() {
    return {
        identifierMs: 0, repairMs: 0, metadataMs: 0,
        directories: 0, entries: 0, inodeReads: 0,
        transaction: {
            firstResponseMs: null, commitWaitMs: null,
            requests: {
                read: { count: 0, waitMs: 0 },
                exists: { count: 0, waitMs: 0 },
                write: { count: 0, waitMs: 0 },
                delete: { count: 0, waitMs: 0 }
            }
        } as TransactionTimings
    };
}

export class VFS {
    private mountProfile?: ReturnType<typeof createMountProfile>;
    private driver: Driver;
    private rootInodeId: number = ROOT_INODE_ID;
    initialized: boolean = false;
    options: {
        noatime?: boolean;
        readonly?: boolean;
    } = {
            noatime: false,
            readonly: false
        }
    private listeners = new Map<string, Set<(event: any) => void>>();
    private storage!: StorageTransaction;
    private pendingEvents: Array<{ type: string; path: any }> = [];

    constructor(driver: Driver) {
        if (driver.state !== DriverState.Operational) throw new Error("Driver is not operational");
        this.driver = driver;
    }

    private raiseCorruption(message: string, cause?: unknown): never {
        const error = new VFSCorruptionError(message, cause);
        throw error;
    }

    private decodeInode(id: number, raw: Uint8Array): GenericInode | null {
        try {
            const inode = decodeJSON(raw) as GenericInode;
            if (!inode || inode.id !== id || (inode.type !== 'file' && inode.type !== 'dir')) return null;
            if (inode.revision !== undefined && (!Number.isSafeInteger(inode.revision) || inode.revision < 0)) return null;
            if (inode.migration !== undefined && (!inode.migration || typeof inode.migration.owner !== 'string' ||
                !inode.migration.owner || typeof inode.migration.pristine !== 'boolean')) return null;
            return inode;
        } catch {
            return null;
        }
    }

    private readInodeBytes(id: number) {
        if (!isValidInodeId(id)) {
            throwVFSError(ErrorCodes.IO_ERROR, 'loadInode', undefined, `Invalid inode id of type ${typeof id}`);
        }
        if (this.mountProfile) this.mountProfile.inodeReads++;
        return this.storage.read(`inode:${id}`);
    }

    private async tryLoadInode(id: number): Promise<GenericInode | null> {
        return this.parseInode(id, await this.readInodeBytes(id));
    }

    private parseInode(id: number, raw: Uint8Array | null): GenericInode | null {
        if (!raw) return null;
        const start = this.mountProfile ? performance.now() : 0;
        const inode = this.decodeInode(id, raw);
        if (this.mountProfile) this.mountProfile.metadataMs += performance.now() - start;
        if (!inode) return this.raiseCorruption(`Filesystem corruption: inode '${id}' is invalid or cannot be decoded.`);
        return inode;
    }

    private async loadInode(id: number): Promise<GenericInode> {
        const inode = await this.tryLoadInode(id);
        if (!inode) return this.raiseCorruption(`Filesystem corruption: inode '${id}' is missing.`);
        return inode;
    }

    private async hasInode(id: number): Promise<boolean> {
        return await this.storage.exists(`inode:${id}`);
    }

    private async saveInode(inode: GenericInode, owner?: string) {
        const revision = (inode.revision ?? 0) + 1;
        if (!Number.isSafeInteger(revision) || revision <= 0) this.raiseCorruption(`Invalid filesystem revision for inode ${inode.id}`);
        inode.revision = revision;
        if (inode.migration && owner !== inode.migration.owner) inode.migration.pristine = false;
        const raw = encodeJSON(inode);
        await this.storage.write(`inode:${inode.id}`, raw);
    }

    private async loadDirTable(inodeId: number, raw?: Uint8Array | null): Promise<DirTable> {
        if (raw === undefined) raw = await this.storage.read(`dir:${inodeId}`);
        if (!raw) return this.raiseCorruption(`Filesystem corruption: directory table for inode '${inodeId}' is missing.`);
        const start = this.mountProfile ? performance.now() : 0;
        try {
            const parsed = decodeJSON(raw);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                return this.raiseCorruption(`Filesystem corruption: directory table for inode '${inodeId}' is invalid.`);
            }
            const table = createDirTable();
            for (const [name, childId] of Object.entries(parsed)) {
                if (!isValidInodeId(childId)) {
                    return this.raiseCorruption(`Filesystem corruption: directory table for inode '${inodeId}' has an invalid entry.`);
                }
                table[name] = childId;
            }
            if (this.mountProfile) this.mountProfile.metadataMs += performance.now() - start;
            return table;
        } catch (error) {
            if (error instanceof VFSCorruptionError) throw error;
            return this.raiseCorruption(`Filesystem corruption: directory table for inode '${inodeId}' cannot be decoded.`, error);
        }
    }

    private async saveDirTable(inodeId: number, table: DirTable) {
        const raw = encodeJSON(table);
        await this.storage.write(`dir:${inodeId}`, raw);
    }

    private async loadMeta(key: string): Promise<any> {
        return await this.storage.read(`meta:${key}`);
    }

    private async saveMeta(key: string, data: any) {
        await this.storage.write(`meta:${key}`, data);
    }

    // Each operation uses a separate view of one storage transaction. IndexedDB
    // orders transactions on the volume's object store across all connections.
    private async transact<T>(mode: StorageTransactionMode, operation: (scope: VFS) => Promise<T>,
        profile?: ReturnType<typeof createMountProfile>): Promise<T> {
        const scope = new VFS(this.driver);
        scope.mountProfile = profile;
        scope.options = { ...this.options };
        scope.rootInodeId = this.rootInodeId;
        let result: T;
        try {
            result = await this.driver.transact(mode, storage => {
                scope.storage = storage;
                return operation(scope);
            }, profile?.transaction);
        } catch (error) {
            if (error instanceof VFSCorruptionError) this.emit('fatal', error);
            throw error;
        }
        for (const event of scope.pendingEvents) this.emit(event.type, event.path);
        return result;
    }

    private async repairDanglingDirectoryEntries(inodeId: number, visited = new Set<number>(),
        raw?: Uint8Array | null): Promise<number> {
        visited.add(inodeId);
        const table = await this.loadDirTable(inodeId, raw);
        const orphanedInodes: number[] = [];
        let removedHere = 0;
        let removedBelow = 0;
        const start = performance.now();
        const entries = Object.entries(table);
        const profile = this.mountProfile!;
        profile.metadataMs += performance.now() - start;
        profile.directories++;
        profile.entries += entries.length;
        let batch: (Uint8Array | null)[] = [];
        for (const [index, [name, childId]] of entries.entries()) {
            if (!batch.length) {
                const group = entries.slice(index, index + MOUNT_INODE_BATCH_SIZE);
                batch = await Promise.all(group.map(([, id]) => this.readInodeBytes(id)));
            }
            // Only the reads run ahead. Validate and repair entries in the original DFS order.
            const child = this.parseInode(childId, batch.shift()!);
            if (!child) {
                delete table[name];
                removedHere++;
                continue;
            }
            if (child.type === 'dir' && !visited.has(childId)) {
                const key = `dir:${childId}`;
                const childTable = await this.storage.read(key);
                // A record without a value also reads as null. Only a missing key is repairable.
                if (!childTable && !await this.storage.exists(key)) {
                    delete table[name];
                    orphanedInodes.push(childId);
                    removedHere++;
                } else {
                    const repaired = await this.repairDanglingDirectoryEntries(childId, visited, childTable);
                    removedBelow += repaired;
                    // A repair can delete an inode also referenced by a later sibling.
                    if (repaired) batch = [];
                }
            }
        }
        if (!removedHere) return removedBelow;
        
        await this.saveDirTable(inodeId, table);
        await this.saveInode(await this.loadInode(inodeId));
        for (const orphanId of orphanedInodes) await this.storage.delete(`inode:${orphanId}`);
        return removedHere + removedBelow;
    }

    private async format() {
        // clear driver storage
        await this.storage.clear();

        // root inode
        const rootInodeId: GenericInode = createInode(ROOT_INODE_ID, "dir", Date.now());
        await this.storage.write(`inode:${ROOT_INODE_ID}`, encodeJSON(rootInodeId));

        // root dir table
        const rootDir: DirTable = createDirTable();
        await this.storage.write(`dir:${ROOT_INODE_ID}`, encodeJSON(rootDir));

        // meta data
        await this.saveMeta('nextInodeId', encodeUint64(ROOT_INODE_ID + 1));
        // Publish the identifier only after the empty volume is complete. A
        // refresh during first-time formatting can then safely repeat it.
        await this.storage.write(IDENTIFIER.signature, encodeJSON(IDENTIFIER));
    }

    private assertWritable(syscall: string, path?: string) {
        if (this.options.readonly || !this.driver.capabilities.writable) {
            throwVFSError(ErrorCodes.READ_ONLY_FS, syscall, path);
        }
    }

    private emit(type: string, path: any) {
        if (this.storage) {
            this.pendingEvents.push({ type, path });
            return;
        }
        const event = { type, path };
        for (const channel of type === 'change' ? [type] : [type, 'change']) {
            for (const listener of this.listeners.get(channel) ?? []) {
                try {
                    listener(event);
                } catch (error) {
                    console.error('VFS event listener failed:', error);
                }
            }
        }
    }

    private async walkPath(parts: string[], stopAtMissing = false): Promise<{
        inodeId: number;
        nodes: number[];
        hasAliases: boolean;
    } | IError> {
        let currentId = this.rootInodeId;
        const nodes: number[] = [currentId];
        let hasAliases = false;

        for (const part of parts) {
            const dir = await this.loadDirTable(currentId);
            const nextId = getDirEntry(dir, part);
            // A dangling entry names nothing; boot repair reclaims it.
            const inode = nextId === undefined ? null : await this.tryLoadInode(nextId);
            if (!inode) {
                if (stopAtMissing) break;
                return { code: ErrorCodes.PATH_NOT_FOUND };
            }
            if (inode.type !== "dir") {
                return { code: ErrorCodes.NOT_A_DIRECTORY };
            }

            hasAliases ||= inode.links > 1;
            currentId = inode.id;
            nodes.push(currentId);
        }

        return { inodeId: currentId, nodes, hasAliases };
    }

    private async resolveParent(path: string, operation: string): Promise<{
        parentId: number | null;
        name: string | null;
        nodes: number[];
    }> {
        const parts = normalizePath(path);
        if (parts.length === 0) {
            return {
                parentId: null,
                name: null,
                nodes: []
            };
        }

        const parentParts = parts.slice(0, -1);
        const name = parts[parts.length - 1];
        let inodeId, nodes;

        if (parentParts.length === 0) {
            inodeId = this.rootInodeId;
            nodes = [this.rootInodeId];
        } else {
            const result = await this.walkPath(parentParts);
            if ('code' in result) {
                throwVFSError(result.code, operation, path);
            }
            inodeId = result.inodeId;
            nodes = result.nodes;
        }

        return {
            parentId: inodeId,
            name,
            nodes
        };
    }

    private async resolveEntry(path: string, operation: string): Promise<{
        parentId: number | null;
        inodeId: number;
        name: string | null;
        nodes: number[];
        inode: GenericInode | null;
    }> {
        const parts = normalizePath(path);

        if (parts.length === 0) {
            return {
                inodeId: this.rootInodeId,
                parentId: null,
                name: null,
                nodes: [],
                inode: await this.loadInode(this.rootInodeId)
            };
        }

        const parentParts = parts.slice(0, -1);
        const name = parts[parts.length - 1];

        // walkPath only returns directories, so the parent needs no type check.
        const parent = await this.walkPath(parentParts);
        if ('code' in parent) {
            throwVFSError(parent.code, operation, path);
        }

        const dir = await this.loadDirTable(parent.inodeId);
        const inodeId = getDirEntry(dir, name);
        if (inodeId === undefined) {
            throwVFSError(ErrorCodes.PATH_NOT_FOUND, operation, path);
        }

        return {
            inodeId,
            parentId: parent.inodeId,
            name,
            nodes: parent.nodes.concat([inodeId]),
            inode: await this.tryLoadInode(inodeId)
        };
    }

    private async resolveExisting(path: string, operation: string): Promise<{
        parentId: number | null;
        inodeId: number;
        name: string | null;
        nodes: number[];
        inode: GenericInode;
    }> {
        const entry = await this.resolveEntry(path, operation);
        if (!entry.inode) throwVFSError(ErrorCodes.PATH_NOT_FOUND, operation, path);
        return { ...entry, inode: entry.inode };
    }

    private async removeDirEntry(parentId: number, name: string, inodeId: number) {
        const table = await this.loadDirTable(parentId);
        if (getDirEntry(table, name) !== inodeId) return;
        delete table[name];
        await this.saveDirTable(parentId, table);
        await this.touchDirectory(parentId);
    }

    private async touchDirectory(inodeId: number, owner?: string) {
        const inode = await this.loadInode(inodeId);
        const now = Date.now();
        inode.mtime = now;
        inode.ctime = now;
        await this.saveInode(inode, owner);
    }

    private async allocateInode(type: "file" | "dir"): Promise<GenericInode> {
        const metadata = await this.loadMeta('nextInodeId');
        if (!metadata)
            throwVFSError(ErrorCodes.IO_ERROR, 'allocateInode', undefined, 'Failed to load nextInodeId metadata');

        const id = decodeUint64(metadata);
        if (await this.hasInode(id))
            throwVFSError(ErrorCodes.IO_ERROR, 'allocateInode', undefined, `Inode ID collision: ${id}`);

        await this.saveMeta('nextInodeId', encodeUint64(id + 1));

        const now = Date.now();
        const inode = createInode(id, type, now);
        await this.saveInode(inode);

        if (type === "dir") {
            const dirTable: DirTable = createDirTable();
            await this.saveDirTable(id, dirTable);
        }

        return inode;
    }

    async init() {
        if (this.initialized) return;
        const profile = createMountProfile();
        const result = await this.transact('readwrite', scope => scope.initializeVolume(), profile);
        this.initialized = true;
        return { ...result, profile };
    }

    private async initializeVolume() {
        const profile = this.mountProfile!;
        const start = performance.now();
        const formatted = !await this.storage.exists(IDENTIFIER.signature);
        if (formatted) {
            if (!await this.storage.isEmpty()) this.raiseCorruption('Filesystem identifier is missing from a nonempty volume.');
            await this.format();
        } else {
            const bytes = await this.storage.read(IDENTIFIER.signature);
            if (!bytes) {
                throw new Error("Failed to read filesystem identifier");
            }

            let identifier;
            const decodeStart = performance.now();
            try {
                identifier = JSON.parse(new TextDecoder().decode(bytes));
            } catch {
                throw new Error("Filesystem identifier contains invalid JSON");
            }
            if (identifier.signature !== IDENTIFIER.signature) {
                throw new Error("Invalid or unsupported file system");
            }
            if (identifier.rootInodeId !== ROOT_INODE_ID) {
                throw new Error("Unexpected root inode id");
            }
            profile.metadataMs += performance.now() - decodeStart;

            // Always use root inode id from identifier
            const rootExists = await this.storage.exists(`inode:${identifier.rootInodeId}`);
            if (!rootExists) {
                throw new Error("Corrupted FS: root inode missing");
            }

            this.rootInodeId = identifier.rootInodeId;
        }

        const repairStart = performance.now();
        profile.identifierMs = repairStart - start;
        const repairedEntries = await this.repairDanglingDirectoryEntries(this.rootInodeId);
        profile.repairMs = performance.now() - repairStart;
        return { formatted, repairedEntries };
    }

    resolvePath(path: string, cwd: string = "/"): string {
        // Handle relative path
        let fullPath: string;
        if (path.startsWith('/')) {
            fullPath = path;
        } else if (cwd === "/") {
            fullPath = "/" + path;
        } else {
            fullPath = cwd + "/" + path;
        }

        // Split and normalize
        const parts = fullPath.split("/").filter(p => p !== "");
        const normalized: string[] = [];

        for (const part of parts) {
            if (part === ".") {
                // Current directory, skip
                continue;
            } else if (part === "..") {
                // Parent directory
                if (normalized.length > 0) {
                    normalized.pop();
                }
                // If we're at root and try to go up, stay at root
            } else {
                normalized.push(part);
            }
        }

        return "/" + normalized.join("/");
    }

    /**
     * If the target item does not exist, it will be created.
     * Otherwise, the target item must be a file, and its contents will be overwritten.
     * accept_types="file"
     * update_inode=[m,c]
     */
    async write(path: string, data: Uint8Array, guards?: readonly FileVersionGuard[]) {
        return this.transact('readwrite', async scope => {
            await scope.checkVersions(guards);
            return scope.writeUnlocked(path, data);
        });
    }

    async append(path: string, data: Uint8Array) {
        return this.transact('readwrite', scope => scope.writeUnlocked(path, data, { append: true }));
    }

    /** Create a file without replacing another entry in one storage transaction. */
    async createFile(path: string, data: Uint8Array, timestamps?: InodeTimestamps, migration?: MigrationCreation) {
        return this.transact('readwrite', async scope => {
            await scope.checkVersions(migration?.guards);
            return scope.writeUnlocked(path, data, { exclusive: true, timestamps, migration });
        });
    }

    private async checkVersions(guards?: readonly FileVersionGuard[]) {
        for (const guard of guards ?? []) {
            let inode: GenericInode | undefined;
            try {
                inode = (await this.resolveExisting(guard.path, 'verify')).inode;
            } catch (error) {
                if (!(error instanceof VFSError) || error.code !== ErrorCodes.PATH_NOT_FOUND) throw error;
            }
            if ('missing' in guard ? inode !== undefined : !inode || inode.id !== guard.inode || (inode.revision ?? 0) !== guard.revision) {
                throwVFSError(ErrorCodes.RESOURCE_BUSY, 'verify', guard.path, 'Filesystem entry changed during migration');
            }
        }
    }

    private async resolveWriteTarget(path: string, operation: string, exclusive?: boolean, sourceId?: number) {
        path = '/' + normalizePath(path).join("/");
        const { parentId, name } = await this.resolveParent(path, operation);
        if (!parentId || !name)
            throwVFSError(ErrorCodes.ALREADY_EXISTS, operation, path);

        const dir = await this.loadDirTable(parentId);
        const existingId = getDirEntry(dir, name);
        const existing = existingId === undefined ? null : await this.tryLoadInode(existingId);
        if (existing) {
            if (existing.id === sourceId) throwVFSError(ErrorCodes.INVALID_ARGUMENT, operation, path);
            if (exclusive) throwVFSError(ErrorCodes.ALREADY_EXISTS, operation, path);
            if (existing.type !== 'file') throwVFSError(ErrorCodes.IS_A_DIRECTORY, operation, path);
        }
        return { path, parentId, name, dir, existing };
    }

    private async writeUnlocked(path: string, data: Uint8Array, options: WriteOptions = {}) {
        this.assertWritable('write', path);
        if (!(data instanceof Uint8Array)) throw new TypeError('VFS.write data must be a Uint8Array');
        return this.writeEntry(await this.resolveWriteTarget(path, 'write', options.exclusive), data, options);
    }

    private async writeEntry(target: Awaited<ReturnType<VFS['resolveWriteTarget']>>, data: Uint8Array, options: WriteOptions = {}) {
        const { path, parentId, name, dir, existing } = target;

        if (existing) {
            if (options.append) {
                if (!data.length) return;
                const previous = await this.storage.read(`data:${existing.id}`);
                if (!previous) throwVFSError(ErrorCodes.PATH_NOT_FOUND, 'read', path);
                const combined = new Uint8Array(previous.length + data.length);
                combined.set(previous);
                combined.set(data, previous.length);
                data = combined;
            }
            await this.storage.write(`data:${existing.id}`, data);
            existing.mtime = Date.now();
            existing.ctime = existing.mtime;
            existing.size = data.length;
            await this.saveInode(existing);
            this.emit('change', path);
            return;
        }

        // Allocation, data, metadata and parent link commit together.
        const inode = await this.allocateInode("file");
        await this.storage.write(`data:${inode.id}`, data);
        inode.size = data.length;
        if (options.timestamps) applyTimestamps(inode, options.timestamps);
        if (options.migration) inode.migration = { owner: options.migration.owner, pristine: true };
        await this.saveInode(inode, options.migration?.owner);
        dir[name] = inode.id;
        await this.saveDirTable(parentId, dir);
        await this.touchDirectory(parentId, options.migration?.parentOwner);
        this.emit('create', path);
    }

    /**
     * update_inode=[a]
     */
    async read(path: string, options?: { noatime?: boolean }): Promise<Uint8Array> {
        const noatime = this.options.readonly || this.options.noatime || options?.noatime || !this.driver.capabilities.writable;
        return this.transact(noatime ? 'readonly' : 'readwrite', scope => scope.readInTransaction(path, noatime));
    }

    private async readInTransaction(path: string, noatime?: boolean): Promise<Uint8Array> {
        path = '/' + normalizePath(path).join("/");
        const { inode } = await this.resolveExisting(path, 'read');
        if (inode.type === "dir") throwVFSError(ErrorCodes.IS_A_DIRECTORY, 'read', path);
        return (await this.readFileData(inode, path, noatime)).slice();
    }

    private async readFileData(inode: GenericInode, path: string, noatime?: boolean) {
        const data = await this.storage.read(`data:${inode.id}`);
        if (!data) throwVFSError(ErrorCodes.PATH_NOT_FOUND, 'read', path);
        if (!noatime) {
            inode.atime = Date.now();
            await this.saveInode(inode);
        }
        return data;
    }

    async copyFile(source: string, destination: string, exclusive: boolean) {
        return this.transact('readwrite', async scope => {
            const { inode } = await scope.resolveExisting(source, 'copyfile');
            if (inode.type === 'dir') throwVFSError(ErrorCodes.IS_A_DIRECTORY, 'copyfile', source);
            const target = await scope.resolveWriteTarget(destination, 'copyfile', exclusive, inode.id);
            scope.assertWritable('copyfile', target.path);
            const data = await scope.readFileData(inode, source, scope.options.noatime);
            await scope.writeEntry(target, data);
        });
    }

    async prepareCopyDirectory(source: string, destination: string, root: string, ancestors: ReadonlySet<number>) {
        return this.transact('readwrite', async scope => {
            const { inode } = await scope.resolveExisting(source, 'cp');
            if (inode.type !== 'dir') throwVFSError(ErrorCodes.NOT_A_DIRECTORY, 'cp', source);
            if (ancestors.has(inode.id)) throwVFSError(ErrorCodes.SYMLINK_LOOP, 'cp', source);
            const parts = normalizePath(destination);
            const target = await scope.walkPath(parts, true);
            if ('code' in target) throwVFSError(target.code, 'cp', destination);
            if (target.nodes.some(id => id === inode.id || ancestors.has(id)))
                throwVFSError(ErrorCodes.INVALID_ARGUMENT, 'cp', destination);

            // A legacy alias can enter the source below its root without crossing
            // the root inode. Only these paths require inspecting the source tree.
            if (target.hasAliases) {
                const directories = new Set<number>();
                await scope.walkInTransaction(root, (path, entry) => {
                    if (entry.type !== 'dir') return;
                    if (target.nodes.includes(entry.id)) throwVFSError(ErrorCodes.INVALID_ARGUMENT, 'cp', destination);
                    if (directories.has(entry.id)) throwVFSError(ErrorCodes.SYMLINK_LOOP, 'cp', path);
                    directories.add(entry.id);
                });
            }
            if (target.nodes.length <= parts.length)
                await scope.mkdirUnlocked(destination, { recursive: true });
            return { id: inode.id, names: Object.keys(await scope.loadDirTable(inode.id)) };
        });
    }

    async ensureDirectory(path: string, guards?: readonly FileVersionGuard[]) {
        return this.transact('readwrite', async scope => {
            await scope.checkVersions(guards);
            return scope.mkdirUnlocked(path, { recursive: true }, true);
        });
    }

    async rename(source: string, destination: string, overwrite = true) {
        return this.transact('readwrite', async scope => {
            source = '/' + normalizePath(source).join('/');
            const from = await scope.resolveExisting(source, 'rename');
            destination = '/' + normalizePath(destination).join('/');
            if (source === destination) return;
            scope.assertWritable('rename', source);
            const to = await scope.resolveParent(destination, 'rename');
            if (from.parentId === null || from.name === null)
                throwVFSError(ErrorCodes.ACCESS_DENIED, 'rename', source);
            if (to.parentId === null || to.name === null)
                throwVFSError(ErrorCodes.ACCESS_DENIED, 'rename', destination);
            if (from.inode.type === 'dir' && to.nodes.includes(from.inodeId))
                throwVFSError(ErrorCodes.INVALID_ARGUMENT, 'rename', destination);

            const sourceTable = await scope.loadDirTable(from.parentId);
            const targetTable = from.parentId === to.parentId ? sourceTable : await scope.loadDirTable(to.parentId);
            const targetId = getDirEntry(targetTable, to.name);
            const target = targetId === undefined ? null : await scope.tryLoadInode(targetId);
            if (target) {
                if (!overwrite) throwVFSError(ErrorCodes.ALREADY_EXISTS, 'rename', destination);
                if (target.id === from.inodeId) return;
                if (from.inode.type !== target.type) {
                    const code = from.inode.type === 'dir' ? ErrorCodes.NOT_A_DIRECTORY : ErrorCodes.IS_A_DIRECTORY;
                    throwVFSError(code, 'rename', destination);
                }
                await scope.releaseEmptyReference(target, 'rename', destination);
                scope.emit('delete', destination);
            }

            delete sourceTable[from.name];
            targetTable[to.name] = from.inodeId;
            await scope.saveDirTable(from.parentId, sourceTable);
            await scope.touchDirectory(from.parentId);
            if (from.parentId !== to.parentId) {
                await scope.saveDirTable(to.parentId, targetTable);
                await scope.touchDirectory(to.parentId);
            }
            from.inode.ctime = Date.now();
            await scope.saveInode(from.inode);
            scope.emit('delete', source);
            scope.emit('create', destination);
        });
    }

    async delete(path: string) {
        return this.transact('readwrite', scope => scope.deleteUnlocked(path));
    }

    private async deleteUnlocked(path: string) {
        this.assertWritable('unlink', path);
        path = '/' + normalizePath(path).join("/");

        const { parentId, inodeId, name, inode } = await this.resolveEntry(path, 'delete');
        if (parentId === null || name === null) throwVFSError(ErrorCodes.ACCESS_DENIED, 'delete', path);
        if (!inode) {
            // Deleting a dangling entry only has to remove the name.
            await this.removeDirEntry(parentId, name, inodeId);
            this.emit('delete', path);
            return;
        }
        if (inode.type === "dir") throwVFSError(ErrorCodes.IS_A_DIRECTORY, 'delete', path);
        await this.unlinkInTransaction(parentId, name);
        this.emit('delete', path);
    }

    async link(parentInodeId: number, name: string, targetInodeId: number) {
        return this.transact('readwrite', scope => scope.linkInTransaction(parentInodeId, name, targetInodeId));
    }

    private async linkInTransaction(parentInodeId: number, name: string, targetInodeId: number) {
        this.assertWritable('link', name);
        validatePathSegment(name, name, 'link');
        if (!name || /[\\/]/.test(name)) {
            throwVFSError(ErrorCodes.INVALID_ARGUMENT, 'link', name, 'A directory entry name must be one path segment');
        }
        const parentDir = await this.loadDirTable(parentInodeId);
        const parentInode = await this.loadInode(parentInodeId);
        if (parentInode.type !== "dir")
            throwVFSError(ErrorCodes.NOT_A_DIRECTORY, 'internal.link', name);

        if (getDirEntry(parentDir, name) !== undefined) throwVFSError(ErrorCodes.ALREADY_EXISTS, 'internal.link', name);

        const inode = await this.loadInode(targetInodeId);
        if (inode.type === 'dir') throwVFSError(ErrorCodes.PERMISSION_DENIED, 'link', name);

        // Update parent dir table
        const now = Date.now();
        parentDir[name] = targetInodeId;
        await this.saveDirTable(parentInodeId, parentDir);

        // Update parent dir inode
        parentInode.mtime = now;
        parentInode.ctime = now;
        await this.saveInode(parentInode);

        inode.links = (inode.links || 1) + 1;
        await this.saveInode(inode);
    }

    async unlink(parentInodeId: number, name: string) {
        return this.transact('readwrite', scope => scope.unlinkInTransaction(parentInodeId, name));
    }

    private async unlinkInTransaction(parentInodeId: number, name: string) {
        this.assertWritable('unlink', name);
        const parentDir = await this.loadDirTable(parentInodeId);

        const inodeId = getDirEntry(parentDir, name);
        if (inodeId === undefined)
            throwVFSError(ErrorCodes.PATH_NOT_FOUND, 'internal.unlink', name);

        // A dangling entry has no inode left to update; only the name is removed.
        const inode = await this.tryLoadInode(inodeId);
        if (inode) await this.releaseEmptyReference(inode, 'internal.unlink', name);
        delete parentDir[name];
        await this.saveDirTable(parentInodeId, parentDir);
        await this.touchDirectory(parentInodeId);
    }

    private async releaseEmptyReference(inode: GenericInode, operation: string, path: string) {
        if (inode.type === 'dir' && Object.keys(await this.loadDirTable(inode.id)).length > 0)
            throwVFSError(ErrorCodes.DIRECTORY_NOT_EMPTY, operation, path);
        await this.releaseReference(inode);
    }

    private async releaseReference(inode: GenericInode) {
        const inodeId = inode.id;
        inode.links = (inode.links || 1) - 1;
        if (inode.links <= 0) {
            await this.storage.delete(`inode:${inodeId}`);
            if (inode.type === "dir") {
                await this.storage.delete(`dir:${inodeId}`);
            } else {
                await this.storage.delete(`data:${inodeId}`);
            }
        } else {
            await this.saveInode(inode);
        }
    }

    async mkdir(path: string, options?: { recursive?: boolean; timestamps?: InodeTimestamps; migration?: MigrationCreation }) {
        return this.transact('readwrite', async scope => {
            await scope.checkVersions(options?.migration?.guards);
            return scope.mkdirUnlocked(path, options);
        });
    }

    private async mkdirUnlocked(path: string, options?: { recursive?: boolean; timestamps?: InodeTimestamps; migration?: MigrationCreation }, allowExisting = false) {
        this.assertWritable('mkdir', path);
        path = '/' + normalizePath(path).join("/");

        const segments = normalizePath(path);
        let currentInode = await this.loadInode(this.rootInodeId);

        if (segments.length === 0) {
            if (allowExisting) return;
            throwVFSError(ErrorCodes.ALREADY_EXISTS, 'mkdir', path);
        }
        let created = false;

        for (let i = 0; i < segments.length; i++) {
            const name = segments[i];
            const dir = await this.loadDirTable(currentInode.id);
            const existingId = getDirEntry(dir, name);
            // A dangling entry is replaced as if the name did not exist.
            const existing = existingId === undefined ? null : await this.tryLoadInode(existingId);

            if (!existing) {
                if (!options?.recursive && i !== segments.length - 1)
                    throwVFSError(ErrorCodes.PATH_NOT_FOUND, 'mkdir', path);

                const parentInode = await this.loadInode(currentInode.id);
                const inode = await this.allocateInode("dir");
                const migration = i === segments.length - 1 ? options?.migration : undefined;
                if (i === segments.length - 1 && (options?.timestamps || migration)) {
                    if (options?.timestamps) applyTimestamps(inode, options.timestamps);
                    if (migration) inode.migration = { owner: migration.owner, pristine: true };
                    await this.saveInode(inode, migration?.owner);
                }
                const now = Date.now();
                dir[name] = inode.id;
                await this.saveDirTable(currentInode.id, dir);

                // Update parent dir inode
                parentInode.mtime = now;
                parentInode.ctime = now;
                await this.saveInode(parentInode, migration?.parentOwner);

                currentInode = inode;
                created = true;
                if (allowExisting) this.emit('create', '/' + segments.slice(0, i + 1).join('/'));
            } else {
                if (i === segments.length - 1 && !allowExisting)
                    throwVFSError(ErrorCodes.ALREADY_EXISTS, 'mkdir', path);

                if (existing.type !== "dir")
                    throwVFSError(ErrorCodes.NOT_A_DIRECTORY, 'mkdir', path);

                currentInode = existing;
            }
        }
        if (created && !allowExisting) this.emit('create', path);
    }

    private async removeInodeRecursive(root: GenericInode, table: DirTable, nodes: number[], path: string) {
        // Legacy directory aliases retain their children until the last reference.
        // Inspect shared branches for cycles without releasing their entries.
        const active = new Set(nodes.slice(0, -1));
        const checked = new Set<number>();
        const pending: Array<{ id: number; inspectOnly?: boolean; exit?: GenericInode }> = [{ id: root.id }];
        while (pending.length) {
            const { id, inspectOnly, exit } = pending.pop()!;
            if (exit) {
                active.delete(id);
                checked.add(id);
                if (!inspectOnly) await this.releaseReference(exit);
                continue;
            }

            if (active.has(id)) throwVFSError(ErrorCodes.SYMLINK_LOOP, 'rmdir', path);
            const inode = id === root.id ? root : await this.tryLoadInode(id);
            if (!inode) {
                // A missing inode cannot safely be treated as an unreferenced directory.
                if (checked.has(id) || await this.storage.exists(`dir:${id}`))
                    throwVFSError(ErrorCodes.IO_ERROR, 'rmdir', path);
                continue;
            }
            if (inode.type === 'file') {
                // Each table entry releases a reference, including repeated file IDs.
                if (!inspectOnly) await this.releaseReference(inode);
                continue;
            }

            const shared = (inode.links || 1) > 1;
            if (checked.has(id) && (inspectOnly || shared)) {
                if (!inspectOnly) await this.releaseReference(inode);
                continue;
            }
            active.add(id);
            const children = id === root.id ? table : await this.loadDirTable(id);
            pending.push({ id, inspectOnly, exit: inode });
            for (const child of Object.values(children)) {
                pending.push({ id: child, inspectOnly: inspectOnly || shared });
            }
        }
    }

    async rmdir(path: string, options?: { recursive?: boolean }) {
        return this.transact('readwrite', scope => scope.rmdirUnlocked(path, options));
    }

    private async rmdirUnlocked(path: string, options?: { recursive?: boolean }) {
        this.assertWritable('rmdir', path);
        path = '/' + normalizePath(path).join("/");

        const { parentId, name, inodeId, nodes, inode: targetInode } = await this.resolveEntry(path, 'rmdir');
        if (parentId === null || name === null) throwVFSError(ErrorCodes.ACCESS_DENIED, 'rmdir', path);

        if (!targetInode) {
            // Removing a dangling entry only has to remove the name.
            await this.removeDirEntry(parentId, name, inodeId);
            this.emit('delete', path);
            return;
        }
        if (targetInode.type !== 'dir') throwVFSError(ErrorCodes.RMDIR_NOTDIR, 'rmdir', path);
        const dir = await this.loadDirTable(inodeId);
        if (!options?.recursive && Object.keys(dir).length > 0)
            throwVFSError(ErrorCodes.DIRECTORY_NOT_EMPTY, 'rmdir', path);

        await this.removeDirEntry(parentId, name, inodeId);
        if (options?.recursive) await this.removeInodeRecursive(targetInode, dir, nodes, path);
        else await this.releaseReference(targetInode);
        this.emit('delete', path);
    }

    async readdir(path: string): Promise<string[]> {
        return this.transact('readonly', scope => scope.readdirInTransaction(path));
    }

    private async readdirInTransaction(path: string): Promise<string[]> {
        path = '/' + normalizePath(path).join("/");

        const { inode } = await this.resolveExisting(path, 'readdir');

        if (inode.type !== "dir")
            throwVFSError(ErrorCodes.NOT_A_DIRECTORY, 'readdir', path);

        const dir = await this.loadDirTable(inode.id);
        return Object.keys(dir);
    }

    async getCapacity() {
        let used = 0;
        const seen = new Set<number>();
        await this.walk('/', (path, inode) => {
            if (seen.has(inode.id)) {
                if (inode.type === 'dir') throw new VFSError('ELOOP', 'getCapacity', path);
                return;
            }
            seen.add(inode.id);
            if (inode.type !== 'file') return;
            if (!Number.isSafeInteger(inode.size) || inode.size < 0) {
                throw new VFSError('EIO', 'getCapacity', path, 'Invalid file size');
            }
            used += inode.size;
        });

        // Session-only volumes have no fixed quota and report their current size.
        const total = this.driver.capabilities.persistent ? await this.driver.getQuota?.() : used;
        return { used, total };
    }

    async walk(
        path: string,
        callback: (path: string, inode: GenericInode) => void
    ) {
        return this.transact('readonly', scope => scope.walkInTransaction(path, callback));
    }

    private async walkInTransaction(path: string, callback: (path: string, inode: GenericInode) => void) {
        path = '/' + normalizePath(path).join("/");

        const { inode } = await this.resolveExisting(path, 'walk');
        const dfs = async (inode: GenericInode, currentPath: string) => {
            callback(currentPath, inode);

            if (inode.type !== "dir") return;

            const dir = await this.loadDirTable(inode.id);
            for (const [name, childId] of Object.entries(dir)) {
                if (!name || name === '.' || name === '..' || /[\\/]/.test(name)) {
                    throwVFSError(ErrorCodes.INVALID_ARGUMENT, 'walk', currentPath, 'Invalid directory entry name');
                }
                const child = await this.tryLoadInode(childId);
                if (!child) continue;
                await dfs(child, '/' + normalizePath(`${currentPath}/${name}`).join("/"));
            }
        };

        await dfs(inode, path);
    }

    async exists(path: string): Promise<boolean> {
        return this.transact('readonly', scope => scope.existsInTransaction(path));
    }

    private async existsInTransaction(path: string): Promise<boolean> {
        path = '/' + normalizePath(path).join("/");

        try {
            await this.resolveExisting(path, 'exists');
            return true;
        } catch (e) {
            if (e instanceof VFSError && e.code === ErrorCodes.PATH_NOT_FOUND) {
                return false;
            }
            throw e;
        }
    }

    async stat(path: string): Promise<Partial<GenericInode>> {
        return this.transact('readonly', scope => scope.statInTransaction(path));
    }

    private async statInTransaction(path: string): Promise<Partial<GenericInode>> {
        path = '/' + normalizePath(path).join("/");

        const { inode } = await this.resolveExisting(path, 'stat');
        return {
            id: inode.id,
            type: inode.type,
            size: inode.size,
            atime: inode.atime,
            mtime: inode.mtime,
            ctime: inode.ctime,
            btime: inode.btime,
            links: inode.links || 1,
            revision: inode.revision ?? 0,
            migration: inode.migration
        }
    }

    async setTimestamps(path: string, timestamps: InodeTimestamps, expectedInodeId: number, migration?: { owner: string; guards?: readonly FileVersionGuard[] }) {
        return this.transact('readwrite', async scope => {
            scope.assertWritable("setTimestamps", path);
            await scope.checkVersions(migration?.guards);
            const { inode } = await scope.resolveExisting(path, "setTimestamps");
            if (inode.id !== expectedInodeId) throwVFSError(ErrorCodes.RESOURCE_BUSY, "setTimestamps", path);
            if (migration && (inode.migration?.owner !== migration.owner || !inode.migration.pristine)) return false;
            applyTimestamps(inode, timestamps);
            await scope.saveInode(inode, migration?.owner);
            return true;
        });
    }

    addEventListener(event: string, listener: (event: any) => void) {
        if (!this.listeners.has(event)) this.listeners.set(event, new Set());
        this.listeners.get(event)!.add(listener);
    }

    removeEventListener(event: string, listener: (event: any) => void) {
        this.listeners.get(event)?.delete(listener);
    }
}
export class FS {
    private vfs: VFS;
    private cwd: string = "/";
    private readonly volumeId: string;

    constructor(vfs: VFS, cwd: string = "/", volumeId: string) {
        this.vfs = vfs;
        this.volumeId = volumeId.toUpperCase();
        this.cwd = cwd.startsWith('/') ? this.vfs.resolvePath(cwd) : this.resolveInternal(cwd);
    }

    fork(cwd = this.getcwd()): FS {
        return new FS(this.vfs, cwd, this.volumeId);
    }

    private resolveInternal(path: string, cwd = this.cwd): string {
        if (path.startsWith('/')) return this.vfs.resolvePath(path, cwd);
        const base = formatVolumePath(this.volumeId, cwd);
        const resolved = resolveVolumePath(path, base);
        if (resolved.volumeId !== this.volumeId) throw new Error(`Path belongs to ${resolved.volumeId}:, not ${this.volumeId}:`);
        return resolved.path;
    }

    private rethrowWithVolumePath(error: unknown): never {
        if (error instanceof Error && typeof (error as any).path === 'string') {
            const internalPath = (error as any).path as string;
            if (internalPath.startsWith('/')) {
                const publicPath = formatVolumePath(this.volumeId, internalPath);
                (error as any).path = publicPath;
                error.message = error.message.replace(`'${internalPath}'`, `'${publicPath}'`);
            }
        }
        throw error;
    }

    private async withVolumePath<T>(operation: () => Promise<T>): Promise<T> {
        try {
            return await operation();
        } catch (error) {
            return this.rethrowWithVolumePath(error);
        }
    }

    setCwd(path: string) {
        this.cwd = this.resolveInternal(path);
    }

    async chdir(path: string) {
        const absolutePath = this.resolveInternal(path);
        // Verify the path exists and is a directory
        const stat = await this.withVolumePath(() => this.vfs.stat(absolutePath));
        if (stat.type !== "dir") {
            throw new Error(`ENOTDIR: Not a directory '${formatVolumePath(this.volumeId, absolutePath)}'`);
        }
        this.cwd = absolutePath;
    }

    getcwd(): string {
        return formatVolumePath(this.volumeId, this.cwd);
    }

    private internalGuards(guards?: readonly FileVersionGuard[]) {
        return guards?.map(guard => ({ ...guard, path: this.resolveInternal(guard.path) }));
    }

    async write(path: string, data: Uint8Array, guards?: readonly FileVersionGuard[]) {
        const absolutePath = this.resolveInternal(path);
        return this.withVolumePath(() => this.vfs.write(absolutePath, data, this.internalGuards(guards)));
    }

    async createFile(path: string, data: Uint8Array, timestamps?: InodeTimestamps, migration?: MigrationCreation) {
        const absolutePath = this.resolveInternal(path);
        return this.withVolumePath(() => this.vfs.createFile(absolutePath, data, timestamps, migration && { ...migration, guards: this.internalGuards(migration.guards) }));
    }

    async append(path: string, data: Uint8Array) {
        const absolutePath = this.resolveInternal(path);
        return this.withVolumePath(() => this.vfs.append(absolutePath, data));
    }

    async read(path: string, options?: { noatime?: boolean }): Promise<Uint8Array> {
        const absolutePath = this.resolveInternal(path);
        return this.withVolumePath(() => this.vfs.read(absolutePath, options));
    }

    resolvePath(path: string, cwd: string = this.getcwd()): string {
        const internalCwd = cwd.startsWith('/') ? cwd : this.resolveInternal(cwd);
        return formatVolumePath(this.volumeId, this.resolveInternal(path, internalCwd));
    }

    async copyFile(source: string, destination: string, exclusive: boolean) {
        const sourcePath = this.resolveInternal(source);
        const destinationPath = this.resolveInternal(destination);
        return this.withVolumePath(() => this.vfs.copyFile(sourcePath, destinationPath, exclusive));
    }

    async rename(source: string, destination: string, overwrite = true) {
        const sourcePath = this.resolveInternal(source);
        const destinationPath = this.resolveInternal(destination);
        return this.withVolumePath(() => this.vfs.rename(sourcePath, destinationPath, overwrite));
    }

    async delete(path: string) {
        const absolutePath = this.resolveInternal(path);
        return this.withVolumePath(() => this.vfs.delete(absolutePath));
    }

    async mkdir(path: string, options?: { recursive?: boolean; timestamps?: InodeTimestamps; migration?: MigrationCreation }) {
        const absolutePath = this.resolveInternal(path);
        const migration = options?.migration;
        return this.withVolumePath(() => this.vfs.mkdir(absolutePath, migration ? { ...options, migration: { ...migration, guards: this.internalGuards(migration.guards) } } : options));
    }

    async prepareCopyDirectory(source: string, destination: string, root: string, ancestors: ReadonlySet<number>) {
        const sourcePath = this.resolveInternal(source);
        const destinationPath = this.resolveInternal(destination);
        const rootPath = this.resolveInternal(root);
        return this.withVolumePath(() => this.vfs.prepareCopyDirectory(sourcePath, destinationPath, rootPath, ancestors));
    }

    async ensureDirectory(path: string, guards?: readonly FileVersionGuard[]) {
        const absolutePath = this.resolveInternal(path);
        return this.withVolumePath(() => this.vfs.ensureDirectory(absolutePath, this.internalGuards(guards)));
    }

    async rmdir(path: string, options?: { recursive?: boolean }) {
        const absolutePath = this.resolveInternal(path);
        return this.withVolumePath(() => this.vfs.rmdir(absolutePath, options));
    }

    async readdir(path: string): Promise<string[]> {
        const absolutePath = this.resolveInternal(path);
        return this.withVolumePath(() => this.vfs.readdir(absolutePath));
    }

    async walk(path: string, callback: (path: string, inode: GenericInode) => void) {
        const absolutePath = this.resolveInternal(path);
        return this.withVolumePath(() => this.vfs.walk(absolutePath, (entryPath, inode) => callback(formatVolumePath(this.volumeId, entryPath), inode)));
    }

    async exists(path: string): Promise<boolean> {
        const absolutePath = this.resolveInternal(path);
        return this.withVolumePath(() => this.vfs.exists(absolutePath));
    }

    async stat(path: string): Promise<Partial<GenericInode>> {
        const absolutePath = this.resolveInternal(path);
        return this.withVolumePath(() => this.vfs.stat(absolutePath));
    }

    async setTimestamps(path: string, timestamps: InodeTimestamps, expectedInodeId: number, migration?: { owner: string; guards?: readonly FileVersionGuard[] }) {
        const absolutePath = this.resolveInternal(path);
        return this.withVolumePath(() => this.vfs.setTimestamps(absolutePath, timestamps, expectedInodeId, migration && { ...migration, guards: this.internalGuards(migration.guards) }));
    }

    watch(path: string, listener: (event: { type: string; path: string }) => void) {
        const root = this.resolveInternal(path);
        const handler = (event: { type: string; path: unknown }) => {
            if (typeof event.path !== 'string') return;
            const isWithinRoot = root === '/' ? event.path.startsWith('/') : event.path === root || event.path.startsWith(`${root}/`);
            if (isWithinRoot) listener({ type: event.type, path: formatVolumePath(this.volumeId, event.path) });
        };
        this.vfs.addEventListener('change', handler);
        return () => this.vfs.removeEventListener('change', handler);
    }
}
