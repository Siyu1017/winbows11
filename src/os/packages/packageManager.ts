import path from "../fs/path";
import type { NodeFS } from "../fs/nodeFs";
import { loadPackage } from "./loader";
import { getPackageInstallRoot, installPackage, uninstallPackage } from "./installer";
import { PackageRegistry } from "./packageRegistry";
import type { PackageRegistryEntry, InstalledPackageVerification, PackageType, PackageInstallProgressHandler, PackageRelease } from "./types";
import { verifyInstalledPackage } from "./verifier";
import { PackageReader } from "./packageReader";
import { PACKAGE_NAME_RE } from "../../shared/packages/constants";
import { isNewerRelease } from "./packageVersion";
import { isRequiredSystemPackage } from "./requiredSystemPackages";

const PACKAGE_ROOTS: Array<{
    root: string;
    packageType: PackageType;
}> = [{
    root: "C:/Winbows/SystemApps",
    packageType: "system"
}, {
    root: "C:/ProgramData/Packages",
    packageType: "application"
}];

interface DiscoveredPackage {
    name: string;
    displayName: string;
    version: string;
}

async function readInstalledManifest(fs: NodeFS, packageRoot: string): Promise<DiscoveredPackage | null> {
    const manifestPath = path.join(packageRoot, "manifest.json");
    if (!await fs.exists(manifestPath)) {
        return null;
    }

    try {
        const raw = await fs.readFile(manifestPath, "utf8");
        const manifest: unknown = JSON.parse(raw);
        if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
            return null;
        }

        const value = manifest as Record<string, unknown>;
        if (value.schemaVersion !== 1 ||
            typeof value.name !== "string" || !PACKAGE_NAME_RE.test(value.name) ||
            typeof value.version !== "string" || !value.version ||
            typeof value.displayName !== "string"
        ) {
            return null;
        }

        return {
            name: value.name,
            displayName: value.displayName,
            version: value.version
        };
    } catch {
        return null;
    }
}

export class PackageManager {
    readonly registry: PackageRegistry;
    private readonly mutations = new Map<string, Promise<unknown>>();
    private readonly packageChanges = new EventTarget();

    constructor(private readonly fs: NodeFS) {
        this.registry = new PackageRegistry(fs);
    }

    async initialize(): Promise<void> {
        await this.registry.load();
        await this.reconcile();
    }

    onPackageChange(name: string, listener: (installed: boolean) => void): () => void {
        const relay = (event: Event) => listener((event as CustomEvent<boolean>).detail);
        this.packageChanges.addEventListener(name, relay);
        return () => this.packageChanges.removeEventListener(name, relay);
    }

    private async mutate<T>(name: string, operation: () => Promise<T>): Promise<T> {
        const previous = this.mutations.get(name);
        const pending = Promise.resolve(previous).catch(() => {}).then(operation);
        this.mutations.set(name, pending);
        try {
            return await pending;
        } finally {
            if (this.mutations.get(name) === pending) this.mutations.delete(name);
        }
    }

    async install(packageUrl: string, onProgress?: PackageInstallProgressHandler, expected?: PackageRelease): Promise<PackageRegistryEntry> {
        const pkg = await loadPackage(packageUrl, onProgress, expected);
        return this.mutate(pkg.metadata.name, async () => {
            const current = await this.registry.get(pkg.metadata.name);
            if (current) {
                const location = await this.getInstalledLocation(current.name);
                if (location.packageType !== pkg.packageType) {
                    throw new Error(`Package type mismatch for install: ${current.name}`);
                }
            }
            const result = await installPackage(this.fs, pkg, installed => this.registry.register(installed), onProgress);
            this.packageChanges.dispatchEvent(new CustomEvent(pkg.metadata.name, { detail: true }));
            return result;
        });
    }

    async update(
        packageUrl: string,
        onProgress?: PackageInstallProgressHandler,
        expected?: PackageRelease,
        signal?: AbortSignal
    ): Promise<PackageRegistryEntry> {
        const pkg = await loadPackage(packageUrl, onProgress, expected, signal);
        const name = pkg.metadata.name;

        return this.mutate(name, async () => {
            const installed = await this.registry.get(name);
            if (!installed) throw new Error(`Package is not installed: ${name}`);

            const location = await this.getInstalledLocation(name);
            if (location.packageType !== pkg.packageType) {
                throw new Error(`Package type mismatch for update: ${name}`);
            }

            if (expected && !isNewerRelease(expected, installed.version, location.archiveSha256)) {
                throw new Error(`${name} is already up to date`);
            }

            const result = await installPackage(this.fs, pkg, installed => this.registry.register(installed), onProgress);
            this.packageChanges.dispatchEvent(new CustomEvent(name, { detail: true }));
            return result;
        });
    }

    async uninstall(name: string): Promise<boolean> {
        if (isRequiredSystemPackage(name)) {
            throw new Error(`${name} is required by Winbows and cannot be uninstalled.`);
        }
        return this.mutate(name, async () => {
            if (!await this.registry.has(name)) return false;

            const { packageType } = await this.getInstalledLocation(name);
            const removed = await uninstallPackage(this.fs, name, packageType, () => this.registry.unregister(name, packageType === "system"));
            if (removed) this.packageChanges.dispatchEvent(new CustomEvent(name, { detail: false }));
            return removed;
        });
    }

    async getInstalledLocation(name: string): Promise<{ root: string; packageType: PackageType; archiveSha256: string | null }> {
        try {
            const reader = await PackageReader.open(this.fs, name);
            return { root: reader.root, packageType: reader.packageType, archiveSha256: reader.metadata.archive.sha256 };
        } catch {
            // Older installations can have a manifest but no verified receipt.
            const matches = [];
            for (const { packageType } of PACKAGE_ROOTS) {
                const root = getPackageInstallRoot(name, packageType);
                if ((await readInstalledManifest(this.fs, root))?.name === name) {
                    matches.push({ root, packageType, archiveSha256: null });
                }
            }

            if (matches.length === 1) return matches[0];
            throw new Error(`Cannot determine installed package location: ${name}`);
        }
    }

    async get(name: string): Promise<PackageRegistryEntry | null> {
        return this.registry.get(name);
    }

    async has(name: string): Promise<boolean> {
        return this.registry.has(name);
    }

    async list(): Promise<PackageRegistryEntry[]> {
        return this.registry.list();
    }

    async reconcile(): Promise<PackageRegistryEntry[]> {
        await this.registry.load();

        const discovered = new Map<string, DiscoveredPackage>();
        for (const { root, packageType } of PACKAGE_ROOTS) {
            if (!await this.fs.exists(root)) {
                continue;
            }

            const names = await this.fs.readdir(root) as string[];
            for (const name of names) {
                if (!PACKAGE_NAME_RE.test(name)) {
                    continue;
                }

                const packageRoot = path.join(root, name);
                try {
                    const stat = await this.fs.stat(packageRoot);
                    if (!stat || !stat.isDirectory()) {
                        continue;
                    }
                } catch (error) {
                    continue;
                }

                const manifest = await readInstalledManifest(this.fs, packageRoot);
                if (!manifest || manifest.name !== name) {
                    continue;
                }

                const expectedRoot = getPackageInstallRoot(manifest.name, packageType);
                if (path.normalize(expectedRoot) !== path.normalize(packageRoot)) {
                    continue;
                }

                discovered.set(manifest.name, manifest);
            }
        }

        const registered = await this.registry.list();

        for (const entry of registered) {
            if (!discovered.has(entry.name)) {
                await this.registry.unregister(entry.name);
            }
        }

        for (const pkg of discovered.values()) {
            const current = await this.registry.get(pkg.name);
            if (!current || current.version !== pkg.version) {
                await this.registry.register(pkg);
            }
        }

        return this.registry.list();
    }

    async verify(name: string): Promise<InstalledPackageVerification> {
        return verifyInstalledPackage(this.fs, name);
    }

    async requireTrustedSystemPackage(name: string): Promise<InstalledPackageVerification> {
        const installed = await this.registry.has(name);
        if (!installed) {
            throw new Error(`Package is not installed: ${name}`);
        }

        const verification = await this.verify(name);
        if (!verification.valid || !verification.trusted || verification.role !== "system") {
            throw new Error(`System package trust verification failed: ${name}`);
        }

        return verification;
    }

    async readSystemPackageFile(name: string, file: string): Promise<Uint8Array> {
        const reader = await this.openSystemPackage(name);
        return reader.readFile(file);
    }

    async readSystemPackageText(name: string, file: string): Promise<string> {
        const reader = await this.openSystemPackage(name);
        return reader.readText(file);
    }

    async isTrustedSystemPackage(name: string): Promise<boolean> {
        try {
            const verification = await this.verify(name);

            return verification.valid &&
                verification.trusted &&
                verification.role === "system";
        } catch {
            return false;
        }
    }

    async openPackage(name: string): Promise<PackageReader> {
        if (!await this.registry.has(name)) {
            throw new Error(`Package is not installed: ${name}`);
        }

        return PackageReader.open(this.fs, name);
    }

    async openSystemPackage(name: string): Promise<PackageReader> {
        if (!await this.registry.has(name)) {
            throw new Error(`Package is not installed: ${name}`);
        }

        return PackageReader.openSystem(this.fs, name);
    }
}
