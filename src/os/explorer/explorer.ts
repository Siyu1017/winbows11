import backgroundImage from "./desktop/backgroundImage";
import ModuleManager from "../moduleManager.js";
import { getSystemFS } from "../fs/systemFs";
import path from "../fs/path";
import { createFileURL } from "../fs/fileUrl";
import Taskbar from "./taskbar/taskbar";
import { loading, viewport, winbowsIcon } from "../ui/viewport.js";
import lockScreen from "../ui/lockScreen.js";
import Logger, { WinbowsDebugLog } from "../runtime/logger.js";
import { desktopEl } from "./desktop/init";
import timer from "../runtime/timer.js";
import desktop from "./desktop/desktop";
import { delay, EventEmitter, getJsonFromURL, randomID } from "../../shared/utils";
import i18n from "../i18n/i18n";
import SystemInformation from "../runtime/systemInformation";
import { randomUUID } from "../../shared/crypto/random";
import type { WRT, WRTConstructorOptions } from "../kernel/wrt/wrt";
import type { ExplorerContext, ExplorerSystem, WApplicationContext } from "./types";
// import Copilot from "./copilot/chat.js";

export default async function init() {
    const logger = new Logger({
        module: 'Explorer'
    })
    timer.groupEnd();
    timer.group('Explorer');

    const fs = getSystemFS();
    const WRT = ModuleManager.get('WRT') as new (options?: WRTConstructorOptions) => WRT;
    const System = ModuleManager.get('System') as ExplorerSystem;
    let explorerProcess: WRT;
    type ExplorerTaskbar = Awaited<ReturnType<typeof Taskbar>>;
    let markExplorerReady!: () => void;
    const explorerReady = new Promise<void>(resolve => {
        markExplorerReady = resolve;
    });
    type FileClipboard = { operation: 'cut' | 'copy'; paths: readonly string[] };
    let clipboard: FileClipboard | null = null;
    let hasFiles = false;
    let watchers: { close(): void }[] = [];
    const fileEvents = new EventEmitter();
    async function checkClipboard() {
        const current = clipboard;
        if (!current) return;
        let available = false;
        for (const source of current.paths) {
            if (await fs.exists(source)) {
                available = true;
                break;
            }
        }
        if (clipboard !== current || hasFiles === available) return;
        hasFiles = available;
        fileEvents.emit('clipboard');
    }
    const fileClipboard = {
        get: () => clipboard,
        hasFiles: () => hasFiles,
        set(operation: FileClipboard['operation'], paths: readonly string[]) {
            for (const watcher of watchers) watcher.close();
            watchers = [];
            clipboard = paths.length ? Object.freeze({ operation, paths: Object.freeze([...paths]) }) : null;
            hasFiles = false;
            if (clipboard) {
                const sources = new Set(paths);
                for (const parent of new Set(paths.map(source => path.dirname(source)))) {
                    watchers.push(fs.watch(parent, (_event: string, name: string) => {
                        if (sources.has(path.join(parent, name)) || name === path.basename(parent)) {
                            void checkClipboard().catch(console.error);
                        }
                    }));
                }
                void checkClipboard().catch(console.error);
            }
            fileEvents.emit('clipboard');
        },
        onChange(listener: () => void) {
            fileEvents.on('clipboard', listener);
            return () => fileEvents.off('clipboard', listener);
        }
    };
    const Explorer = {
        fileClipboard,
        notifyTransfer(directories: string[]) {
            void checkClipboard().catch(console.error);
            fileEvents.emit('transfer', directories);
        },
        onTransfer(listener: (directories: string[]) => void) {
            fileEvents.on('transfer', listener);
            return () => fileEvents.off('transfer', listener);
        },
        backgroundImage,
        taskbar: null as ExplorerTaskbar | null,
        FilePicker: function (wrt: WRT) {
            const contextWrt = wrt;
            const wrts: WRT[] = [];
            contextWrt.process.on('exit', () => {
                wrts.forEach(wrt => {
                    wrt.kill();
                })
            })

            return async function ({
                accept = ['*'],
                multiple = false
            } = {}) {
                if (!wrt.apis.WApplication) throw new Error('The WApplication API is not available in the current environment.');

                const WApplication = contextWrt.apis.WApplication as WApplicationContext;
                const { BrowserWindow } = WApplication;
                const id = 'system://explorer-file-picker/' + randomID(256);
                const channel = System.processAPIs.IPC.listen(id);

                const win = new BrowserWindow({
                    x: 0,
                    y: 0,
                    width: 640,
                    height: 450,
                    fullscreenable: false,
                    maximizable: false,
                    minimizable: false,
                    snappable: false,
                    mica: false,
                    type: 'popup',
                    title: i18n.t('explorer.filePicker')
                }, {
                    env: {
                        pipe: id,
                        multiple: String(multiple)
                    }
                });
                win.load('C:/Winbows/SystemApps/Microhard.Winbows.FileExplorer/app/dist/FilePicker.js');

                return new Promise<string[]>(res => {
                    channel.on('data', (e: { data: { type: string; items: string[] } }) => {
                        const dt = e.data;
                        if (dt.type === 'cancel') {
                            res([]);
                            channel.close();
                        }
                        if (dt.type === 'confirm') {
                            res(dt.items);
                            channel.close();
                        }
                    })
                })
            }
        },
        FileSaver: function (_wrt: WRT) {
            // ...
        },
        start: null as ((ctx: ExplorerContext) => Promise<void>) | null
    }
    logger.info('Explorer APIs registered');
    ModuleManager.register('Explorer', Explorer, 'original');
    ModuleManager.update('WRT', class extends WRT {
        constructor(options?: WRTConstructorOptions) {
            super(options);

            this.mountAPI({
                name: 'Explorer',
                api: {
                    backgroundImage: Explorer.backgroundImage,
                    fileClipboard,
                    notifyTransfer: Explorer.notifyTransfer,
                    onTransfer: Explorer.onTransfer,
                    get taskbar() {
                        return Explorer.taskbar;
                    },
                    FilePicker: Explorer.FilePicker(this),
                    FileSaver: Explorer.FileSaver(this),
                    start: (ctx: ExplorerContext) => Explorer.start?.(ctx)
                }
            });
        }
    }, 'explorer');
    timer.mark('API registration');

    const explorerSecret = randomUUID();
    let started = false;

    // The desktop shell now boots from Explorer's own WRT entry point.  This
    // keeps its task-list entry, shell, and cleanup lifecycle on one process.
    Explorer.start = async (ctx: ExplorerContext) => {
        if (!ctx || ctx?.process?.env?.SECRET !== explorerSecret || started) return;
        started = true;

        loading.textWithProgress(i18n.t('boot.taskbar'), 64);
        const taskbar = await Taskbar(explorerProcess.process);
        Explorer.taskbar = taskbar;

        loading.textWithProgress(i18n.t('boot.desktop'), 70);
        await desktop.init(ctx);
        timer.mark('Desktop');

        // Copilot
        //loading.textWithProgress('Loading Copilot...', 60);
        //timer.group('Copilot');
        //const copilot = await Copilot();
        //window.copilot = copilot;
        //timer.groupEnd();

        loading.textWithProgress(i18n.t('boot.background'), 74);

        try {
            const d = Date.now() - SystemInformation.startTime;
            const r = 500;
            if (d < r) {
                await delay(r - d);
            }
            await backgroundImage.set(localStorage.getItem('WINBOWS_BACKGROUND_IMAGE') || 'C:/Winbows/Web/Wallpaper/img0.jpg');
            await delay(200);
            logger.info("Background image has been set successfully");
        } catch (e) {
            logger.error('Failed to set background image\n', e);
        }
        timer.mark('Background image');

        // Initialize Lock Screen
        logger.info('Initializing lock screen...');
        viewport.root.appendChild(lockScreen.container);

        loading.textWithProgress(i18n.t('boot.finishing'), 84);

        try {
            await createFileURL(fs, 'C:/Winbows/System32/icons/user.png').then(url => {
                lockScreen.avatar.style.backgroundImage = `url(${url})`;
            })
            await createFileURL(fs, 'C:/Winbows/Web/Screen/img100.jpg').then(url => {
                if (!url) {
                    lockScreen.background.style.backgroundImage = 'linear-gradient(to right, #000)';
                } else {
                    lockScreen.background.style.backgroundImage = `url(${url})`;
                }
            }).catch(err => {
                lockScreen.background.style.backgroundImage = 'linear-gradient(to right, #000)';
                logger.error(err);
            })
        } catch (e) {
            logger.error('An error occurred while loading image:', e);
        }

        lockScreen.setInitFn(async () => {
            await taskbar.init();

            const WRT = ModuleManager.get('WRT');
            const System = ModuleManager.get('System') as ExplorerSystem;

            // Tests
            // new WRT({
            //     code: `console.log('WRT context (wrapped sequentially by the kernel and the System)', this)`
            // }).main();
            // new WRT({
            //     code: await fs.readFile(explorerProcess.process.knownFolders.Documents + "/sdk-v1/examples/wrt-module-demo/app.wrt", 'utf-8'),
            //     __filename: explorerProcess.process.knownFolders.Documents + "/sdk-v1/examples/wrt-module-demo/app.wrt"
            // }).main();
            // new WRT({
            //     code: await fs.readFile(explorerProcess.process.knownFolders.Documents + "/sdk-v1/examples/wrt-shell-demo/app.wrt", 'utf-8'),
            //     __filename: explorerProcess.process.knownFolders.Documents + "/sdk-v1/examples/wrt-shell-demo/app.wrt"
            // }).main();

            const shell = new System.ShellInstance(explorerProcess.process);
            shell.execCommand('info');
            // shell.execCommand('%temp%/snippet.wrt');
            // shell.execCommand('cmd');
            // shell.execCommand('debuglog-parser');
            // shell.execCommand('explorer --path=C:/');

            const params = getJsonFromURL();
            if (params.command) {
                const warning = document.createElement('div');
                const warningWindow = document.createElement('div');
                const warningHeader = document.createElement('div');
                const warningContent = document.createElement('div');
                const warningFooter = document.createElement('div');
                const warningContinueButton = document.createElement('button');
                const warningCancelButton = document.createElement('button');

                warningHeader.textContent = i18n.t('dialog.runCommand.title', { command: params.command });
                warningContent.textContent = i18n.t('dialog.runCommand.warning');
                warningCancelButton.textContent = i18n.t('dialog.cancel');
                warningContinueButton.textContent = i18n.t('dialog.continue');

                warning.className = 'execute-command-warning';
                warningWindow.className = 'execute-command-warning-window';
                warningHeader.className = 'execute-command-warning-header';
                warningContent.className = 'execute-command-warning-content';
                warningFooter.className = 'execute-command-warning-footer';
                warningContinueButton.className = 'execute-command-warning-button outline';
                warningCancelButton.className = 'execute-command-warning-button';

                warning.appendChild(warningWindow);
                warningWindow.appendChild(warningHeader);
                warningWindow.appendChild(warningContent);
                warningWindow.appendChild(warningFooter);
                warningFooter.appendChild(warningCancelButton);
                warningFooter.appendChild(warningContinueButton);
                viewport.root.appendChild(warning);

                warningCancelButton.addEventListener('click', () => {
                    warning.remove();
                })
                warningContinueButton.addEventListener('click', () => {
                    warning.remove();
                    shell.execCommand(params.command);
                })
            }

            // shell.execCommand('node %USERPROFILE%/Documents/sdk-v1/examples/downloadfile.wrt');
            // shell.execCommand('%USERPROFILE%/Documents/sdk-v1/examples/downloadfile.wrt');
            // shell.execCommand('%USERPROFILE%/Documents/sdk-v1/examples/calculator.wrt');
            // shell.execCommand('%USERPROFILE%/Documents/sdk-v1/examples/copilot.wrt');
            // shell.execCommand('%USERPROFILE%/Documents/sdk-v1/examples/cheapwordle.wrt');

            //await shell.execCommand('"%USERPROFILE%/Documents/sdk-v1/examples/setup-beta-env.wrt"');
            //shell.execCommand('explorer --path=%USERPROFILE%/Documents/sdk-v1/examples/');
            // shell.execCommand('"%USERPROFILE%/Documents/sdk-v1/tests/shell.test.wrt"');
            // shell.execCommand('"%USERPROFILE%/Documents/sdk-v1/examples/bad-apple/script.wrt"');
            //shell.execCommand('debuglog-parser');


            // WinbowsDebugLog.export();
        })

        explorerProcess.process.on('exit', () => {
            logger.warn('Explorer process exited');
            taskbar.taskbar.remove();
            taskbar.controlPanel.panel.remove();
            taskbar.controlPanel.sidebar.remove();
            desktopEl.remove();
            backgroundImage.backgroundEl.remove();
        })

        logger.info('Lock screen initialized');
        timer.mark('Lock screen');
        logger.info('Explorer initialized');
        timer.groupEnd();

        return new Promise<void>(resolve => {
            setTimeout(() => {
                resolve();
                markExplorerReady();
                loading.hide();
            }, 500);
        })
    }

    const ExplorerWRT = ModuleManager.get('WRT') as new (options?: WRTConstructorOptions) => WRT;
    explorerProcess = new ExplorerWRT({
        code: `//! $RTH={"type":"gui"}
process.title = 'Explorer';
await Explorer.start(this);`,
        __filename: 'C:/Winbows/System/explorer.wrt',
        options: {
            keepAlive: true
        },
        icon: winbowsIcon,
        processOptions: {
            env: {
                SECRET: explorerSecret
            }
        }
    });
    explorerProcess.process.title = 'Explorer';
    explorerProcess.main();
    logger.info('Explorer process created');
    timer.mark('Explorer process');

    await explorerReady;
}
