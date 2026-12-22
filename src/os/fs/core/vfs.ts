import { Driver, DriverState, RawData } from "../drivers/driver";
import { DirTable, GenericInode, IError, InodeType } from "./types";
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
        links: 0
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

export class VFS {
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
    private mutationQueue: Promise<void> = Promise.resolve();

    constructor(driver: Driver) {
        if (driver.state !== DriverState.Operational) throw new Error("Driver is not operational");
        this.driver = driver;
    }

    private raiseCorruption(message: string, cause?: unknown): never {
        const error = new VFSCorruptionError(message, cause);
        this.emit('fatal', error);
        throw error;
    }

    private decodeInode(id: number, raw: Uint8Array): GenericInode | null {
        try {
            const inode = decodeJSON(raw) as GenericInode;
            if (!inode || inode.id !== id || (inode.type !== 'file' && inode.type !== 'dir')) return null;
            return inode;
        } catch {
            return null;
        }
    }

    private async tryLoadInode(id: number): Promise<GenericInode | null> {
        if (!isValidInodeId(id)) {
            throwVFSError(ErrorCodes.IO_ERROR, 'loadInode', undefined, `Invalid inode id of type ${typeof id}`);
        }
        const raw = await this.driver.read(`inode:${id}`);
        if (!raw) return null;
        const inode = this.decodeInode(id, raw);
        if (!inode) return this.raiseCorruption(`Filesystem corruption: inode '${id}' is invalid or cannot be decoded.`);
        return inode;
    }

    private async loadInode(id: number): Promise<GenericInode> {
        const inode = await this.tryLoadInode(id);
        if (!inode) return this.raiseCorruption(`Filesystem corruption: inode '${id}' is missing.`);
        return inode;
    }

    private async hasInode(id: number): Promise<boolean> {
        return await this.driver.exists(`inode:${id}`);
    }

    private async saveInode(inode: GenericInode) {
        const raw = encodeJSON(inode);
        await this.driver.write(`inode:${inode.id}`, raw);
    }

    private async loadDirTable(inodeId: number): Promise<DirTable> {
        const raw = await this.driver.read(`dir:${inodeId}`);
        if (!raw) return this.raiseCorruption(`Filesystem corruption: directory table for inode '${inodeId}' is missing.`);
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
            return table;
        } catch (error) {
            if (error instanceof VFSCorruptionError) throw error;
            return this.raiseCorruption(`Filesystem corruption: directory table for inode '${inodeId}' cannot be decoded.`, error);
        }
    }

    private async saveDirTable(inodeId: number, table: DirTable) {
        const raw = encodeJSON(table);
        await this.driver.write(`dir:${inodeId}`, raw);
    }

    private async loadMeta(key: string): Promise<any> {
        return await this.driver.read(`meta:${key}`);
    }

    private async saveMeta(key: string, data: any) {
        await this.driver.write(`meta:${key}`, data);
    }

    private serializeMutation<T>(operation: () => Promise<T>): Promise<T> {
        const result = this.mutationQueue.then(operation, operation);
        this.mutationQueue = result.then(() => undefined, () => undefined);
        return result;
    }

    private async repairDanglingDirectoryEntries(inodeId: number, visited = new Set<number>()): Promise<number> {
        if (visited.has(inodeId)) return 0;
        visited.add(inodeId);
        const table = await this.loadDirTable(inodeId);
        const orphanedInodes: number[] = [];
        let removedHere = 0;
        let removedBelow = 0;
        for (const [name, childId] of Object.entries(table)) {
            const child = await this.tryLoadInode(childId);
            if (!child) {
                delete table[name];
                removedHere++;
                continue;
            }
            if (child.type === 'dir') {
                if (!await this.driver.exists(`dir:${childId}`)) {
                    delete table[name];
                    orphanedInodes.push(childId);
                    removedHere++;
                } else {
                    removedBelow += await this.repairDanglingDirectoryEntries(childId, visited);
                }
            }
        }
        if (!removedHere) return removedBelow;
        
        await this.saveDirTable(inodeId, table);
        for (const orphanId of orphanedInodes) await this.driver.delete(`inode:${orphanId}`);
        return removedHere + removedBelow;
    }

    private async format() {
        // clear driver storage
        await this.driver.clear();

        // root inode
        const rootInodeId: GenericInode = createInode(ROOT_INODE_ID, "dir", Date.now());
        await this.driver.write(`inode:${ROOT_INODE_ID}`, encodeJSON(rootInodeId));

        // root dir table
        const rootDir: DirTable = createDirTable();
        await this.driver.write(`dir:${ROOT_INODE_ID}`, encodeJSON(rootDir));

        // meta data
        await this.saveMeta('nextInodeId', encodeUint64(ROOT_INODE_ID + 1));
        // Publish the identifier only after the empty volume is complete. A
        // refresh during first-time formatting can then safely repeat it.
        await this.driver.write(IDENTIFIER.signature, encodeJSON(IDENTIFIER));
    }

    private assertWritable(syscall: string, path?: string) {
        if (this.options.readonly || !this.driver.capabilities.writable) {
            throwVFSError(ErrorCodes.READ_ONLY_FS, syscall, path);
        }
    }

    private emit(type: string, path: any) {
        const event = { type, path };
        for (const listener of this.listeners.get(type) ?? []) listener(event);
        if (type !== 'change') {
            for (const listener of this.listeners.get('change') ?? []) listener(event);
        }
    }

    private async walkPath(parts: string[]): Promise<{
        inodeId: number;
        nodes: number[];
    } | IError> {
        let currentId = this.rootInodeId;
        const nodes: number[] = [currentId];

        if (parts.length === 0) {
            return { inodeId: currentId, nodes };
        }

        for (const part of parts) {
            const dir = await this.loadDirTable(currentId);
            const nextId = getDirEntry(dir, part);
            if (nextId === undefined) {
                return { code: ErrorCodes.PATH_NOT_FOUND };
            }
            // A dangling entry names nothing; boot repair reclaims it.
            const inode = await this.tryLoadInode(nextId);
            if (!inode) {
                return { code: ErrorCodes.PATH_NOT_FOUND };
            }
            if (inode.type !== "dir") {
                return { code: ErrorCodes.NOT_A_DIRECTORY };
            }

            currentId = nextId;
            nodes.push(currentId);
        }

        return { inodeId: currentId, nodes };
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

    private async touchDirectory(inodeId: number) {
        const inode = await this.loadInode(inodeId);
        const now = Date.now();
        inode.mtime = now;
        inode.ctime = now;
        await this.saveInode(inode);
    }

    private async reclaimUnlinkedInode(inodeId: number) {
        try {
            await this.driver.delete(`data:${inodeId}`);
            await this.driver.delete(`inode:${inodeId}`);
        } catch (error) {
            console.warn(`VFS: could not reclaim unlinked inode ${inodeId}; it is unreachable.`, error);
        }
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

        const formatted = !await this.driver.exists(IDENTIFIER.signature);
        if (formatted) {
            await this.format();
        } else {
            const bytes = await this.driver.read(IDENTIFIER.signature);
            if (!bytes) {
                throw new Error("Failed to read filesystem identifier");
            }

            let identifier;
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

            // Always use root inode id from identifier
            const rootExists = await this.driver.exists(`inode:${identifier.rootInodeId}`);
            if (!rootExists) {
                throw new Error("Corrupted FS: root inode missing");
            }

            this.rootInodeId = identifier.rootInodeId;
        }

        const repairedEntries = await this.repairDanglingDirectoryEntries(this.rootInodeId);
        this.initialized = true;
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
    async write(path: string, data: Uint8Array) {
        return this.serializeMutation(() => this.writeUnlocked(path, data));
    }

    async append(path: string, data: Uint8Array) {
        return this.serializeMutation(() => this.writeUnlocked(path, data, true));
    }

    private async writeUnlocked(path: string, data: Uint8Array, append = false) {
        this.assertWritable('write', path);
        if (!(data instanceof Uint8Array)) throw new TypeError('VFS.write data must be a Uint8Array');
        path = '/' + normalizePath(path).join("/");

        const { parentId, name } = await this.resolveParent(path, 'write');
        if (!parentId || !name)
            throwVFSError(ErrorCodes.ALREADY_EXISTS, 'write', path);

        const dir = await this.loadDirTable(parentId);
        const existingId = getDirEntry(dir, name);
        const existing = existingId === undefined ? null : await this.tryLoadInode(existingId);

        if (existing) {
            if (existing.type !== "file") {
                throwVFSError(ErrorCodes.IS_A_DIRECTORY, 'write', path);
            }
            if (append) {
                if (!data.length) return;
                const previous = await this.driver.read(`data:${existing.id}`);
                if (!previous) throwVFSError(ErrorCodes.PATH_NOT_FOUND, 'read', path);
                const combined = new Uint8Array(previous.length + data.length);
                combined.set(previous);
                combined.set(data, previous.length);
                data = combined;
            }
            await this.driver.write(`data:${existing.id}`, data);
            existing.mtime = Date.now();
            existing.ctime = existing.mtime;
            existing.size = data.length;
            await this.saveInode(existing);
            this.emit('change', path);
            return;
        }

        // New file (or a name whose entry is dangling). The inode and its data
        // are written before the entry is linked, so a failed write never
        // leaves a reachable file without data.
        const inode = await this.allocateInode("file");
        try {
            await this.driver.write(`data:${inode.id}`, data);
            inode.size = data.length;
            await this.saveInode(inode);
            dir[name] = inode.id;
            await this.saveDirTable(parentId, dir);
        } catch (error) {
            await this.reclaimUnlinkedInode(inode.id);
            throw error;
        }
        await this.touchDirectory(parentId);
        this.emit('create', path);
    }

    /**
     * update_inode=[a]
     */
    async read(path: string): Promise<Uint8Array> {
        path = '/' + normalizePath(path).join("/");

        const { inodeId, inode } = await this.resolveExisting(path, 'read');
        if (inode.type === "dir") throwVFSError(ErrorCodes.IS_A_DIRECTORY, 'read', path);
        const data = await this.driver.read(`data:${inodeId}`);
        if (!data) throwVFSError(ErrorCodes.PATH_NOT_FOUND, 'read', path);
        if (!this.options.noatime) {
            inode.atime = Date.now();
            await this.saveInode(inode);
        }
        return data.slice();
    }

    async ensureDirectory(path: string) {
        path = '/' + normalizePath(path).join('/');
        let current = '';
        for (const name of normalizePath(path)) {
            current += `/${name}`;
            try {
                await this.mkdir(current);
            } catch (error) {
                if (!(error instanceof VFSError) || error.code !== ErrorCodes.ALREADY_EXISTS) throw error;
                if ((await this.stat(current)).type !== 'dir') throwVFSError(ErrorCodes.NOT_A_DIRECTORY, 'mkdir', current);
            }
        }
    }

    /**
     * update_inode=[]
     */
    async delete(path: string) {
        return this.serializeMutation(() => this.deleteUnlocked(path));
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
        await this.unlink(parentId, name);
        await this.driver.delete(`data:${inodeId}`);
        await this.driver.delete(`inode:${inodeId}`);
        this.emit('delete', path);
    }

    async link(parentInodeId: number, name: string, targetInodeId: number) {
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

        // Update parent dir table
        const now = Date.now();
        parentDir[name] = targetInodeId;
        await this.saveDirTable(parentInodeId, parentDir);

        // Update parent dir inode
        parentInode.mtime = now;
        parentInode.ctime = now;
        await this.saveInode(parentInode);

        const inode = await this.loadInode(targetInodeId);
        inode.links = (inode.links || 1) + 1;
        await this.saveInode(inode);
    }

    async unlink(parentInodeId: number, name: string) {
        this.assertWritable('unlink', name);
        const parentDir = await this.loadDirTable(parentInodeId);

        const inodeId = getDirEntry(parentDir, name);
        if (inodeId === undefined)
            throwVFSError(ErrorCodes.PATH_NOT_FOUND, 'internal.unlink', name);

        // A dangling entry has no inode left to update; only the name is removed.
        const inode = await this.tryLoadInode(inodeId);
        if (inode?.type === "dir") {
            const dirTable = await this.loadDirTable(inodeId);
            if (Object.keys(dirTable).length > 0) {
                throwVFSError(ErrorCodes.DIRECTORY_NOT_EMPTY, 'internal.unlink', name);
            }
        }

        const parentInode = await this.loadInode(parentInodeId);

        // Update parent dir table
        const now = Date.now();
        delete parentDir[name];
        await this.saveDirTable(parentInodeId, parentDir);

        // Update parent dir inode
        parentInode.mtime = now;
        parentInode.ctime = now;
        await this.saveInode(parentInode);

        if (!inode) return;
        inode.links = (inode.links || 1) - 1;
        if (inode.links <= 0) {
            await this.driver.delete(`inode:${inodeId}`);
            if (inode.type === "dir") {
                await this.driver.delete(`dir:${inodeId}`);
            }
        } else {
            await this.saveInode(inode);
        }
    }

    async mkdir(path: string, options?: { recursive?: boolean }) {
        return this.serializeMutation(() => this.mkdirUnlocked(path, options));
    }

    private async mkdirUnlocked(path: string, options?: { recursive?: boolean }) {
        this.assertWritable('mkdir', path);
        path = '/' + normalizePath(path).join("/");

        const segments = normalizePath(path);
        let currentInode = await this.loadInode(this.rootInodeId);

        if (segments.length === 0) throwVFSError(ErrorCodes.ALREADY_EXISTS, 'mkdir', path);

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
                const now = Date.now();
                dir[name] = inode.id;
                await this.saveDirTable(currentInode.id, dir);

                // Update parent dir inode
                parentInode.mtime = now;
                parentInode.ctime = now;
                await this.saveInode(parentInode);

                currentInode = inode;
            } else {
                if (i === segments.length - 1)
                    throwVFSError(ErrorCodes.ALREADY_EXISTS, 'mkdir', path);

                if (existing.type !== "dir")
                    throwVFSError(ErrorCodes.NOT_A_DIRECTORY, 'mkdir', path);

                currentInode = existing;
            }
        }
        this.emit('create', path);
    }

    private async readDetachedChildren(inodeId: number): Promise<number[]> {
        const raw = await this.driver.read(`dir:${inodeId}`);
        if (!raw) return [];
        try {
            const table = decodeJSON(raw);
            if (!table || typeof table !== 'object' || Array.isArray(table)) return [];
            return Object.values(table).filter(isValidInodeId);
        } catch {
            return [];
        }
    }

    private async removeInodeRecursive(inodeId: number) {
        const pending: Array<{ inodeId: number; removeDirectory?: boolean }> = [{ inodeId }];
        const visited = new Set<number>();
        let removed = 0;

        while (pending.length > 0) {
            const next = pending.pop()!;
            let removedInThisStep = false;
            if (next.removeDirectory) {
                await this.driver.delete(`dir:${next.inodeId}`);
                await this.driver.delete(`inode:${next.inodeId}`);
                removed++;
                removedInThisStep = true;
            } else {
                if (visited.has(next.inodeId)) continue;
                visited.add(next.inodeId);
                const raw = await this.driver.read(`inode:${next.inodeId}`);
                const inode = raw ? this.decodeInode(next.inodeId, raw) : null;
                if (inode?.type !== "file") {
                    // Directories, and records too damaged to classify, may own a table.
                    pending.push({ inodeId: next.inodeId, removeDirectory: true });
                    for (const child of await this.readDetachedChildren(next.inodeId)) {
                        pending.push({ inodeId: child });
                    }
                    if (!inode) await this.driver.delete(`data:${next.inodeId}`);
                } else {
                    await this.driver.delete(`data:${next.inodeId}`);
                    await this.driver.delete(`inode:${next.inodeId}`);
                    removed++;
                    removedInThisStep = true;
                }
            }

            if (removedInThisStep && removed % 64 === 0) {
                await new Promise<void>(resolve => setTimeout(resolve, 0));
            }
        }
    }

    async rmdir(path: string, options?: { recursive?: boolean }) {
        return this.serializeMutation(() => this.rmdirUnlocked(path, options));
    }

    private async rmdirUnlocked(path: string, options?: { recursive?: boolean }) {
        this.assertWritable('rmdir', path);
        path = '/' + normalizePath(path).join("/");

        const { parentId, name, inodeId, inode: targetInode } = await this.resolveEntry(path, 'rmdir');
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

        // Detach the directory before reclaiming it: an interrupted reclaim then
        // leaves unreachable records instead of a reachable dangling entry.
        await this.removeDirEntry(parentId, name, inodeId);
        this.emit('delete', path);

        try {
            await this.removeInodeRecursive(inodeId);
        } catch (error) {
            if (!this.isInterruptedReclaim(error)) throw error;
            console.warn(`VFS: '${path}' was removed, but some of its records could not be reclaimed.`, error);
        }
    }

    private isInterruptedReclaim(error: unknown): boolean {
        if (this.driver.state !== DriverState.Operational) return false;
        if (error instanceof VFSCorruptionError) return false;
        return !(error instanceof TypeError
            || error instanceof RangeError
            || error instanceof ReferenceError
            || error instanceof SyntaxError);
    }

    async readdir(path: string): Promise<string[]> {
        path = '/' + normalizePath(path).join("/");

        const { inode } = await this.resolveExisting(path, 'readdir');

        if (inode.type !== "dir")
            throwVFSError(ErrorCodes.NOT_A_DIRECTORY, 'readdir', path);

        const dir = await this.loadDirTable(inode.id);
        return Object.keys(dir);
    }

    async walk(
        path: string,
        callback: (path: string, inode: GenericInode) => void
    ) {
        path = '/' + normalizePath(path).join("/");

        const { inode } = await this.resolveExisting(path, 'walk');
        const dfs = async (inode: GenericInode, currentPath: string) => {
            callback(currentPath, inode);

            if (inode.type !== "dir") return;

            const dir = await this.loadDirTable(inode.id);
            for (const [name, childId] of Object.entries(dir)) {
                const child = await this.tryLoadInode(childId);
                if (!child) continue;
                await dfs(child, '/' + normalizePath(`${currentPath}/${name}`).join("/"));
            }
        };

        await dfs(inode, path);
    }

    async exists(path: string): Promise<boolean> {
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
        path = '/' + normalizePath(path).join("/");

        const { inode } = await this.resolveExisting(path, 'stat');
        return {
            type: inode.type,
            size: inode.size,
            atime: inode.atime,
            mtime: inode.mtime,
            ctime: inode.ctime,
            btime: inode.btime,
            links: inode.links
        }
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

    async write(path: string, data: Uint8Array) {
        const absolutePath = this.resolveInternal(path);
        return this.withVolumePath(() => this.vfs.write(absolutePath, data));
    }

    async append(path: string, data: Uint8Array) {
        const absolutePath = this.resolveInternal(path);
        return this.withVolumePath(() => this.vfs.append(absolutePath, data));
    }

    async read(path: string): Promise<Uint8Array> {
        const absolutePath = this.resolveInternal(path);
        return this.withVolumePath(() => this.vfs.read(absolutePath));
    }

    resolvePath(path: string, cwd: string = this.getcwd()): string {
        const internalCwd = cwd.startsWith('/') ? cwd : this.resolveInternal(cwd);
        return formatVolumePath(this.volumeId, this.resolveInternal(path, internalCwd));
    }

    async delete(path: string) {
        const absolutePath = this.resolveInternal(path);
        return this.withVolumePath(() => this.vfs.delete(absolutePath));
    }

    async mkdir(path: string, options?: { recursive?: boolean }) {
        const absolutePath = this.resolveInternal(path);
        return this.withVolumePath(() => this.vfs.mkdir(absolutePath, options));
    }

    async ensureDirectory(path: string) {
        const absolutePath = this.resolveInternal(path);
        return this.withVolumePath(() => this.vfs.ensureDirectory(absolutePath));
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
