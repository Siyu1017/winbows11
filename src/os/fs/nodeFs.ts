import { FS, VFSError } from './core/vfs';
import type { InodeTimestamps, FileVersionGuard, MigrationCreation } from './core/types';

type PathLike = string;
type Encoding = string | null | undefined;
type ReadFileBinaryOptions = "buffer" | null | undefined | { encoding?: "buffer" | null; noatime?: boolean };
type ReadFileTextOptions = string | { encoding: string; noatime?: boolean };
type Callback<T> = (error: Error | null, value?: T) => void;
type RmOptions = { recursive?: boolean; force?: boolean };
type CpOptions = { recursive?: boolean; force?: boolean; errorOnExist?: boolean };

const textEncoder = new TextEncoder();

function asError(error: unknown): Error {
    return error instanceof Error ? error : new Error(String(error));
}

function isVFSError(error: unknown, code?: string): error is VFSError {
    return error instanceof VFSError && (code === undefined || error.code === code);
}

function callbackify<T>(operation: () => Promise<T>, callback?: Callback<T>): Promise<T> | void {
    if (typeof callback !== 'function') return operation();
    operation().then(value => callback(null, value), error => callback(asError(error)));
}

function wantsText(options?: Encoding | { encoding?: Encoding } | null) {
    const encoding = typeof options === 'object' ? options?.encoding : options;
    return encoding !== null && encoding !== undefined && encoding !== 'buffer';
}

function normalizeEncoding(encoding?: Encoding) {
    if (!encoding) return 'utf-8';
    const normalized = encoding.toLowerCase();
    if (normalized === 'utf8') return 'utf-8';
    return normalized;
}

function decode(bytes: Uint8Array, options?: Encoding | { encoding?: Encoding } | null): string | Uint8Array {
    if (!wantsText(options)) return bytes;
    const encoding = normalizeEncoding(typeof options === 'object' ? options?.encoding : options);
    return new TextDecoder(encoding).decode(bytes);
}

function encode(data: string | Uint8Array | ArrayBuffer | Blob, encoding: Encoding = 'utf-8'): Promise<Uint8Array> {
    if (typeof data === 'string') {
        const normalized = normalizeEncoding(encoding);
        if (normalized !== 'utf-8') return Promise.reject(new TypeError(`Unsupported encoding: ${encoding}`));
        return Promise.resolve(textEncoder.encode(data));
    }
    if (data instanceof Uint8Array) return Promise.resolve(data);
    if (data instanceof ArrayBuffer) return Promise.resolve(new Uint8Array(data));
    if (data instanceof Blob) return data.arrayBuffer().then(buffer => new Uint8Array(buffer));
    return Promise.reject(new TypeError(`Unsupported file data: ${Object.prototype.toString.call(data)}`));
}

export class Stats {
    readonly ino: number;
    readonly type: 'file' | 'dir';
    readonly size: number;
    readonly atimeMs: number;
    readonly mtimeMs: number;
    readonly ctimeMs: number;
    readonly birthtimeMs: number;
    readonly atime: Date;
    readonly mtime: Date;
    readonly ctime: Date;
    readonly birthtime: Date;
    readonly mode: number;
    readonly nlink: number;

    constructor(private readonly entry: any) {
        this.ino = entry.id;
        this.type = entry.type;
        this.size = entry.size ?? 0;
        this.atimeMs = entry.atime ?? 0;
        this.mtimeMs = entry.mtime ?? 0;
        this.ctimeMs = entry.ctime ?? 0;
        this.birthtimeMs = entry.btime ?? 0;
        this.atime = new Date(this.atimeMs);
        this.mtime = new Date(this.mtimeMs);
        this.ctime = new Date(this.ctimeMs);
        this.birthtime = new Date(this.birthtimeMs);
        this.mode = entry.mode ?? (entry.type === 'dir' ? 0o777 : 0o666);
        this.nlink = entry.links ?? 1;
    }

    isFile() { return this.entry.type === 'file'; }
    get revision(): number { return this.entry.revision ?? 0; }
    get migrationOwner(): string | undefined { return this.entry.migration?.owner; }
    get migrationPristine(): boolean { return this.entry.migration?.pristine === true; }
    isDirectory() { return this.entry.type === 'dir'; }
    isBlockDevice() { return false; }
    isCharacterDevice() { return false; }
    isSymbolicLink() { return false; }
    isFIFO() { return false; }
    isSocket() { return false; }
}

export class Dirent {
    constructor(public readonly name: string, private readonly stat: Stats) { }
    isFile() { return this.stat.isFile(); }
    isDirectory() { return this.stat.isDirectory(); }
    isBlockDevice() { return false; }
    isCharacterDevice() { return false; }
    isSymbolicLink() { return false; }
    isFIFO() { return false; }
    isSocket() { return false; }
}

/** Node.js-style asynchronous fs API backed by a process-scoped VFS view. */
export class NodeFS {
    readonly constants = Object.freeze({
        F_OK: 0,
        R_OK: 4,
        W_OK: 2,
        X_OK: 1,
        COPYFILE_EXCL: 1,
        COPYFILE_FICLONE: 2,
        COPYFILE_FICLONE_FORCE: 4
    });

    readonly promises: Record<string, Function>;
    private readonly view: FS;

    constructor(view: FS) {
        this.view = view;
        this.promises = Object.freeze({
            access: this.access.bind(this),
            appendFile: this.appendFile.bind(this),
            copyFile: this.copyFile.bind(this),
            cp: this.cp.bind(this),
            mkdir: this.mkdir.bind(this),
            mkdtemp: this.mkdtemp.bind(this),
            open: this.open.bind(this),
            readFile: this.readFile.bind(this),
            readdir: this.readdir.bind(this),
            realpath: this.realpath.bind(this),
            rename: this.rename.bind(this),
            rm: this.rm.bind(this),
            rmdir: this.rmdir.bind(this),
            stat: this.stat.bind(this),
            lstat: this.lstat.bind(this),
            unlink: this.unlink.bind(this),
            writeFile: this.writeFile.bind(this)
        });
    }

    /** Create an independent filesystem view with its own current directory. */
    fork(cwd = this.view.getcwd()): NodeFS {
        return new NodeFS(this.view.fork(cwd));
    }

    /** Update this view's cwd after its owning process changes directory. */
    setCwd(cwd: string): void {
        this.view.setCwd(cwd);
    }

    private async pathExistsStrict(path: PathLike): Promise<boolean> {
        try {
            await this.view.stat(path);
            return true;
        } catch (error) {
            if (isVFSError(error, 'ENOENT')) return false;
            throw error;
        }
    }

    access(path: PathLike, _mode?: number | Callback<void>, callback?: Callback<void>) {
        if (typeof _mode === 'function') {
            callback = _mode;
            _mode = this.constants.F_OK;
        }

        return callbackify(async () => {
            await this.view.stat(path);
        }, callback);
    }

    exists(path: PathLike, callback?: (exists: boolean) => void): Promise<boolean> | void {
        const operation = () => this.view.exists(path);
        if (typeof callback !== 'function') return operation();
        operation().then(callback, () => callback(false));
    }

    readFile(path: PathLike): Promise<Uint8Array>;
    readFile(path: PathLike, options: ReadFileBinaryOptions): Promise<Uint8Array>;
    readFile(path: PathLike, options: ReadFileTextOptions): Promise<string>;
    readFile(path: PathLike, callback: Callback<Uint8Array>): void;
    readFile(path: PathLike, options: ReadFileBinaryOptions, callback: Callback<Uint8Array>): void;
    readFile(path: PathLike, options: ReadFileTextOptions, callback: Callback<string>): void;
    readFile(path: PathLike, options?: ReadFileBinaryOptions | ReadFileTextOptions | Callback<any>, callback?: Callback<any>): Promise<string | Uint8Array> | void {
        if (typeof options === 'function') {
            callback = options;
            options = undefined;
        }

        return callbackify(async () => decode(await this.view.read(path, typeof options === "object" && options ? options : undefined), options), callback);
    }

    writeFile(path: PathLike, data: string | Uint8Array | ArrayBuffer | Blob, options?: Encoding | { encoding?: Encoding; expectedVersions?: readonly FileVersionGuard[] } | Callback<void>, callback?: Callback<void>) {
        if (typeof options === 'function') {
            callback = options;
            options = undefined;
        }

        return callbackify(async () => {
            const encoding = typeof options === 'object' ? options?.encoding : options;
            const guards = typeof options === 'object' ? options?.expectedVersions : undefined;
            await this.view.write(path, await encode(data, encoding), guards);
        }, callback);
    }

    write(path: PathLike, data: Uint8Array) {
        return this.view.write(path, data);
    }

    /** Internal exclusive creation with optional timestamps for data migration. */
    createFile(path: PathLike, data: Uint8Array, timestamps?: InodeTimestamps, migration?: MigrationCreation) {
        return this.view.createFile(path, data, timestamps, migration);
    }

    createDirectory(path: PathLike, timestamps: InodeTimestamps, migration?: MigrationCreation) {
        return this.view.mkdir(path, { timestamps, migration });
    }

    setTimestamps(path: PathLike, timestamps: InodeTimestamps, expectedInodeId: number, migration?: { owner: string; guards?: readonly FileVersionGuard[] }) {
        return this.view.setTimestamps(path, timestamps, expectedInodeId, migration);
    }

    /** Internal metadata-only snapshot, read within one transaction. */
    async snapshotTree(path: PathLike) {
        const entries = new Map<string, Stats>();
        const directories = new Set<number>();
        await this.view.walk(path, (filename, inode) => {
            if (entries.has(filename)) throw new Error(`Invalid duplicate filesystem path: ${filename}`);
            if (inode.type === 'dir') {
                if (directories.has(inode.id)) throw new Error(`Invalid repeated directory inode: ${filename}`);
                directories.add(inode.id);
            }
            entries.set(filename, new Stats(inode));
        });
        return entries;
    }

    appendFile(path: PathLike, data: string | Uint8Array | ArrayBuffer | Blob, options?: Encoding | { encoding?: Encoding } | Callback<void>, callback?: Callback<void>) {
        if (typeof options === 'function') {
            callback = options;
            options = undefined;
        }

        return callbackify(async () => {
            const encoding = typeof options === 'object' ? options?.encoding : options;
            await this.view.append(path, await encode(data, encoding));
        }, callback);
    }

    stat(path: PathLike, callback?: Callback<Stats>) {
        return callbackify(async () => new Stats(await this.view.stat(path)), callback);
    }

    /**
     * Symbolic links are not currently implemented by the VFS,
     * so lstat() is equivalent to stat() for now.
     */
    lstat(path: PathLike, callback?: Callback<Stats>) {
        return this.stat(path, callback);
    }

    readdir(path: PathLike, options?: { withFileTypes?: boolean; recursive?: boolean } | Callback<string[] | Dirent[]>, callback?: Callback<string[] | Dirent[]>) {
        if (typeof options === 'function') {
            callback = options;
            options = {};
        }

        const resolvedOptions = options ?? {};

        return callbackify(async () => {
            const entries: string[] = [];
            const collect = async (directory: string, relative = ''): Promise<void> => {
                for (const name of await this.view.readdir(directory)) {
                    const entry = relative ? `${relative}/${name}` : name;
                    entries.push(entry);

                    if (resolvedOptions.recursive) {
                        const fullPath = this.view.resolvePath(name, directory);
                        if ((await this.view.stat(fullPath)).type === 'dir') await collect(fullPath, entry);
                    }
                }
            };

            const basePath = this.view.resolvePath(path);
            await collect(basePath);

            if (!resolvedOptions.withFileTypes) return entries;

            return Promise.all(entries.map(async entry => {
                const fullPath = this.view.resolvePath(entry, basePath);
                return new Dirent(entry, new Stats(await this.view.stat(fullPath)));
            }));
        }, callback);
    }

    mkdir(path: PathLike, options?: { recursive?: boolean; expectedVersions?: readonly FileVersionGuard[] } | Callback<string | undefined>, callback?: Callback<string | undefined>) {
        if (typeof options === 'function') {
            callback = options;
            options = {};
        }

        const resolvedOptions = options ?? {};

        return callbackify(async () => {
            if (resolvedOptions.recursive) {
                await this.view.ensureDirectory(path, resolvedOptions.expectedVersions);
                return this.view.resolvePath(path);
            }

            await this.view.mkdir(path);
            return undefined;
        }, callback);
    }

    async mkdtemp(prefix: string): Promise<string> {
        for (let attempt = 0; attempt < 16; attempt++) {
            const path = `${prefix}${crypto.randomUUID().replaceAll('-', '').slice(0, 6)}`;

            try {
                await this.view.mkdir(path);
                return this.view.resolvePath(path);
            } catch (error) {
                if (!isVFSError(error, 'EEXIST')) throw error;
            }
        }

        throw new VFSError('EEXIST', 'mkdtemp', prefix);
    }

    unlink(path: PathLike, callback?: Callback<void>) {
        return callbackify(() => this.view.delete(path), callback);
    }

    rmdir(path: PathLike, options?: { recursive?: boolean } | Callback<void>, callback?: Callback<void>) {
        if (typeof options === 'function') {
            callback = options;
            options = {};
        }

        return callbackify(() => this.view.rmdir(path, options ?? {}), callback);
    }

    rm(path: PathLike, options?: RmOptions | Callback<void>, callback?: Callback<void>) {
        if (typeof options === 'function') {
            callback = options;
            options = {};
        }

        const resolvedOptions = options ?? {};

        return callbackify(async () => {
            let stat: Stats;

            try {
                stat = new Stats(await this.view.stat(path));
            } catch (error) {
                if (resolvedOptions.force && isVFSError(error, 'ENOENT')) return;
                throw error;
            }

            try {
                if (stat.isDirectory()) await this.view.rmdir(path, { recursive: resolvedOptions.recursive });
                else await this.view.delete(path);
            } catch (error) {
                if (resolvedOptions.force && isVFSError(error, 'ENOENT')) return;
                throw error;
            }
        }, callback);
    }

    copyFile(source: PathLike, destination: PathLike, flags?: number | Callback<void>, callback?: Callback<void>) {
        if (typeof flags === 'function') {
            callback = flags;
            flags = 0;
        }

        const resolvedFlags = flags ?? 0;

        return callbackify(async () => {
            if (resolvedFlags & this.constants.COPYFILE_EXCL) {
                if (await this.pathExistsStrict(destination)) throw new VFSError('EEXIST', 'copyfile', destination);
            }

            const sourceStat = new Stats(await this.view.stat(source));
            if (sourceStat.isDirectory()) throw new VFSError('EISDIR', 'copyfile', source);

            const data = await this.view.read(source);
            if (resolvedFlags & this.constants.COPYFILE_EXCL) {
                try {
                    await this.view.createFile(destination, data);
                } catch (error) {
                    if (isVFSError(error, 'EEXIST')) throw new VFSError('EEXIST', 'copyfile', destination);
                    throw error;
                }
            } else await this.view.write(destination, data);
        }, callback);
    }

    async cp(source: PathLike, destination: PathLike, options: CpOptions = {}) {
        const resolvedOptions: Required<CpOptions> = {
            recursive: options.recursive ?? false,
            force: options.force ?? true,
            errorOnExist: options.errorOnExist ?? false
        };

        const sourceStat = new Stats(await this.view.stat(source));
        const destinationExists = await this.pathExistsStrict(destination);

        if (sourceStat.isFile()) {
            if (destinationExists && !resolvedOptions.force) {
                if (resolvedOptions.errorOnExist) throw new VFSError('EEXIST', 'cp', destination);
                return;
            }

            try {
                await this.copyFile(source, destination, resolvedOptions.force ? 0 : this.constants.COPYFILE_EXCL);
            } catch (error) {
                if (resolvedOptions.force || !isVFSError(error, 'EEXIST')) throw error;
                if (resolvedOptions.errorOnExist) throw new VFSError('EEXIST', 'cp', destination);
            }
            return;
        }

        if (!resolvedOptions.recursive) throw new VFSError('EISDIR', 'cp', source);

        if (destinationExists) {
            const destinationStat = new Stats(await this.view.stat(destination));
            if (!destinationStat.isDirectory()) throw new VFSError('ENOTDIR', 'cp', destination);
        } else {
            try {
                await this.view.mkdir(destination, { recursive: true });
            } catch (error) {
                if (!isVFSError(error, 'EEXIST')) throw error;
                if (!(new Stats(await this.view.stat(destination))).isDirectory()) throw new VFSError('ENOTDIR', 'cp', destination);
            }
        }

        for (const name of await this.view.readdir(source)) {
            await this.cp(
                this.view.resolvePath(name, source),
                this.view.resolvePath(name, destination),
                resolvedOptions
            );
        }
    }

    async rename(source: PathLike, destination: PathLike) {
        const sourcePath = this.view.resolvePath(source);
        const destinationPath = this.view.resolvePath(destination);

        if (sourcePath === destinationPath) {
            await this.view.stat(sourcePath);
            return;
        }

        if (await this.pathExistsStrict(destinationPath)) {
            const sourceStat = new Stats(await this.view.stat(sourcePath));
            const destinationStat = new Stats(await this.view.stat(destinationPath));

            if (sourceStat.isDirectory() && !destinationStat.isDirectory()) throw new VFSError('ENOTDIR', 'rename', destinationPath);
            if (!sourceStat.isDirectory() && destinationStat.isDirectory()) throw new VFSError('EISDIR', 'rename', destinationPath);

            if (destinationStat.isDirectory()) await this.view.rmdir(destinationPath, { recursive: false });
            else await this.view.delete(destinationPath);
        }

        await this.cp(sourcePath, destinationPath, { recursive: true, force: true });
        await this.rm(sourcePath, { recursive: true });
    }

    realpath(path: PathLike, callback?: Callback<string>) {
        return callbackify(async () => {
            const resolved = this.view.resolvePath(path);
            await this.view.stat(resolved);
            return resolved;
        }, callback);
    }

    open(path: PathLike, flags: string = 'r') {
        return this.openInternal(path, flags);
    }

    private async openInternal(path: PathLike, flags: string): Promise<FileHandle> {
        const validFlags = new Set(['r', 'r+', 'w', 'w+', 'a', 'a+', 'wx', 'wx+', 'ax', 'ax+']);
        if (!validFlags.has(flags)) throw new TypeError(`Invalid flag: ${flags}`);

        const exclusive = flags.includes('x');
        const truncate = flags.startsWith('w');
        const create = truncate || flags.startsWith('a');
        if (exclusive) {
            try {
                await this.view.createFile(path, new Uint8Array());
            } catch (error) {
                if (isVFSError(error, 'EEXIST')) throw new VFSError('EEXIST', 'open', path);
                throw error;
            }
            return new FileHandle(this, path, flags);
        }

        const exists = await this.pathExistsStrict(path);

        if (!create && !exists) throw new VFSError('ENOENT', 'open', path);

        if (exists) {
            const stat = new Stats(await this.view.stat(path));
            if (stat.isDirectory()) throw new VFSError('EISDIR', 'open', path);
        }

        if (truncate) await this.view.write(path, new Uint8Array());
        else if (create) await this.view.append(path, new Uint8Array());

        return new FileHandle(this, path, flags);
    }

    watch(path: PathLike, options?: any, listener?: (event: string, filename: string) => void) {
        if (typeof options === 'function') {
            listener = options;
            options = undefined;
        }

        const close = this.view.watch(path, event => {
            listener?.(
                event.type === 'change' ? 'change' : 'rename',
                event.path.slice(event.path.lastIndexOf('/') + 1)
            );
        });

        return {
            close,
            ref() { return this; },
            unref() { return this; }
        };
    }
}

export class FileHandle {
    private closed = false;

    constructor(private readonly fs: NodeFS, readonly path: string, readonly flags: string) { }

    private assertOpen() {
        if (this.closed) throw new VFSError('EBADF', 'filehandle', this.path, 'file handle is closed');
    }

    private assertReadable() {
        if (!this.flags.startsWith('r') && !this.flags.includes('+')) throw new VFSError('EBADF', 'read', this.path, 'file handle is not readable');
    }

    private assertWritable() {
        if (!this.flags.startsWith('w') && !this.flags.startsWith('a') && !this.flags.includes('+')) throw new VFSError('EBADF', 'write', this.path, 'file handle is not writable');
    }

    async readFile(options?: Encoding | { encoding?: Encoding } | null) {
        this.assertOpen();
        this.assertReadable();
        return this.fs.readFile(this.path, options as any) as Promise<string | Uint8Array>;
    }

    async writeFile(data: string | Uint8Array | ArrayBuffer | Blob, options?: Encoding | { encoding?: Encoding }) {
        this.assertOpen();
        this.assertWritable();

        if (this.flags.startsWith('a')) return this.fs.appendFile(this.path, data, options as any);
        return this.fs.writeFile(this.path, data, options as any);
    }

    async appendFile(data: string | Uint8Array | ArrayBuffer | Blob, options?: Encoding | { encoding?: Encoding }) {
        this.assertOpen();
        this.assertWritable();
        return this.fs.appendFile(this.path, data, options as any);
    }

    async stat() {
        this.assertOpen();
        return this.fs.stat(this.path) as Promise<Stats>;
    }

    async close() {
        this.closed = true;
    }
}
