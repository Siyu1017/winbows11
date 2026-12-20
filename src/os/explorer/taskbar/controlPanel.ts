import timer from "../../runtime/timer.js";
import { viewport } from "../../ui/viewport.js";
import { createIcon } from "../../ui/icons/index";
import ModuleManager from "../../moduleManager.js";
import i18n from "../../i18n/i18n";

import type { ExplorerSystem, ExplorerWindowManager, OnLocaleChange } from "../types";

type QuickSettingStatus = "enabled" | "disabled";
interface QuickSetting {
    status: QuickSettingStatus; name: string; icon: string;
    change(status: QuickSettingStatus): void;
    setStatus?(status: QuickSettingStatus): void;
}
interface QuickSettingSlider {
    name: string; icon?: string; value: number; disabled: boolean;
    change(state: { icon: HTMLDivElement; value: number }): void;
}

const volumeLevels = [
    { max: 0, icon: 'mute' },
    { max: 10, icon: 'volume0' },
    { max: 30, icon: 'volume1' },
    { max: 60, icon: 'volume2' },
];

export function ControlPanel(taskbarControls: HTMLDivElement, onLocaleChange: OnLocaleChange) {
    const WindowManager = ModuleManager.get('WindowManager') as ExplorerWindowManager;
    const System = ModuleManager.get('System') as ExplorerSystem;
    const downEvts = ["mousedown", "touchstart", "pointerdown"];
    const { screenElement } = viewport;

    const controlPanelContainer = document.createElement('div');
    const controlSidebarContainer = document.createElement('div');
    const controlPanel = document.createElement('div');
    const controlSidebar = document.createElement('div');
    const controlPanelSummary = document.createElement('div');
    const controlSidebarSummary = document.createElement('div');
    const controlToggleDesktop = document.createElement('div');

    controlPanelContainer.className = 'control-panel-container';
    controlSidebarContainer.className = 'control-sidebar-container';
    controlPanel.className = 'control-panel';
    controlSidebar.className = 'control-sidebar';
    controlPanelSummary.className = 'control-panel-summary';
    controlSidebarSummary.className = 'control-sidebar-summary';
    controlToggleDesktop.className = 'control-toggle-desktop';

    taskbarControls.appendChild(controlPanelSummary);
    taskbarControls.appendChild(controlSidebarSummary);
    taskbarControls.appendChild(controlToggleDesktop);
    screenElement.appendChild(controlPanelContainer);
    screenElement.appendChild(controlSidebarContainer);
    controlPanelContainer.appendChild(controlPanel);
    controlSidebarContainer.appendChild(controlSidebar);

    controlToggleDesktop.addEventListener('click', () => {
        const windows = WindowManager.all();
        windows.forEach(win => {
            if (!win.isMinimized) {
                win.minimize();
            }
        })
    })

    // Overlays 
    const brightnessOverlay = document.createElement('div');
    const nightLightOverlay = document.createElement('div');
    brightnessOverlay.className = 'overlay brightness';
    nightLightOverlay.className = 'overlay nightlight';
    document.body.appendChild(nightLightOverlay);
    document.body.appendChild(brightnessOverlay);

    // Controls - Panel Summary
    const controlPanelSummaryWifi = document.createElement('div');
    const controlPanelSummaryVolume = document.createElement('div');
    const controlPanelSummaryBattery = document.createElement('div');

    controlPanelSummaryWifi.className = 'control-panel-summary-item wifi';
    controlPanelSummaryVolume.className = 'control-panel-summary-item volume';
    controlPanelSummaryBattery.className = 'control-panel-summary-item battery';
    controlPanelSummaryWifi.append(createIcon('wifi', '1rem')!);
    controlPanelSummaryBattery.append(createIcon('band-battery6', '1rem')!);

    controlPanelSummary.appendChild(controlPanelSummaryWifi);
    controlPanelSummary.appendChild(controlPanelSummaryVolume);
    controlPanelSummary.appendChild(controlPanelSummaryBattery);

    // Controls - Sidebar Summary
    const controlSidebarSummaryMain = document.createElement('div');
    const controlSidebarSummaryTime = document.createElement('div');
    const controlSidebarSummaryDate = document.createElement('div');
    const controlSidebarSummaryNotify = document.createElement('div');

    controlSidebarSummaryMain.className = 'control-sidebar-summary-main';
    controlSidebarSummaryTime.className = 'control-sidebar-summary-time';
    controlSidebarSummaryDate.className = 'control-sidebar-summary-date';
    controlSidebarSummaryNotify.className = 'control-sidebar-summary-notify';
    controlSidebarSummaryNotify.append(createIcon('ringer', '.875rem')!);

    controlSidebarSummary.appendChild(controlSidebarSummaryMain);
    controlSidebarSummaryMain.appendChild(controlSidebarSummaryTime);
    controlSidebarSummaryMain.appendChild(controlSidebarSummaryDate);
    controlSidebarSummary.appendChild(controlSidebarSummaryNotify);

    // Controls - Panel
    const quickSettingGroup = document.createElement('div');
    const quickSettingContent = document.createElement('div');
    const quickSettingBlocks = document.createElement('div');
    const quickSettingSliders = document.createElement('div');
    const quickSettingFooter = document.createElement('div');
    quickSettingGroup.className = 'control-panel-group';
    quickSettingContent.className = 'control-panel-content';
    quickSettingBlocks.className = 'control-panel-blocks';
    quickSettingSliders.className = 'control-panel-sliders';
    quickSettingFooter.className = 'control-panel-footer';
    controlPanel.appendChild(quickSettingGroup);
    quickSettingGroup.appendChild(quickSettingContent);
    quickSettingContent.appendChild(quickSettingBlocks);
    quickSettingContent.appendChild(quickSettingSliders);
    quickSettingGroup.appendChild(quickSettingFooter);

    const quickSettingItems: QuickSetting[] = [{
        status: 'enabled',
        name: 'wifi',
        icon: 'wifi',
        change: (status) => {
            if (status == 'enabled') {
                window.HMGR.enable('NIC');
            } else {
                window.HMGR.disable('NIC');
            }
        }
    }, {
        status: 'disabled',
        name: 'bluetooth',
        icon: 'bluetooth',
        change: () => {

        }
    }, {
        status: 'disabled',
        name: 'flight-mode',
        icon: 'airplane',
        change: () => {

        }
    }, {
        status: System.theme.get() != 'light' ? 'enabled' : 'disabled',
        name: 'dark-theme',
        icon: 'quiet-hours-badge12',
        change: (status) => {
            if (status == 'enabled') {
                System.theme.set('dark');
            } else {
                System.theme.set('light');
            }
        }
    }, {
        status: 'disabled',
        name: 'night-light',
        icon: 'blue-light',
        change: (status) => {
            if (status == 'enabled') {
                viewport.root.style.filter = 'sepia(.67) hue-rotate(345deg)'
            } else {
                viewport.root.style.filter = 'unset';
            }
        }
    }, {
        status: 'disabled',
        name: 'battery-saver',
        icon: 'mob-battery-saver10',
        change: () => {

        }
    }];

    let currentVolumeIcon: string | undefined;
    const quickSettingSliderBars: QuickSettingSlider[] = [{
        name: 'brightness',
        icon: 'brightness',
        value: 100,
        disabled: false,
        change: ({ value }) => {
            brightnessOverlay.style.opacity = String(0.9 * (100 - value) / 100);
        }
    }, {
        name: 'volume',
        value: 0,
        disabled: false,
        change: ({ icon, value }) => {
            const name = volumeLevels.find(level => value <= level.max)?.icon ?? 'volume3';
            if (name === currentVolumeIcon) return;
            currentVolumeIcon = name;
            icon.replaceChildren(createIcon(name, '1rem')!);
            controlPanelSummaryVolume.replaceChildren(createIcon(name, '1rem')!);
        }
    }];

    const quickSettingLabels = new Map<string, HTMLElement>();
    quickSettingItems.forEach((item, i) => {
        const quickSettingBlock = document.createElement('div');
        const quickSettingButton = document.createElement('div');
        const quickSettingIcon = document.createElement('div');
        const quickSettingLabel = document.createElement('div');
        let status: QuickSettingStatus = item.status == 'enabled' ? 'enabled' : 'disabled';
        quickSettingBlock.className = 'control-panel-block';
        quickSettingButton.className = 'control-panel-block-button';
        quickSettingIcon.className = 'control-panel-block-icon';
        quickSettingLabel.className = 'control-panel-block-label';
        quickSettingIcon.classList.add(item.name);
        quickSettingIcon.append(createIcon(item.icon, '1rem')!);
        quickSettingLabels.set(item.name, quickSettingLabel);
        if (item.status === 'enabled') quickSettingButton.classList.add('active');
        quickSettingButton.addEventListener('click', () => {
            if (status == 'enabled') {
                quickSettingButton.classList.remove('active');
            } else {
                quickSettingButton.classList.add('active');
            }
            status = status == 'enabled' ? 'disabled' : 'enabled';
            item.change(status);
        })
        quickSettingBlocks.appendChild(quickSettingBlock);
        quickSettingBlock.appendChild(quickSettingButton);
        quickSettingButton.appendChild(quickSettingIcon);
        quickSettingBlock.appendChild(quickSettingLabel);
        quickSettingItems[i].setStatus = function (value) {
            status = value == 'disabled' ? 'disabled' : 'enabled';
            if (status == 'enabled') {
                quickSettingButton.classList.add('active');
            } else {
                quickSettingButton.classList.remove('active');
            }
        }
    })
    System.theme.onChange(theme => {
        quickSettingItems.find(item => item.name == 'dark-theme')?.setStatus?.(theme == 'dark' ? 'enabled' : 'disabled')
    })
    quickSettingSliderBars.forEach(item => {
        const box = document.createElement('div');
        const icon = document.createElement('div');
        const slider = document.createElement('input');
        let disabled = item.disabled == true;
        let value = item.value;
        box.className = 'control-panel-slider';
        icon.className = 'control-panel-slider-icon';
        icon.classList.add(item.name);
        if (item.icon) {
            icon.append(createIcon(item.icon, '1rem')!);
        }
        slider.className = 'control-panel-slider-bar';
        if (disabled == true) {
            box.classList.add('disabled');
            slider.disabled = disabled;
        }

        // Initialize
        slider.type = 'range';
        slider.min = '0';
        slider.max = '100';
        slider.value = String(item.value);
        quickSettingLabels.set(item.name, slider);
        slider.style.setProperty('--track-color', `linear-gradient(90deg, var(--winbows-primary-color) ${slider.value}%, #888888 ${slider.value}%)`);
        item.change({ icon, value });

        // Input listener
        slider.addEventListener('input', (e) => {
            if (disabled == true) {
                if (slider.valueAsNumber != value) {
                    slider.value = String(value);
                }
                return;
            }
            slider.style.setProperty('--track-color', `linear-gradient(90deg, var(--winbows-primary-color) ${slider.value}%, #888888 ${slider.value}%)`);
            value = slider.valueAsNumber;
            item.change({ icon, value });
        })
        box.appendChild(icon);
        box.appendChild(slider);
        quickSettingSliders.appendChild(box);
    })

    controlPanelSummary.addEventListener('click', (e) => {
        controlPanelContainer.classList.toggle('active');
    })

    downEvts.forEach(event => {
        window.addEventListener(event, (e) => {
            if (controlPanelContainer.contains(e.target as Node | null) || controlPanelSummary.contains(e.target as Node | null)) return;
            controlPanelContainer.classList.remove('active');
        })
    })

    // Controls - Calendar and Notifications ( In sidebar )
    const notifyGroup = document.createElement('div');
    const calendarGroup = document.createElement('div');
    notifyGroup.className = 'control-sidebar-group';
    calendarGroup.className = 'control-sidebar-group';
    controlSidebar.appendChild(notifyGroup);
    controlSidebar.appendChild(calendarGroup);

    const notifyHeader = document.createElement('div');
    const notifyList = document.createElement('div');
    notifyHeader.className = 'control-sidebar-notify-header';
    notifyList.className = 'control-sidebar-notify-list';
    notifyGroup.appendChild(notifyHeader);
    notifyGroup.appendChild(notifyList);

    const calendarOverview = document.createElement('div');
    const calendarOverviewDate = document.createElement('div');
    const calendarMain = document.createElement('div');
    calendarOverview.className = 'control-sidebar-calendar-overview';
    calendarOverviewDate.className = 'control-sidebar-calendar-overview-date';
    calendarMain.className = 'control-sidebar-calendar-main';
    calendarGroup.appendChild(calendarOverview);
    calendarOverview.appendChild(calendarOverviewDate);
    calendarGroup.appendChild(calendarMain);
    calendarMain.style = "display: flex;align-items: center;justify-content: center;";

    controlSidebarSummary.addEventListener('click', (e) => {
        controlSidebarContainer.classList.toggle('active');
    })

    downEvts.forEach(event => {
        window.addEventListener(event, (e) => {
            if (controlSidebarContainer.contains(e.target as Node | null) || controlSidebarSummary.contains(e.target as Node | null)) return;
            controlSidebarContainer.classList.remove('active');
        })
    })

    let clockTimer: ReturnType<typeof setTimeout> | undefined;
    function updateClock() {
        clearTimeout(clockTimer);
        const now = new Date();
        controlSidebarSummaryTime.textContent = now.toLocaleTimeString(i18n.locale, { hour: 'numeric', minute: '2-digit' });
        controlSidebarSummaryDate.textContent = now.toLocaleDateString(i18n.locale);
        calendarOverviewDate.textContent = now.toLocaleDateString(i18n.locale, {
            weekday: 'long', month: 'long', day: 'numeric'
        });
        clockTimer = setTimeout(updateClock, 60_000 - now.getTime() % 60_000);
    }
    function updateLabels() {
        for (const [name, element] of quickSettingLabels) {
            const label = i18n.t(`taskbar.quickSettings.${name}`);
            if (element instanceof HTMLInputElement) element.setAttribute('aria-label', label);
            else element.textContent = label;
        }
        notifyHeader.textContent = i18n.t('taskbar.notifications');
        calendarMain.textContent = i18n.t('taskbar.calendarComingSoon');
        updateClock();
    }
    updateLabels();
    onLocaleChange(updateLabels);

    function positionFloatingControls() {
        if (document.body.dataset.taskbarStyle !== 'floating') return;

        const screen = screenElement.getBoundingClientRect();
        if (!screen.width) return;

        // Use layout coordinates while the controls are translating over their new positions.
        const pixelsPerRenderedPixel = screenElement.clientWidth / screen.width;
        const controlsOffset = parseFloat(getComputedStyle(taskbarControls).translate) || 0;
        const panelTrigger = controlPanelSummary.getBoundingClientRect();
        const sidebarTrigger = controlSidebarSummary.getBoundingClientRect();

        for (const [container, trigger] of [[controlPanelContainer, panelTrigger], [controlSidebarContainer, sidebarTrigger]] as const) {
            const center = (trigger.left + trigger.width / 2 - screen.left) * pixelsPerRenderedPixel - controlsOffset;
            container.style.setProperty('--control-trigger-center', `${center}px`);
        }
    }

    const layoutObserver = new ResizeObserver(positionFloatingControls);
    layoutObserver.observe(screenElement);
    if (taskbarControls.parentElement) layoutObserver.observe(taskbarControls.parentElement);
    layoutObserver.observe(controlPanelSummary);
    layoutObserver.observe(controlSidebarSummary);

    const settingsObserver = new MutationObserver(positionFloatingControls);
    settingsObserver.observe(document.body, { attributeFilter: ['data-taskbar-style', 'data-taskbar-align'] });

    timer.mark('Control Panel')

    return { panel: controlPanelContainer, sidebar: controlSidebarContainer, positionFloatingControls, stopClock: () => clearTimeout(clockTimer) }
}
