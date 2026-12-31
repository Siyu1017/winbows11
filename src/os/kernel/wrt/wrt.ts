import path from "../../fs/path";
import { initializeSystemFS } from "../../fs/systemFs";
import type { NodeFS } from "../../fs/nodeFs";
import { Process, type ProcessOptions, type StdioTTY } from "./process";
import * as utils from "../../../shared/utils";
import Console from "../../../lib/devtool/dist/console";
import raiseBSOD from "../../errors/raiseBSOD.js";
import SystemInformation from "../../runtime/systemInformation";
import ModuleManager from "../../moduleManager.js";
import { stat } from "../../runtime/systemState.js";
import Logger from "../../runtime/logger.js";
import { WinbowsDebugLog } from "../../runtime/debugLog.js";
import { serializeLogValue } from "../../runtime/logSerialization.js";
import { child_process } from "./lib/child_process";
import _process from "./lib/process.js";
import { createDefaultWRTModuleLoader } from "./moduleLoader";
import { createPackageModuleLoader } from "./packageModuleLoader";
import { getManagedPackageFile, isVerifiedWRTFileSource, readWRTFileSource, resolveWRTPath, type WRTFileSource } from "./wrtFileSource";
import type { WRTModuleLoader, WRTModuleResolveContext } from "./moduleLoader";
import type { PackageReader } from "../../packages/packageReader";
import { createRuntimeLocalization } from "../../i18n/runtimeLocalization";
import minimist from "minimist";

type WRTType = "cli" | "gui";

interface WRTOptions {
    allowedConsoleOutput?: boolean;
    keepAlive?: boolean;
    withConsoleWindow?: boolean;
}

interface WRTProcessOptions extends Pick<ProcessOptions,
    'cwd' | 'name' | 'type' | 'ppid' | 'user' | 'env' | 'isTTY' | 'stdin' | 'stdout' | 'stderr'> {
    shellCwd?: string;
    shellEnv?: Record<string, string>;
    terminal?: StdioTTY | 'auto';
}

interface WRTConstructorOptions {
    code?: string;
    __filename?: string;
    __dirname?: string;
    options?: WRTOptions;
    argv?: string[];
    type?: WRTType;
    runInBackground?: boolean;
    icon?: string;
    parentProcess?: Process;
    processOptions?: WRTProcessOptions;
    moduleLoader?: WRTModuleLoader;
    packageReader?: PackageReader;
    fileSource?: WRTFileSource;
}

interface WRTModule {
    exports: any;
}

interface WRTRuntimeHeader {
    type?: WRTType;
    runInBackground?: boolean;
    withConsoleWindow?: boolean;
    icon?: string;
}

interface WRTRequireContext {
    dirname?: string;
    parentURL?: string;
}

interface WRTEvaluationResult {
    evaluation: unknown;
    ctx: Record<string, any>;
    module: WRTModule;
}

interface WRTMainResult {
    exitCode: number;
    evaluation: unknown;
    error?: string;
}

const logger = new Logger({
    module: "WRT"
});

const EventEmitter = utils.EventEmitter as new (...args: any[]) => any;

class WRTTaskList extends EventEmitter {
    private readonly tasks = new Map<string, WRT>();

    add(id: string, task: WRT): void {
        this.tasks.set(id, task);
        this._emit("add", { id, task });
    }

    remove(id: string): void {
        this.tasks.delete(id);
        this._emit("remove", { id });
    }

    update(id: string, key: string, value: unknown): void {
        const task = this.tasks.get(id);
        if (!task) {
            return;
        }

        (task as any)[key] = value;
        this._emit("update", { id, key, value });
    }

    get(id: string): WRT | undefined {
        return this.tasks.get(id);
    }

    list(): IterableIterator<string> {
        return this.tasks.keys();
    }
}

class RuntimeTimers {
    private readonly timeouts = new Map<string, ReturnType<typeof setTimeout>>();
    private readonly intervals = new Map<string, ReturnType<typeof setInterval>>();

    readonly setTimeout = (fn: (...args: any[]) => void, delay?: number, ...args: any[]): string => {
        const id = utils.randomID(12);
        const handle = setTimeout(() => {
            this.timeouts.delete(id);
            fn(...args);
        }, delay);

        this.timeouts.set(id, handle);
        return id;
    };

    readonly clearTimeout = (id: string): void => {
        const handle = this.timeouts.get(id);
        if (!handle) {
            return;
        }

        clearTimeout(handle);
        this.timeouts.delete(id);
    };

    readonly setInterval = (fn: (...args: any[]) => void, delay?: number, ...args: any[]): string => {
        const id = utils.randomID(12);
        const handle = setInterval(fn, delay, ...args);

        this.intervals.set(id, handle);
        return id;
    };

    readonly clearInterval = (id: string): void => {
        const handle = this.intervals.get(id);
        if (!handle) {
            return;
        }

        clearInterval(handle);
        this.intervals.delete(id);
    };

    clearAll(): void {
        for (const handle of this.timeouts.values()) {
            clearTimeout(handle);
        }

        for (const handle of this.intervals.values()) {
            clearInterval(handle);
        }

        this.timeouts.clear();
        this.intervals.clear();
    }
}

class RuntimeFileSystemManager {
    private readonly objects = new Map<unknown, any>();

    add(caller: unknown, fs: any): void {
        if (!this.objects.has(caller)) {
            this.objects.set(caller, fs);
        }
    }

    remove(caller: unknown): void {
        const fs = this.objects.get(caller);
        if (!fs) {
            return;
        }

        try {
            fs.quit?.();
        } catch (error) {
            raiseBSOD(error);
        }

        this.objects.delete(caller);
    }

    removeAll(): void {
        for (const fs of this.objects.values()) {
            try {
                fs.quit?.();
            } catch (error) {
                raiseBSOD(error);
            }
        }

        this.objects.clear();
    }
}

function parseRuntimeHeader(code: string): WRTRuntimeHeader {
    const firstLine = code.split("\n")[0] ?? "";
    if (!firstLine.startsWith("//!")) {
        return {};
    }

    const headerString = firstLine.slice(3).trim();
    const headers: Record<string, string | undefined> = {};

    for (const item of headerString.split("&")) {
        const index = item.indexOf("=");

        if (index === -1) {
            headers[item.toUpperCase()] = undefined;
        } else {
            headers[item.slice(0, index).toUpperCase()] = item.slice(index + 1);
        }
    }

    if (!headers.$RTH) {
        return {};
    }

    const value: unknown = JSON.parse(headers.$RTH);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        return {};
    }

    const header = value as Record<string, unknown>;

    return {
        type: header.type === "gui" ? "gui" : header.type === "cli" ? "cli" : undefined,
        runInBackground: typeof header.runInBackground === "boolean" ? header.runInBackground : undefined,
        withConsoleWindow: typeof header.withConsoleWindow === "boolean" ? header.withConsoleWindow : undefined,
        icon: typeof header.icon === "string" ? header.icon : undefined
    };
}

const runtimeEvents = new EventEmitter();
const tasklist = new WRTTaskList();

class WRT extends EventEmitter {
    static on(event: string, callback: (...args: any[]) => void): void {
        runtimeEvents.on(event, callback);
    }

    static off(event: string, callback: (...args: any[]) => void): void {
        runtimeEvents.off(event, callback);
    }

    readonly runtimeId: string;
    readonly apis: Record<string, unknown> = {};
    readonly options: Required<WRTOptions>;
    readonly process: any;
    readonly packageReader?: PackageReader;
    readonly packageName?: string;

    __filename: string;
    __dirname: string;
    icon?: string;
    type: WRTType;
    runInBackground: boolean;
    title: string;
    alive = true;

    private readonly entrySource: string;
    private readonly moduleLoader: WRTModuleLoader;
    private readonly defaultModuleLoader: WRTModuleLoader;
    private readonly modules = new Map<string, WRTModule>();
    private readonly timers = new RuntimeTimers();
    private readonly filesystemManager = new RuntimeFileSystemManager();
    private readonly debugConsole = new Console();
    private readonly proxyConsole: any;
    private readonly processFSPromise: Promise<NodeFS>;
    private processFS?: NodeFS;
    private readonly localization: ReturnType<typeof createRuntimeLocalization>;

    constructor({
        code = "",
        __filename,
        __dirname,
        options = {},
        argv = [],
        type,
        runInBackground,
        icon,
        parentProcess,
        processOptions = {},
        moduleLoader,
        packageReader,
        fileSource
    }: WRTConstructorOptions = {}) {
        super();

        if (typeof code !== "string") {
            throw new TypeError(`WRT code must be a string, got ${Object.prototype.toString.call(code)}`);
        }

        const parentCwd = parentProcess?.cwd();
        const explicitCwd = processOptions.cwd && parentCwd
            ? resolveWRTPath(processOptions.cwd, parentCwd)
            : processOptions.cwd;
        const filename = __filename ?? fileSource?.filename;
        const resolvedFilename = filename && resolveWRTPath(filename, __dirname ?? explicitCwd ?? processOptions.shellCwd ?? parentCwd ?? "C:/");
        const managed = resolvedFilename && getManagedPackageFile(resolvedFilename);
        if (fileSource && (!resolvedFilename || !isVerifiedWRTFileSource(fileSource, resolvedFilename, code))) {
            throw new Error(`WRT file source does not match verified source: ${filename}`);
        }
        if (managed && !fileSource?.packageReader) {
            throw new Error(`Managed package execution requires verified file source: ${resolvedFilename}`);
        }
        if (packageReader && packageReader !== fileSource?.packageReader) {
            throw new Error("Managed package execution requires its verified package context");
        }

        this.entrySource = code;
        this.runtimeId = utils.randomID(12);
        this.runtimeId = this.runtimeId;
        this.packageReader = fileSource?.packageReader ?? undefined;
        this.packageName = this.packageReader?.name;

        if (resolvedFilename) {
            this.__filename = fileSource?.filename ?? resolvedFilename;
            this.__dirname = fileSource?.dirname ?? (__dirname || path.dirname(this.__filename));
        } else {
            this.__filename = `C:/wrt/snippets/anonymous_${this.runtimeId}`;
            this.__dirname = "C:/";
        }

        this.icon = icon;

        const runtimeHeader = parseRuntimeHeader(code);

        this.type = type ?? runtimeHeader.type ?? "cli";
        const terminal = processOptions.terminal;
        this.runInBackground = runInBackground ?? runtimeHeader.runInBackground ??
            (terminal === undefined || terminal === 'auto');

        if (this.type === "gui") {
            this.runInBackground = false;
        }

        const terminalTTY = terminal === 'auto' ? (!this.runInBackground ? true : undefined) :
            terminal && { ...terminal, stdin: !this.runInBackground && terminal.stdin };

        // File and package loads can finish after shutdown has started.
        if (stat.get("Kernel.WRT.available") !== true) {
            throw Object.assign(new Error("WRT is unavailable"), { code: "ERR_WRT_UNAVAILABLE" });
        }

        const process = new Process({
            cwd: explicitCwd ?? (this.type === 'cli' ? processOptions.shellCwd : undefined) ?? parentCwd ?? this.__dirname,
            name: processOptions.name ?? path.basename(this.__filename),
            type: processOptions.type ?? this.type,
            ppid: processOptions.ppid ?? (parentProcess as any)?.pid ?? 0,
            user: processOptions.user ?? parentProcess?.user,
            env: {
                // An explicit user starts with that user's defaults and the supplied environment.
                ...(processOptions.user ? undefined : parentProcess?.env),
                ...(this.type === 'cli' ? processOptions.shellEnv : undefined),
                ...processOptions.env
            },
            isTTY: processOptions.isTTY ?? (this.type === 'cli' ? terminalTTY : undefined),
            stdin: processOptions.stdin,
            stdout: processOptions.stdout,
            stderr: processOptions.stderr
        }) as any;

        process.on("change:title", (event: any) => {
            tasklist.update(this.runtimeId, "title", event.value);
            this._emit("change:process.title", {
                value: event.value,
                runtimeId: this.runtimeId
            });
        });

        if (this.type === "cli") {
            process.title = this.__filename;
        }

        this.process = new Proxy(process, {
            set: (target, property, value) => {
                if (property === "title") {
                    if (this.title !== value) {
                        this.title = value;
                        tasklist.update(this.runtimeId, "title", value);
                        this._emit("change:process.title", {
                            value,
                            runtimeId: this.runtimeId
                        });
                    }
                } else {
                    target[property] = value;
                }

                return true;
            }
        });

        this.process.argv.push(this.__filename);

        if (argv.length) {
            this.process.argv = this.process.argv.concat(argv);
        }

        this.process.args = minimist(this.process.argv);

        for (const [key, value] of Object.entries(this.process.args)) {
            if (typeof value === "string" && /(^".*"$)|(^'.*'$)/.test(value)) {
                this.process.args[key] = value.slice(1, -1);
            }
        }

        this.title = this.process.title;

        // Use the latest cwd when the view becomes available, then update it
        // synchronously so the next relative FS operation observes chdir().
        this.processFSPromise = initializeSystemFS().then(fs => {
            this.processFS = fs.fork(this.process.cwd());
            return this.processFS;
        });
        this.process.on("change:cwd", (event: { value: string }) => {
            this.processFS?.setCwd(event.value);
        });

        this.defaultModuleLoader = createDefaultWRTModuleLoader(async () => {
            return this.processFSPromise;
        });
        this.moduleLoader = this.packageReader ? createPackageModuleLoader(this.packageReader) : moduleLoader ?? this.defaultModuleLoader;

        this.localization = createRuntimeLocalization(this.packageReader, ModuleManager.get("PackageManager"));
        this.mountAPI({ name: "Localization", api: this.localization.api });
        this.installBuiltins();

        this.process.on("exit", () => {
            this.cleanup();
        });

        tasklist.add(this.runtimeId, this);

        runtimeEvents._emit("create", {
            runtimeId: this.runtimeId,
            __filename: this.__filename,
            __dirname: this.__dirname
        });

        if (runtimeHeader.icon && !this.icon) {
            void this.loadHeaderIcon(runtimeHeader.icon);
        }

        this.options = {
            allowedConsoleOutput: options.allowedConsoleOutput ?? true, // ?? SystemInformation.mode === "development",
            keepAlive: options.keepAlive ?? false,
            withConsoleWindow: options.withConsoleWindow ?? this.process.argv.includes('--with-console-window') ?? runtimeHeader.withConsoleWindow ?? false
        };

        this.proxyConsole = this.createConsoleProxy();

        if (this.options.withConsoleWindow) {
            void this.openConsoleWindow();
        }
    }

    async main(): Promise<WRTMainResult> {
        let phase = 'verify-entry-context';
        try {
            await this.packageReader?.assertCurrentReceipt();
            phase = 'evaluate-entry';
            const result = await this.evaluateModule(
                this.entrySource,
                this.__filename,
                this.__dirname
            );

            phase = 'process-exit';
            if (this.options.keepAlive) {
                if (!this.alive) {
                    return {
                        exitCode: this.process.exitCode ?? 0,
                        evaluation: result.evaluation ?? null
                    };
                }

                return await new Promise(resolve => {
                    this.process.once("exit", (code: number) => {
                        resolve({
                            exitCode: code ?? 0,
                            evaluation: result.evaluation ?? null
                        });
                    });
                });
            }

            await this.process.exit(0);

            return {
                exitCode: this.process.exitCode ?? 0,
                evaluation: result.evaluation ?? null
            };
        } catch (error) {
            WinbowsDebugLog.append({
                module: 'WRT', level: 'error', args: [
                    {
                        event: 'runtime-failed', phase, runtimeId: this.runtimeId, pid: this.process.pid,
                        packageName: this.packageName ?? null, version: this.packageReader?.metadata.version ?? null,
                        processType: this.type
                    },
                    serializeLogValue(error, { errorMessage: 'WRT execution failed' })
                ]
            });
            console.error(error);
            const message = error instanceof Error ? error.message : String(error);
            if (this.type === 'cli') this.process.stderr.write(message + "\n");
            await this.process.exit(1);

            return {
                exitCode: this.process.exitCode ?? 1,
                evaluation: null,
                error: message
            };
        }
    }

    async requireAsync(specifier: string, context: WRTRequireContext = {}): Promise<any> {
        const builtin = this.modules.get(specifier);
        if (builtin) {
            return builtin.exports;
        }

        const resolveContext: WRTModuleResolveContext = {
            dirname: context.dirname ?? this.__dirname,
            cwd: this.process.cwd(),
            parentURL: context.parentURL ?? this.__filename
        };

        const managedParent = getManagedPackageFile(resolveWRTPath(resolveContext.parentURL, resolveContext.cwd));
        // An unmanaged runtime may import an authenticated package module, but
        // that module's own imports must still remain inside its package root.
        const loader = managedParent && !this.packageReader ? this.defaultModuleLoader : this.moduleLoader;
        let resolved = await loader.resolve(specifier, resolveContext);
        const filename = resolveWRTPath(resolved.id, resolveWRTPath(resolveContext.dirname, resolveContext.cwd));
        const managedModule = getManagedPackageFile(filename);
        if (managedModule) resolved = { id: filename };
        const cached = this.modules.get(resolved.id);
        if (cached) {
            return cached.exports;
        }

        // Custom loaders are permitted for unmanaged modules. A managed path
        // always uses the package-aware loader, irrespective of its resolver.
        const sourceLoader = managedModule && !this.packageReader ? this.defaultModuleLoader : loader;
        const loaded = await sourceLoader.load(resolved, {
            dirname: path.dirname(resolved.id),
            cwd: this.process.cwd(),
            parentURL: resolveContext.parentURL
        });

        if (loaded.format === "builtin") {
            const module: WRTModule = {
                exports: loaded.exports
            };

            this.modules.set(resolved.id, module);
            return module.exports;
        }

        const result = await this.evaluateModule(
            loaded.source,
            resolved.id,
            path.dirname(resolved.id)
        );
        this.modules.set(resolved.id, result.module);

        return result.module.exports;
    }

    mountAPI({ name, api }: { name: string; api: unknown }): void {
        if (Object.prototype.hasOwnProperty.call(this.apis, name)) {
            throw new Error(`API ${name} already exists`);
        }
        this.apis[name] = api;
    }

    unmountAPI(name: string): void {
        delete this.apis[name];
    }

    kill(): void {
        if (!this.alive) {
            return;
        }
        this.process.exit(0);
    }

    private installBuiltins(): void {
        const childProcessModule: WRTModule = {
            exports: child_process(this.process, async ({
                file,
                args,
                cwd,
                env,
                parent,
                stdin,
                stdout,
                stderr
            }) => {
                const childFS = (await initializeSystemFS()).fork(cwd);
                const source = await readWRTFileSource(childFS, file, cwd);

                return new WRT({
                    code: source.code,
                    __filename: source.filename,
                    fileSource: source,
                    argv: args,
                    type: "cli",
                    parentProcess: parent,
                    processOptions: {
                        cwd,
                        // spawn captured the environment before loading the entry file.
                        user: parent.user,
                        env,
                        stdin,
                        stdout,
                        stderr,
                        ppid: parent.pid,
                        type: "cli"
                    }
                });
            })
        };

        const processModule: WRTModule = {
            exports: _process(this.process)
        };

        const fsModule: WRTModule = {
            exports: null
        };

        const fsPromisesModule: WRTModule = {
            exports: null
        };

        const pathModule: WRTModule = {
            exports: path
        };

        this.modules.set("child_process", childProcessModule);
        this.modules.set("node:child_process", childProcessModule);

        this.modules.set("process", processModule);
        this.modules.set("node:process", processModule);

        this.modules.set("fs", fsModule);
        this.modules.set("node:fs", fsModule);

        this.modules.set("fs/promises", fsPromisesModule);
        this.modules.set("node:fs/promises", fsPromisesModule);

        this.modules.set("path", pathModule);
        this.modules.set("node:path", pathModule);
    }

    private async evaluateModule(source: string, filename: string, dirname: string): Promise<WRTEvaluationResult> {
        const module: WRTModule = {
            exports: {}
        };

        const runtimeFS = await this.processFSPromise;
        await this.localization.ready();

        this.modules.get("fs")!.exports = runtimeFS;
        this.modules.get("fs/promises")!.exports = runtimeFS.promises;

        const ctx: Record<string, any> = {
            fs: runtimeFS,
            __filename: filename,
            __dirname: dirname,
            process: this.process,
            requireAsync: (specifier: string) => this.requireAsync(specifier, {
                dirname,
                parentURL: filename
            }),
            module,
            exports: module.exports,
            path,
            runtimeId: this.runtimeId,
            console: this.proxyConsole,
            setTimeout: this.timers.setTimeout,
            clearTimeout: this.timers.clearTimeout,
            setInterval: this.timers.setInterval,
            clearInterval: this.timers.clearInterval
        };

        Object.assign(ctx, this.apis);

        const fn = new Function(`return (async function(){with(this){\n${source}\n}\n});\n//# sourceURL=${filename.split('/').map(encodeURIComponent).join('/')}`)();
        const evaluation = await fn.call(ctx);

        return {
            evaluation,
            ctx,
            module
        };
    }

    private createConsoleProxy(): any {
        if (!this.options.allowedConsoleOutput) {
            return new Proxy({}, {
                get: () => () => { }
            });
        }

        return new Proxy(this.debugConsole.console, {
            get: (target, property) => {
                const targetValue = Reflect.get(target, property);
                const consoleValue = Reflect.get(console, property);

                if (typeof targetValue === "function") {
                    return (...args: any[]) => {
                        if (typeof consoleValue === "function") {
                            consoleValue.apply(console, args);
                        }
                        return targetValue.apply(target, args);
                    };
                }

                if (typeof consoleValue === "function") {
                    return (...args: any[]) => {
                        logger.warn(`console.${String(property)} is not supported in WRT Environment.`);
                        consoleValue.apply(console, args);
                    };
                }

                return targetValue;
            },
            set: () => false
        });
    }

    private async loadHeaderIcon(icon: string): Promise<void> {
        try {
            const iconPath = path.join(this.__dirname, icon);
            const fs = await this.processFSPromise;

            if (!await fs.exists(iconPath)) {
                return;
            }

            const data = await fs.readFile(iconPath);
            const buffer = new Uint8Array(data).buffer;
            const blob = new Blob([buffer]);

            this.icon = URL.createObjectURL(blob);
        } catch (error) {
            logger.warn(`Unable to set the icon ${icon}: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    private async openConsoleWindow(): Promise<void> {
        const file = "C:/Winbows/System32/internal/com.winbows.console/app.wrt";

        if (this.__filename === file) {
            return;
        }

        try {
            const System = ModuleManager.get("System");
            const pipeName = `kernel://winbows-console/${utils.randomID(64)}`;
            const ipc = System.processAPIs.IPC.listen(pipeName);
            const fs = await this.processFSPromise;
            const source = await readWRTFileSource(fs, file);

            const WRT = ModuleManager.get('WRT');
            const wrt = new WRT({
                code: source.code,
                __filename: file,
                fileSource: source,
                parentProcess: this.process,
                processOptions: { user: this.process.user, cwd: source.dirname },
                options: {
                    withConsoleWindow: false
                }
            });

            wrt.process.env.pipe = pipeName;
            void wrt.main();

            ipc.on("data", (event: any) => {
                if (event.data.type !== "ready") {
                    return;
                }

                ipc.send({
                    type: "data",
                    data: {
                        console: this.debugConsole,
                        runtimeId: this.runtimeId
                    }
                });

                setTimeout(() => {
                    ipc.close();
                });
            });
        } catch (error) {
            logger.warn(`Unable to open console window: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    private cleanup(): void {
        if (!this.alive) {
            return;
        }

        this.alive = false;

        tasklist.remove(this.runtimeId);
        this.timers.clearAll();
        this.filesystemManager.removeAll();
        this.localization.dispose();

        runtimeEvents._emit("close", {
            runtimeId: this.runtimeId,
            __filename: this.__filename,
            __dirname: this.__dirname
        });
    }
}

export type { WRT, WRTType, WRTOptions, WRTProcessOptions, WRTConstructorOptions, WRTModuleLoader, WRTModuleResolveContext, WRTModule, WRTRuntimeHeader, WRTRequireContext, WRTEvaluationResult, WRTMainResult, WRTTaskList };

export default function main() {
    stat.set("Kernel.WRT.available", true);
    ModuleManager.register("WRT", WRT, "original");
    ModuleManager.register("tasklist", tasklist, "original");
}
