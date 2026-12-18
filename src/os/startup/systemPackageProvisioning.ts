import type { PackageManager } from "../packages/packageManager";
import type { PackageInstallProgress } from "../packages/types";
import { isNewerRelease } from "../packages/packageVersion";
import { isRequiredSystemPackage } from "../packages/requiredSystemPackages";
import { SHA256_RE, PACKAGE_INDEX_SCHEMA_VERSION, STORE_PACKAGE_NAME } from "../../shared/packages/constants";
import { PackageOperation } from "../packages/packageDiagnostics";
import { setDiagnosticState } from "../runtime/debugLog.js";

const PROVISION_CONCURRENCY = 2;
const PROGRESS_INTERVAL = 50;
const INFO_PACKAGE_NAME = "Microhard.Winbows.Info";
const PACKAGE_UPDATE_DOWNLOAD_TIMEOUT = 10_000;

interface SystemPackageIndexEntry {
    name: string;
    version: string;
    url: string;
    archiveSha256: string;
    localized?: boolean;
}

interface SystemPackageIndex {
    schemaVersion: number;
    packages: SystemPackageIndexEntry[];
}

export interface SystemPackageProvisionProgress {
    progress: number;
    completed: number;
    total: number;
}

export type SystemPackageProvisionProgressHandler = (progress: SystemPackageProvisionProgress) => void;

function getInstallProgress(event: PackageInstallProgress): number {
    const progress = Math.max(0, Math.min(event.progress, 1));

    switch (event.stage) {
        case "metadata":
            return progress * 0.05;
        case "download":
            return 0.05 + progress * 0.5;
        case "verify":
            return 0.55 + progress * 0.15;
        case "extract":
            return 0.7 + progress * 0.1;
        case "write":
            return 0.8 + progress * 0.15;
        case "commit":
            return 0.95 + progress * 0.05;
        case "complete":
            return 1;
        default:
            return 0;
    }
}

async function runConcurrent<T>(items: T[], concurrency: number, handler: (item: T) => Promise<void>): Promise<void> {
    let nextIndex = 0;

    const worker = async () => {
        while (true) {
            const index = nextIndex++;
            if (index >= items.length) {
                return;
            }
            await handler(items[index]);
        }
    };

    await Promise.all(Array.from({ length: Math.min(concurrency, items.length) },() => worker()));
}

export async function provisionSystemPackages(
    packageManager: PackageManager,
    onProgress?: SystemPackageProvisionProgressHandler,
    warn: (message: string, error: unknown) => void = console.warn
): Promise<void> {
    const diagnostic = new PackageOperation("provision-system-packages", "network");
    setDiagnosticState("systemPackages", { status: "provisioning" });
    try {
        await diagnostic.run(() => provision(packageManager, diagnostic, onProgress, warn));
        setDiagnosticState("systemPackages", { status: "ready" });
    } catch (error) {
        setDiagnosticState("systemPackages", { status: "failed" });
        throw error;
    }
}

async function provision(
    packageManager: PackageManager,
    diagnostic: PackageOperation,
    onProgress: SystemPackageProvisionProgressHandler | undefined,
    warn: (message: string, error: unknown) => void
): Promise<void> {
    diagnostic.step("fetch-system-index");
    const response = await fetch("/packages/system-packages.json", { cache: "no-store" });
    diagnostic.record("response", { httpStatus: response.status });
    if (!response.ok) {
        throw new Error(`Failed to load system package index: ${response.status}`);
    }

    diagnostic.step("validate-system-index");
    let index: SystemPackageIndex;
    try {
        index = await response.json();
    } catch (error) {
        if (error instanceof SyntaxError) throw new Error("System package index contains invalid JSON");
        throw error;
    }
    if (index?.schemaVersion !== PACKAGE_INDEX_SCHEMA_VERSION || !Array.isArray(index.packages)) {
        throw new Error("Invalid system package index");
    }

    for (const [position, pkg] of index.packages.entries()) {
        if (
            !pkg || typeof pkg.name !== "string" ||
            typeof pkg.version !== "string" ||
            typeof pkg.url !== "string" ||
            typeof pkg.archiveSha256 !== "string" ||
            !SHA256_RE.test(pkg.archiveSha256)
        ) {
            throw new Error(`Invalid system package index entry at position ${position}`);
        }
    }

    const progressMap = new Map<string, number>(
        index.packages.map(pkg => [pkg.name, 0])
    );

    let lastProgressEmit = 0;
    let progressTimer: ReturnType<typeof setTimeout> | null = null;

    const flushProgress = () => {
        if (!onProgress) return;

        const values = [...progressMap.values()];
        const total = values.length;
        const completed = values.filter(value => value >= 1).length;
        const progress = total === 0 ? 1 : values.reduce((sum, value) => sum + value, 0) / total;

        lastProgressEmit = Date.now();

        onProgress({
            progress,
            completed,
            total
        });
    };

    const emitProgress = (force = false) => {
        if (!onProgress) return;

        const elapsed = Date.now() - lastProgressEmit;

        if (force || elapsed >= PROGRESS_INTERVAL) {
            if (progressTimer !== null) {
                clearTimeout(progressTimer);
                progressTimer = null;
            }

            flushProgress();
            return;
        }

        if (progressTimer !== null) {
            return;
        }

        progressTimer = setTimeout(() => {
            progressTimer = null;
            flushProgress();
        }, PROGRESS_INTERVAL - elapsed);
    };

    const setPackageProgress = (name: string, progress: number, force = false) => {
        const current = progressMap.get(name) ?? 0;
        const next = Math.max(current, Math.min(Math.max(progress, 0), 1));

        if (next === current) {
            return;
        }

        progressMap.set(name, next);
        emitProgress(force);
    };

    const removed = new Set(await packageManager.registry.listRemovedSystemPackages());
    diagnostic.step("provision-index-packages", { total: index.packages.length, previouslyRemoved: removed.size });
    emitProgress(true);
    await runConcurrent(index.packages, PROVISION_CONCURRENCY, async pkg => {
        const operation = new PackageOperation("provision", "installed", pkg.name, pkg.version, diagnostic.id);
        await operation.run(async () => {
            if (removed.has(pkg.name) && !isRequiredSystemPackage(pkg.name)) {
                operation.record("skipped-removed");
                setPackageProgress(pkg.name, 1, true);
                return;
            }

            operation.step("check-installed-state");
            const installed = await packageManager.get(pkg.name);
            operation.record("local-availability", { installed: Boolean(installed), installedVersion: installed?.version ?? null });
            let needsInstall = !installed;
            const release = { ...pkg, packageType: "system" as const };

            setPackageProgress(pkg.name, 0.05);

            if (installed) {
                operation.step("verify-local-package");
                const verification = await packageManager.verify(pkg.name, operation.id);
                setPackageProgress(pkg.name, 0.35);
                if (
                    !verification.valid ||
                    !verification.receiptValid ||
                    !verification.trusted ||
                    verification.role !== "system" ||
                    verification.packageType !== "system"
                ) {
                    needsInstall = true;
                    operation.record("local-verification-rejected");
                } else if (pkg.name === STORE_PACKAGE_NAME) {
                    // Keep the Store itself compatible with the current system APIs.
                    const reader = await packageManager.openSystemPackage(pkg.name);
                    setPackageProgress(pkg.name, 0.65);
                    needsInstall = isNewerRelease(release, reader.metadata.version, reader.metadata.archive.sha256);
                    operation.record("checked-store-version", { updateRequired: needsInstall });
                }
            }

            if (needsInstall) {
                operation.step("install-system-package");
                const startProgress = progressMap.get(pkg.name) ?? 0;

                await packageManager.install(pkg.url, event => {
                    const installProgress = getInstallProgress(event);
                    const progress = startProgress + (0.95 - startProgress) * installProgress;

                    setPackageProgress(pkg.name, progress);
                }, release, operation.id);
            }

            operation.step("require-trusted-system-package");
            await packageManager.requireTrustedSystemPackage(pkg.name, operation.id);

            if ((pkg.name === INFO_PACKAGE_NAME || pkg.localized === true) && !needsInstall) {
                operation.step("check-optional-info-update");
                try {
                    const reader = await packageManager.openSystemPackage(pkg.name);
                    if (isNewerRelease(release, reader.metadata.version, reader.metadata.archive.sha256)) {
                        const signal = AbortSignal.timeout(PACKAGE_UPDATE_DOWNLOAD_TIMEOUT);
                        await packageManager.update(pkg.url, undefined, release, signal, operation.id);
                    }
                } catch (error) {
                    operation.record("optional-update-failed", { error });
                    warn(`Could not update bundled app: ${pkg.name}`, error);
                }
            }

            setPackageProgress(pkg.name, 1, true);
        });
    });

    emitProgress(true);
}
