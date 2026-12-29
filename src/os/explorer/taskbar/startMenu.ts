import { getSystemFS } from "../../fs/systemFs";
import { createFileURL } from "../../fs/fileUrl";
import WinUI from "../../../lib/winui/winui.js";
import * as utils from "../../../shared/utils";
import ModuleManager from "../../moduleManager.js";
import { viewport } from "../../ui/viewport.js";
import lockScreenObj from "../../ui/lockScreen.js";
import timer from "../../runtime/timer.js";
import { getCurrentUser } from "../../users/userProfile";
import i18n from "../../i18n/i18n";

import type { ExplorerSystem, OnLocaleChange, SystemIcon } from "../types";
import type { createAppPins } from "../appPins";

export default function StartMenu(icon: SystemIcon, onLocaleChange: OnLocaleChange) {
    const fs = getSystemFS();
    const downEvts = ["mousedown", "touchstart", "pointerdown"];

    const startMenuContainer = document.createElement('div');
    const startMenu = document.createElement('div');
    const startMenuInner = document.createElement('div');
    const startMenuSearch = document.createElement('div');
    const startMenuSearchIcon = WinUI.createIcon('search', '1rem')!;
    const startMenuSearchInput = document.createElement('input');
    const startMenuApps = document.createElement('div');
    const startMenuPinned = document.createElement('div');
    const startMenuRecommended = document.createElement('div');
    const startMenuFooter = document.createElement('div');

    startMenuContainer.className = 'start-menu-container';
    startMenu.className = 'start-menu';
    startMenuInner.className = 'start-menu-inner';
    startMenuSearch.className = 'start-menu-search';
    startMenuSearchIcon.classList.add('start-menu-search-icon');
    startMenuSearchInput.className = 'start-menu-search-input';
    startMenuApps.className = 'start-menu-apps';
    startMenuPinned.className = 'start-menu-pinned';
    startMenuRecommended.className = 'start-menu-recommended';
    startMenuFooter.className = 'start-menu-footer';

    viewport.screenElement.appendChild(startMenuContainer);
    startMenuContainer.appendChild(startMenu);
    startMenu.appendChild(startMenuInner);
    startMenuInner.appendChild(startMenuSearch);
    startMenuSearch.appendChild(startMenuSearchIcon);
    startMenuSearch.appendChild(startMenuSearchInput);
    startMenuInner.appendChild(startMenuApps)
    startMenuApps.appendChild(startMenuPinned);
    startMenuApps.appendChild(startMenuRecommended);
    startMenu.appendChild(startMenuFooter);

    // Pinned
    const pinnedHeader = document.createElement('div');
    const pinnedTitle = document.createElement('div');
    const pinnedExpand = document.createElement('div');
    const pinnedAppsContainer = document.createElement('div');
    const pinnedApps = document.createElement('div');

    pinnedHeader.className = 'start-menu-pinned-header';
    pinnedTitle.className = 'start-menu-pinned-title';
    pinnedExpand.className = 'start-menu-pinned-expand';
    pinnedAppsContainer.className = 'start-menu-pinned-apps-container';
    pinnedApps.className = 'start-menu-pinned-apps';

    const allAppsLabel = document.createTextNode('');
    pinnedExpand.append(allAppsLabel, WinUI.createIcon('chevron-right', '.75rem')!);

    startMenuPinned.appendChild(pinnedHeader);
    startMenuPinned.appendChild(pinnedAppsContainer)
    pinnedAppsContainer.appendChild(pinnedApps);
    pinnedHeader.appendChild(pinnedTitle);
    pinnedHeader.appendChild(pinnedExpand);

    // Footer
    const footerProfile = document.createElement('div');
    const footerPower = document.createElement('div');
    const footerProfileAvatar = document.createElement('div');
    const footerProfileUsername = document.createElement('div');
    const footerPowerButton = document.createElement('div');

    footerProfile.className = 'start-menu-footer-profile';
    footerPower.className = 'start-menu-footer-power';
    footerProfileAvatar.className = 'start-menu-footer-profile-avatar';
    footerProfileUsername.className = 'start-menu-footer-profile-username';
    footerPowerButton.className = 'start-menu-footer-power-button';
    footerPowerButton.append(WinUI.createIcon('power-button', '1rem')!);

    createFileURL(fs, 'C:/Winbows/System32/icons/user.png').then(url => {
        footerProfileAvatar.style.backgroundImage = `url(${url})`;
    })
    footerProfileUsername.textContent = getCurrentUser().displayName;

    startMenuFooter.appendChild(footerProfile);
    startMenuFooter.appendChild(footerPower);
    footerProfile.appendChild(footerProfileAvatar);
    footerProfile.appendChild(footerProfileUsername);
    footerPower.appendChild(footerPowerButton);

    const powerMenu = WinUI.contextMenu([]);
    footerPowerButton.addEventListener('click', (e) => {
        powerMenu.setItems([
            {
                icon: "lock",
                text: i18n.t('startmenu.menu.lock'), //i18n.t('startmenu.menu.lock'),
                action: () => {
                    lockScreenObj.container.classList.add('active');
                }
            }, {
                icon: "quiet-hours",
                text: i18n.t('startmenu.menu.sleep'), //i18n.t('startmenu.menu.sleep'),
                action: () => {

                },
                disabled: true
            }, {
                icon: "power-button",
                text: i18n.t('startmenu.menu.shutdown'), //i18n.t('startmenu.menu.shutdown'),
                action: () => {

                },
                disabled: true
            }, {
                icon: "update-restore",
                text: i18n.t('startmenu.menu.restart'), //i18n.t('startmenu.menu.restart'),
                action: () => {
                    location.reload();
                }
            }
        ])
        const position = utils.getPosition(footerPowerButton);
        powerMenu.container.style.setProperty('--contextmenu-bg', 'var(--winbows-taskbar-bg)');
        powerMenu.container.style.setProperty('--contextmenu-backdrop-filter', 'saturate(3) blur(20px)');
        powerMenu.open(position.x, window.innerHeight - position.y, 'left-bottom');
    })

    downEvts.forEach(event => {
        window.addEventListener(event, (e) => {
            if (!powerMenu.container.contains(e.target as Node | null)) {
                powerMenu.close();
            }
        })
    })

    let show = false;

    function showStart() {
        startMenuContainer.classList.add('active');
        show = true;
    }

    function hideStart() {
        if (show == false) return;
        startMenuContainer.classList.remove('active');
        show = false;
    }

    icon.on('blur', () => {
        icon.close();
    });

    downEvts.forEach(event => {
        viewport.root.addEventListener(event, (e) => {
            if (
                startMenuContainer.contains(e.target as Node | null) ||    // Start menu
                powerMenu.container.contains(e.target as Node | null) ||   // Contextmenu
                icon.iconEl.contains(e.target as Node | null)              // Taskbar icon
            ) return;

            icon.close(null, true);
        })
    })

    const System = ModuleManager.get('System') as ExplorerSystem;
    const appPins = ModuleManager.get('AppPins') as ReturnType<typeof createAppPins>;
    const pinnedLabels: Record<string, string> = {
        'Microhard.Winbows.CommandPrompt': 'startmenu.command',
        'Microhard.Winbows.Taskmgr': 'taskbar.menu.taskManager'
    };
    function updateLabels() {
        startMenuSearchInput.placeholder = i18n.t('startmenu.search');
        pinnedTitle.textContent = i18n.t('startmenu.pinned');
        allAppsLabel.data = i18n.t('startmenu.allApps');
        footerPowerButton.setAttribute('aria-label', i18n.t('startmenu.power'));
        for (const item of pinnedApps.querySelectorAll<HTMLElement>('[data-app-id]')) {
            const key = pinnedLabels[item.dataset.appId ?? ''];
            const name = item.querySelector('.start-menu-pinned-app-name');
            if (key && name) name.textContent = i18n.t(key);
        }
        powerMenu.close();
    }
    updateLabels();
    onLocaleChange(updateLabels);
    const iconUrls = new Set<string>();

    function renderPinnedApps() {
        pinnedApps.replaceChildren();
        iconUrls.forEach(url => URL.revokeObjectURL(url));
        iconUrls.clear();

        for (const app of appPins.list('start')) {
            const item = document.createElement('div');
            const itemIcon = document.createElement('div');
            const itemName = document.createElement('div');

            item.className = 'start-menu-pinned-app';
            item.dataset.appId = app.packageName;
            itemIcon.className = 'start-menu-pinned-app-icon';
            itemName.className = 'start-menu-pinned-app-name';
            const label = pinnedLabels[app.packageName];
            itemName.textContent = label ? i18n.t(label) : app.displayName;

            item.append(itemIcon, itemName);
            pinnedApps.appendChild(item);

            createFileURL(fs, app.iconPath).then(url => {
                if (!item.isConnected) {
                    URL.revokeObjectURL(url);
                    return;
                }
                iconUrls.add(url);
                itemIcon.style.backgroundImage = `url(${url})`;
            }).catch(error => {
                console.error(`Failed to load icon for ${app.packageName}`, error);
            });

            item.addEventListener('click', async () => {
                icon.close();
                try {
                    await System.shell.launchPackage(app.packageName);
                } catch (error) {
                    console.error(`Failed to launch ${app.packageName}`, error);
                }
            });
        }
    }

    appPins.onChange('start', renderPinnedApps);
    renderPinnedApps();
    timer.mark('Start Menu');

    return {
        open: showStart,
        close: hideStart
    };
}
