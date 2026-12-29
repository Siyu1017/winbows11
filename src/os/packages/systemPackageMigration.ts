import type { NodeFS, Stats } from "../fs/nodeFs";
import path from "../fs/path";
import { randomUUID } from "../../shared/crypto/random";
import { REQUIRED_SYSTEM_PACKAGE_NAMES, SHA256_RE, isSystemPackage } from "../../shared/packages/constants";
import { WinbowsDebugLog, setDiagnosticState } from "../runtime/debugLog.js";
import { getPackageReceiptPath, getSystemPackageInstallRoot, replaceMigratingSystemPackage, snapshotTree, treeHash } from "./installer";
import { inspectOfficialPackageRelease, loadPackage, loadPackageFromArchive } from "./loader";
import { PackageOperation } from "./packageDiagnostics";
import { SystemCatalogError, fetchAuthenticatedSystemCatalog, verifySystemPackageCatalog, type AuthenticatedSystemCatalog, type SystemPackageIndexEntry } from "./systemPackageCatalog";
import type { LoadedPackage, PackageMetadata } from "./types";
import { PackageReleaseError, parsePackageMetadata, sha256Hex } from "./verification";
import { InstalledPackageSigningVersionError, isLegacyOfficialSystemPackage, verifyInstalledPackage } from "./verifier";
import { isRequiredSystemPackage } from "./requiredSystemPackages";

const ROOT = "C:/Winbows/System/Packages/signing-v2-migration";
const ACTIVE_PLAN = `${ROOT}/active.json`;
const FINALIZED_PLAN = `${ROOT}/finalized.json`;
const SYSTEM_APPS = "C:/Winbows/SystemApps";

interface MigrationPlan {
    schemaVersion: 1;
    id: string;
    packages: string[];
}

export interface SystemPackageMigration {
    packages: string[];
    plan?: MigrationPlan;
}

export type PackageMigrationPhase = "check" | "catalog" | "download" | "signature" | "verify" | "extract" | "stage" | "backup" | "install" | "receipt" | "complete" | "failed";
export interface PackageMigrationEvent {
    packageName: string;
    phase: PackageMigrationPhase;
    progress: number;
    error?: string;
    missingRelease?: boolean;
}
type MigrationProgressHandler = (event: PackageMigrationEvent) => void;

export class OptionalPackageMigrationError extends Error {
    constructor(readonly failures: ReadonlyMap<string, Error>) {
        super([...failures.values()].map(error => error.message).join("\n"));
        this.name = "OptionalPackageMigrationError";
    }
}

function batchRoot(plan: MigrationPlan): string {
    return path.join(ROOT, plan.id);
}

function packageDirectory(plan: MigrationPlan, name: string): string {
    return path.join(batchRoot(plan), name);
}

async function readActivePlan(fs: NodeFS): Promise<MigrationPlan | null> {
    if (!await fs.exists(ACTIVE_PLAN)) return null;
    const raw = await fs.readFile(ACTIVE_PLAN, "utf8");
    let value;
    try {
        value = JSON.parse(raw);
    } catch (error) {
        throw new Error("Invalid system package migration journal. Existing package data has been preserved.", { cause: error });
    }
    if (value?.schemaVersion !== 1 || typeof value.id !== "string" || !/^[a-f0-9-]{36}$/.test(value.id) ||
        !Array.isArray(value.packages) || !value.packages.length || !value.packages.every(isSystemPackage) ||
        new Set(value.packages).size !== value.packages.length) {
        throw new Error("Invalid system package migration journal. Existing package data has been preserved.");
    }
    return value;
}

async function isFinalized(fs: NodeFS, plan: MigrationPlan): Promise<boolean> {
    return Boolean(await fs.exists(FINALIZED_PLAN)) && await fs.readFile(FINALIZED_PLAN, "utf8") === plan.id;
}

async function awaitsBoot(fs: NodeFS, plan: MigrationPlan): Promise<boolean> {
    const directory = batchRoot(plan);
    const awaiting = path.join(directory, "awaiting-boot");
    return (Boolean(await fs.exists(awaiting)) && await fs.readFile(awaiting, "utf8") === "2\n") ||
        (Boolean(await fs.exists(path.join(directory, "complete"))) && await fs.readFile(path.join(directory, "complete"), "utf8") === "2\n");
}

/** Detect legacy-looking receipts without granting trust to the old installation. */
export async function detectSystemPackageMigration(fs: NodeFS): Promise<SystemPackageMigration | null> {
    const plan = await readActivePlan(fs);
    if (plan && await isFinalized(fs, plan)) return null; // Retry cleanup after successful boot.
    if (plan) {
        if (await awaitsBoot(fs, plan)) {
            const valid = await Promise.all(plan.packages.map(name => installedV2IsValid(fs, name)));
            if (valid.every(Boolean)) return null;
        }
        return { packages: plan.packages, plan };
    }
    if (!await fs.exists(SYSTEM_APPS)) return null;

    const packages: string[] = [];
    for (const name of await fs.readdir(SYSTEM_APPS) as string[]) {
        if (isSystemPackage(name) && await isLegacyOfficialSystemPackage(fs, name)) packages.push(name);
    }
    return packages.length ? { packages: packages.sort() } : null;
}

async function installedV2IsValid(fs: NodeFS, name: string): Promise<boolean> {
    try {
        const result = await verifyInstalledPackage(fs, name);
        return result.valid && result.receiptValid && result.trusted && result.role === "system" && result.packageType === "system";
    } catch (error) {
        if (error instanceof InstalledPackageSigningVersionError) return false;
        throw error;
    }
}

async function canDeferMigration(fs: NodeFS, plan: MigrationPlan): Promise<boolean> {
    // A plan lists only legacy packages. Required packages may already be v2.
    for (const name of REQUIRED_SYSTEM_PACKAGE_NAMES) {
        if (!await installedV2IsValid(fs, name)) return false;
    }
    for (const name of plan.packages) {
        if (isRequiredSystemPackage(name) || await installedV2IsValid(fs, name)) continue;
        if (!await originalIsIntact(fs, plan, name)) return false;
    }
    return true;
}

async function originalIsIntact(fs: NodeFS, plan: MigrationPlan, name: string): Promise<boolean> {
    if (!await isLegacyOfficialSystemPackage(fs, name)) return false;
    // An old receipt can survive a failed replacement. Only an untouched
    // installation or one matching its verified original may be deferred.
    const directory = packageDirectory(plan, name);
    if (!await fs.exists(path.join(directory, "backup-ready.json"))) {
        return !await fs.exists(path.join(directory, "previous-package")) &&
            !await fs.exists(path.join(directory, "previous-receipt.json"));
    }
    const record = await verifyOriginalBackup(fs, directory, name);
    return await treeHash(fs, getSystemPackageInstallRoot(name)) === record.treeHash &&
        await sha256Hex(await fs.readFile(getPackageReceiptPath(name))) === record.receiptHash;
}

function logMigration(status: string, detail: Record<string, unknown> = {}, error?: unknown): void {
    const data = { event: "package-signing-migration", status, ...detail };
    setDiagnosticState("packageMigration", data);
    WinbowsDebugLog.append({ module: "PackageMigration", level: error === undefined ? "info" : "error", args: error === undefined ? [data] : [data, error] });
}

function migrationOperation(name: string, source: "network" | "installed", update: MigrationProgressHandler): PackageOperation {
    return new PackageOperation("signing-v2-migration", source, name, undefined, undefined, stage => {
        const phases: Record<string, [PackageMigrationPhase, number]> = {
            "fetch-metadata": ["download", 0.05], "verify-signature": ["signature", 0.1],
            "download-archive": ["download", 0.15], "verify-archive-hash": ["verify", 0.4],
            "extract-archive": ["extract", 0.45], "verify-content": ["verify", 0.5],
            "install-migrated-package": ["install", 0.7], "update-migrated-receipt": ["receipt", 0.95]
        };
        const phase = phases[stage];
        if (phase) update({ packageName: name, phase: phase[0], progress: phase[1] });
    });
}

async function readStagedPackage(fs: NodeFS, directory: string, release: SystemPackageIndexEntry, diagnostic?: PackageOperation): Promise<LoadedPackage> {
    const metadata = parsePackageMetadata(JSON.parse(await fs.readFile(path.join(directory, "package.json"), "utf8")));
    const archive = await fs.readFile(path.join(directory, "archive.zip"));
    return loadPackageFromArchive(metadata, new Uint8Array(archive).buffer, release, undefined, diagnostic);
}

async function treeSize(fs: NodeFS, root: string): Promise<number> {
    if (!await fs.exists(root)) return 0;
    const stat = await fs.stat(root) as Stats;
    if (stat.isFile()) return stat.size + 1024;
    let size = 1024;
    for (const name of await fs.readdir(root) as string[]) size += await treeSize(fs, path.join(root, name));
    return size;
}

async function checkCapacity(required: number, persistent: boolean): Promise<void> {
    if (!persistent || !navigator.storage?.estimate) return;
    let estimate: StorageEstimate;
    try { estimate = await navigator.storage.estimate(); }
    catch { return; } // Estimated capacity is optional. Actual writes are still guarded.
    if (typeof estimate.quota === "number" && typeof estimate.usage === "number" && estimate.quota - estimate.usage < required) {
        throw new Error(`Insufficient storage for package migration (approximately ${Math.ceil(required / 1048576)} MiB required). Free browser storage and retry. Keep Winbows site data and recovery files.`);
    }
}

function storageFailure(error: unknown): boolean {
    if (!error || typeof error !== "object") return false;
    const failure = error as { name?: string; cause?: unknown };
    return failure.name === "QuotaExceededError" || (failure.cause !== error && storageFailure(failure.cause));
}

function recoveryReadFailure(error: unknown): boolean {
    return storageFailure(error);
}

/** The backup marker is published only after the original tree and receipt have been copied and checked. */
async function preserveOriginalPackage(fs: NodeFS, directory: string, name: string): Promise<void> {
    const root = getSystemPackageInstallRoot(name);
    const backup = path.join(directory, "previous-package");
    const receipt = getPackageReceiptPath(name);
    const backupReceipt = path.join(directory, "previous-receipt.json");
    const marker = path.join(directory, "backup-ready.json");

    if (!await fs.exists(marker)) {
        const original = await snapshotTree(fs, root);
        const receiptBytes = await fs.readFile(receipt);
        const receiptHash = await sha256Hex(receiptBytes);
        // A partial copy from an earlier attempt is never a valid backup.
        await fs.rm(backup, { recursive: true, force: true });
        await fs.rm(backupReceipt, { force: true });
        await fs.cp(root, backup, { recursive: true, force: true });
        await fs.writeFile(backupReceipt, receiptBytes);
        const copied = await snapshotTree(fs, backup);
        if (JSON.stringify(copied) !== JSON.stringify(original) ||
            JSON.stringify(await snapshotTree(fs, root)) !== JSON.stringify(original) ||
            await sha256Hex(await fs.readFile(receipt)) !== receiptHash ||
            await sha256Hex(await fs.readFile(backupReceipt)) !== receiptHash) {
            throw new Error(`Could not verify the original package backup: ${name}`);
        }
        await fs.writeFile(marker, JSON.stringify({ treeHash: await treeHash(fs, backup), receiptHash }), "utf8");
    }

    await verifyOriginalBackup(fs, directory, name);
}

async function verifyOriginalBackup(fs: NodeFS, directory: string, name: string) {
    const marker = path.join(directory, "backup-ready.json");
    const backup = path.join(directory, "previous-package");
    const backupReceipt = path.join(directory, "previous-receipt.json");
    const record = JSON.parse(await fs.readFile(marker, "utf8"));
    if (!SHA256_RE.test(record?.treeHash ?? "") || !SHA256_RE.test(record?.receiptHash ?? "") ||
        await treeHash(fs, backup) !== record.treeHash || await sha256Hex(await fs.readFile(backupReceipt)) !== record.receiptHash) {
        throw new Error(`System package migration backup is incomplete: ${name}`);
    }
    return record;
}

const pendingMigrations = new WeakMap<NodeFS, Promise<void>>();
const pendingFinalizations = new WeakMap<NodeFS, Promise<void>>();

export function migrateSystemPackages(fs: NodeFS, migration: SystemPackageMigration, update: MigrationProgressHandler, persistent = true, essentialOnly = false): Promise<void> {
    const existing = pendingMigrations.get(fs);
    if (existing) return existing;
    const pending = Promise.resolve(pendingFinalizations.get(fs)).then(() => migrate(fs, migration, update, persistent, essentialOnly))
        .finally(() => pendingMigrations.delete(fs));
    pendingMigrations.set(fs, pending);
    return pending;
}

/** Forward-only recovery. A refresh never needs to trust or execute an old receipt. */
async function migrate(fs: NodeFS, migration: SystemPackageMigration, update: MigrationProgressHandler, persistent: boolean, essentialOnly: boolean): Promise<void> {
    if (!migration.packages.length || !migration.packages.every(isSystemPackage)) throw new Error("Invalid system package migration request");
    const failures = new Map<string, Error>();
    function rejectRelease(name: string, error: unknown, missingRelease = false): void {
        if (isRequiredSystemPackage(name) || !(error instanceof PackageReleaseError) || storageFailure(error)) throw error;
        failures.set(name, error);
        logMigration("optional-release-failed", { packageName: name }, error);
        update({ packageName: name, phase: "failed", progress: 0, error: error.message, missingRelease });
    }
    let plan: MigrationPlan | null = null;
    let active = migration.packages[0];
    try {
        plan = await readActivePlan(fs);
        const resumed = Boolean(plan && !await isFinalized(fs, plan));
        if (!resumed || !plan) {
            await checkCapacity(64 * 1024, persistent);
            plan = { schemaVersion: 1, id: randomUUID(), packages: [...new Set(migration.packages)] };
            await fs.mkdir(ROOT, { recursive: true });
            await fs.mkdir(batchRoot(plan), { recursive: true });
            await fs.writeFile(ACTIVE_PLAN, JSON.stringify(plan), "utf8");
        }
        const statePath = path.join(batchRoot(plan), "state.json");
        await fs.writeFile(statePath, resumed ? "recovering" : "staging", "utf8");
        logMigration("started", { packages: plan.packages, resumed });

        const selected = essentialOnly ? plan.packages.filter(isRequiredSystemPackage) : plan.packages;
        const pending: string[] = [];
        for (const name of selected) {
            active = name;
            update({ packageName: name, phase: "check", progress: 0 });
            if (await installedV2IsValid(fs, name)) {
                update({ packageName: name, phase: "complete", progress: 1 });
                continue;
            }
            pending.push(name);
        }

        const catalogPath = path.join(batchRoot(plan), "catalog.json");
        let catalog: AuthenticatedSystemCatalog | undefined;
        if (pending.length && await fs.exists(catalogPath)) {
            const saved = JSON.parse(await fs.readFile(catalogPath, "utf8"));
            // Older migration journals stored the signed catalog directly.
            try {
                catalog = await verifySystemPackageCatalog(saved.document ?? saved, saved.sourceUrl);
            } catch (error) {
                // A trust root switch invalidates the saved catalog and its staging.
                // Only a fresh catalog verified under the current root can authorize recovery.
                if (!(error instanceof SystemCatalogError) || storageFailure(error)) throw error;
                logMigration("saved-catalog-rejected", {}, error);
            }
        }

        const staged = new Map<string, PackageMetadata>();
        if (catalog) for (const name of pending) {
            active = name;
            const release = catalog.packages.find(entry => entry.name === name);
            const directory = packageDirectory(plan, name);
            if (!release || !await fs.exists(path.join(directory, "package.json")) ||
                !await fs.exists(path.join(directory, "archive.zip"))) continue;
            const pkg = await readStagedPackage(fs, directory, release);
            staged.set(name, pkg.metadata);
        }
        if (pending.length && staged.size !== pending.length) {
            active = pending[0];
            update({ packageName: active, phase: "catalog", progress: 0.02 });
            const previous = catalog;
            try {
                catalog = await fetchAuthenticatedSystemCatalog();
            } catch (error) {
                if (!previous || !(error instanceof SystemCatalogError) || storageFailure(error)) throw error;
                logMigration("using-saved-catalog", {}, error);
            }
            if (catalog && catalog !== previous) {
                await fs.writeFile(catalogPath, JSON.stringify({ document: catalog.document, sourceUrl: catalog.sourceUrl }), "utf8");
                // A refreshed catalog may supersede a previously authenticated staged release.
                for (const [name, metadata] of staged) {
                    const release = catalog.packages.find(entry => entry.name === name);
                    if (!release || release.version !== metadata.version || release.archiveSha256 !== metadata.archive.sha256) {
                        staged.delete(name);
                    }
                }
            }
        }

        // Only eligible releases contribute to the batch capacity estimate.
        if (pending.length && !catalog) throw new Error("No authenticated system catalog is available.");
        const eligible = new Map<string, SystemPackageIndexEntry>();
        let required = 0;
        for (const name of pending) {
            active = name;
            const directory = packageDirectory(plan, name);
            const release = catalog?.packages.find(entry => entry.name === name);
            if (!release) {
                rejectRelease(name, new PackageReleaseError(`No official v2 release is available for ${name}`), true);
                continue;
            }
            let metadata = staged.get(name);
            if (!metadata) {
                update({ packageName: name, phase: "catalog", progress: 0.02 });
                try {
                    metadata = await inspectOfficialPackageRelease(release);
                } catch (error) {
                    rejectRelease(name, error);
                    continue;
                }
                update({ packageName: name, phase: "signature", progress: 0.1 });
                required += metadata.archive.size + JSON.stringify(metadata).length * 2 + 4096;
            }
            eligible.set(name, release);
            const original = await treeSize(fs, getSystemPackageInstallRoot(name));
            const backupReady = await fs.exists(path.join(directory, "backup-ready.json"));
            if (!backupReady) required += original + await treeSize(fs, getPackageReceiptPath(name));
            const installedSize = Object.values(metadata.content.files).reduce((sum, file) => sum + file.size + 2048, 0);
            required += Math.max(0, installedSize - original) + 4096;
        }
        if (eligible.size) await checkCapacity(required + 64 * 1024, persistent);

        // No installation is modified until every remaining release has been staged and verified.
        for (const [name, release] of eligible) {
            active = name;
            const directory = packageDirectory(plan, name);
            if (!staged.has(name)) {
                update({ packageName: name, phase: "catalog", progress: 0.02 });
                const diagnostic = migrationOperation(name, "network", update);
                let pkg: LoadedPackage;
                try {
                    pkg = await diagnostic.run(() => loadPackage(release.url, progress => {
                        if (progress.stage === "download") update({ packageName: name, phase: "download", progress: 0.15 + progress.progress * 0.25 });
                    }, release, undefined, diagnostic));
                } catch (error) {
                    rejectRelease(name, error);
                    eligible.delete(name);
                    continue;
                }
                await fs.mkdir(directory, { recursive: true });
                await fs.writeFile(path.join(directory, "archive.zip"), pkg.archive);
                await fs.writeFile(path.join(directory, "package.json"), JSON.stringify(pkg.metadata), "utf8");
                await readStagedPackage(fs, directory, release);
            }
            update({ packageName: name, phase: "stage", progress: 0.55 });
        }

        // A failed retry must not skip a package left half-installed by a previous attempt.
        for (const name of failures.keys()) {
            active = name;
            if (!await originalIsIntact(fs, plan, name)) throw new Error("Optional package migration cannot safely be deferred.");
        }
        if (eligible.size) await fs.writeFile(statePath, "installing", "utf8");
        for (const [name, release] of eligible) {
            active = name;
            const directory = packageDirectory(plan, name);
            const pkg = await readStagedPackage(fs, directory, release);
            const original = await treeSize(fs, getSystemPackageInstallRoot(name));
            const backupReady = await fs.exists(path.join(directory, "backup-ready.json"));
            const replacement = [...pkg.files.values()].reduce((sum, data) => sum + data.byteLength + 2048, 0);
            await checkCapacity((backupReady ? 0 : original + await treeSize(fs, getPackageReceiptPath(name))) +
                Math.max(0, replacement - original) + 64 * 1024, persistent);
            update({ packageName: name, phase: "backup", progress: 0.6 });
            await preserveOriginalPackage(fs, directory, name);
            await checkCapacity(Math.max(0, replacement - original) + 64 * 1024, persistent);
            const diagnostic = migrationOperation(name, "installed", update);
            await diagnostic.run(() => replaceMigratingSystemPackage(fs, pkg, progress => {
                if (progress.stage === "write") update({ packageName: name, phase: "install", progress: 0.7 + progress.progress * 0.2 });
            }, diagnostic));
            if (!await installedV2IsValid(fs, name)) throw new Error(`Migrated package verification failed: ${name}`);
            update({ packageName: name, phase: "complete", progress: 1 });
        }

        await fs.writeFile(statePath, "verifying", "utf8");
        for (const name of selected) {
            if (failures.has(name)) continue;
            active = name;
            if (!await installedV2IsValid(fs, name)) throw new Error(`Package migration is incomplete: ${name}`);
        }
        if (failures.size || (essentialOnly && selected.length !== plan.packages.length)) {
            if (failures.size) active = failures.keys().next().value!;
            if (!await canDeferMigration(fs, plan)) throw new Error("Optional package migration cannot safely be deferred.");
            await fs.writeFile(statePath, "optional-migration-pending", "utf8");
            logMigration("optional-migration-pending", { packages: plan.packages, failed: [...failures.keys()] });
            if (!failures.size) return;
        } else {
            await fs.writeFile(path.join(batchRoot(plan), "awaiting-boot"), "2\n", "utf8");
            await fs.writeFile(statePath, "awaiting-boot-validation", "utf8");
            logMigration("awaiting-boot-validation", { packages: plan.packages });
            return;
        }
    } catch (error) {
        if (plan && !recoveryReadFailure(error)) {
            try { await fs.writeFile(path.join(batchRoot(plan), "state.json"), "failed", "utf8"); } catch { /* Preserve the original failure and journal. */ }
        }
        update({ packageName: active, phase: "failed", progress: 0 });
        logMigration("failed", { packageName: active }, error);
        const failure = storageFailure(error) ? new Error("Browser storage is full. Free storage without deleting Winbows site data, then retry migration. Recovery files are retained.", { cause: error }) : error;
        throw failure;
    }
    // Only a verified partial result offers deferral. Fatal errors never enter this path.
    throw new OptionalPackageMigrationError(failures);
}

export function finalizeSystemPackageMigration(fs: NodeFS): Promise<void> {
    const existing = pendingFinalizations.get(fs);
    if (existing) return existing;
    const pending = Promise.resolve(pendingMigrations.get(fs)).then(() => finalize(fs)).finally(() => pendingFinalizations.delete(fs));
    pendingFinalizations.set(fs, pending);
    return pending;
}

async function finalize(fs: NodeFS): Promise<void> {
    const plan = await readActivePlan(fs);
    if (!plan) {
        if (await fs.exists(ROOT)) {
            const abandoned = (await fs.readdir(ROOT) as string[]).filter(name => /^[a-f0-9-]{36}$/.test(name));
            if (abandoned.length) logMigration("abandoned-batches-retained", { batches: abandoned });
        }
        return;
    }
    if (!await isFinalized(fs, plan)) {
        if (!await awaitsBoot(fs, plan)) {
            if (await canDeferMigration(fs, plan)) {
                logMigration("optional-migration-pending", { packages: plan.packages });
                return;
            }
            throw new Error("Migration has not completed package verification");
        }
        for (const name of plan.packages) {
            if (!await installedV2IsValid(fs, name)) {
                if (await canDeferMigration(fs, plan)) { logMigration("optional-migration-pending", { packages: plan.packages }); return; }
                throw new Error(`Cannot finalize migration: ${name} failed boot validation`);
            }
        }
        try { await fs.writeFile(FINALIZED_PLAN, plan.id, "utf8"); }
        catch (error) {
            if (!storageFailure(error)) throw error;
            logMigration("cleanup-pending", { batch: plan.id }, error);
            return;
        }
        logMigration("finalized", { packages: plan.packages });
    }
    try {
        await fs.rm(batchRoot(plan), { recursive: true, force: true });
        await fs.rm(ACTIVE_PLAN, { force: true });
        await fs.rm(FINALIZED_PLAN, { force: true });
    } catch (error) {
        // The finalized marker is outside the batch, so interrupted cleanup can resume.
        logMigration("cleanup-pending", { batch: plan.id }, error);
    }
}
