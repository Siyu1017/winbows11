import path from "../fs/path";
import type { NodeFS } from "../fs/nodeFs";
import { loadPackage } from "./loader";
import { getPackageInstallRoot, installPackage, uninstallPackage } from "./installer";
import { PackageRegistry } from "./packageRegistry";
import type { PackageRegistryEntry, InstalledPackageVerification, PackageType, PackageInstallProgressHandler } from "./types";
import { readVerifiedSystemPackageFile, readVerifiedSystemPackageText, verifyInstalledPackage } from "./verifier";
import { PackageReader } from "./packageReader";

const PACKAGE_NAME_RE = /^[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z][A-Za-z0-9_-]*){0,2}$/;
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

    constructor(private readonly fs: NodeFS) {
        this.registry = new PackageRegistry(fs);
    }

    async initialize(): Promise<void> {
        await this.registry.load();
        await this.reconcile();
    }

    async install(packageUrl: string, onProgress?: PackageInstallProgressHandler): Promise<PackageRegistryEntry> {
        const pkg = await loadPackage(packageUrl, onProgress);
        const installed = await installPackage(this.fs, pkg, onProgress);
        return this.registry.register(installed);
    }

    async update(packageUrl: string, onProgress?: PackageInstallProgressHandler): Promise<PackageRegistryEntry> {
        const pkg = await loadPackage(packageUrl, onProgress);
        const name = pkg.metadata.name;

        const registered = await this.registry.has(name);
        if (!registered) {
            throw new Error(`Package is not installed: ${name}`);
        }

        const verification = await this.verify(name);
        if (!verification.receiptValid || !verification.packageType) {
            throw new Error(`Cannot determine package identity for update: ${name}`);
        }

        if (verification.packageType !== pkg.packageType) {
            throw new Error(`Package type mismatch for update: ${name}`);
        }

        const installed = await installPackage(this.fs, pkg, onProgress);
        return this.registry.register(installed);
    }

    async uninstall(name: string): Promise<boolean> {
        const registered = await this.registry.has(name);
        if (!registered) {
            return false;
        }

        const verification = await this.verify(name);
        if (!verification.receiptValid || !verification.packageType) {
            throw new Error(`Cannot determine package identity for uninstall: ${name}`);
        }

        const removed = await uninstallPackage(this.fs, name, verification.packageType);
        const unregistered = await this.registry.unregister(name);

        return removed || unregistered;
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
