import path from "../fs/path";
import type { AppType, PackageType } from "./types";
import type { PackageManager } from "./packageManager";

export interface ApplicationInfo {
    packageName: string;
    packageType: PackageType;
    displayName: string;
    version: string;
    type: AppType;
    root: string;
    entry: string;
    entryPath: string;
    icon: string;
    iconPath: string;
    archiveSha256: string;
    commands: string[];
    protocols: string[];
    trusted: boolean;
}

export class ApplicationCatalog {
    private applications = new Map<string, ApplicationInfo>();
    private commands = new Map<string, ApplicationInfo[]>();
    private protocols = new Map<string, ApplicationInfo[]>();
    private refreshTail: Promise<void> = Promise.resolve();
    private readonly listeners = new Set<() => void>();

    constructor(private readonly packageManager: PackageManager) { }

    refresh(): Promise<void> {
        const refresh = this.refreshTail.catch(() => {}).then(() => this.rebuild());
        this.refreshTail = refresh;
        return refresh;
    }

    onChange(listener: () => void): void {
        this.listeners.add(listener);
    }

    private async rebuild(): Promise<void> {
        const applications = new Map<string, ApplicationInfo>();
        const commands = new Map<string, ApplicationInfo[]>();
        const protocols = new Map<string, ApplicationInfo[]>();

        for (const entry of await this.packageManager.list()) {
            let reader;

            try {
                reader = await this.packageManager.openPackage(entry.name);
            } catch {
                continue;
            }

            const metadata = reader.metadata;
            const app: ApplicationInfo = {
                packageName: reader.name,
                packageType: reader.packageType,
                displayName: metadata.displayName,
                version: metadata.version,
                type: metadata.type,
                root: reader.root,
                entry: metadata.entry,
                entryPath: reader.resolve(metadata.entry),
                icon: metadata.icon,
                iconPath: reader.resolve(metadata.icon),
                archiveSha256: metadata.archive.sha256,
                commands: [...(metadata.commands ?? [])],
                protocols: [...(metadata.protocols ?? [])],
                trusted: reader.trusted
            };

            applications.set(app.packageName, app);

            for (const command of app.commands) {
                const key = command.toLowerCase();
                const entries = commands.get(key) ?? [];
                entries.push(app);
                commands.set(key, entries);
            }

            for (const protocol of app.protocols) {
                const key = protocol.toLowerCase();
                const entries = protocols.get(key) ?? [];
                entries.push(app);
                protocols.set(key, entries);
            }
        }

        const changed = this.applications.size !== applications.size || [...applications.values()].some(app =>
            this.applications.get(app.packageName)?.archiveSha256 !== app.archiveSha256
        );
        this.applications = applications;
        this.commands = commands;
        this.protocols = protocols;
        if (changed) {
            for (const listener of this.listeners) listener();
        }
    }

    get(packageName: string): ApplicationInfo | null {
        return this.applications.get(packageName) ?? null;
    }

    list(): ApplicationInfo[] {
        return [...this.applications.values()];
    }

    resolveCommand(command: string): ApplicationInfo | null {
        return this.resolveUnique(this.commands, command, "command");
    }

    resolveProtocol(protocol: string): ApplicationInfo | null {
        return this.resolveUnique(this.protocols, protocol, "protocol");
    }

    findByPath(file: string): ApplicationInfo | null {
        const normalized = path.normalize(file);
        for (const app of this.applications.values()) {
            const relative = path.relative(app.root, normalized);
            if (relative === "" || (relative !== ".." &&
                !relative.startsWith("../") &&
                !relative.startsWith("..\\") &&
                !path.isAbsolute(relative))
            ) {
                return app;
            }
        }

        return null;
    }

    private resolveUnique(index: Map<string, ApplicationInfo[]>, value: string, kind: string): ApplicationInfo | null {
        const matches = index.get(value.toLowerCase()) ?? [];
        if (matches.length === 0) return null;
        if (matches.length > 1) {
            throw new Error(`Ambiguous application ${kind}: ${value} (${matches.map(app => app.packageName).join(", ")})`);
        }

        return matches[0];
    }
}

export interface PublicApplicationInfo {
    packageName: string;
    displayName: string;
    version: string;
    type: AppType;
    iconPath: string;
    commands: string[];
    protocols: string[];
}

export interface ApplicationCatalogAPI {
    get(packageName: string): PublicApplicationInfo | null;
    resolveCommand(command: string): PublicApplicationInfo | null;
    list(): PublicApplicationInfo[];
}

function createPublicApplicationInfo(app: ApplicationInfo | null): PublicApplicationInfo | null {
    if (!app) return null;

    return {
        packageName: app.packageName,
        displayName: app.displayName,
        version: app.version,
        type: app.type,
        iconPath: app.iconPath,
        commands: [...app.commands],
        protocols: [...app.protocols]
    };
}

export function createApplicationCatalogAPI(catalog: ApplicationCatalog): ApplicationCatalogAPI {
    return Object.freeze({
        get(packageName: string): PublicApplicationInfo | null {
            return createPublicApplicationInfo(catalog.get(packageName));
        },
        resolveCommand(command: string): PublicApplicationInfo | null {
            return createPublicApplicationInfo(catalog.resolveCommand(command));
        },
        list(): PublicApplicationInfo[] {
            return catalog.list().map(app => createPublicApplicationInfo(app)).filter((app): app is PublicApplicationInfo => app !== null);
        }
    });
}
