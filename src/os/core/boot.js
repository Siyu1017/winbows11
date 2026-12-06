import ModuleManager from "../moduleManager.js";
import timer from "./timer.js";
import { loading, viewport } from "./viewport.js";
import { initializeSystemFS } from "../fs/systemFs.ts";
import { createFileURL } from "../fs/fileUrl.ts";
import { hasLegacyFilesystem, migrateLegacyFilesystem, showMigrationUI } from "../fs/legacyMigration.ts";
import main from "../kernel/kernel.js";
import Logger, { WinbowsDebugLog } from "./log.js";
import { codes } from "../../shared/events.js";
import { PackageManager } from "../packages/packageManager.ts";
import { loadPackage } from "../packages/loader.ts";
import { provisionSystemPackages } from "../packages/systemPackageProvisioner.ts";
import { WRTLauncher } from "../kernel/wrt/wrtLauncher.ts";
import { ApplicationCatalog } from "../packages/applicationCatalog.ts";
import "./stat.js";
import raiseBSOD from "./raiseBSOD.js";
import { getJsonFromURL } from "../../shared/utils.ts";
import SystemInformation from "./sysInfo.ts";
import path from "../fs/path.ts"
import options from "./options.ts";

async function boot() {
    ModuleManager.register('Logger', Logger, 'original');
    ModuleManager.register('WinbowsDebugLog', WinbowsDebugLog, 'original');
    ModuleManager.register('viewport', viewport, 'original');

    timer.group('Boot');

    const needsMigration = await hasLegacyFilesystem();
    const fs = await initializeSystemFS();

    if (needsMigration) {
        await showMigrationUI(async update => {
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

    const checkIntegrityText = loading.textWithProgress('Checking resource integrity...', 0);
    const requires = [
        "C:/Winbows/System/styles/app.css"
    ];
    for (const file of requires) {
        if (!await fs.exists(file) || options.get('Resources.IntegrityCheck.OverrideLocalCriticalResources')) {
            try {
                if (/^c:\//i.test(file)) {
                    await fetch(`/${file.replace(/^c:\//i, '')}`).then(res => res.blob()).then(async blob => {
                        await fs.mkdir(path.dirname(file), { recursive: true });
                        await fs.writeFile(file, blob);
                        logger.info(`Critical system file ${file} was missing and has been restored.`);
                    })
                    continue;
                }
            } catch (e) {
                logger.error(e instanceof Error ? e.message : String(e));
            }
            localStorage.removeItem("WINBOWS_BUILD_ID");

            let events;
            try {
                events = JSON.parse(localStorage.getItem("WINBOWS_EVENTS") || '[]');
            } catch {
                events = [];
            }

            if (!Array.isArray(events)) {
                events = [];
            }

            events.push({
                evt: 'CRASH',
                code: codes['CORRUPTED_INSTALLATION'],
                msg: 'A corrupted Windows installation has been detected',
                ts: Date.now()
            });
            localStorage.setItem("WINBOWS_EVENTS", JSON.stringify(events));
            throw new Error(`Critical system file not found: ${file}`);
        }
    }

    const resources = [
        "C:/Winbows/Fonts/Segoe Fluent Icons.ttf",
        "C:/Winbows/System32/icons/applications/start.ico",
        "C:/Winbows/System32/icons/applications/start2.ico",
        "C:/Winbows/System32/icons/applications/taskview.ico",
        "C:/Winbows/System32/icons/applications/taskview2.ico",
        "C:/Winbows/System32/icons/controls/close.png",
        "C:/Winbows/System32/icons/controls/minimize.png",
        "C:/Winbows/System32/icons/controls/maxmin.png",
        "C:/Winbows/System32/icons/controls/maximize.png",
        "C:/Winbows/System32/icons/emblems/shortcut.ico",
        "C:/Winbows/System32/icons/files/executable.ico",
        "C:/Winbows/System32/icons/files/font.ico",
        "C:/Winbows/System32/icons/files/generic.ico",
        "C:/Winbows/System32/icons/files/image.ico",
        "C:/Winbows/System32/icons/files/program.ico",
        "C:/Winbows/System32/icons/folders/folder.ico",
        "C:/Winbows/System32/icons/author.ico",
        "C:/Winbows/System32/icons/github.png",
        "C:/Winbows/System32/icons/user.png",
        "C:/Winbows/Web/Screen/img100.jpg",
        "C:/Winbows/Web/Wallpaper/img0.jpg",
    ]
    for (let i = 0; i < resources.length; i++) {
        const file = resources[i];
        if (!await fs.exists(file)) {
            try {
                if (/^c:\//i.test(file)) {
                    await fetch(`/${file.replace(/^c:\//i, '')}`).then(res => res.blob()).then(async blob => {
                        await fs.mkdir(path.dirname(file), { recursive: true });
                        await fs.writeFile(file, blob);
                        logger.info(`System resource file ${file} was missing and has been restored.`);
                    })
                }
            } catch (e) {
                logger.error(e instanceof Error ? e.message : String(e));
            }
        }
        checkIntegrityText.update(`Checking resource integrity (${i + 1}/${resources.length})`);
        loading.setProgress((i + 1) / resources.length * 10)
    }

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
    const packageLoadingText = loading.textWithProgress(`Preparing system packages`, baseProgress);

    let completed = 0;
    await provisionSystemPackages(packageManager, progress => {
        if (completed == progress.completed) return;
        completed = progress.completed;
        packageLoadingText.update(`Preparing system packages (${progress.completed}/${progress.total})`);
        loading.setProgress(baseProgress + (progress.completed / progress.total) * 35);
    });
    timer.mark('provision system packages');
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
