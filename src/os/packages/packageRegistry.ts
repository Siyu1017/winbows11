import path from "../fs/path";
import type { NodeFS } from "../fs/nodeFs";
import type { PackageRegistration, PackageRegistryData, PackageRegistryEntry } from "./types";
import { randomUUID } from "../../shared/crypto/random";
import { PACKAGE_NAME_RE } from "../../shared/packages/constants";

const REGISTRY_PATH = "C:/Winbows/System/Packages/registry.json";
const REGISTRY_SCHEMA_VERSION = 1;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function createEmptyRegistry(): PackageRegistryData {
    return {
        schemaVersion: REGISTRY_SCHEMA_VERSION,
        packages: {}
    };
}

function isObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validateRegistryEntry(name: string, value: unknown): asserts value is PackageRegistryEntry {
    if (!isObject(value)) {
        throw new Error(`Invalid package registry entry: ${name}`);
    }

    if (value.name !== name) {
        throw new Error(`Package registry entry name mismatch: ${name}`);
    }

    if (typeof value.version !== "string" || !value.version) {
        throw new Error(`Package registry entry has an invalid version: ${name}`);
    }

    if (typeof value.installedAt !== "string" || typeof value.updatedAt !== "string") {
        throw new Error(`Package registry entry has invalid timestamps: ${name}`);
    }
}

function validateRegistry(value: unknown): asserts value is PackageRegistryData {
    if (!isObject(value)) {
        throw new Error("Package registry must be an object");
    }

    if (value.schemaVersion !== REGISTRY_SCHEMA_VERSION) {
        throw new Error(`Unsupported package registry schema version: ${String(value.schemaVersion)}`);
    }

    if (!isObject(value.packages)) {
        throw new Error("Package registry packages must be an object");
    }

    for (const [name, entry] of Object.entries(value.packages)) {
        validateRegistryEntry(name, entry);
    }

    if (value.removedSystemPackages !== undefined && (!Array.isArray(value.removedSystemPackages) ||
        value.removedSystemPackages.some(name => typeof name !== "string" || !PACKAGE_NAME_RE.test(name)))) {
        throw new Error("Invalid removed system packages in package registry");
    }
}

function cloneEntry(entry: PackageRegistryEntry): PackageRegistryEntry {
    return structuredClone(entry);
}

export class PackageRegistry {
    private fs: NodeFS;
    private data: PackageRegistryData = createEmptyRegistry();
    private loaded = false;
    private mutationTail: Promise<void> = Promise.resolve();

    constructor(fs: NodeFS) {
        this.fs = fs;
    }

    private async runMutation<T>(operation: () => Promise<T>): Promise<T> {
        const previous = this.mutationTail;
        let release!: () => void;

        this.mutationTail = new Promise<void>(resolve => {
            release = resolve;
        });

        await previous;

        const snapshot = structuredClone(this.data);

        try {
            return await operation();
        } catch (error) {
            this.data = snapshot;
            throw error;
        } finally {
            release();
        }
    }

    async load(): Promise<void> {
        if (this.loaded) {
            return;
        }

        if (!await this.fs.exists(REGISTRY_PATH)) {
            this.data = createEmptyRegistry();
            this.loaded = true;
            return;
        }

        const raw = await this.fs.readFile(REGISTRY_PATH, "utf8");
        let data: unknown;
        try {
            data = JSON.parse(raw);
        } catch (error) {
            throw new Error(`Failed to parse package registry: ${error instanceof Error ? error.message : String(error)}`);
        }

        validateRegistry(data);

        this.data = data;
        this.loaded = true;
    }

    private async save(): Promise<void> {
        if (!this.loaded) {
            throw new Error("Package registry has not been loaded");
        }

        const directory = path.dirname(REGISTRY_PATH);
        const transactionId = randomUUID().replaceAll("-", "");
        const tempPath = `${REGISTRY_PATH}.tmp-${transactionId}`;
        const backupPath = `${REGISTRY_PATH}.backup-${transactionId}`;

        let hasBackup = false;

        await this.fs.mkdir(directory, { recursive: true });
        await this.fs.writeFile(tempPath, encoder.encode(`${JSON.stringify(this.data, null, 2)}\n`));

        try {
            if (await this.fs.exists(REGISTRY_PATH)) {
                await this.fs.rename(REGISTRY_PATH, backupPath);
                hasBackup = true;
            }

            await this.fs.rename(tempPath, REGISTRY_PATH);

            if (hasBackup && await this.fs.exists(backupPath)) {
                await this.fs.rm(backupPath, { force: true });
            }
        } catch (error) {
            if (await this.fs.exists(tempPath)) {
                await this.fs.rm(tempPath, { force: true });
            }

            if (hasBackup) {
                if (await this.fs.exists(REGISTRY_PATH)) {
                    await this.fs.rm(REGISTRY_PATH, { force: true });
                }

                if (await this.fs.exists(backupPath)) {
                    await this.fs.rename(backupPath, REGISTRY_PATH);
                }
            }

            throw error;
        }
    }

    async register(pkg: PackageRegistration): Promise<PackageRegistryEntry> {
        await this.load();

        return this.runMutation(async () => {
            const now = new Date().toISOString();
            const previous = Object.prototype.hasOwnProperty.call(this.data.packages, pkg.name) ? this.data.packages[pkg.name] : null;
            const entry: PackageRegistryEntry = {
                name: pkg.name,
                displayName: pkg.displayName,
                version: pkg.version,
                installedAt: previous?.installedAt ?? now,
                updatedAt: now
            };

            this.data.packages[pkg.name] = entry;
            if (this.data.removedSystemPackages?.includes(pkg.name)) {
                this.data.removedSystemPackages = this.data.removedSystemPackages.filter(name => name !== pkg.name);
            }
            await this.save();

            return cloneEntry(entry);
        });
    }

    async unregister(name: string, rememberSystemRemoval = false): Promise<boolean> {
        await this.load();

        return this.runMutation(async () => {
            if (!Object.prototype.hasOwnProperty.call(this.data.packages, name)) {
                return false;
            }

            delete this.data.packages[name];
            if (rememberSystemRemoval) {
                const removed = this.data.removedSystemPackages ??= [];
                if (!removed.includes(name)) removed.push(name);
            }
            await this.save();

            return true;
        });
    }

    async listRemovedSystemPackages(): Promise<string[]> {
        await this.load();
        await this.mutationTail;
        return [...(this.data.removedSystemPackages ?? [])];
    }

    async get(name: string): Promise<PackageRegistryEntry | null> {
        await this.load();
        await this.mutationTail;

        const entry = this.data.packages[name];
        if (!Object.prototype.hasOwnProperty.call(this.data.packages, name) || !entry) {
            return null;
        }

        return cloneEntry(entry);
    }

    async has(name: string): Promise<boolean> {
        await this.load();
        await this.mutationTail;

        return Object.prototype.hasOwnProperty.call(this.data.packages, name);
    }

    async list(): Promise<PackageRegistryEntry[]> {
        await this.load();
        await this.mutationTail;

        return Object.values(this.data.packages).map(cloneEntry);
    }
}
