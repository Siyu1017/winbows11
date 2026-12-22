import ModuleManager from "../moduleManager.js";
import timer from "../runtime/timer.js";
import { loading, viewport } from "../ui/viewport.js";
import { initializeSystemFS } from "../fs/systemFs.ts";
import { isUsingMemorySystemVFS } from "../fs/internal/systemVFS.ts";
import { finalizeSystemPackageMigration } from "../packages/systemPackageMigration.ts";
import { PackageInstallationRecoveryError } from "../packages/installer.ts";
import { createFileURL } from "../fs/fileUrl.ts";
import { hasLegacyFilesystem, migrateLegacyFilesystem, showMigrationUI } from "../fs/legacyMigration.ts";
import main from "../kernel/kernel.js";
import Logger, { WinbowsDebugLog } from "../runtime/logger.js";
import { setDiagnosticState } from "../runtime/debugLog.js";
import { bootStage, currentBootStage } from "./bootDiagnostics.js";
import { PackageManager } from "../packages/packageManager.ts";
import { provisionSystemPackages } from "../startup/systemPackageProvisioning.ts";
import { showSystemPackageMigration, recoverInterruptedInstallation } from "./packageMigrationUI.ts";
import { WRTLauncher } from "../kernel/wrt/wrtLauncher.ts";
import { ApplicationCatalog } from "../packages/applicationCatalog.ts";
import { ensureSystemResources } from "../startup/systemResourceIntegrity.ts";
import "../runtime/systemState.js";
import raiseBSOD from "../errors/raiseBSOD.js";
import { getJsonFromURL } from "../../shared/utils.ts";
import SystemInformation from "../runtime/systemInformation.ts";
import options from "../runtime/systemOptions.ts";

const logger = new Logger({ module: 'Boot' });

async function boot() {
    timer.group('Boot');
    await bootStage('register-core-modules', () => {
        ModuleManager.register('Logger', Logger, 'original');
        ModuleManager.register('WinbowsDebugLog', WinbowsDebugLog, 'original');
        ModuleManager.register('viewport', viewport, 'original');
    });

    const needsMigration = await bootStage('detect-legacy-storage', hasLegacyFilesystem);
    const fs = await bootStage('mount-storage', initializeSystemFS);

    if (needsMigration) {
        await bootStage('migrate-legacy-storage', () =>
            showMigrationUI(update => migrateLegacyFilesystem(fs, update)));
    }

    ModuleManager.register("fs", fs, "original");
    timer.mark('File System');

    try {
        const params = getJsonFromURL()
        if (
            !!!params['no-stretch'] &&
            !!!params['no-devtool'] &&
            (SystemInformation.mode == 'development' || params['dev'] || params['devtool'])
        ) {
            const Devtool = (await import("../devtool/devtool.js")).default;
            const { devtool } = Devtool();

            // Welcome message
            devtool.console.log(`%cWelcome to Winbows11\n%cGithub: Siyu1017/winbows11`, 'font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Oxygen-Sans, Ubuntu, Cantarell, "Helvetica Neue", sans-serif;background-image: linear-gradient(to right, rgba(71, 202, 250, 255), rgba(3, 124, 213, 255));-webkit-text-fill-color: #0000;background-clip: text;-webkit-background-clip: text;font-weight: 500;font-size: 4rem;', 'background:rgb(24,24,24);color:#fff;border-radius:.5rem;padding: .5rem 1rem;font-size: 1rem;display: inline-block;font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Oxygen-Sans, Ubuntu, Cantarell, "Helvetica Neue", sans-serif;');
            timer.mark('Devtool');
        }
    } catch (e) {
        logger.warn('Failed to initialize devtool', e);
    }

    logger.info('Starting Winbows11...');

    const checkIntegrityText = loading.textWithProgress('Checking resource integrity...', 0);
    await bootStage('check-system-resources', () => ensureSystemResources({
        fs, logger,
        forceRestoreCriticalResources: options.get('Resources.IntegrityCheck.OverrideLocalCriticalResources'),
        onProgress: ({ completed, total }) => {
            checkIntegrityText.update(`Checking resource integrity (${completed}/${total})`);
            loading.setProgress(completed / total * 10);
        }
    }));

    timer.mark('Checking resource integrity');

    createFileURL(fs, 'C:/Winbows/System32/icons/applications/start.ico').then(url => {
        loading.image.style.backgroundImage = `url(${url})`;
    }).catch(error => logger.warn('Could not load the boot image', error));

    timer.group('Package Manager');

    const packageManager = new PackageManager(fs);
    const preparePackages = async () => {
        await bootStage('recover-package-installation', () => recoverInterruptedInstallation(fs));
        await bootStage('migrate-system-packages', () => showSystemPackageMigration(fs, !isUsingMemorySystemVFS()));
        await bootStage('initialize-package-manager', async () => {
            await packageManager.initialize();
            ModuleManager.register("PackageManager", packageManager, "original");
        });

        timer.mark('initialize');

        const baseProgress = 10;
        const packageLoadingText = loading.textWithProgress(`Preparing system packages`, baseProgress);

        let completed = 0;
        await bootStage('provision-system-packages', async () => {
            while (true) {
                try {
                    await provisionSystemPackages(packageManager, progress => {
                        if (completed == progress.completed) return;
                        completed = progress.completed;
                        packageLoadingText.update(`Preparing system packages (${progress.completed}/${progress.total})`);
                        loading.setProgress(baseProgress + (progress.completed / progress.total) * 50);
                    }, (message, error) => logger.warn(message, error));
                    return;
                } catch (error) {
                    if (!(error instanceof PackageInstallationRecoveryError)) throw error;
                    logger.warn('Package provisioning requires installation recovery.', error);
                    await recoverInterruptedInstallation(fs);
                    packageManager.registry.invalidate();
                    await packageManager.reconcile();
                }
            }
        });
        timer.mark('provision system packages');
    };
    await preparePackages();
    timer.groupEnd('Package Manager');

    const applicationCatalog = new ApplicationCatalog(packageManager);
    await bootStage('initialize-app-catalog', async () => {
        await applicationCatalog.refresh();
        ModuleManager.register("ApplicationCatalog", applicationCatalog, "original");
    });
    await bootStage('initialize-runtime', async () => {
        const wrtLauncher = new WRTLauncher(fs, packageManager);
        ModuleManager.register("WRTLauncher", wrtLauncher, "original");
        await fs.mkdir('C:/', { recursive: true });
    });

    // Start Winbows kernel
    await bootStage('start-kernel-and-desktop', main);
    await bootStage('finalize-system-package-migration', () => finalizeSystemPackageMigration(fs));
}

let startup;
export function startWinbows() {
    return startup ??= Promise.resolve().then(boot);
}

try {
    await startWinbows();
    setDiagnosticState('boot', { status: 'completed' });
} catch (error) {
    const manualRetry = ["recover-package-installation", "migrate-system-packages", "provision-system-packages", "finalize-system-package-migration"].includes(currentBootStage());
    raiseBSOD(error, { manualRetry });
}
