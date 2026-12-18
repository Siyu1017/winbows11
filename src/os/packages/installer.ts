import { randomUUID } from "../../shared/crypto/random";
import type { NodeFS } from "../fs/nodeFs";
import path from "../fs/path";
import type { InstalledPackage, LoadedPackage, PackageInstallProgressHandler, PackageReceipt, PackageType } from "./types";

const PACKAGE_NAME_RE = /^[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z][A-Za-z0-9_-]*){0,2}$/;
const SYSTEM_PACKAGE_PREFIX = "Microhard.Winbows.";

const SYSTEM_PACKAGES_ROOT = "C:/Winbows/SystemApps";
const REGULAR_PACKAGES_ROOT = "C:/ProgramData/Packages";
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

        if (!pkg.metadata.name.startsWith(SYSTEM_PACKAGE_PREFIX)) {
            throw new Error(`System package must use the ${SYSTEM_PACKAGE_PREFIX} namespace`);
        }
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

async function cleanup(fs: NodeFS, target: string, recursive = false): Promise<void> {
    try {
        await fs.rm(target, { recursive, force: true });
    } catch (error) {
        console.error(error);
    }
}

export async function installPackage<T>(
    fs: NodeFS, pkg: LoadedPackage, commit: (pkg: InstalledPackage) => Promise<T>,
    onProgress?: PackageInstallProgressHandler, diagnostic?: import("./packageDiagnostics").PackageOperation
): Promise<T> {
    diagnostic?.step("prepare-installation");
    validateLoadedPackage(pkg);

    const installRoot = getPackageInstallRoot(pkg.metadata.name, pkg.packageType);
    const receiptPath = getPackageReceiptPath(pkg.metadata.name);
    const transactionId = randomUUID();

    const stagingRoot = `${installRoot}.staging-${transactionId}`;
    const backupRoot = `${installRoot}.backup-${transactionId}`;
    const receiptStagingPath = `${receiptPath}.staging-${transactionId}`;
    const receiptBackupPath = `${receiptPath}.backup-${transactionId}`;

    const hadExistingPackage = await fs.exists(installRoot);
    const hadExistingReceipt = await fs.exists(receiptPath);
    diagnostic?.record("local-availability", { hadExistingPackage, hadExistingReceipt });

    let packageBackedUp = false;
    let receiptBackedUp = false;
    let packageInstalled = false;
    let receiptInstalled = false;
    let committed = false;

    try {
        await fs.rm(stagingRoot, { recursive: true, force: true });
        await fs.rm(backupRoot, { recursive: true, force: true });
        await fs.rm(receiptStagingPath, { force: true });
        await fs.rm(receiptBackupPath, { force: true });

        diagnostic?.step("write-staging-files");
        onProgress?.({
            stage: "write",
            progress: 0,
            packageName: pkg.metadata.name
        });
        await writePackageFiles(fs, stagingRoot, pkg.files, onProgress, pkg.metadata.name);
        await verifyInstalledFiles(fs, stagingRoot, pkg);

        const receipt = createPackageReceipt(pkg);
        await writeReceipt(fs, receiptStagingPath, receipt);

        diagnostic?.step("activate-staged-package");
        onProgress?.({
            stage: "commit",
            progress: 0,
            packageName: pkg.metadata.name
        });

        if (hadExistingPackage) {
            await fs.rename(installRoot, backupRoot);
            packageBackedUp = true;
        }

        if (hadExistingReceipt) {
            await fs.rename(receiptPath, receiptBackupPath);
            receiptBackedUp = true;
        }

        await fs.rename(stagingRoot, installRoot);
        packageInstalled = true;

        await verifyInstalledFiles(fs, installRoot, pkg);

        await fs.rename(receiptStagingPath, receiptPath);
        receiptInstalled = true;

        onProgress?.({
            stage: "commit",
            progress: 1,
            packageName: pkg.metadata.name
        });

        diagnostic?.step("commit-package-registry");
        const result = await commit({
            name: pkg.metadata.name,
            displayName: pkg.metadata.displayName,
            version: pkg.metadata.version,
            packageType: pkg.packageType,
            path: installRoot,
            manifest: pkg.manifest,
            trust: pkg.trust
        });
        committed = true;

        try {
            onProgress?.({ stage: "complete", progress: 1, packageName: pkg.metadata.name });
        } catch (error) {
            console.error(error);
        }
        return result;
    } catch (error) {
        diagnostic?.record("rollback-started", { receiptInstalled, receiptBackedUp, packageInstalled, packageBackedUp });
        try {
            if (receiptInstalled) {
                await fs.rm(receiptPath, { force: true });
            } else {
                await fs.rm(receiptStagingPath, { force: true });
            }
            if (receiptBackedUp) {
                await fs.rename(receiptBackupPath, receiptPath);
            }
            if (packageInstalled) {
                await fs.rm(installRoot, { recursive: true, force: true });
            } else {
                await fs.rm(stagingRoot, { recursive: true, force: true });
            }
            if (packageBackedUp) {
                await fs.rename(backupRoot, installRoot);
            }
        } catch (rollbackError) {
            diagnostic?.record("rollback-failed", { error: rollbackError });
            throw new AggregateError([error, rollbackError], "Package installation and rollback failed", { cause: error });
        }

        diagnostic?.record("rollback-completed");
        throw error;
    } finally {
        await cleanup(fs, stagingRoot, true);
        await cleanup(fs, receiptStagingPath);
        if (committed) {
            await cleanup(fs, backupRoot, true);
            await cleanup(fs, receiptBackupPath);
        }
    }
}

export async function uninstallPackage(fs: NodeFS, name: string, packageType: PackageType, commit: () => Promise<boolean>): Promise<boolean> {
    const installRoot = getPackageInstallRoot(name, packageType);
    const receiptPath = getPackageReceiptPath(name);
    const transactionId = randomUUID();
    const backupRoot = `${installRoot}.uninstall-${transactionId}`;
    const backupReceipt = `${receiptPath}.uninstall-${transactionId}`;
    let packageBackedUp = false;
    let receiptBackedUp = false;
    let removed: boolean;

    try {
        if (await fs.exists(installRoot)) {
            await fs.rename(installRoot, backupRoot);
            packageBackedUp = true;
        }
        if (await fs.exists(receiptPath)) {
            await fs.rename(receiptPath, backupReceipt);
            receiptBackedUp = true;
        }
        removed = await commit();
    } catch (error) {
        if (receiptBackedUp) await fs.rename(backupReceipt, receiptPath);
        if (packageBackedUp) await fs.rename(backupRoot, installRoot);
        throw error;
    }

    if (packageBackedUp) await cleanup(fs, backupRoot, true);
    if (receiptBackedUp) await cleanup(fs, backupReceipt);
    return removed || packageBackedUp || receiptBackedUp;
}
