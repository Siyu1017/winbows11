import ModuleManager from "../moduleManager.js";
import timer from "../runtime/timer.js";
import { initializeSystemFS, isUsingMemorySystemFS } from "../fs/systemFs.ts";
import { detectLegacyFilesystem, hasLegacyFilesystem, migrateLegacyFilesystem, showMigrationUI } from "../fs/legacyMigration.ts";
import Logger from "../runtime/logger.js";
import { setDiagnosticState, WinbowsDebugLog } from "../runtime/debugLog.js";
import { bootStage, currentBootStage } from "./bootDiagnostics.js";
import raiseBSOD from "../errors/raiseBSOD.js";
import i18n, { initializeLocalization } from "../i18n/i18n.ts";
import { withProfileMigrationLock } from "../users/profileMigration.ts";
import { installSystemResources } from "./installSystemResources.js";

const logger = new Logger({ module: 'Boot' });

// Keep the normal startup modules in the ROM bundle, but defer their side effects during installation.
const loadRuntime = () => import(/* webpackMode: "eager" */ "./continueBoot.js");

async function boot() {
    const install = window.installSystemResources === true;
    delete window.installSystemResources;
    const runtime = install ? null : await loadRuntime();
    timer.group('Boot');
    initializeLocalization();
    await bootStage('register-core-modules', () => {
        ModuleManager.register('Logger', Logger, 'original');
        ModuleManager.register('WinbowsDebugLog', WinbowsDebugLog, 'original');
        if (runtime) ModuleManager.register('viewport', runtime.viewport, 'original');
    });

    const legacyStorage = await bootStage('detect-legacy-storage', detectLegacyFilesystem);
    const fs = await bootStage('mount-storage', initializeSystemFS);
    let storageMigrationComplete = legacyStorage.status === 'absent';

    if (legacyStorage.status === 'available') {
        await bootStage('migrate-legacy-storage', async () => {
            await showMigrationUI(i18n, update => withProfileMigrationLock(async () => {
                if (isUsingMemorySystemFS()) throw new Error('Persistent storage is required to migrate the previous filesystem safely.');
                if (await hasLegacyFilesystem(true)) await migrateLegacyFilesystem(fs, update);
                storageMigrationComplete = true;
            }), !install);
        });
    }

    ModuleManager.register("fs", fs, "original");
    timer.mark('File System');

    if (install) {
        const storageReady = storageMigrationComplete && !isUsingMemorySystemFS();
        await bootStage('install-system-resources', () => installSystemResources(fs, logger, storageReady));
    }

    const { viewport, continueBoot } = runtime ?? await loadRuntime();
    if (install) ModuleManager.register('viewport', viewport, 'original');
    await continueBoot(fs, legacyStorage, storageMigrationComplete, logger);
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
    await raiseBSOD(error, { manualRetry });
}
