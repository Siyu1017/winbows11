import i18n from "../i18n/i18n";
import type { NodeFS } from "../fs/nodeFs";
import { detectSystemPackageMigration, migrateSystemPackages, OptionalPackageMigrationError } from "../packages/systemPackageMigration";
import { showMigrationDialog, type MigrationTaskUpdate } from "../ui/migrationUI";
import { WinbowsDebugLog } from "../runtime/debugLog.js";
import { recoverPackageInstallation } from "../packages/installer";

/** Usually recovery completes invisibly; a failed attempt offers an in-page retry. */
export async function recoverInterruptedInstallation(fs: NodeFS): Promise<void> {
    try { await recoverPackageInstallation(fs); }
    catch (error) {
        WinbowsDebugLog.append({ module: "PackageMigration", level: "warn", args: ["Interrupted package recovery needs retry", error] });
        await showMigrationDialog({
            title: i18n.t("migration.packageRecovery.title"),
            paragraphs: [i18n.t("migration.packageRecovery.description")],
            tasks: [{ key: "installation", label: i18n.t("migration.packageRecovery.label"), failure: i18n.t("migration.packageRecovery.error") }],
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
        i18n.t("migration.packageSigning.description"),
        i18n.t("migration.packageSigning.duration"),
        i18n.t("migration.packageSigning.keepOpen")
    ];
    if (!persistent) paragraphs.push(i18n.t("migration.packageSigning.temporaryStorage"));

    const run = async (update: (event: MigrationTaskUpdate) => void, essentialOnly = false) => {
        await migrateSystemPackages(fs, migration, event => {
            const detail = event.missingRelease ? i18n.t("migration.packageSigning.missingRelease") : event.error;
            update({
                key: event.packageName,
                text: detail
                    ? `${i18n.t("migration.packageSigning.error", { name: event.packageName })}: ${detail}`
                    : `${event.packageName} — ${i18n.t("migration.packageSigning." + event.phase)}`,
                failed: event.phase === "failed",
                progress: event.progress,
                complete: event.phase === "complete"
            });
        }, persistent, essentialOnly);
    };

    await showMigrationDialog({
        title: i18n.t("migration.packageSigning.title"),
        paragraphs,
        tasks: migration.packages.map(name => ({ key: name, label: name, failure: i18n.t("migration.packageSigning.error", { name }) })),
        resume: Boolean(migration.plan),
        wrapTaskText: true,
        retryInPlace: !persistent,
        isPartialFailure: error => error instanceof OptionalPackageMigrationError,
        allowDefer: (_name, error) => error instanceof OptionalPackageMigrationError,
        deferLabel: i18n.t("migration.packageSigning.defer"),
        deferMigration: update => run(update, true),
        onFailure(name, error) {
            WinbowsDebugLog.append({ module: "PackageMigration", level: "error", args: [{ event: "package-migration-ui-failed", packageName: name }, error] });
        }
    }, run);
}
