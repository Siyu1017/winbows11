import { getKnownFolders } from "../users/userProfile";
import path from "../fs/path";
import { STORE_PACKAGE_NAME } from "../../shared/packages/constants";
import { createFileURL } from "../fs/fileUrl";
import type { NodeFS } from "../fs/nodeFs";
import { Link } from "../system/link";
import type { ApplicationCatalog, ApplicationInfo } from "./applicationCatalog";
import type { PackageManager } from "./packageManager";
import { isNewerRelease } from "./packageVersion";
import { FILE_EXPLORER_PACKAGE_NAME, isRequiredSystemPackage } from "./requiredSystemPackages";
import { fetchStoreCatalog, type StoreRelease } from "./storeCatalog";
import type { PackageInstallProgressHandler, PackageType } from "./types";

interface StoreApp {
    name: string;
    displayName: string;
    packageType: PackageType | null;
    iconUrl: string | null;
    installedVersion: string | null;
    availableVersion: string | null;
    updateAvailable: boolean;
    canOpen: boolean;
    canOpenFolder: boolean;
    canUninstall: boolean;
}

function shortcutCommand(entryPath: string): string {
    return `"${entryPath.replaceAll('"', '\\"')}"`;
}

export function createPackageStoreAPI(
    fs: NodeFS,
    manager: PackageManager,
    catalog: ApplicationCatalog,
    launchPackage: (name: string, argv?: string[]) => Promise<unknown>
) {
    const busy = new Set<string>();

    async function change(name: string, operation: () => Promise<void>): Promise<void> {
        if (busy.has(name)) throw new Error(`An operation is already in progress for ${name}.`);
        busy.add(name);
        try {
            await operation();
        } finally {
            busy.delete(name);
        }
    }

    async function getRelease(name: string): Promise<StoreRelease> {
        const release = (await fetchStoreCatalog()).get(name);
        if (!release) throw new Error(`${name} is unavailable in the Store catalog.`);
        return release;
    }

    async function syncShortcut(previous: ApplicationInfo | null, current: ApplicationInfo | null, create: boolean) {
        const name = (previous ?? current)?.packageName;
        if (!name) return;

        const shortcutPath = path.join(getKnownFolders().Desktop, `${name}.link`);
        if (await fs.exists(shortcutPath)) {
            if (!previous) return;
            const shortcut = await Link.open(shortcutPath).catch(() => null);
            if (shortcut?.command !== previous.entryPath && shortcut?.command !== shortcutCommand(previous.entryPath)) return;
            if (!current) {
                await fs.rm(shortcutPath, { force: true });
                return;
            }
        } else if (!create) {
            return;
        }

        if (current) {
            await Link.create(shortcutPath, {
                command: shortcutCommand(current.entryPath),
                name: current.displayName,
                icon: { path: current.iconPath, index: 0 }
            });
        }
    }

    function install(name: string, onProgress?: PackageInstallProgressHandler): Promise<void> {
        return change(name, async () => {
            if (await manager.has(name)) throw new Error(`${name} is already installed.`);
            const release = await getRelease(name);
            await manager.install(release.url, onProgress, release);
            await catalog.refresh();
            await syncShortcut(null, catalog.get(name), name !== STORE_PACKAGE_NAME).catch(console.error);
        });
    }

    const api = Object.freeze({
        async list(): Promise<{ apps: StoreApp[]; catalogError: string | null }> {
            const remote = fetchStoreCatalog().then(releases => ({ releases, error: null }), error => ({
                releases: new Map<string, StoreRelease>(),
                error: error instanceof Error ? error.message : String(error)
            }));
            await catalog.refresh();
            const installed = await manager.list();
            const { releases, error } = await remote;
            const explorerAvailable = catalog.get(FILE_EXPLORER_PACKAGE_NAME) !== null;
            const apps: StoreApp[] = await Promise.all(installed.map(async entry => {
                const app = catalog.get(entry.name);
                const release = releases.get(entry.name);
                const legacy = app ? null : await manager.getInstalledLocation(entry.name).catch(() => null);
                const packageType = app?.packageType ?? legacy?.packageType ?? null;
                const iconUrl = app ? await createFileURL(fs, app.iconPath).catch(() => null) : null;
                return {
                    name: entry.name,
                    displayName: app?.displayName || entry.displayName || release?.displayName || entry.name,
                    packageType,
                    iconUrl: iconUrl ?? release?.iconUrl ?? null,
                    installedVersion: entry.version,
                    availableVersion: release?.version ?? null,
                    updateAvailable: Boolean(release && release.packageType === packageType &&
                        (packageType === "system"
                            ? release.version !== entry.version || release.archiveSha256 !== (app?.archiveSha256 ?? null)
                            : isNewerRelease(release, entry.version, app?.archiveSha256 ?? null))),
                    canOpen: app !== null,
                    canOpenFolder: explorerAvailable && Boolean(app || legacy),
                    canUninstall: !isRequiredSystemPackage(entry.name)
                };
            }));
            const installedNames = new Set(installed.map(app => app.name));
            for (const release of releases.values()) {
                if (installedNames.has(release.name)) continue;
                apps.push({
                    name: release.name,
                    displayName: release.displayName,
                    packageType: release.packageType,
                    iconUrl: release.iconUrl,
                    installedVersion: null,
                    availableVersion: release.version,
                    updateAvailable: false,
                    canOpen: false,
                    canOpenFolder: false,
                    canUninstall: false
                });
            }
            return { apps, catalogError: error };
        },

        install,

        update(name: string, onProgress?: PackageInstallProgressHandler): Promise<void> {
            return change(name, async () => {
                const release = await getRelease(name);
                const previous = catalog.get(name);
                await manager.update(release.url, onProgress, release);
                await catalog.refresh();
                await syncShortcut(previous, catalog.get(name), false).catch(console.error);
            });
        },

        uninstall(name: string): Promise<void> {
            return change(name, async () => {
                const previous = catalog.get(name);
                if (!await manager.uninstall(name)) throw new Error(`${name} is already uninstalled.`);
                await catalog.refresh();
                await syncShortcut(previous, null, false).catch(console.error);
            });
        },

        async open(name: string): Promise<void> {
            await launchPackage(name);
        },

        async openFolder(name: string): Promise<void> {
            if (!await manager.has(name)) throw new Error(`${name} is no longer installed.`);
            const { root } = await manager.getInstalledLocation(name);
            await launchPackage(FILE_EXPLORER_PACKAGE_NAME, [`--path=${root}`]);
        }
    });

    return api;
}
