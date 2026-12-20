import type { NodeFS } from "../../fs/nodeFs";
import path from "../../fs/path";
import ModuleManager from "../../moduleManager";
import type { PackageManager } from "../../packages/packageManager";
import type { PackageReader } from "../../packages/packageReader";
import { createPackageModuleLoader } from "./packageModuleLoader";
import type { WRTModuleLoader } from "./moduleLoader";
import type { StdioTTY, UserContext } from "./process";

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
}

export interface WRTPackageLaunchOptions extends WRTLaunchOptions {
    entry?: string;
}

export interface WRTPackageRuntime {
    runtime: any;
    reader: PackageReader;
}

export interface WRTFileSource {
    code: string;
    filename: string;
    dirname: string;
    packageReader: PackageReader | null;
    moduleLoader: WRTModuleLoader | null;
}

interface ResolvedPackageFile {
    packageName: string;
    relativePath: string;
    expectedType: "system" | "application";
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

    private resolvePackageFile(filename: string): ResolvedPackageFile | null {
        const roots = [
            {
                root: path.normalize("C:/Winbows/SystemApps"),
                expectedType: "system" as const
            }, {
                root: path.normalize("C:/ProgramData/Packages"),
                expectedType: "application" as const
            }
        ];

        for (const { root, expectedType } of roots) {
            const relative = path.relative(root, filename).replace(/\\/g, "/");
            if (!relative || relative === ".." || relative.startsWith("../") || path.isAbsolute(relative)) {
                continue;
            }

            const parts = relative.split("/").filter(Boolean);
            if (parts.length < 2) {
                throw new Error(`Invalid executable path inside package root: ${filename}`);
            }

            return {
                packageName: parts[0],
                relativePath: parts.slice(1).join("/"),
                expectedType
            };
        }

        return null;
    }

    createSource(options: WRTSourceLaunchOptions): any {
        if (typeof options.code !== "string") {
            throw new TypeError(`WRT code must be a string, got ${Object.prototype.toString.call(options.code)}`);
        }

        const Runtime = this.getRuntimeConstructor();
        const filename = options.filename;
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
            packageReader: options.packageReader
        });
    }

    async executeSource(options: WRTSourceLaunchOptions): Promise<any> {
        const runtime = this.createSource(options);
        return runtime.main();
    }

    async createFile(filename: string, options: WRTLaunchOptions = {}): Promise<any> {
        const source = await this.readFileSource(filename);

        return this.createSource({
            ...options,
            code: source.code,
            filename: source.filename,
            dirname: source.dirname,
            moduleLoader: source.moduleLoader ?? undefined,
            packageReader: source.packageReader ?? undefined
        });
    }

    async executeFile(filename: string, options: WRTLaunchOptions = {}): Promise<any> {
        const runtime = await this.createFile(filename, options);
        return runtime.main();
    }

    async createPackage(packageName: string, options: WRTPackageLaunchOptions = {}): Promise<WRTPackageRuntime> {
        const reader = await this.packageManager.openPackage(packageName);
        const entry = options.entry ?? reader.metadata.entry;
        const code = await reader.readText(entry);
        const filename = reader.resolve(entry);
        const moduleLoader = createPackageModuleLoader(reader);

        const runtime = this.createSource({
            ...options,
            code,
            filename,
            dirname: path.dirname(filename),
            moduleLoader,
            packageReader: reader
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
        filename = path.normalize(filename);

        const packageFile = this.resolvePackageFile(filename);
        if (packageFile) {
            const reader = await this.packageManager.openPackage(packageFile.packageName);
            if (reader.packageType !== packageFile.expectedType) {
                throw new Error(`Package type does not match managed package root: ${packageFile.packageName}`);
            }
            return reader.readText(packageFile.relativePath);
        }

        return this.fs.readFile(filename, "utf8");
    }

    async readFileSource(filename: string): Promise<WRTFileSource> {
        filename = path.normalize(filename);

        const packageFile = this.resolvePackageFile(filename);
        if (packageFile) {
            const reader = await this.packageManager.openPackage(packageFile.packageName);
            if (reader.packageType !== packageFile.expectedType) {
                throw new Error(`Package type does not match managed package root: ${packageFile.packageName}`);
            }

            return {
                code: await reader.readText(packageFile.relativePath),
                filename,
                dirname: path.dirname(filename),
                packageReader: reader,
                moduleLoader: createPackageModuleLoader(reader)
            };
        }

        return {
            code: await this.fs.readFile(filename, "utf8"),
            filename,
            dirname: path.dirname(filename),
            packageReader: null,
            moduleLoader: null
        };
    }
}
