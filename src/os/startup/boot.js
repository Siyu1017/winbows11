import ModuleManager from "../moduleManager.js";
import timer from "../runtime/timer.js";
import { loading, viewport } from "../ui/viewport.js";
import { initializeSystemFS } from "../fs/systemFs.ts";
import { createFileURL } from "../fs/fileUrl.ts";
import { hasLegacyFilesystem, migrateLegacyFilesystem, showMigrationUI } from "../fs/legacyMigration.ts";
import main from "../kernel/kernel.js";
import Logger, { WinbowsDebugLog } from "../runtime/logger.js";
import { PackageManager } from "../packages/packageManager.ts";
import { provisionSystemPackages } from "../startup/systemPackageProvisioning.ts";
import { installStartupPackages } from "./startupPackageInstallation.ts";
import { WRTLauncher } from "../kernel/wrt/wrtLauncher.ts";
import { ApplicationCatalog } from "../packages/applicationCatalog.ts";
import { ensureSystemResources } from "../startup/systemResourceIntegrity.ts";
import "../runtime/systemState.js";
import raiseBSOD from "../errors/raiseBSOD.js";
import { getJsonFromURL } from "../../shared/utils.ts";
import SystemInformation from "../runtime/systemInformation.ts";
import options from "../runtime/systemOptions.ts";
import i18n, { initializeLocalization } from "../i18n/i18n.ts";

const STARTUP_PACKAGES = ['Microhard.Winbows.Edge', 'Microhard.Winbows.Info'];

async function boot() {
    initializeLocalization();
    ModuleManager.register('Logger', Logger, 'original');
    ModuleManager.register('WinbowsDebugLog', WinbowsDebugLog, 'original');
    ModuleManager.register('viewport', viewport, 'original');

    timer.group('Boot');

    const needsMigration = await hasLegacyFilesystem();
    const fs = await initializeSystemFS();

    if (needsMigration) {
        await showMigrationUI(i18n, async update => {
            await migrateLegacyFilesystem(fs, update);
        });
    }

    ModuleManager.register("fs", fs, "original");
    timer.mark('File System');

    const logger = new Logger({
        module: 'Boot'
    })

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
        logger.error(`Failed to initialize devtool: ${e instanceof Error ? e.message : String(e)}`);
    }

    logger.info('Starting Winbows11...');

    const checkIntegrityText = loading.textWithProgress(i18n.t('boot.checkResources'), 0);
    await ensureSystemResources({
        fs, logger,
        forceRestoreCriticalResources: options.get('Resources.IntegrityCheck.OverrideLocalCriticalResources'),
        onProgress: ({ completed, total }) => {
            checkIntegrityText.update(i18n.t('boot.checkProgress', { completed, total }));
            loading.setProgress(completed / total * 10);
        }
    });

    timer.mark('Checking resource integrity');

    try {
        createFileURL(fs, 'C:/Winbows/System32/icons/applications/start.ico').then(url => {
            loading.image.style.backgroundImage = `url(${url})`;
        })
    } catch (e) {
        console.error(e);
    }

    timer.group('Package Manager');

    const packageManager = new PackageManager(fs);
    await packageManager.initialize();
    ModuleManager.register("PackageManager", packageManager, "original");

    timer.mark('initialize');

    const baseProgress = 10;
    const packageLoadingText = loading.textWithProgress(i18n.t('boot.packages'), baseProgress);

    let completed = 0;
    await provisionSystemPackages(packageManager, progress => {
        if (completed == progress.completed) return;
        completed = progress.completed;
        packageLoadingText.update(i18n.t('boot.packageProgress', progress));
        loading.setProgress(baseProgress + (progress.completed / progress.total) * 50);
    }, (message, error) => logger.warn(message, error));
    timer.mark('provision system packages');
    await installStartupPackages(packageManager, STARTUP_PACKAGES, {
        onStart: () => loading.textWithProgress(i18n.t('boot.startupApps'), 60),
        warn: (message, error) => logger.warn(message, error)
    });
    timer.groupEnd('Package Manager');

    const applicationCatalog = new ApplicationCatalog(packageManager);
    await applicationCatalog.refresh();
    ModuleManager.register("ApplicationCatalog", applicationCatalog, "original");

    const wrtLauncher = new WRTLauncher(fs, packageManager);
    ModuleManager.register("WRTLauncher", wrtLauncher, "original");

    await fs.mkdir('C:/', { recursive: true });

    // Start Winbows kernel
    await main();
}

try {
    await boot();
} catch (error) {
    raiseBSOD(error instanceof Error ? error : new Error(String(error)));
}
