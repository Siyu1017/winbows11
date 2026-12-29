import type { NodeFS } from "../../fs/nodeFs";
import path from "../../fs/path";
import ModuleManager from "../../moduleManager";
import type { PackageManager } from "../../packages/packageManager";
import type { PackageReader } from "../../packages/packageReader";
import type { WRTModuleLoader } from "./moduleLoader";
import type { StdioTTY, UserContext } from "./process";
import { readPackageWRTFileSource, readWRTFileSource, resolveWRTPath, type WRTFileSource } from "./wrtFileSource";

export type { WRTFileSource } from "./wrtFileSource";

export interface WRTLaunchOptions {
    argv?: string[];
    env?: Record<string, string | undefined>;
    cwd?: string;
    shellCwd?: string;
    shellEnv?: Record<string, string>;
    user?: UserContext;
    ppid?: number;
    keepAlive?: boolean;
    allowedConsoleOutput?: boolean;
    terminal?: StdioTTY | 'auto';
}

export interface WRTSourceLaunchOptions extends WRTLaunchOptions {
    code: string;
    filename?: string;
    dirname?: string;
    moduleLoader?: WRTModuleLoader;
    packageReader?: PackageReader;
    fileSource?: WRTFileSource;
}

export interface WRTPackageLaunchOptions extends WRTLaunchOptions {
    entry?: string;
}

export interface WRTPackageRuntime {
    runtime: any;
    reader: PackageReader;
}

export class WRTLauncher {
    constructor(private readonly fs: NodeFS, private readonly packageManager: PackageManager) { }

    private getRuntimeConstructor(): any {
        const Runtime = ModuleManager.get("WRT");
        if (typeof Runtime !== "function") {
            throw new Error("WRT is not registered");
        }

        return Runtime;
    }

    createSource(options: WRTSourceLaunchOptions): any {
        if (typeof options.code !== "string") {
            throw new TypeError(`WRT code must be a string, got ${Object.prototype.toString.call(options.code)}`);
        }

        const Runtime = this.getRuntimeConstructor();
        const filename = options.filename ? resolveWRTPath(options.filename, options.dirname ?? options.cwd ?? options.shellCwd ?? "C:/") : options.fileSource?.filename;
        const dirname = options.dirname ?? (filename ? path.dirname(filename) : undefined);

        return new Runtime({
            code: options.code,
            __filename: filename,
            __dirname: dirname,
            argv: options.argv,
            options: {
                keepAlive: options.keepAlive,
                allowedConsoleOutput: options.allowedConsoleOutput
            },
            processOptions: {
                cwd: options.cwd,
                shellCwd: options.shellCwd,
                shellEnv: options.shellEnv,
                user: options.user,
                ppid: options.ppid,
                env: options.env,
                terminal: options.terminal
            },
            moduleLoader: options.moduleLoader,
            packageReader: options.packageReader,
            fileSource: options.fileSource
        });
    }

    async executeSource(options: WRTSourceLaunchOptions): Promise<any> {
        const runtime = this.createSource(options);
        return runtime.main();
    }

    async createFile(filename: string, options: WRTLaunchOptions = {}): Promise<any> {
        const source = await this.readFileSource(filename, options.cwd ?? options.shellCwd);

        return this.createSource({
            ...options,
            code: source.code,
            filename: source.filename,
            dirname: source.dirname,
            fileSource: source
        });
    }

    async executeFile(filename: string, options: WRTLaunchOptions = {}): Promise<any> {
        const runtime = await this.createFile(filename, options);
        return runtime.main();
    }

    async createPackage(packageName: string, options: WRTPackageLaunchOptions = {}): Promise<WRTPackageRuntime> {
        const reader = await this.packageManager.openPackage(packageName);
        const entry = options.entry ?? reader.metadata.entry;
        const filename = reader.resolve(entry);
        const source = await readPackageWRTFileSource(reader, filename);

        const runtime = this.createSource({
            ...options,
            code: source.code,
            filename,
            dirname: path.dirname(filename),
            fileSource: source
        });

        return {
            runtime,
            reader
        };
    }

    async executePackage(packageName: string, options: WRTPackageLaunchOptions = {}): Promise<any> {
        const { runtime } = await this.createPackage(packageName, options);
        return runtime.main();
    }

    async readFile(filename: string): Promise<string> {
        return (await this.readFileSource(filename)).code;
    }

    async readFileSource(filename: string, cwd = "C:/"): Promise<WRTFileSource> {
        return readWRTFileSource(this.fs, filename, cwd, name => this.packageManager.openPackage(name));
    }
}
