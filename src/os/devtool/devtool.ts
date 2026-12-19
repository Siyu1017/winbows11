import * as utils from "../../shared/utils";
import Console from "../../lib/devtool/dist/console";
import { viewport } from "../ui/viewport.js";
import { Tabview } from "./components/tabview";
import storage from "./panels/storage/index";
import performanceMonitor from "./panels/performance-monitor/index";
import tasks from "./panels/tasks/index";
import terminal from "./panels/terminal/index";
import Logger from "../runtime/logger";
import { UserData, UserPreference } from "./userData";
import Network from "./panels/network/index";
import i18n from "../i18n/i18n";
import { VERSION } from "./version";

const { root } = viewport;

export default function Devtool() {
    let side = 'right';
    let width = 700;
    let height = window.innerHeight;

    let realWidth = width;
    if (width > window.innerWidth) {
        realWidth = window.innerWidth;
    }
    root.style.width = `calc(100% - ${realWidth}px)`;

    const devContainer = document.createElement('div');
    const resizer = document.createElement('div');
    const content = document.createElement('div');
    const tabview = new Tabview(devContainer);
    const footer = document.createElement('div');
    const consoleView = new Console();
    const lastClicked = UserData.get('tabview.last_clicked');

    resizer.className = 'winbows-devtool-resizer';
    content.className = 'winbows-devtool-content';
    devContainer.className = 'winbows-devtool-container winui-dark winui-no-background';
    devContainer.style = `right: 0; top: 0; width: ${realWidth}px; height: var(--winbows-screen-height);`;
    footer.className = 'winbows-devtool-footer';
    footer.textContent = `Winbows Devtool v${VERSION}`

    document.body.appendChild(devContainer);
    devContainer.appendChild(resizer);
    devContainer.appendChild(content);
    content.appendChild(tabview.container);
    devContainer.appendChild(footer);

    let pointerDown = false;
    let startX = 0;
    let orgWidth = 0;

    function onStart(e: PointerEvent) {
        pointerDown = true;
        startX = utils.getPointerPosition(e).x;
        orgWidth = devContainer.offsetWidth;
    }

    function onDrag(e: PointerEvent) {
        if (pointerDown == false) return;
        const x = utils.getPointerPosition(e).x;
        if (side == 'right') {
            width = orgWidth + (startX - x);
        }

        let realWidth = width;
        if (width > window.innerWidth) {
            realWidth = window.innerWidth;
        }
        devContainer.style.width = `${realWidth}px`;
        root.style.width = `calc(100% - ${realWidth}px)`;
        try {
            document.getSelection()?.removeAllRanges();
        } catch { };
    }

    function onEnd(e: PointerEvent) {
        if (pointerDown == false) return;
        pointerDown = false;
        let realWidth = width;
        if (width > window.innerWidth) {
            realWidth = window.innerWidth;
        }
        devContainer.style.width = `${realWidth}px`;
        root.style.width = `calc(100% - ${realWidth}px)`;
    }

    resizer.addEventListener("pointerdown", onStart);
    window.addEventListener("pointermove", onDrag);
    window.addEventListener("pointerup", onEnd);

    const observer = new ResizeObserver(() => {
        let realWidth = width;
        if (width > window.innerWidth) {
            realWidth = window.innerWidth;
        }
        devContainer.style.width = `${realWidth}px`;
        root.style.width = `calc(100% - ${realWidth}px)`;
    });
    observer.observe(document.body);

    const consoleTab = tabview.add({
        id: 'console',
        title: i18n.t('devtool.tab.console'),
        content: consoleView.container,
        closable: false
    })
    const performanceMonitorTab = tabview.add({
        id: 'performance-monitor',
        title: i18n.t('devtool.tab.performance-monitor'),
        content: performanceMonitor.container,
        closable: false
    })
    const networkTab = tabview.add({
        id: 'network',
        title: i18n.t('devtool.tab.network'),
        content: Network(),
        closable: false
    })
    const storageTab = tabview.add({
        id: 'storage',
        title: i18n.t('devtool.tab.storage'),
        content: storage,
        closable: false
    })
    const tasksTab = tabview.add({
        id: 'tasks',
        title: i18n.t('devtool.tab.tasks'),
        content: tasks,
        closable: false
    })
    const terminalTab = tabview.add({
        id: 'terminal',
        title: i18n.t('devtool.tab.terminal'),
        content: terminal,
        closable: false
    })
    tabview.select('console');
    tabview.on('select', (id: string) => {
        if (id != 'performance-monitor') {
            performanceMonitor.monitors.forEach(monitor => {
                monitor.stop();
            })
        } else {
            performanceMonitor.monitors.forEach(monitor => {
                monitor.start();
            })
        }
    })

    tabview.select(lastClicked);

    consoleView.console.info("Winbows Console Version:", consoleView.version);

    if ("HMGR" in window) {
        const logger = new Logger({
            module: 'Network'
        })
        //if (!UserPreference.get('console.disabled')?.includes("network")) {
        window.HMGR.on('NIC:REQUEST:RECEIVED', (e) => {
            logger.debug('Network response', { method: e.method, httpStatus: e.statusCode });
        })
        //}
    }

    const methods = ["log", "info", "warn", "error", "debug", "group", "groupCollapsed", "groupEnd", "count", "countReset", "time", "timeLog", "timeEnd", "table", "trace", "assert", "clear"] as const satisfies readonly (keyof typeof console)[];

    methods.forEach((method) => {
        const original = console[method];
        console[method] = function (...args) {
            consoleView.console[method].apply(consoleView.console, args);
            original.apply(console, args);
        };
    });

    window.addEventListener('unhandledrejection', (e) => {
        consoleView.console.error(e.reason);
    });

    // document.addEventListener('click', e => {
    //     const el = e.target.closest('[data-href]');
    //     if (!el) return;

    //     const url = el.dataset.href;
    //     console.log('Clicked:', url);

    //     const shell = new ShellInstance(process);
    //     shell.stderr.on('data', (data) => {
    //        console.error(data);
    //     })
    //     shell.execCommand('start code://' + url);
    //     shell.dispose();
    // });

    // document.addEventListener('keydown', e => {
    //     if (e.key !== 'Enter' && e.key !== ' ') return;
    //     const el = e.target.closest('[data-href]');
    //     if (!el) return;

    //     e.preventDefault();
    //     el.click();
    // });

    return { consoleView }
}
