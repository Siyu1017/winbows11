import { viewport } from "../../ui/viewport.js";
import ModuleManager from "../../moduleManager.js";
import WinUI from "../../../lib/winui/winui.js";
import { EventEmitter, getPosition } from "../../../shared/utils";
import { ControlPanel } from "./controlPanel";
import timer from "../../runtime/timer.js";
import IconManager from "./iconManager";
import i18n from "../../i18n/i18n";
import type { Process } from "../../kernel/wrt/process";
import type { ExplorerSystem, OnLocaleChange } from "../types";

async function Taskbar(explorerProcess: Process) {
    timer.group('Taskbar');

    const savedAlignment = localStorage.getItem('WINBOWS_TASKBAR_ALIGNMENT');
    const savedStyle = localStorage.getItem('WINBOWS_TASKBAR_STYLE');
    if (savedAlignment === 'left') {
        document.body.setAttribute('data-taskbar-align', 'left');
    }
    if (savedStyle === 'floating') {
        document.body.setAttribute('data-taskbar-style', 'floating');
    }

    const { screenElement } = viewport;
    const System = ModuleManager.get('System') as ExplorerSystem;

    const taskbar = document.createElement('div');
    const taskbarIcons = document.createElement('div');
    const taskbarIconsBackground = document.createElement('div');
    const taskbarIconsItems = document.createElement('div');
    const taskbarIconsApps = document.createElement('div');
    const taskbarControls = document.createElement('div');
    const onLocaleChange: OnLocaleChange = listener => {
        if (explorerProcess.alive) explorerProcess.once('exit', i18n.onChange(listener));
    };
    const taskbarMenu = WinUI.contextMenu([]);
    function updateMenu() {
        taskbarMenu.setItems([
            {
                className: "taskmgr",
                icon: "diagnostic",
                text: i18n.t('taskbar.menu.taskManager'),
                action: () => {
                    System.shell.execCommand('taskmgr').catch(console.error);
                }
            }, {
                type: "separator"
            }, {
                className: "settings",
                icon: "settings",
                text: i18n.t('taskbar.menu.settings'),
                action: () => {
                    System.shell.execCommand('settings --path=/personalization/taskbar').catch(console.error);
                },
            },
        ]);
    }
    updateMenu();
    onLocaleChange(updateMenu);

    taskbar.className = 'taskbar';
    taskbarIcons.className = 'taskbar-group icons';
    taskbarIconsBackground.className = 'taskbar-icons-background';
    taskbarIconsItems.className = 'taskbar-icons-items';
    taskbarIconsApps.className = 'taskbar-icons-apps';
    taskbarControls.className = 'taskbar-group controls';

    screenElement.appendChild(taskbar);
    taskbar.appendChild(taskbarIcons);
    taskbarIcons.appendChild(taskbarIconsBackground);
    taskbarIcons.appendChild(taskbarIconsItems);
    taskbarIcons.appendChild(taskbarIconsApps);
    taskbar.appendChild(taskbarControls);

    ["mousedown", "touchstart", "pointerdown"].forEach(event => {
        window.addEventListener(event, (e) => {
            if (!taskbarMenu.container.contains(e.target as Node | null)) {
                taskbarMenu.close();
                taskbarMenu.container.style.right = 'unset';
            }
        })
    })

    taskbar.appendChild(taskbarIcons);
    taskbar.appendChild(taskbarControls);
    taskbar.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        const x = e.pageX;
        taskbarMenu.container.style.setProperty('--contextmenu-bg', 'var(--winbows-taskbar-bg)');
        taskbarMenu.container.style.setProperty('--contextmenu-backdrop-filter', 'saturate(3) blur(20px)');
        taskbarMenu.open(x, taskbar.offsetHeight + 4, 'left-bottom');
        if (getPosition(taskbarMenu.container).x + taskbarMenu.container.offsetWidth > viewport.width) {
            taskbarMenu.container.style.left = 'unset';
            taskbarMenu.container.style.right = '4px';
        }
    })

    const controlPanel = ControlPanel(taskbarControls, onLocaleChange);
    explorerProcess.once('exit', controlPanel.stopClock);
    const resizeElements = [taskbarIcons, taskbarControls, controlPanel.panel, controlPanel.sidebar];
    const resizeMotion = { duration: 160, easing: 'cubic-bezier(.2, .8, .2, 1)' };
    const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
    const resizeAnimations: Animation[] = [];

    function cancelResizeAnimation() {
        for (const animation of resizeAnimations) animation.cancel();
        resizeAnimations.length = 0;
    }

    function resizeAppIcons(width: string) {
        if (taskbarIconsApps.style.width === width) return;
        if (document.body.dataset.taskbarStyle !== 'floating' || reduceMotion.matches) {
            cancelResizeAnimation();
            taskbarIconsApps.style.width = width;
            return;
        }

        // Sample any in-flight motion, then commit the new layout before animating its visual offset.
        const previousPositions = resizeElements.map(element => [element, element.getBoundingClientRect().left] as const);
        const previousBackgroundWidth = taskbarIconsBackground.getBoundingClientRect().width;
        cancelResizeAnimation();
        taskbarIconsApps.style.width = width;
        controlPanel.positionFloatingControls();

        const screenScale = screenElement.getBoundingClientRect().width / screenElement.clientWidth;
        if (!screenScale) return;

        const offsets = previousPositions.map(([element, left]) =>
            [element, (left - element.getBoundingClientRect().left) / screenScale] as const);
        const backgroundWidth = taskbarIconsBackground.getBoundingClientRect().width;

        for (const [element, offset] of offsets) {
            if (Math.abs(offset) < .1) continue;
            resizeAnimations.push(element.animate([
                { translate: `${offset}px 0` },
                { translate: '0px 0' }
            ], resizeMotion));
        }

        if (backgroundWidth && previousBackgroundWidth !== backgroundWidth) {
            resizeAnimations.push(taskbarIconsBackground.animate([
                { transform: `scaleX(${previousBackgroundWidth / backgroundWidth})` },
                { transform: 'scaleX(1)' }
            ], resizeMotion));
        }
    }

    let wasFloating = document.body.dataset.taskbarStyle === 'floating';
    let restoreStyleTransitions = 0;
    const resizeSettingsObserver = new MutationObserver(() => {
        cancelResizeAnimation();

        const isFloating = document.body.dataset.taskbarStyle === 'floating';
        if (wasFloating === isFloating) return;
        wasFloating = isFloating;

        cancelAnimationFrame(restoreStyleTransitions);
        screenElement.classList.add('taskbar-style-switching');
        // Let the new layout and hidden flyout positions render before restoring transitions.
        restoreStyleTransitions = requestAnimationFrame(() => {
            restoreStyleTransitions = requestAnimationFrame(() => {
                screenElement.classList.remove('taskbar-style-switching');
            });
        });
    });
    resizeSettingsObserver.observe(document.body, { attributeFilter: ['data-taskbar-style', 'data-taskbar-align'] });
    reduceMotion.addEventListener('change', cancelResizeAnimation);

    const iconManager = await IconManager({ taskbarIconsApps, taskbarIconsItems, resizeAppIcons, onLocaleChange });
    ModuleManager.register('IconManager', iconManager, 'original');

    timer.groupEnd();

    return {
        taskbar, taskbarIcons, taskbarIconsApps, taskbarIconsItems, taskbarControls, controlPanel, iconManager,
        init: iconManager.init
    }
}

export default Taskbar;
