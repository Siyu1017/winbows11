import { getSystemFS } from "../../fs/systemFs";
import { createFileURL } from "../../fs/fileUrl";
import { AnimationEngine } from "../../../shared/animationEngine.js";
import { EventEmitter, getPosition, safeEscape } from "../../../shared/utils";
import { fallbackImage } from "../../ui/fallbackImage.js";
import timer from "../../runtime/timer.js";
import { viewport } from "../../ui/viewport.js";
import ModuleManager from "../../moduleManager.js";
import StartMenu from "./startMenu";
import Taskview from "./taskview";

import type { ApplicationCatalog } from "../../packages/applicationCatalog";
import type { createAppPins } from "../appPins";
import type { BrowserWindow } from "../../system/WApplication/browserWindow.js";
import type { ExplorerSystem, OnLocaleChange, SystemIcon } from "../types";

type IconType = 'app' | 'system';
type ThemeIcon = Record<'light' | 'dark', string>;
type IconImage = string | ThemeIcon;
type IconStatus = { enabled: boolean; active: boolean; focused: boolean };
interface IconOptions {
    owner: string;
    type: IconType;
    icon: IconImage;
    status?: Partial<IconStatus>;
    ownedIconUrl?: string;
}
interface SystemItem {
    display: boolean;
    icon: IconImage;
    handler?: (icon: SystemIcon, onLocaleChange: OnLocaleChange) => { open: () => void; close: () => void };
}
interface IconManagerOptions {
    taskbarIconsApps: HTMLDivElement;
    taskbarIconsItems: HTMLDivElement;
    resizeAppIcons(width: string): void;
    onLocaleChange: OnLocaleChange;
}

type IconWindow = Pick<BrowserWindow, 'id' | 'title' | 'icon' | 'focus' | 'close' | 'minimize' | 'unminimize'> & {
    active: boolean; focused: boolean; owner: string;
};

export default async function IconManager({ taskbarIconsApps, taskbarIconsItems, resizeAppIcons, onLocaleChange }: IconManagerOptions) {
    timer.group('Icon Manager');

    const fs = getSystemFS();
    const System = ModuleManager.get('System') as ExplorerSystem;
    const applicationCatalog = ModuleManager.get('ApplicationCatalog') as ApplicationCatalog;
    const appPins = ModuleManager.get('AppPins') as ReturnType<typeof createAppPins>;
    const systemItemOptions: Record<string, SystemItem> = {
        start: {
            display: true,
            icon: {
                light: 'C:/Winbows/System32/icons/applications/start.ico',
                dark: 'C:/Winbows/System32/icons/applications/start2.ico'
            },
            handler: StartMenu
        },
        search: {
            display: false,
            icon: {
                light: 'C:/Winbows/System32/icons/applications/search.ico',
                dark: 'C:/Winbows/System32/icons/applications/search2.ico'
            }
        },
        taskview: {
            display: true,
            icon: {
                light: 'C:/Winbows/System32/icons/applications/taskview.ico',
                dark: 'C:/Winbows/System32/icons/applications/taskview2.ico'
            },
            handler: Taskview
        },
        widgets: {
            display: false,
            icon: 'C:/Winbows/System32/icons/applications/widgets.ico'
        }
    }
    function isPinnedApp(name: string) {
        return appPins.api.isPinned(name, 'taskbar') && applicationCatalog.get(name) !== null;
    }

    const downEvts = ["mousedown", "touchstart", "pointerdown"];
    const thumbnailContainer = document.createElement("div");
    const thumbnailSetting = {
        maxWidth: 192,
        maxHeight: 108,
        padding: {
            top: 8,
            bottom: 8,
            left: 8,
            right: 8
        }
    }
    let currentThumbnail: Icon | null = null;
    let overThumbnailWindow = false;
    let autoHideThumbnail = true;

    thumbnailContainer.className = "thumbnail-container";
    viewport.screenElement.appendChild(thumbnailContainer);

    function createThumbnailWindow(app: IconWindow, id: string) {
        const thumbnailWindow = document.createElement("div");
        const thumbnailBar = document.createElement("div");
        const thumbnailIcon = document.createElement("div");
        const thumbnailTitle = document.createElement("div");
        const thumbnailView = document.createElement("div");
        const thumbnailCloseButton = document.createElement("div");

        thumbnailWindow.className = "thumbnail-window";
        thumbnailView.className = "thumbnail-window-view";
        thumbnailBar.className = "thumbnail-window-bar";
        thumbnailIcon.className = "thumbnail-window-icon";
        thumbnailTitle.className = "thumbnail-window-title";
        thumbnailCloseButton.className = "thumbnail-window-close-button";
        thumbnailCloseButton.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.3" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"></path></svg>`;

        thumbnailContainer.appendChild(thumbnailWindow);
        thumbnailWindow.appendChild(thumbnailBar);
        thumbnailWindow.appendChild(thumbnailView);
        thumbnailBar.appendChild(thumbnailIcon);
        thumbnailBar.appendChild(thumbnailTitle);
        thumbnailBar.appendChild(thumbnailCloseButton);

        // Thumbnail info
        if (app.icon.startsWith('blob:') || app.icon.startsWith('data:')) {
            thumbnailIcon.style.backgroundImage = `url(${app.icon})`;
        } else {
            createFileURL(fs, app.icon).then(url => {
                thumbnailIcon.style.backgroundImage = `url(${url})`;
            }).catch(e => {
                thumbnailIcon.style.backgroundImage = `url(${fallbackImage})`;
                console.error(e)
            })
        }
        thumbnailTitle.innerHTML = safeEscape(app.title);

        // Thumbnail styles
        thumbnailWindow.style.padding = `${thumbnailSetting.padding.top}px ${thumbnailSetting.padding.right}px ${thumbnailSetting.padding.bottom}px ${thumbnailSetting.padding.left}px`;
        thumbnailWindow.style.maxWidth = `${thumbnailSetting.padding.right + thumbnailSetting.padding.left + thumbnailSetting.maxWidth}px`
        thumbnailView.style.maxWidth = thumbnailSetting.maxWidth + "px";
        thumbnailView.style.maxHeight = thumbnailSetting.maxHeight + "px";
        thumbnailView.style.width = '999px';
        thumbnailView.style.height = '999px';

        thumbnailWindow.addEventListener("pointerover", () => {
            overThumbnailWindow = true;
        })

        thumbnailWindow.addEventListener("pointerleave", () => {
            if (autoHideThumbnail == true) {
                overThumbnailWindow = false;
                setTimeout(() => {
                    hideThumbnailWindow();
                }, 200);
            }
        })

        thumbnailCloseButton.addEventListener("click", () => {
            if (!currentThumbnail) return;
            currentThumbnail.close(id);
            thumbnailWindow.remove();
            updateThumbnailPosition();
            if (Object.values(currentThumbnail.windows).length == 0) {
                overThumbnailWindow = false;
                hideThumbnailWindow();
            }
        });

        thumbnailWindow.addEventListener("click", (e) => {
            if (e.target == thumbnailCloseButton || thumbnailCloseButton.contains(e.target as Node | null)) return;
            currentThumbnail?.show(id);
            hideThumbnailWindow(true);
        })
    }

    function updateThumbnailPosition() {
        if (!currentThumbnail) return;
        let el = currentThumbnail.iconEl;
        let left = getPosition(el).x + el.offsetWidth / 2 - thumbnailContainer.offsetWidth / 2;
        if (left < 8) {
            left = 8;
        } else if (left + thumbnailContainer.offsetWidth > viewport.width - 8) {
            left = viewport.width - thumbnailContainer.offsetWidth - 8;
        }
        thumbnailContainer.style.left = left + "px";
    }

    function showThumbnailWindow(app: Icon) {
        /*
        var ratio = getThumbnailWindowRatio(app.elements.window, true);
        var scale = getThumbnailWindowRatio(app.elements.window).x;
        if (ratio.x < ratio.y) {
            scale = getThumbnailWindowRatio(app.elements.window).y;
        }
        var cloneNode = app.elements.window.cloneNode(true);
        cloneNode.style.position = "static";
        cloneNode.style.transform = `scale(${scale})`;
        cloneNode.style.opacity = "1";
        thumbnailView.appendChild(cloneNode);
    
        thumbnailView.style.maxWidth = thumbnailSetting.maxWidth + "px";
        thumbnailView.style.maxHeight = thumbnailSetting.maxHeight + "px";
        thumbnailView.style.width = cloneNode.offsetWidth * scale + "px";
        thumbnailView.style.height = cloneNode.offsetHeight * scale + "px";
        thumbnailWindow.style.maxWidth = cloneNode.offsetWidth * scale + thumbnailSetting.padding.left + thumbnailSetting.padding.right + "px";
        */
        if (!app) return;

        currentThumbnail = app;
        thumbnailContainer.innerHTML = '';

        Object.keys(app.windows).forEach(id => {
            createThumbnailWindow(app.windows[id], id);
        })
        updateThumbnailPosition();

        thumbnailContainer.classList.add('active');
    }

    function hideThumbnailWindow(force = false) {
        if (overThumbnailWindow == true && force == false) return;
        overThumbnailWindow = false;
        autoHideThumbnail = true;
        thumbnailContainer.classList.remove('active');
        thumbnailContainer.innerHTML = '';
    }

    downEvts.forEach(event => {
        window.addEventListener(event, (e) => {
            if (!thumbnailContainer.contains(e.target as Node | null)) {
                hideThumbnailWindow(true);
            }
        })
    })

    const ICON_SIZE = 40;
    const ICON_GAP = 4;

    let lastClickedIconId: string | null = null;   // Shared
    let focusedIconIds: { id: string; icon: Icon }[] = [];        // App icons only
    const iconRepository: Record<string, Icon> = Object.create(null); // AppID => Icon
    const systemIcons: Icon[] = [];
    const appIcons: Icon[] = [];
    let initializingIcons = false;

    function getIconGroupWidth(count: number) {
        return `${count * ICON_SIZE + Math.max(count - 1, 0) * ICON_GAP}px`;
    }

    let selectedItem: Icon | null = null;
    let activePointerId: number | null = null;
    let initialPointerPos: { x: number; y: number } | null = null;
    let initialOffset = 0;
    let appOrderBeforeDrag: string[] | null = null;

    function getAppIconIndex(name: string) {
        const pins = appPins.list('taskbar').map(app => app.packageName);
        const rank = pins.indexOf(name);
        if (rank === -1) return appIcons.length;

        const index = appIcons.findIndex(icon => {
            const otherRank = pins.indexOf(icon.owner);
            return otherRank === -1 || otherRank > rank;
        });
        return index === -1 ? appIcons.length : index;
    }

    function getAppOrder() {
        return appIcons.map(icon => icon.owner);
    }

    function saveTaskbarPinOrder() {
        try {
            appPins.setTaskbarOrder(getAppOrder());
        } catch (error) {
            console.warn('Could not save the taskbar pin order', error);
        }
    }

    function updateAppIconPositions(draggedIcon: Icon | null = null) {
        appIcons.forEach((icon, index) => {
            icon.setOrder(index, icon !== draggedIcon);
        });
    }

    function reorderAppIcon(draggedIcon: Icon, targetIndex: number) {
        const currentIndex = appIcons.indexOf(draggedIcon);
        if (currentIndex === -1 || currentIndex === targetIndex) return;

        appIcons.splice(currentIndex, 1);
        appIcons.splice(targetIndex, 0, draggedIcon);
        updateAppIconPositions(draggedIcon);
    }

    document.addEventListener('pointermove', (e) => {
        if (e.pointerId !== activePointerId || !initialPointerPos || !selectedItem) return;
        if (!appOrderBeforeDrag) {
            const distance = Math.hypot(e.clientX - initialPointerPos.x, e.clientY - initialPointerPos.y);
            if (distance < 4) return;
            appOrderBeforeDrag = getAppOrder();
        }

        const containerPos = getPosition(taskbarIconsApps);
        const containerX = containerPos.x + initialOffset;

        const minCenter = ICON_SIZE / 2;
        const maxCenter = taskbarIconsApps.offsetWidth - ICON_SIZE / 2;
        const pointerX = Math.min(Math.max(e.clientX - containerX, minCenter), maxCenter);
        const targetIndex = Math.min(
            Math.max(Math.floor((pointerX + ICON_GAP / 2) / (ICON_SIZE + ICON_GAP)), 0),
            appIcons.length - 1
        );

        reorderAppIcon(selectedItem, targetIndex);
        selectedItem.iconEl.setAttribute('data-dragging', 'true');
        selectedItem.setDragging(true, pointerX - ICON_SIZE / 2 - selectedItem.position.x);
    })

    function finishDrag(e: PointerEvent) {
        if (e.pointerId !== activePointerId || !selectedItem) return;

        if (appOrderBeforeDrag) {
            if (e.type === 'pointercancel') {
                const positions = new Map(appOrderBeforeDrag.map((name, index) => [name, index]));
                const end = appOrderBeforeDrag.length;
                appIcons.sort((a, b) => (positions.get(a.owner) ?? end) - (positions.get(b.owner) ?? end));
                updateAppIconPositions(selectedItem);
            } else {
                e.cancelable && e.preventDefault();
                selectedItem.suppressNextClick = true;
                if (appIcons.some((icon, index) => icon.owner !== appOrderBeforeDrag?.[index])) saveTaskbarPinOrder();
            }
        }

        selectedItem.iconEl.setAttribute('data-dragging', 'false');
        selectedItem.setDragging(false);
        initialPointerPos = null;
        initialOffset = 0;
        selectedItem = null;
        activePointerId = null;
        appOrderBeforeDrag = null;
    }

    document.addEventListener('pointerup', finishDrag, { passive: false });
    document.addEventListener('pointercancel', finishDrag);

    class Icon extends EventEmitter {
        static apps_idx = 0;
        static system_idx = 0;
        static nextId(type: IconType) {
            return type === 'app' ? Icon.apps_idx++ : Icon.system_idx++;
        }
        readonly type: IconType;
        readonly owner: string;
        readonly id: number;
        readonly iconEl: HTMLDivElement;
        readonly iconImageEl: HTMLDivElement;
        readonly windows: Record<string, IconWindow>;
        readonly status: IconStatus;
        readonly ownedIconUrl?: string;
        readonly position: { x: number; y: number };
        readonly iconAnimation: AnimationEngine;
        readonly imageAnimation: AnimationEngine;
        order: number;
        dragOffset: number;
        isDragging: boolean;
        isDestroyed: boolean;
        suppressNextClick: boolean;
        imageMotionId: number;

        constructor(iconData: IconOptions) {
            super();

            this.type = iconData.type == 'system' ? 'system' : 'app';
            this.owner = iconData.owner;
            this.windows = {};
            this.status = {
                enabled: iconData.status?.enabled || false, // Indicates that the application corresponding to the icon is running
                active: iconData.status?.active || false,   // Show window once status.active is true
                focused: iconData.status?.focused || false  // Show window on the top once status.focused is true
            }
            this.ownedIconUrl = iconData.ownedIconUrl;

            // data-show -> status.active
            // data-focused -> status.focused
            // data-opened -> status.enabled
            // data-openable -> type !== 'system'

            this.id = Icon.nextId(this.type);
            this.order = this.type === 'app' ? getAppIconIndex(this.owner) : systemIcons.length;
            this.iconEl = document.createElement('div');
            this.iconImageEl = document.createElement('div');
            this.iconEl.className = 'taskbar-icon';
            if (this.type === 'app') this.iconEl.dataset.appId = this.owner;
            this.iconImageEl.className = 'taskbar-icon-image';
            this.iconEl.appendChild(this.iconImageEl);

            this.iconEl.style.width = `${ICON_SIZE}px`;
            this.iconEl.style.height = `${ICON_SIZE}px`;
            this.position = {
                x: this.order * (ICON_SIZE + ICON_GAP),
                y: 0
            }
            this.dragOffset = 0;
            this.isDragging = false;
            this.isDestroyed = false;
            this.suppressNextClick = false;
            this.imageMotionId = 0;
            this.iconAnimation = new AnimationEngine(this.iconEl, { profile: 'taskbar-icon-enter' });
            this.imageAnimation = new AnimationEngine(this.iconImageEl, { profile: 'taskbar-icon-bounce-out' });
            this.iconAnimation.animate({
                from: { x: this.position.x, y: ICON_SIZE, opacity: 0 },
                to: { x: this.position.x, y: this.position.y, opacity: 1 }
            });

            if (typeof iconData.icon === 'string') {
                this.iconImageEl.style.backgroundImage = `url(${iconData.icon})`;
            } else {
                const icons = iconData.icon;
                this.iconImageEl.style.backgroundImage = `url(${icons[System.theme.get() === "dark" ? "dark" : "light"]})`;
                System.theme.onChange(theme => {
                    this.iconImageEl.style.backgroundImage = `url(${icons[theme === "dark" ? "dark" : "light"]})`;
                })
            }

            this.iconEl.addEventListener('pointerdown', (e) => {
                if (e.button !== 0 || selectedItem) return;
                this.suppressNextClick = false;
                activePointerId = e.pointerId;
                if (this.type === 'app') {
                    initialPointerPos = {
                        x: e.clientX,
                        y: e.clientY
                    }
                }
                selectedItem = this;
                this.imageAnimation.cancel();

                // rAF makes it work on the mysterious Safari...
                requestAnimationFrame(() => {
                    if (selectedItem !== this || activePointerId !== e.pointerId) return;
                    if (this.type === 'app') {
                        initialOffset = e.clientX - getPosition(this.iconEl).x - ICON_SIZE / 2;
                    }
                    this.imageAnimation.animate({ to: { scaleX: 0.8, scaleY: 0.8, x: 0, y: 0 }, profile: 'taskbar-icon-generic' });
                });
            })

            if (this.type === 'system') {
                this.iconEl.setAttribute('data-openable', 'false');
                this.iconEl.addEventListener('click', (e) => {
                    if (this.status.enabled == false) {
                        this.open();
                        lastClickedIconId = null;
                        return;
                    }
                    this.close();
                    lastClickedIconId = null;
                    return;
                })
                taskbarIconsItems.appendChild(this.iconEl);
                systemIcons.push(this);
                if (!initializingIcons) taskbarIconsItems.style.width = getIconGroupWidth(systemIcons.length);
                return;
            } else {
                this.iconEl.setAttribute('data-openable', 'true');
                this.iconEl.addEventListener('click', async () => {
                    if (this.suppressNextClick) {
                        this.suppressNextClick = false;
                        return;
                    }
                    if (this.status.enabled == false) {
                        if (!isPinnedApp(this.owner)) return;
                        try {
                            await System.shell.launchPackage(this.owner);
                        } catch (error) {
                            console.error(`Failed to launch ${this.owner}`, error);
                        }
                        return;
                    }

                    if (Object.keys(this.windows).length > 1) {
                        overThumbnailWindow = true;
                        autoHideThumbnail = false;
                        showThumbnailWindow(this);
                        return;
                    }

                    if (lastClickedIconId === this.owner) {
                        if (this.status.active === true) {
                            this.playToggleAnimation('hide');
                            this.hide(Object.keys(this.windows)[0]);
                        } else {
                            this.playToggleAnimation('show');
                            this.show(Object.keys(this.windows)[0]);
                        }
                    } else {
                        this.show(Object.keys(this.windows)[0]);
                    }
                    lastClickedIconId = this.owner;
                })
                taskbarIconsApps.appendChild(this.iconEl);
                appIcons.splice(this.order, 0, this);
                updateAppIconPositions();
                if (!initializingIcons) resizeAppIcons(getIconGroupWidth(appIcons.length));
            }

            this.iconEl.addEventListener("pointerover", () => {
                if (Object.values(this.windows).length == 0) return;
                if (autoHideThumbnail == false) return;
                overThumbnailWindow = true;
                showThumbnailWindow(this);
            })

            this.iconEl.addEventListener("pointerout", () => {
                if (autoHideThumbnail == false) return;
                overThumbnailWindow = false;
                setTimeout(() => {
                    hideThumbnailWindow();
                }, 200)
            })

            iconRepository[this.owner] = this;
        }
        setDragging(isDragging: boolean, offset = 0) {
            this.isDragging = isDragging;
            this.dragOffset = isDragging ? offset : 0;
            this.iconAnimation.cancel();
            this.imageAnimation.cancel();
            this.iconAnimation.animate({
                to: { x: this.position.x + this.dragOffset, y: this.position.y, opacity: 1 },
                profile: isDragging ? 'no-animation' : 'taskbar-icon-reorder'
            });
            this.imageAnimation.animate({
                to: { scaleX: isDragging ? 1.3 : 1, scaleY: isDragging ? 1.3 : 1, x: 0, y: 0 },
                profile: 'taskbar-icon-reorder'// isDragging ? 'no-animation' : 'taskbar-icon-reorder'
            });
        }
        setOrder(order: number, animate = true) {
            if (order === this.order) return;
            this.order = order;
            this.position.x = order * (ICON_SIZE + ICON_GAP);
            if (!animate || this.isDragging) return;
            this.iconAnimation.animate({
                to: { x: this.position.x, y: this.position.y, opacity: 1 },
                profile: 'taskbar-icon-reorder'
            });
        }
        async playToggleAnimation(direction: "show" | "hide") {
            const motionId = ++this.imageMotionId;
            const y = direction === 'show' ? -4 : 4;
            await this.imageAnimation.animate({
                to: { x: 0, y, scaleX: 1, scaleY: 1 },
                profile: 'taskbar-icon-bounce-out'
            });
            if (motionId !== this.imageMotionId || this.isDragging) return;
            await this.imageAnimation.animate({
                to: { x: 0, y: 0, scaleX: 1, scaleY: 1 },
                profile: 'taskbar-icon-bounce-in'
            });
        }
        open(win?: BrowserWindow) {
            if (this.type === 'system') {
                this.status.enabled = true;
                this.focus();
                this.update();
                this._emit('open');
                return;
            }

            if (!win || win.type === 'sub-window' || this.windows[win.id]) return;
            const id = win.id;
            this.windows[id] = {
                ...win,
                active: true,
                focused: true,
                owner: this.owner
            }

            focusedIconIds.push({
                id: id,
                icon: this
            })

            win.on('focus', () => {
                this.focus(id, true);
            });
            win.on('minimize', () => {
                this.hide(id, true);
            })
            win.on('change:title', (e: { value: string }) => {
                const window = this.windows[id];
                if (window) window.title = e.value;
            })
            win.on('change:icon', (e: { value: string }) => {
                const window = this.windows[id];
                if (window) window.icon = e.value;
            })

            win.taskbarIconElement = this.iconEl;
            this.focus(id);
            this.status.active = true;
            this.status.enabled = true;
            this.update();
        }
        close(winId?: string | null, passive = false) {
            if (!this.status.enabled) return;
            if (this.type === 'system') {
                this.status.active = false;
                this.status.focused = false;
                this.status.enabled = false;
                this.update();
                this._emit('close');

                if (focusedIconIds.length > 0 && passive == false) {
                    const obj = focusedIconIds[focusedIconIds.length - 1];
                    obj.icon.focus(obj.id);
                }
                return;
            }

            const win = winId === undefined || winId === null ? undefined : this.windows[winId];
            if (win && winId != null) {
                delete this.windows[winId];
                win.close();
                focusedIconIds = focusedIconIds.filter(o => o.id != winId);
            }

            if (Object.keys(this.windows).length === 0) {
                lastClickedIconId = null;

                this.status.active = false;
                this.status.focused = false;
                this.status.enabled = false;
                this.update();
                void this.destroy();
            }

            if (focusedIconIds.length > 0) {
                const obj = focusedIconIds[focusedIconIds.length - 1];
                obj.icon.focus(obj.id);
            }
        }
        show(winId: string) {
            const win = winId === undefined || winId === null ? undefined : this.windows[winId];
            if (win) {
                win.unminimize();
            }

            Object.values(iconRepository).forEach(icon => {
                if (icon.owner === this.owner) return;
                icon.blur();
            })

            this.status.active = true;
            this.status.focused = true;
            this.update();

            this.focus(winId, true);
        }
        hide(winId: string, passive = false) {
            const win = winId === undefined || winId === null ? undefined : this.windows[winId];
            if (win && passive == false) {
                win.minimize();
            }

            this.status.active = false;
            this.status.focused = false;
            this.update();

            focusedIconIds = focusedIconIds.filter(o => o.id != winId);
            if (focusedIconIds.length > 0) {
                const obj = focusedIconIds[focusedIconIds.length - 1];
                obj.icon.focus(obj.id);
            }
        }
        focus(winId?: string, force = false) {
            const win = winId === undefined || winId === null ? undefined : this.windows[winId];
            if (win && winId !== undefined && (force == false ? focusedIconIds.findIndex(o => o.id == winId) !== focusedIconIds.length - 1 : true)) {
                win.focus();
                focusedIconIds = focusedIconIds.filter(o => o.id != winId);
                focusedIconIds.push({
                    id: winId,
                    icon: this
                })
            }

            Object.values(iconRepository).forEach(icon => {
                if (icon.owner === this.owner) return;
                icon.blur();
            })

            if (this.type !== 'system') {
                lastClickedIconId = this.owner;
                systemIcons.forEach(icon => {
                    icon.close(null, true);
                })
            }
            this.status.focused = true;
            this.update();
            this._emit('focus');
        }
        blur() {
            this.status.focused = false;
            this.update();
            this._emit('blur');
        }
        update() {
            this.iconEl.setAttribute('data-focused', String(this.status.focused));
            this.iconEl.setAttribute('data-show', String(this.status.active));
            this.iconEl.setAttribute('data-opened', String(this.status.enabled));
        }
        async destroy() {
            if (
                this.isDestroyed ||
                this.type !== 'app' ||
                this.status.enabled ||
                isPinnedApp(this.owner)
            ) return;

            lastClickedIconId = null;
            delete iconRepository[this.owner];
            this.isDestroyed = true;
            this.iconEl.style.pointerEvents = 'none';
            const index = appIcons.indexOf(this);
            if (index !== -1) {
                appIcons.splice(index, 1);
                updateAppIconPositions();
                if (!initializingIcons) resizeAppIcons(getIconGroupWidth(appIcons.length));
            }
            await this.iconAnimation.animate({
                to: { x: this.position.x, y: this.position.y + ICON_SIZE, opacity: 0 },
                profile: 'taskbar-icon-exit'
            });
            this.iconEl.remove();
            if (this.ownedIconUrl) URL.revokeObjectURL(this.ownedIconUrl);
        }
    }

    for (const key of Object.keys(systemItemOptions)) {
        try {
            const icon = systemItemOptions[key].icon;
            if (typeof icon === 'string') {
                systemItemOptions[key].icon = await createFileURL(fs, icon);
            } else {
                for (const theme of ["light", "dark"] as const) {
                    icon[theme] = await createFileURL(fs, icon[theme]);
                }
            }
        } catch (e) {
            systemItemOptions[key].icon = fallbackImage;
        }
    }

    const renderedPins = new Set<string>();
    const pendingIcons = new Map<string, Promise<Icon>>();
    let pinRefresh = Promise.resolve();

    function getIcon({ appId, type, icon }: { appId: string; type: IconType; icon: IconImage }): Promise<Icon> {
        if (iconRepository[appId]) return Promise.resolve(iconRepository[appId]);
        const existing = pendingIcons.get(appId);
        if (existing) return existing;

        const pending = (async () => {
            let ownedIconUrl: string | undefined;
            if (typeof icon === 'string' && icon.toUpperCase().startsWith('C:/')) {
                ownedIconUrl = await createFileURL(fs, icon).catch(error => {
                    console.error(`Failed to load icon for ${appId}`, error);
                    return undefined;
                });
                icon = ownedIconUrl ?? fallbackImage;
            }
            return new Icon({ owner: appId, type, icon: icon || fallbackImage, ownedIconUrl });
        })().finally(() => pendingIcons.delete(appId));

        pendingIcons.set(appId, pending);
        return pending;
    }

    function refreshPinnedIcons() {
        pinRefresh = pinRefresh.catch(console.error).then(async () => {
            const pinned = appPins.list('taskbar');
            for (const name of renderedPins) {
                if (isPinnedApp(name)) continue;
                renderedPins.delete(name);
                void iconRepository[name]?.destroy();
            }

            const pinnedIcons: Icon[] = [];
            for (const app of pinned) {
                if (!isPinnedApp(app.packageName)) continue;
                renderedPins.add(app.packageName);
                const icon = await getIcon({ appId: app.packageName, type: 'app', icon: app.iconPath });
                icon.iconEl.title = app.displayName;
                pinnedIcons.push(icon);
            }

            if (!appOrderBeforeDrag) {
                const pinnedSet = new Set(pinnedIcons);
                let next = 0;
                appIcons.forEach((icon, index) => {
                    if (pinnedSet.has(icon)) appIcons[index] = pinnedIcons[next++];
                });
                updateAppIconPositions();
            }
        });
        return pinRefresh;
    }

    async function init() {
        const systemItems = Object.entries(systemItemOptions).filter(([, config]) => config.display);
        const appNames = new Set(appIcons.map(icon => icon.owner));
        for (const app of appPins.list('taskbar')) appNames.add(app.packageName);

        // Reserve the final space for each row of icons before they animate in.
        initializingIcons = true;
        taskbarIconsItems.style.width = getIconGroupWidth(systemItems.length);
        taskbarIconsApps.style.width = getIconGroupWidth(appNames.size);

        try {
            for (const [key, config] of systemItems) {
                const icon = new Icon({
                    type: 'system',
                    owner: '__EXPLORER__.__TASKBAR__.' + key.toUpperCase(),
                    icon: config.icon
                });
                if (config.handler) {
                    const { open, close } = await config.handler(icon, onLocaleChange);
                    icon.on('open', open);
                    icon.on('close', close);
                }
                await new Promise(resolve => setTimeout(resolve, 40));
            }

            appPins.onChange('taskbar', () => { refreshPinnedIcons().catch(console.error); });
            await refreshPinnedIcons();
        } finally {
            initializingIcons = false;
            taskbarIconsItems.style.width = getIconGroupWidth(systemIcons.length);
            taskbarIconsApps.style.width = getIconGroupWidth(appIcons.length);
        }
    }

    timer.groupEnd();

    return {
        init,
        getIcon,
        getAppOrder,
        getIconByWinID(winId: string) {
            const icons = Object.values(iconRepository);
            for (let i = 0; i < icons.length; i++) {
                if (icons[i].windows[winId]) {
                    return icons[i];
                }
            }
            return null;
        }
    }
}
