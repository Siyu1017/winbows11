import type { PackageManager } from "../packages/packageManager";
import type { PackageInstallProgress } from "../packages/types";
import { isRequiredSystemPackage } from "../packages/requiredSystemPackages";
import { PackageInstallationRecoveryError } from "../packages/installer";
import { REQUIRED_SYSTEM_PACKAGE_NAMES } from "../../shared/packages/constants";
import { PackageOperation } from "../packages/packageDiagnostics";
import { fetchSystemPackageIndex } from "../packages/systemPackageCatalog";
import { setDiagnosticState } from "../runtime/debugLog.js";

const PROVISION_CONCURRENCY = 2;
const PROGRESS_INTERVAL = 50;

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

    const results = await Promise.allSettled(Array.from({ length: Math.min(concurrency, items.length) },() => worker()));
    const failure = results.find(result => result.status === "rejected" && result.reason instanceof PackageInstallationRecoveryError) ??
        results.find(result => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
}

const pendingProvisioning = new WeakMap<PackageManager, Promise<void>>();

export function provisionSystemPackages(
    packageManager: PackageManager,
    onProgress?: SystemPackageProvisionProgressHandler,
    warn: (message: string, error: unknown) => void = console.warn
): Promise<void> {
    const existing = pendingProvisioning.get(packageManager);
    if (existing) return existing;
    const pending = runProvisioning(packageManager, onProgress, warn).finally(() => pendingProvisioning.delete(packageManager));
    pendingProvisioning.set(packageManager, pending);
    return pending;
}

async function runProvisioning(packageManager: PackageManager, onProgress: SystemPackageProvisionProgressHandler | undefined,
    warn: (message: string, error: unknown) => void): Promise<void> {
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
    let packages;
    try {
        packages = await fetchSystemPackageIndex(diagnostic);
    } catch (error) {
        // A catalog fetch or authentication failure cannot authorize a replacement.
        // The desktop can still start with a freshly verified essential package set.
        try {
            for (const name of REQUIRED_SYSTEM_PACKAGE_NAMES) await packageManager.requireTrustedSystemPackage(name, diagnostic.id);
        } catch (verificationError) {
            throw new AggregateError([error, verificationError], "Could not load the official catalog or verify all required system packages", { cause: error });
        }
        diagnostic.record("catalog-unavailable-retained-required-packages", { error });
        warn("Could not load the official system catalog; retained the verified required packages.", error);
        return;
    }

    // Check existing receipts before any provisioning worker can replace data.
    diagnostic.step("check-installed-signing-versions");
    const blockedOptional = new Set<string>();
    await runConcurrent(packages, PROVISION_CONCURRENCY, async pkg => {
        try { await packageManager.assertInstalledPackageSigningVersion(pkg.name); }
        catch (error) {
            if (isRequiredSystemPackage(pkg.name)) throw error;
            blockedOptional.add(pkg.name);
            warn(`Optional package ${pkg.name} needs migration before it can be opened.`, error);
        }
    });

    const progressMap = new Map<string, number>(
        packages.map(pkg => [pkg.name, 0])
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
    diagnostic.step("provision-index-packages", { total: packages.length, previouslyRemoved: removed.size });
    emitProgress(true);
    await runConcurrent(packages, PROVISION_CONCURRENCY, async pkg => {
        const operation = new PackageOperation("provision", "installed", pkg.name, pkg.version, diagnostic.id);
        try { await operation.run(async () => {
            if (blockedOptional.has(pkg.name)) {
                setPackageProgress(pkg.name, 1, true);
                return;
            }
            if (removed.has(pkg.name) && !isRequiredSystemPackage(pkg.name)) {
                operation.record("skipped-removed");
                setPackageProgress(pkg.name, 1, true);
                return;
            }

            operation.step("check-installed-state");
            const installed = await packageManager.get(pkg.name);
            operation.record("local-availability", { installed: Boolean(installed), installedVersion: installed?.version ?? null });
            setPackageProgress(pkg.name, 0.05);

            const verification = installed ? await packageManager.verify(pkg.name, operation.id) : null;
            const trusted = verification?.valid && verification.receiptValid && verification.trusted &&
                verification.role === "system" && verification.packageType === "system";
            setPackageProgress(pkg.name, 0.35);
            if (trusted && verification.version === pkg.version && verification.archiveSha256 === pkg.archiveSha256) {
                operation.record("catalog-release-already-installed", { version: pkg.version });
                setPackageProgress(pkg.name, 1, true);
                return;
            }
            if (installed && !trusted) operation.record("local-verification-rejected");
            operation.step("install-system-package", { previousVerified: Boolean(trusted), version: pkg.version });
            const startProgress = progressMap.get(pkg.name) ?? 0;
            try {
                await packageManager.install(pkg.url, event => {
                    const installProgress = getInstallProgress(event);
                    const progress = startProgress + (0.95 - startProgress) * installProgress;
                    setPackageProgress(pkg.name, progress);
                }, pkg, operation.id);
            } catch (error) {
                // A failed recovery cannot be treated as a failed download or update.
                if (error instanceof PackageInstallationRecoveryError || !trusted) throw error;
                operation.record("system-package-replacement-failed", { error });
                try {
                    const retained = await packageManager.requireTrustedSystemPackage(pkg.name, operation.id);
                    operation.record("retained-verified-system-package", { version: retained.version });
                } catch (verificationError) {
                    operation.record("retained-package-verification-failed", { error: verificationError });
                    throw new AggregateError([error, verificationError], `Could not replace ${pkg.name} or verify its previous installation`, { cause: error });
                }
                warn(`Could not replace system package ${pkg.name}; retained its verified installation.`, error);
                setPackageProgress(pkg.name, 1, true);
                return;
            }

            operation.step("require-trusted-system-package");
            await packageManager.requireTrustedSystemPackage(pkg.name, operation.id);
            setPackageProgress(pkg.name, 1, true);
        }); } catch (error) {
            if (error instanceof PackageInstallationRecoveryError || isRequiredSystemPackage(pkg.name)) throw error;
            warn(`Could not prepare optional system package: ${pkg.name}`, error);
            setPackageProgress(pkg.name, 1, true);
        }
    });

    emitProgress(true);
}
