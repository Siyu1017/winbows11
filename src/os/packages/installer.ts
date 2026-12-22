import { PACKAGE_REGISTRY_PATH } from "./packageRegistry";
import type { NodeFS, Stats } from "../fs/nodeFs";
import path from "../fs/path";
import type { InstalledPackage, LoadedPackage, PackageInstallProgressHandler, PackageReceipt, PackageType } from "./types";
import { sha256Hex } from "./verification";
import { PACKAGE_NAME_RE, SHA256_RE, SYSTEM_PACKAGE_PREFIX, isSystemPackage } from "../../shared/packages/constants";

export const SYSTEM_PACKAGES_ROOT = "C:/Winbows/SystemApps";
export const REGULAR_PACKAGES_ROOT = "C:/ProgramData/Packages";
const RECEIPTS_ROOT = "C:/Winbows/System/Packages/receipts";

function validatePackageName(name: string): void {
    if (!PACKAGE_NAME_RE.test(name)) {
        throw new Error(`Invalid package name: ${name}`);
    }
}

export function getSystemPackageInstallRoot(name: string): string {
    validatePackageName(name);
    return path.join(SYSTEM_PACKAGES_ROOT, name);
}

export function getRegularPackageInstallRoot(name: string): string {
    validatePackageName(name);
    return path.join(REGULAR_PACKAGES_ROOT, name);
}

export function getPackageInstallRoot(name: string, type: PackageType): string {
    switch (type) {
        case "system":
            return getSystemPackageInstallRoot(name);
        case "application":
            return getRegularPackageInstallRoot(name);
        default:
            throw new Error(`Unsupported package type: ${String(type)}`);
    }
}

export function getPackageReceiptPath(name: string): string {
    validatePackageName(name);
    return path.join(RECEIPTS_ROOT, `${name}.json`);
}

function validateLoadedPackage(pkg: LoadedPackage): void {
    if (!pkg || typeof pkg !== "object") {
        throw new Error("Invalid loaded package");
    }

    if (!PACKAGE_NAME_RE.test(pkg.metadata.name)) {
        throw new Error(`Invalid package name: ${pkg.metadata.name}`);
    }

    if (pkg.metadata.name !== pkg.manifest.name) {
        throw new Error("Package metadata and manifest names do not match");
    }

    if (pkg.metadata.version !== pkg.manifest.version) {
        throw new Error("Package metadata and manifest versions do not match");
    }

    if (!pkg.integrity.valid) {
        throw new Error("Package archive integrity has not been verified");
    }

    if (pkg.packageType === "system") {
        if (!pkg.trust.signed || !pkg.trust.trusted || pkg.trust.role !== "system") {
            throw new Error(`System package is not trusted: ${pkg.metadata.name}`);
        }

        if (!isSystemPackage(pkg.metadata.name)) {
            throw new Error(`System package must use the ${SYSTEM_PACKAGE_PREFIX} namespace`);
        }
    } else if (isSystemPackage(pkg.metadata.name)) {
        throw new Error(`Package belongs to the system package namespace: ${pkg.metadata.name}`);
    }

    if (!(pkg.files instanceof Map) || pkg.files.size === 0) {
        throw new Error("Package contains no files");
    }
}

async function writePackageFiles(fs: NodeFS, root: string, files: Map<string, Uint8Array>, onProgress?: PackageInstallProgressHandler, packageName?: string): Promise<void> {
    await fs.mkdir(root, { recursive: true });

    const entries = [...files.entries()];
    let completed = 0;

    for (const [relativePath, data] of entries) {
        const target = path.join(root, ...relativePath.split("/"));

        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, data);

        completed++;

        onProgress?.({
            stage: "write",
            progress: completed / entries.length,
            packageName,
            detail: relativePath
        });
    }
}

async function verifyInstalledFiles(fs: NodeFS, root: string, pkg: LoadedPackage): Promise<void> {
    const manifestPath = path.join(root, "manifest.json");
    if (!await fs.exists(manifestPath)) {
        throw new Error(`Installed package is missing manifest.json: ${pkg.metadata.name}`);
    }

    const entryPath = path.join(root, ...pkg.manifest.entry.replace(/^\.\//, "").split("/"));
    if (!await fs.exists(entryPath)) {
        throw new Error(`Installed package entry is missing: ${pkg.manifest.entry}`);
    }

    const iconPath = path.join(root, ...pkg.manifest.icon.replace(/^\.\//, "").split("/"));
    if (!await fs.exists(iconPath)) {
        throw new Error(`Installed package icon is missing: ${pkg.manifest.icon}`);
    }

    for (const relativePath of pkg.files.keys()) {
        const target = path.join(root, ...relativePath.split("/"));
        if (!await fs.exists(target)) {
            throw new Error(`Installed package file is missing: ${relativePath}`);
        }
        const expected = pkg.metadata.content.files[relativePath];
        const data = await fs.readFile(target);
        if (data.byteLength !== expected.size || await sha256Hex(data) !== expected.sha256) {
            throw new Error(`Installed package file verification failed: ${relativePath}`);
        }
    }
}

function createPackageReceipt(pkg: LoadedPackage): PackageReceipt {
    return {
        schemaVersion: 1,
        package: pkg.metadata
    };
}

async function writeReceipt(fs: NodeFS, receiptPath: string, receipt: PackageReceipt): Promise<void> {
    await fs.mkdir(path.dirname(receiptPath), { recursive: true });
    await fs.writeFile(receiptPath, `${JSON.stringify(receipt)}\n`, "utf8");
}

/** The migration journal owns staging and recovery, including a preserved copy of the old package. */
export async function replaceMigratingSystemPackage(fs: NodeFS, pkg: LoadedPackage,
    onProgress?: PackageInstallProgressHandler, diagnostic?: import("./packageDiagnostics").PackageOperation): Promise<void> {
    validateLoadedPackage(pkg);
    if (pkg.packageType !== "system" || pkg.metadata.signature?.payloadVersion !== 2) {
        throw new Error("Only verified version 2 system packages can be reinstalled by migration");
    }
    const name = pkg.metadata.name;
    const installRoot = getSystemPackageInstallRoot(name);
    diagnostic?.step("install-migrated-package");
    // Only the exact package-owned root is replaced. The verified archive and
    // original backup remain in the migration journal for forward recovery.
    await fs.rm(installRoot, { recursive: true, force: true });
    await writePackageFiles(fs, installRoot, pkg.files, onProgress, name);
    await verifyInstalledFiles(fs, installRoot, pkg);

    diagnostic?.step("update-migrated-receipt");
    await writeReceipt(fs, getPackageReceiptPath(name), createPackageReceipt(pkg));
}

interface TreeItem { name: string; type: "directory" | "file"; hash?: string }

export async function snapshotTree(fs: NodeFS, root: string): Promise<TreeItem[]> {
    const items: TreeItem[] = [];
    async function walk(relative: string): Promise<void> {
        for (const name of (await fs.readdir(path.join(root, relative)) as string[]).sort()) {
            if (!name || name === "." || name === ".." || /[\\/\0]/.test(name)) throw new Error("Invalid package backup path");
            const child = relative ? `${relative}/${name}` : name;
            const file = path.join(root, child);
            if ((await fs.stat(file) as Stats).isDirectory()) {
                items.push({ name: child, type: "directory" });
                await walk(child);
            } else {
                items.push({ name: child, type: "file", hash: await sha256Hex(await fs.readFile(file)) });
            }
        }
    }
    await walk("");
    return items;
}

export async function treeHash(fs: NodeFS, root: string): Promise<string> {
    return sha256Hex(new TextEncoder().encode(JSON.stringify(await snapshotTree(fs, root))));
}

export const INSTALLATION_JOURNAL = "C:/Winbows/System/Packages/installation-journal";
const PLAN = `${INSTALLATION_JOURNAL}/plan.json`;
const FINISHED = `${INSTALLATION_JOURNAL}/finished`;
const STAGED = `${INSTALLATION_JOURNAL}/staged-package`;
const STAGED_RECEIPT = `${INSTALLATION_JOURNAL}/staged-receipt.json`;

interface InstallationPlan {
    schemaVersion: 1;
    name: string;
    packageType: PackageType;
    packageHash: string | null;
    receiptHash: string | null;
    registryHash: string | null;
}

function backupTargets(name: string, packageType: PackageType) {
    return [
        { target: getPackageInstallRoot(name, packageType), backup: `${INSTALLATION_JOURNAL}/previous-package`, recursive: true, field: "packageHash" as const },
        { target: getPackageReceiptPath(name), backup: `${INSTALLATION_JOURNAL}/previous-receipt.json`, recursive: false, field: "receiptHash" as const },
        { target: PACKAGE_REGISTRY_PATH, backup: `${INSTALLATION_JOURNAL}/previous-registry.json`, recursive: false, field: "registryHash" as const }
    ];
}

async function backupHash(fs: NodeFS, file: string, recursive: boolean): Promise<string> {
    return recursive ? treeHash(fs, file) : sha256Hex(await fs.readFile(file));
}

/** A durable installation journal still requires recovery before startup can proceed. */
export class PackageInstallationRecoveryError extends AggregateError {
    constructor(errors: unknown[], message: string) {
        super(errors, message, { cause: errors[0] });
        this.name = "PackageInstallationRecoveryError";
    }
}

/** Roll back an interrupted installation before opening the registry or migrating packages. */
export async function recoverPackageInstallation(fs: NodeFS): Promise<boolean> {
    try { return await recoverInstallation(fs); }
    catch (error) {
        throw new PackageInstallationRecoveryError([error], error instanceof Error ? error.message : String(error));
    }
}

async function recoverInstallation(fs: NodeFS): Promise<boolean> {
    if (!await fs.exists(INSTALLATION_JOURNAL)) return false;
    const finished = await fs.exists(FINISHED);
    if (finished && await fs.readFile(FINISHED, "utf8") !== "1\n") {
        throw new Error("Invalid package installation completion marker. Recovery data has been retained.");
    }
    if (!finished && await fs.exists(PLAN)) {
        const plan: InstallationPlan = JSON.parse(await fs.readFile(PLAN, "utf8"));
        if (plan.schemaVersion !== 1 || typeof plan.name !== "string" || !PACKAGE_NAME_RE.test(plan.name) ||
            plan.packageType !== (isSystemPackage(plan.name) ? "system" : "application") ||
            [plan.packageHash, plan.receiptHash, plan.registryHash].some(hash => hash !== null && (typeof hash !== "string" || !SHA256_RE.test(hash)))) {
            throw new Error("Invalid package installation journal. Recovery data has been retained.");
        }
        const targets = backupTargets(plan.name, plan.packageType);
        // Never remove a partial installation until every required backup is verified.
        for (const { backup, recursive, field } of targets) {
            if (plan[field] !== null && await backupHash(fs, backup, recursive) !== plan[field]) throw new Error(`Package installation backup is damaged: ${backup}`);
        }
        for (const { target, backup, recursive, field } of targets) {
            await fs.rm(target, { recursive, force: true });
            if (plan[field] !== null) {
                await fs.mkdir(path.dirname(target), { recursive: true });
                await fs.cp(backup, target, { recursive });
                if (await backupHash(fs, target, recursive) !== plan[field]) throw new Error(`Package rollback verification failed: ${target}`);
            }
        }
        await fs.writeFile(FINISHED, "1\n", "utf8");
    }
    // Without a plan the original files were never touched. After the finished
    // marker, cleanup is safe even if interrupted while reclaiming the tree.
    await fs.rm(INSTALLATION_JOURNAL, { recursive: true, force: true });
    return true;
}

async function installationTransaction<T>(fs: NodeFS, name: string, packageType: PackageType,
    stage: () => Promise<void>, activate: () => Promise<T>): Promise<T> {
    if (await fs.exists(INSTALLATION_JOURNAL)) throw new PackageInstallationRecoveryError([], "A package installation requires recovery first");
    try {
        await fs.mkdir(INSTALLATION_JOURNAL, { recursive: true });
        await stage();
        const plan: InstallationPlan = { schemaVersion: 1, name, packageType, packageHash: null, receiptHash: null, registryHash: null };
        for (const { target, backup, recursive, field } of backupTargets(name, packageType)) {
            if (!await fs.exists(target)) continue;
            plan[field] = await backupHash(fs, target, recursive);
            await fs.cp(target, backup, { recursive });
            if (await backupHash(fs, backup, recursive) !== plan[field]) throw new Error(`Package backup verification failed: ${target}`);
        }
        // This record is the durable boundary before any destructive operation.
        await fs.writeFile(PLAN, JSON.stringify(plan), "utf8");
        const result = await activate();
        await fs.writeFile(FINISHED, "1\n", "utf8");
        try { await fs.rm(INSTALLATION_JOURNAL, { recursive: true, force: true }); }
        catch (error) { console.warn("Package installation cleanup pending", error); }
        return result;
    } catch (error) {
        try { await recoverPackageInstallation(fs); }
        catch (rollbackError) { throw new PackageInstallationRecoveryError([error, rollbackError], "Package installation and rollback failed. Recovery data has been retained."); }
        throw error;
    }
}

export async function installPackage<T>(fs: NodeFS, pkg: LoadedPackage, commit: (pkg: InstalledPackage) => Promise<T>,
    onProgress?: PackageInstallProgressHandler, diagnostic?: import("./packageDiagnostics").PackageOperation): Promise<T> {
    validateLoadedPackage(pkg);
    const name = pkg.metadata.name;
    const installRoot = getPackageInstallRoot(name, pkg.packageType);
    const receiptPath = getPackageReceiptPath(name);
    const result = await installationTransaction(fs, name, pkg.packageType, async () => {
        diagnostic?.step("write-staging-files");
        onProgress?.({ stage: "write", progress: 0, packageName: name });
        await writePackageFiles(fs, STAGED, pkg.files, onProgress, name);
        await verifyInstalledFiles(fs, STAGED, pkg);
        await writeReceipt(fs, STAGED_RECEIPT, createPackageReceipt(pkg));
    }, async () => {
        diagnostic?.step("activate-staged-package");
        onProgress?.({ stage: "commit", progress: 0, packageName: name });
        await fs.rm(installRoot, { recursive: true, force: true });
        await fs.cp(STAGED, installRoot, { recursive: true });
        await verifyInstalledFiles(fs, installRoot, pkg);
        await fs.mkdir(path.dirname(receiptPath), { recursive: true });
        await fs.copyFile(STAGED_RECEIPT, receiptPath);
        onProgress?.({ stage: "commit", progress: 1, packageName: name });
        diagnostic?.step("commit-package-registry");
        return commit({ name, displayName: pkg.metadata.displayName, version: pkg.metadata.version,
            packageType: pkg.packageType, path: installRoot, manifest: pkg.manifest, trust: pkg.trust });
    });
    try { onProgress?.({ stage: "complete", progress: 1, packageName: name }); }
    catch (error) { console.error(error); }
    return result;
}

export async function uninstallPackage(fs: NodeFS, name: string, packageType: PackageType, commit: () => Promise<boolean>): Promise<boolean> {
    const root = getPackageInstallRoot(name, packageType);
    const receipt = getPackageReceiptPath(name);
    return installationTransaction(fs, name, packageType, async () => {}, async () => {
        const existed = Boolean(await fs.exists(root) || await fs.exists(receipt));
        await fs.rm(root, { recursive: true, force: true });
        await fs.rm(receipt, { force: true });
        return await commit() || existed;
    });
}
