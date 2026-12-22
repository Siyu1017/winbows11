import type { NodeFS } from "../fs/nodeFs";
import { detectSystemPackageMigration, migrateSystemPackages, OptionalPackageMigrationError, type PackageMigrationPhase } from "../packages/systemPackageMigration";
import { showMigrationDialog, type MigrationTaskUpdate } from "../ui/migrationUI";
import { WinbowsDebugLog } from "../runtime/debugLog.js";
import { recoverPackageInstallation } from "../packages/installer";

const labels: Record<PackageMigrationPhase, string> = {
    check: "Checking installed package",
    catalog: "Checking official package catalog",
    download: "Downloading",
    signature: "Verifying signature",
    verify: "Verifying archive and files",
    extract: "Extracting archive",
    stage: "Replacement verified and staged",
    backup: "Preserving previous installation",
    install: "Installing",
    receipt: "Updating receipt",
    complete: "Completed",
    failed: "Failed"
};

/** Usually recovery completes invisibly; a failed attempt offers an in-page retry. */
export async function recoverInterruptedInstallation(fs: NodeFS): Promise<void> {
    try { await recoverPackageInstallation(fs); }
    catch (error) {
        WinbowsDebugLog.append({ module: "PackageMigration", level: "warn", args: ["Interrupted package recovery needs retry", error] });
        await showMigrationDialog({
            title: "Package recovery required",
            paragraphs: ["An interrupted package operation must be recovered before Winbows can start. Recovery data is retained."],
            tasks: [{ key: "installation", label: "Recover previous installation", failure: "Package recovery failed" }],
            resume: true,
            retryInPlace: true
        }, async update => {
            await recoverPackageInstallation(fs);
            update({ key: "installation", complete: true });
        });
    }
}

/** Package migration uses the pre-boot filesystem migration dialog and styles. */
export async function showSystemPackageMigration(fs: NodeFS, persistent: boolean): Promise<void> {
    const migration = await detectSystemPackageMigration(fs);
    if (!migration) return;

    const paragraphs = [
        "Winbows detected official system packages installed using a previous signing format. Required packages must be replaced with independently verified version 2 packages before Winbows can start. Optional legacy packages remain unavailable until migrated.",
        "Migration may take some time depending on your network speed. Your user data will be preserved.",
        "Keep this page open until migration is complete. Winbows supports one browser tab at a time."
    ];
    if (!persistent) paragraphs.push("This session is using temporary storage. Closing or refreshing the page will lose session data and migration progress.");

    const run = async (update: (event: MigrationTaskUpdate) => void, essentialOnly = false) => {
        await migrateSystemPackages(fs, migration, event => update({
            key: event.packageName,
            text: `${event.packageName} — ${labels[event.phase]}`,
            progress: event.progress,
            complete: event.phase === "complete"
        }), persistent, essentialOnly);
    };

    await showMigrationDialog({
        title: "Package migration required",
        paragraphs,
        tasks: migration.packages.map(name => ({ key: name, label: name, failure: `Failed to migrate ${name}` })),
        resume: Boolean(migration.plan),
        wrapTaskText: true,
        retryInPlace: !persistent,
        allowDefer: (_name, error) => error instanceof OptionalPackageMigrationError,
        deferLabel: "Migrate optional packages later",
        deferMigration: update => run(update, true),
        onFailure(name, error) {
            WinbowsDebugLog.append({ module: "PackageMigration", level: "error", args: [{ event: "package-migration-ui-failed", packageName: name }, error] });
        }
    }, run);
}
