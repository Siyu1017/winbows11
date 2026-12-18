import WinUI from "../../lib/winui/winui.js";
import ModuleManager from "../moduleManager.js";
import appRegistry from "./appRegistry.js";
import { commandRegistry } from "./shell/commandRegistry.js";
import { ShellInstance } from "./shell/shell.js";
import { enumerateVolumes, getSystemFS } from "../fs/systemFs.ts";
import ThemeManager from "./themeManager.js";
import i18n, { languageSettings } from "../i18n/i18n.ts";
import rom from "../storage/rom.js";
// import { tasklist } from "../kernel/wrt/wrt.ts";
import initializeExplorer from "../explorer/explorer.wrt";
import SystemInformation from "../runtime/systemInformation.ts";
import Logger from "../runtime/logger.js";
import timer, { getDuration, marks } from "../runtime/timer.js";
import fileViewers from "./fileViewer.js";
import fileIcons from "./fileIcon.js";
import { loading, winbowsIcon } from "../ui/viewport.js";
import { createApplicationCatalogAPI } from "../packages/applicationCatalog.ts";
import { createPackageStoreAPI } from "../packages/packageStore.ts";
import { createAppPins } from "../explorer/appPins.ts";
import { STORE_PACKAGE_NAME } from "../../shared/packages/constants.js";
import path from "../fs/path.ts"
import { Link } from "./link/index.ts";

async function init() {
    try {
        // await VFS_TESTER();
    } catch (e) {
        console.warn('Initialization interrupted.\nTo proceed, call the proceed() function manually.');
        await (function () {
            return new Promise(resolve => {
                window.proceed = resolve;
            });
        })();
    }

    loading.textWithProgress(i18n.t('boot.system'), 60);

    const logger = new Logger({
        module: 'System'
    })
    logger.info('Initializing system...');
    timer.groupEnd();
    timer.group('System');

    function pickMethods(object, methods) {
        return Object.fromEntries(methods.map(name => [name, object[name].bind(object)]));
    }

    const WApplication = (await import('./WApplication/WApplication.js')).default;
    const tasklist = ModuleManager.get('tasklist');
    const fs = getSystemFS();
    const applicationCatalog = ModuleManager.get('ApplicationCatalog');
    const System = {};

    const PackageManager = ModuleManager.get('PackageManager');
    const WrtPackageManager = pickMethods(PackageManager, ['install', 'update', 'uninstall', 'has', 'get', 'list']);
    const ApplicationCatalog = ModuleManager.get('ApplicationCatalog');
    const wrtApplicationCatalog = pickMethods(ApplicationCatalog, ['refresh'])

    System.applications = createApplicationCatalogAPI(applicationCatalog);
    System.store = createPackageStoreAPI(fs, PackageManager, applicationCatalog, (name, argv) => System.shell.launchPackage(name, argv));
    const appPins = createAppPins(applicationCatalog, localStorage, () =>
        ModuleManager.get('IconManager')?.getAppOrder() ?? []
    );
    ModuleManager.register('AppPins', appPins, 'original');
    System.pins = appPins.api;
    System.commandRegistry = commandRegistry;
    System.WinUI = WinUI;
    System.WApplication = '';
    System.theme = ThemeManager;
    Object.defineProperty(System, 'language', { value: languageSettings, enumerable: true });
    System.rom = rom;
    System.tasklist = tasklist;
    System.ShellInstance = ShellInstance;
    System.information = SystemInformation;
    System.fileViewers = fileViewers;
    System.fileIcons = fileIcons;
    System.storage = Object.freeze({ enumerateVolumes });
    System.Link = Link;

    const _WRT = ModuleManager.get('WRT');
    ModuleManager.update('WRT', class extends _WRT {
        constructor(options = {}) {
            super(options);

            this.mountAPI({ name: 'appRegistry', api: appRegistry });
            this.mountAPI({ name: 'ShellInstance', api: ShellInstance });
            this.mountAPI({ name: 'WinUI', api: WinUI });
            this.mountAPI({ name: 'tasklist', api: System.tasklist });
            this.mountAPI({ name: 'WApplication', api: WApplication.register(this) });
            this.mountAPI({ name: 'System', api: System });
            this.mountAPI({ name: 'PackageManager', api: WrtPackageManager });
            this.mountAPI({ name: 'ApplicationCatalog', api: wrtApplicationCatalog })
        }
    }, 'system');
    const WRT = ModuleManager.get('WRT');
    timer.mark('API registration');

    const pseudoProcess = new WRT({
        code: '//! System pseudo-process',
        __filename: 'C:/Winbows/System/system.js',
        options: {
            keepAlive: true
        },
        icon: winbowsIcon
    })
    pseudoProcess.process.title = 'System';
    pseudoProcess.main();
    pseudoProcess.process.on('exit', () => {
        logger.fatal('System process exited');
    })
    System.processAPIs = pseudoProcess.apis;
    // System.systemProcess = pseudoProcess;
    logger.info('System pseudo-process created');

    function setupShell() {
        if (pseudoProcess.alive == false) return;
        System.shell = new ShellInstance(pseudoProcess.process);
        System.shell.on('dispose', setupShell);
        System.shell.stderr.on('data', (dt) => {
            console.error(dt);
        })
    }
    setupShell();
    commandRegistry.register('store', {
        description: 'Opens Microhard Store, reinstalling it if needed.',
        usage: 'store',
        options: {},
        category: 'built-in',
        literalArguments: true,
        handler: async ({ args }, shell) => {
            if (!await PackageManager.has(STORE_PACKAGE_NAME)) await System.store.install(STORE_PACKAGE_NAME);
            return shell.launchPackage(STORE_PACKAGE_NAME, args);
        }
    });
    timer.mark('System process');

    ModuleManager.register('System', System, 'original');

    try {
        for (const path of ['C:/User', 'C:/User/Desktop', 'C:/User/Documents', 'C:/User/Downloads', 'C:/User/Music', 'C:/User/Pictures', 'C:/User/Videos', 'C:/User/AppData', 'C:/User/AppData/Local', 'C:/User/AppData/Local/Temp']) {
            await fs.mkdir(path, { recursive: true }).catch(error => { if (error?.code !== 'EEXIST') throw error; });
        }
    } catch (e) {
        logger.error(e);
    }

    timer.mark('Setting up directory');
    logger.info('System initialized');
    await initializeExplorer();
    clearInterval(loading.updateProgressId);
    loading.setProgress(100);

    let output = [];
    let levels = [];
    let total = getDuration();
    function traversal(marks) {
        marks.forEach((mark, i) => {
            const isLast = i === marks.length - 1;
            const before = isLast ? '└' : '├';
            const sum = mark.sum;
            // const percent = `${(sum / total * 100).toFixed(2)}%`;
            if (mark.marks) {
                // Group
                output.push(levels.concat(['']).join(' ') + `${before} ${mark.name} (${sum}ms)`);
                levels.push(isLast ? ' ' : '│');
                traversal(mark.marks);
                levels.pop();
            } else {
                output.push(levels.concat(['']).join(' ') + `${before} ${mark.label} (${sum}ms)`);
            }
        })
    }
    traversal(marks);
    logger.info(`\nWinbows initialized (${total}ms)\n${output.join('\n')}`);

    //logger.info('[Copilot Test]');

    async function conversation(msg) {
        const start = Date.now();
        logger.info('> ' + msg);
        logger.info('< ' + await window.copilot.generateText(msg));
        const now = Date.now();
        logger.info(`Response generated in ${((now - start) / 1000).toFixed(2)}s`);
    }

    //await conversation('How are you?');
    //await conversation('What is your name?');
}

export default init;
