import WinUI from "../../../lib/winui/winui.js";
import * as utils from "../../../shared/utils.ts";
import { getSystemFS } from "../../fs/systemFs.ts";
import { createFileURL } from "../../fs/fileUrl.ts";
import { EventEmitter } from "../../../shared/utils.ts";
import { AnimationEngine, cubicBezier } from "../../../shared/animationEngine.js";
import { viewport } from "../../ui/viewport.js";
import { adoptSystemIconStyles } from "../../ui/icons/index.ts";
import { DEFAULT_APP_ICON } from "../appIdentity.js";
import { fallbackImage } from "../../ui/fallbackImage.js";
import raiseBSOD from "../../errors/raiseBSOD.js";
import ModuleManager from "../../moduleManager.js";
import WindowManager from "./windowManager.js";
import { defaultStyleDataURL } from "./styles.js";
import i18n from "../../i18n/i18n.ts";

const fs = getSystemFS();

function setVFSBackgroundImage(element, source) {
    if (!source) return;
    if (!/^C:\//i.test(source)) {
        element.style.backgroundImage = `url(${source})`;
        return;
    }
    createFileURL(fs, source)
        .then(url => { element.style.backgroundImage = `url(${url})`; })
        .catch(error => {
            console.error(error);
            element.style.backgroundImage = `url(${fallbackImage})`;
        });
}
const { appWrapper, screenElement } = viewport;
const snapMargin = 12;

let browserWindowPosition = {};
export let maxZIndex = 0;

const snapPreview = document.createElement('div');
snapPreview.className = 'browser-window-snap-preview';
appWrapper.appendChild(snapPreview);

const events = {
    "start": ["mousedown", "touchstart", "pointerdown"],
    "move": ["mousemove", "touchmove", "pointermove"],
    "end": ["mouseup", "touchend", "pointerup", "blur"]
}

class IconResolver {
    static async resolve(source) {
        if (!source) return null;

        if (source.startsWith('blob:')) return source;
        if (source.startsWith('data:')) return source;

        return await createFileURL(fs, source);
    }
}

// The old easing implementation evaluated the Y bezier directly at time t.
// x1 = 1/3 and x2 = 2/3 make a CSS bezier's X curve linear, preserving that
// visual timing while using the standards-compliant cubicBezier helper.
const legacyProfileX1 = 1 / 3;
const legacyProfileX2 = 2 / 3;

const animateProfiles = {
    'window-show': {
        func: cubicBezier(legacyProfileX1, .73, legacyProfileX2, 1),
        duration: 150,
        base: 150
    },
    'window-hide': {
        func: cubicBezier(legacyProfileX1, -0.02, legacyProfileX2, .59),
        duration: 150,
        base: 150
    },
    'window-open': {
        func: cubicBezier(legacyProfileX1, 0, legacyProfileX2, 1),
        duration: 100,
        base: 100
    },
    'window-close': {
        func: cubicBezier(legacyProfileX1, 0, legacyProfileX2, 1),
        duration: 100,
        base: 100
    },
    'taskview-in': {
        func: cubicBezier(legacyProfileX1, .87, legacyProfileX2, 1),
        duration: 200,
        base: 200
    },
    'taskview-out': {
        func: cubicBezier(legacyProfileX1, 1.03, legacyProfileX2, 1),
        duration: 150,
        base: 150
    },
    'window-maximize': {
        func: cubicBezier(legacyProfileX1, .01, legacyProfileX2, .99),
        duration: 200,
        base: 200
    },
    'window-unmaximize': {
        func: cubicBezier(legacyProfileX1, .01, legacyProfileX2, .99),
        duration: 200,
        base: 200
    },
    'no-animation': {
        func: t => 1,
        duration: 0,
        base: 0
    }
};

const icons = {
    close: 'C:/Winbows/System32/icons/controls/close.png',
    minimize: 'C:/Winbows/System32/icons/controls/minimize.png',
    maxmin: 'C:/Winbows/System32/icons/controls/maxmin.png',
    maximize: 'C:/Winbows/System32/icons/controls/maximize.png'
};

const resizerConfig = {
    'browser-window-resizer-top': 'vertical',
    'browser-window-resizer-bottom': 'vertical',
    'browser-window-resizer-left': 'horizontal',
    'browser-window-resizer-right': 'horizontal',
    'browser-window-resizer-right-top': 'both',
    'browser-window-resizer-right-bottom': 'both',
    'browser-window-resizer-left-bottom': 'both',
    'browser-window-resizer-left-top': 'both'
}

function decompose2DMatrix(matrixStr) {
    const match = matrixStr.match(/matrix\(([^)]+)\)/);
    if (!match) throw new Error("Not a valid 2D matrix");

    const [a, b, c, d, e, f] = match[1].split(',').map(parseFloat);

    const scaleX = Math.sqrt(a * a + b * b);
    const scaleY = Math.sqrt(c * c + d * d);

    const rotation = Math.atan2(b, a) * (180 / Math.PI);

    const skewX = Math.atan2(a * c + b * d, scaleX * scaleX) * (180 / Math.PI);

    return {
        translateX: e,
        translateY: f,
        scaleX,
        scaleY,
        rotation,
        skewX
    };
}

function getSnapSide(x, y) {
    let side = '';
    if (y >= appWrapper.offsetHeight - snapMargin) {
        side += 'b';
    } else if (y <= snapMargin) {
        side += 't';
    }
    if (x >= appWrapper.offsetWidth - snapMargin) {
        side += 'r';
    } else if (x <= snapMargin) {
        side += 'l';
    }
    if (side.length == 1) {
        side += 'f';
    }
    if (side.includes('b') && side.includes('f')) {
        return '';
    }
    return side;
}

function getSnapSize(side) {
    var width = 'var(--viewport-width)';
    var height = 'calc(var(--viewport-height) - var(--taskbar-height))';
    if (side.includes('l') || side.includes('r')) {
        width = 'calc(var(--viewport-width) / 2)';
    }
    if ((side.includes('t') && !side.includes('f')) || side.includes('b')) {
        height = 'calc((var(--viewport-height) - var(--taskbar-height)) / 2)';
    }
    return {
        width: width,
        height: height
    }
}

function getSnapSizeNumber(side) {
    var width = viewport.width;
    var height = viewport.height - 48;
    if (side.includes('l') || side.includes('r')) {
        width /= 2;
    }
    if ((side.includes('t') && !side.includes('f')) || side.includes('b')) {
        height /= 2;
    }
    return { width, height };
}

function getSnapPosition(side) {
    var left = '0';
    var top = '0';
    if (side.includes('r')) {
        left = 'calc(var(--viewport-width) / 2)';
    }
    if (side.includes('b')) {
        top = 'calc((var(--viewport-height) - var(--taskbar-height)) / 2)';
    }
    return {
        left: left,
        top: top
    }
}

function getSnapPositionNum(side) {
    var left = 0;
    var top = 0;
    if (side.includes('r')) {
        left = viewport.width / 2;
    }
    if (side.includes('b')) {
        top = (viewport.height - 48) / 2;
    }
    return {
        left: left,
        top: top
    }
}

function getSnapPreviewSize(side) {
    var width = appWrapper.offsetWidth - snapMargin * 2;
    var height = appWrapper.offsetHeight - snapMargin * 2;
    if (side.includes('l') || side.includes('r')) {
        width = appWrapper.offsetWidth / 2 - snapMargin * 2;
    }
    if ((side.includes('t') && !side.includes('f')) || side.includes('b')) {
        height = appWrapper.offsetHeight / 2 - snapMargin * 2;
    }
    return {
        width: width,
        height: height
    }
}

function getSnapPreviewPosition(side) {
    var left = snapMargin;
    var top = snapMargin;
    if (side.includes('r')) {
        left = appWrapper.offsetWidth / 2 + snapMargin;
    }
    if (side.includes('b')) {
        top = appWrapper.offsetHeight / 2 + snapMargin;
    }
    return {
        left: left,
        top: top
    }
}

export class BrowserWindow extends EventEmitter {
    constructor(options = {}) {
        super();

        this.id = 'window_' + utils.randomID(24);

        // Status
        this.isMaximized = false;
        this.isMinimized = false;
        this.isClosed = false;
        this.immovableElements = [];
        this.originalSnapSide = '';
        this.originalPosition = {};
        this.pointerDown = false;
        this.pointerMoved = false;
        this.pointerPosition = [];
        this.snapSide = '';
        this.showSnapPreview = false;

        // Elements
        this.container = document.createElement('div');
        this.micaContainer = document.createElement('div');
        this.micaElement = document.createElement('div');
        this.windowElement = document.createElement('div');
        this.resizerContainer = document.createElement('div');
        this.windowContent = document.createElement('div');
        this.shadowRoot = this.windowContent.attachShadow({ mode: 'open' });
        adoptSystemIconStyles(this.shadowRoot);

        // Toolbar
        this.toolbarInfo = document.createElement('div');
        this.toolbarIcon = document.createElement('div');
        this.toolbarTitle = document.createElement('div');
        this.toolbarButtons = document.createElement('div');
        this.minimizeButton = document.createElement('div');
        this.minimizeImage = document.createElement('div');
        this.maximizeButton = document.createElement('div');
        this.maximizeImage = document.createElement('div');
        this.closeButton = document.createElement('div');
        this.closeImage = document.createElement('div');

        // Browser Window
        this.browserWindow = {
            window: document.createElement('div'),
            toolbar: document.createElement('div'),
            content: document.createElement('div')
        }
        this.taskbarIconElement = document.createElement('div');

        // Options
        this.resizable = options.resizable ?? true;
        this.minimizable = options.minimizable ?? true;
        this.maximizable = options.maximizable ?? true;
        this.closable = options.closable ?? true;
        this.snappable = options.snappable ?? true;
        this.fullscreenable = options.fullscreenable ?? true;
        this.mica = options.mica ?? false;
        this.showOnTop = options.showOnTop ?? false;
        this.theme = options.theme ?? 'light';
        this.parentWindow = options.parentWindow ?? null;
        this.modal = options.modal === true;

        this.minWidth = options.minWidth ?? 300;
        this.minHeight = options.minHeight ?? 180;
        this.width = options.width ?? 800;
        this.height = options.height ?? 600;
        this.realWidth = this.width;
        this.realHeight = this.height;

        if (this.realWidth < this.minWidth) {
            this.realWidth = this.minWidth;
        }
        if (this.realHeight < this.minHeight) {
            this.realHeight = this.minHeight;
        }

        this.x = (options.x == 'center' || !options.x) ? viewport.width / 2 - this.realWidth / 2 : options.x;
        this.y = (options.y == 'center' || !options.y) ? viewport.height / 2 - this.realHeight / 2 : options.y;
        this.realX = this.x;
        this.realY = this.y;

        this.icon = options.icon ?? DEFAULT_APP_ICON;   // deprecated
        this.iconSource = options.icon ?? DEFAULT_APP_ICON;
        this.iconUrl = null;
        // Load icon image
        IconResolver.resolve(this.iconSource).then(url => {
            this.changeIcon(url);
        }).catch(e => {
            console.error(e);
            this.changeIcon(fallbackImage);
        });

        this.title = options.title ?? i18n.t('browserwindow.defaultTitle');
        this.type = ['sub-window', 'popup'].includes(options.type) ? options.type : 'main-window';

        if (this.type === 'sub-window' || this.type === 'popup') {
            this.fullscreenable = false;
            this.maximizable = false;
            this.minimizable = false;
            this.snappable = false;
        }

        if (!options.x && !options.y && options.__filename) {
            if (!browserWindowPosition[options.__filename]) {
                browserWindowPosition[options.__filename] = [this.x, this.y];
            } else {
                browserWindowPosition[options.__filename][0] += 8;
                browserWindowPosition[options.__filename][1] += 8;
            }

            if (browserWindowPosition[options.__filename][0] > viewport.width) {
                browserWindowPosition[options.__filename][0] -= viewport.width;
            }
            if (browserWindowPosition[options.__filename][1] > viewport.height - 48) {
                browserWindowPosition[options.__filename][1] -= viewport.height + 48;
            }

            // Restore previous position
            this.x = browserWindowPosition[options.__filename][0];
            this.y = browserWindowPosition[options.__filename][1];
            this.realX = this.x;
            this.realY = this.y;
        }

        // Container
        this.container.className = 'browser-window-container';
        this.micaContainer.className = 'browser-window-mica-container';
        this.micaElement.className = 'browser-window-mica';
        this.windowElement.className = 'broser-window';
        this.resizerContainer.className = 'browser-window-resizers';
        this.windowContent.className = 'browser-window-content';

        maxZIndex++;
        this.container.style.zIndex = maxZIndex;
        this.container.style.transition = 'none';
        this.container.style.transform = `translate(${this.realX}px,${this.realY}px)`;

        this.container.appendChild(this.micaContainer);
        this.micaContainer.appendChild(this.micaElement);
        this.container.appendChild(this.windowElement);
        this.windowElement.appendChild(this.resizerContainer);
        this.windowElement.appendChild(this.windowContent);

        // Inside Shadow Root
        this.browserWindow.window.className = 'window';
        this.browserWindow.toolbar.className = 'window-toolbar';
        this.browserWindow.content.className = 'window-content';

        this.realWidth = this.width;
        this.realHeight = this.height;
        if (this.realWidth < this.minWidth) {
            this.realWidth = this.minWidth;
        }
        if (this.realHeight < this.minHeight) {
            this.realHeight = this.minHeight;
        }
        this.browserWindow.window.style.width = this.realWidth + 'px';
        this.browserWindow.window.style.height = this.realHeight + 'px';

        this.shadowRoot.appendChild(this.browserWindow.window);
        this.browserWindow.window.appendChild(this.browserWindow.toolbar);
        this.browserWindow.window.appendChild(this.browserWindow.content);

        if (this.showOnTop == true) {
            screenElement.appendChild(this.container);
        } else {
            appWrapper.appendChild(this.container);
        }

        // Animation Data
        this.animationData = {
            from: {
                x: this.x,
                y: this.y,
                scaleX: .9,
                scaleY: .9,
                opacity: 0,
                ts: Date.now()
            },
            to: {
                x: this.x,
                y: this.y,
                scaleX: 1,
                scaleY: 1,
                opacity: 1,
                ts: Date.now() + 100
            },
            isRunning: false,
            stat: {
                t: 0,
                x: 0
            },
            profile: {
                func: cubicBezier(.42, 0, .58, 1),
                duration: 100
            }
        };

        // Load style 
        const style = document.createElement('link');
        style.rel = 'stylesheet';
        style.type = 'text/css';
        style.href = defaultStyleDataURL;
        this.shadowRoot.appendChild(style);

        // Mica Effect
        if (this.mica == true) {
            const observer = new ResizeObserver(this.updateMica);
            observer.observe(this.container);
            window.addEventListener('resize', this.updateMica);

            this.container.classList.add('mica');
        }

        // Resizers
        if (this.resizable == true) {
            // Resizers
            Object.keys(resizerConfig).forEach(key => {
                const allowed = resizerConfig[key];
                const resizer = document.createElement('div');
                resizer.className = key;

                let pointerDown = false;
                let pointerPosition = {};
                let originalPosition = {};
                let originalSize = {};

                const updateSizeAndData = (e) => {
                    const width = originalSize.width;
                    const height = originalSize.height;
                    const boundary = 6;
                    let position = utils.getPointerPosition(e);

                    if (position.x + boundary > viewport.width) position.x = viewport.width - boundary;
                    if (position.x < boundary) position.x = boundary;
                    if (position.y + boundary > viewport.height) position.y = viewport.height - boundary;
                    if (position.y < boundary) position.y = boundary;

                    let diffX = position.x - pointerPosition.x;
                    let diffY = position.y - pointerPosition.y;

                    if (allowed == 'vertical') {
                        diffX = 0;
                    } else if (allowed == 'horizontal') {
                        diffY = 0;
                    }

                    let translateX = originalPosition.x;
                    let translateY = originalPosition.y;

                    if (key.search('top') > -1) {
                        this.height = height - diffY;
                    } else if (key.search('bottom') > -1) {
                        this.height = height + diffY;
                    }

                    if (key.search('left') > -1) {
                        this.width = width - diffX;
                    } else if (key.search('right') > -1) {
                        this.width = width + diffX;
                    }

                    this.realWidth = this.width;
                    this.realHeight = this.height;
                    if (this.realWidth < this.minWidth) {
                        diffX = originalPosition.x + (width - this.minWidth);
                        this.realWidth = this.minWidth;
                    }
                    if (this.realHeight < this.minHeight) {
                        diffY = originalPosition.y + (height - this.minHeight);
                        this.realHeight = this.minHeight;
                    }
                    this.browserWindow.window.style.width = this.realWidth + 'px';
                    this.browserWindow.window.style.height = this.realHeight + 'px';

                    if (key.search('top') > -1) {
                        if (this.height >= this.minHeight) {
                            translateY += diffY;
                        } else {
                            translateY = diffY;
                        }
                    }
                    if (key.search('left') > -1) {
                        if (this.width >= this.minWidth) {
                            translateX += diffX;
                        } else {
                            translateX = diffX;
                        }
                    }

                    /*
                    // For vertical resize
                    if (key.search('top') > -1) {
                        // Fixate bottom
                        translateY += diffY;
                        this.browserWindow.window.style.height = height - diffY + 'px';
                        this.height = height - diffY;
                    } else if (key.search('bottom') > -1) {
                        // Fixate top
                        this.browserWindow.window.style.height = height + diffY + 'px';
                        this.height = height + diffY;
                    }

                    // For horizontal resize
                    if (key.search('left') > -1) {
                        // Fixate right
                        translateX += diffX;
                        this.browserWindow.window.style.width = width - diffX + 'px';
                        this.width = width - diffX;
                    } else {
                        // Fixate left
                        this.browserWindow.window.style.width = width + diffX + 'px';
                        this.width = width + diffX;
                    }*/

                    this.x = translateX;
                    this.y = translateY;
                    this.realX = this.x;
                    this.realY = this.y;

                    this.container.style.transition = 'none';
                    this.container.style.transform = `translate(${this.realX}px,${this.realY}px)`;
                }

                const handleStartResizing = (e) => {
                    if (this.isMaximized == true) return;
                    pointerPosition = utils.getPointerPosition(e);
                    originalPosition = {
                        x: this.realX,
                        y: this.realY
                    }
                    originalSize = {
                        width: this.realWidth,
                        height: this.realHeight
                    }
                    appWrapper.classList.add('moving');
                    pointerDown = true;
                    if (this.mica == true) {
                        this.updateMica();
                    }
                }

                const handleMoveResizing = (e) => {
                    if (pointerDown == true) {
                        try {
                            document.getSelection().removeAllRanges();
                        } catch (e) { };
                        updateSizeAndData(e);
                        if (this.mica == true) {
                            this.updateMica();
                        }
                    }
                }

                const handleEndResizing = (e) => {
                    if (pointerDown == false) return;
                    updateSizeAndData(e);
                    pointerDown = false;
                    appWrapper.classList.remove('moving');
                    if (this.mica == true) {
                        this.updateMica();
                    }
                }

                events.start.forEach(event => {
                    resizer.addEventListener(event, handleStartResizing);
                })
                events.move.forEach(event => {
                    window.addEventListener(event, handleMoveResizing);
                })
                events.end.forEach(event => {
                    window.addEventListener(event, handleEndResizing);
                })

                this.resizerContainer.appendChild(resizer);
            })
        } else {
            this.resizerContainer.remove();
        }

        // Open window with animation
        this.container.style.transition = 'none';
        this.animate({
            from: {
                scaleX: .9,
                scaleY: .9,
                // opacity: 0
            },
            to: {
                x: this.x,
                y: this.y,
                scaleX: 1,
                scaleY: 1,
                opacity: 1,
            },
            profile: 'window-open'
        });
        this.updateMica();

        // Default toolbar
        this.toolbarInfo.className = 'window-toolbar-info';
        this.toolbarIcon.className = 'window-toolbar-icon';
        this.toolbarTitle.className = 'window-toolbar-title';
        this.toolbarButtons.className = 'window-toolbar-buttons';
        this.minimizeButton.className = 'window-toolbar-button';
        this.maximizeButton.className = 'window-toolbar-button';
        this.closeButton.className = 'window-toolbar-button close';
        this.minimizeImage.className = 'window-toolbar-button-icon';
        this.maximizeImage.className = 'window-toolbar-button-icon';
        this.closeImage.className = 'window-toolbar-button-icon';

        this.toolbarTitle.innerHTML = utils.replaceHTMLTags(this.title);
        setVFSBackgroundImage(this.minimizeImage, icons.minimize);
        setVFSBackgroundImage(this.maximizeImage, icons.maxmin);
        setVFSBackgroundImage(this.closeImage, icons.close);

        this.minimizeButton.addEventListener('click', () => {
            this.minimize();
        });
        this.closeButton.addEventListener('click', () => {
            this.close();
        });
        this.maximizeButton.addEventListener('click', () => {
            if (this.isMaximized == false) {
                this.maximizeWindow();
            } else {
                this.unmaximizeWindow();
            }
        });

        this.minimizeButton.appendChild(this.minimizeImage);
        this.maximizeButton.appendChild(this.maximizeImage);
        this.closeButton.appendChild(this.closeImage);
        this.toolbarButtons.appendChild(this.minimizeButton);
        this.toolbarButtons.appendChild(this.maximizeButton);
        this.toolbarButtons.appendChild(this.closeButton);
        this.toolbarInfo.appendChild(this.toolbarIcon);
        this.toolbarInfo.appendChild(this.toolbarTitle);
        this.browserWindow.toolbar.appendChild(this.toolbarInfo);
        this.browserWindow.toolbar.appendChild(this.toolbarButtons);

        // Toolbar menu
        const toolbarMenu = WinUI.contextMenu([]);
        toolbarMenu.container.style.setProperty('--contextmenu-icon-size', '.58rem');
        toolbarMenu.container.style.setProperty('--contextmenu-expand-size', '.58rem');
        this.browserWindow.toolbar.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            const { x, y } = utils.getPointerPosition(e);
            toolbarMenu.setItems([
                {
                    className: "restore",
                    icon: "chrome-restore",
                    text: i18n.t('browserwindow.toolbarcontextmenu.restore'), //i18n.t('browserwindow.toolbarcontextmenu.restore'),
                    disabled: !this.isMaximized == true,
                    action: () => {
                        this.unmaximizeWindow();
                    }
                }, {
                    className: "minimize",
                    icon: "chrome-minimize",
                    text: i18n.t('browserwindow.toolbarcontextmenu.minimize'), //i18n.t('browserwindow.toolbarcontextmenu.minimize'),
                    disabled: this.minimizable == false,
                    action: () => {
                        this.minimize();
                        // update icon status
                    },
                }, {
                    className: "maximize",
                    icon: "chrome-maximize",
                    text: i18n.t('browserwindow.toolbarcontextmenu.maximize'), //i18n.t('browserwindow.toolbarcontextmenu.maximize'),
                    disabled: !(this.isMaximized == false && !this.maximizable == false),
                    action: () => {
                        this.maximizeWindow();
                    },
                }, {
                    type: "separator"
                }, {
                    className: "close",
                    icon: "chrome-close",
                    text: i18n.t('browserwindow.toolbarcontextmenu.close'), //i18n.t('browserwindow.toolbarcontextmenu.close'),
                    action: () => {
                        this.close();
                    },
                }
            ]);
            toolbarMenu.open(x, y, 'left-top');
        })
        events.start.forEach(event => {
            window.addEventListener(event, (e) => {
                if (toolbarMenu.container.contains(e.target)) return;
                toolbarMenu.close();
            })
        })

        if (this.minimizable == false) {
            this.minimizeButton.remove();
        }
        if (this.fullscreenable == false || this.maximizable == false) {
            this.maximizeButton.remove();
        }
        if (this.closable == false) {
            this.closeButton.remove();
        }

        const System = ModuleManager.get('System');
        this.windowTheme = this.theme == 'system' ? System.theme.get() : this.theme == 'dark' ? 'dark' : 'light';
        this.browserWindow.window.setAttribute('data-theme', this.windowTheme);

        events.start.forEach(event => {
            this.browserWindow.toolbar.addEventListener(event, this.handleStartMoving);
        })
        events.move.forEach(event => {
            window.addEventListener(event, this.handleMoveMoving);
        })
        events.end.forEach(event => {
            window.addEventListener(event, this.handleEndMoving);
        })

        this.container.addEventListener('pointerdown', (e) => {
            const modal = WindowManager.getModal(this);
            if (modal) {
                e.preventDefault();
                e.stopImmediatePropagation();
                modal.focus();
                return;
            }
            this._emit('focus');
        }, true)

        this.on('focus', this.focus);
        this.on('blur', this.blur);
        this.focus();

        WindowManager.add(this.id, this);

        // WindowManager.emit('create', this);

        return {
            id: this.id,
            shadowRoot: this.shadowRoot,
            container: this.container,
            window: this.browserWindow.window,
            toolbar: this.browserWindow.toolbar,
            content: this.browserWindow.content,

            // Methods
            minimize: this.minimize.bind(this),
            unminimize: this.unminimize.bind(this),
            maximize: this.maximizeWindow.bind(this),
            unmaximize: this.unmaximizeWindow.bind(this),
            close: this.close.bind(this),
            addEventListener: this.addEventListener.bind(this),
            setTheme: this.setTheme.bind(this),
            getTheme: this.getTheme.bind(this),
            setMovable: this.setMovable.bind(this),
            unsetMovable: this.unsetMovable.bind(this),
            setImmovable: this.setImmovable.bind(this),
            unsetImmovable: this.unsetImmovable.bind(this),
            changeTitle: this.changeTitle.bind(this),
            changeIcon: this.changeIcon.bind(this),
            setSnappable: this.setSnappable.bind(this),
            useTabview: this.useTabview.bind(this),
            on: this.on.bind(this)
        }
    }

    focus = () => {
        if (this.isClosed) return;
        maxZIndex++;
        this.container.style.zIndex = maxZIndex;
        this.container.style.pointerEvents = 'all';
        this.container.style.visibility = 'visible';
        this.windowContent.style.pointerEvents = 'unset';
        this.container.classList.add('active');

        const modal = WindowManager.getModal(this);
        if (modal) modal.focus();
    }

    blur = () => {
        this.container.style.pointerEvents = 'none';
        this.windowContent.style.pointerEvents = 'none';
    }

    /** @param {{ from?: Partial<{ x: number, y: number, scaleX: number, scaleY: number, opacity: number }>, to?: Partial<{ x: number, y: number, scaleX: number, scaleY: number, opacity: number }>, profile?: string }} options */
    animate = ({
        from,
        to = {},
        profile
    }) => {
        const now = Date.now();
        const nextProfile = profile ? animateProfiles[profile] : this.animationData.profile;
        if (!nextProfile) throw new Error(`Unknown animation profile: ${profile}`);

        let x, y, scaleX, scaleY, opacity;
        if (this.animationData.isRunning) {
            // Capture the old animation before changing its profile or target.
            const elapsed = now - this.animationData.from.ts;
            const t = Math.min(Math.max(elapsed / this.animationData.profile.duration, 0), 1);
            const p = this.animationData.profile.func(t);
            x = this.animationData.from.x + (this.animationData.to.x - this.animationData.from.x) * p;
            y = this.animationData.from.y + (this.animationData.to.y - this.animationData.from.y) * p;
            scaleX = this.animationData.from.scaleX + (this.animationData.to.scaleX - this.animationData.from.scaleX) * p;
            scaleY = this.animationData.from.scaleY + (this.animationData.to.scaleY - this.animationData.from.scaleY) * p;
            opacity = this.animationData.from.opacity + (this.animationData.to.opacity - this.animationData.from.opacity) * p;
        } else {
            const style = getComputedStyle(this.container);
            x = 0;
            y = 0;
            scaleX = 1;
            scaleY = 1;
            opacity = Number(style.opacity);

            if (style.transform.startsWith("matrix(")) {
                const transform = decompose2DMatrix(style.transform);
                x = transform.translateX;
                y = transform.translateY;
                scaleX = transform.scaleX;
                scaleY = transform.scaleY;
            }
        }

        if (from) {
            x = from.x ?? x;
            y = from.y ?? y;
            scaleX = from.scaleX ?? scaleX;
            scaleY = from.scaleY ?? scaleY;
            opacity = from.opacity ?? opacity;
        }

        Object.keys(to).forEach(CSSKey => {
            if (/[A-z]/gi.test(CSSKey[0])) {
                this.animationData.to[CSSKey] = to[CSSKey];
            }
        });

        this.animationData.profile = nextProfile;
        this.animationData.from.x = x;
        this.animationData.from.y = y;
        this.animationData.from.scaleX = scaleX;
        this.animationData.from.scaleY = scaleY;
        this.animationData.from.opacity = opacity;
        this.animationData.from.ts = now;
        this.animationData.to.ts = now + this.animationData.profile.duration;
        this.animationData.stat.__t = 0;
        this.animationData.stat.__x = 0;
        this.animationData.stat.x = x;
        this.animationData.stat.y = y;
        this.animationData.stat.scaleX = scaleX;
        this.animationData.stat.scaleY = scaleY;
        this.animationData.stat.opacity = opacity;

        if (this.animationData.isRunning == false) {
            this.animateRunner();
        }
    }

    animateRunner = () => {
        this.animationData.isRunning = true;
        const now = Date.now();
        const d = now - this.animationData.from.ts;
        const t = d / this.animationData.profile.duration;
        const p = this.animationData.profile.func(t > 1 ? 1 : t < 0 ? 0 : t);

        this.animationData.stat.__t = t;
        this.animationData.stat.__x = p;
        this.animationData.stat.x = this.animationData.from.x + (this.animationData.to.x - this.animationData.from.x) * p;
        this.animationData.stat.y = this.animationData.from.y + (this.animationData.to.y - this.animationData.from.y) * p;
        this.animationData.stat.scaleX = this.animationData.from.scaleX + (this.animationData.to.scaleX - this.animationData.from.scaleX) * p;
        this.animationData.stat.scaleY = this.animationData.from.scaleY + (this.animationData.to.scaleY - this.animationData.from.scaleY) * p;
        this.animationData.stat.opacity = this.animationData.from.opacity + (this.animationData.to.opacity - this.animationData.from.opacity) * p;

        this.container.style.transform = `translate(
${this.animationData.stat.x}px,
${this.animationData.stat.y}px
) scale(
${this.animationData.stat.scaleX},
${this.animationData.stat.scaleY}
)`;
        this.container.style.opacity = this.animationData.stat.opacity.toString();
        //this.realX = this.animationData.stat.x;
        //this.realY = this.animationData.stat.y;

        if (now < this.animationData.to.ts) {
            requestAnimationFrame(this.animateRunner);
        } else {
            this.animationData.isRunning = false;
        }
    }

    handleStartMoving = (e) => {
        if (this.toolbarButtons.contains(e.target)) return;
        for (const element of this.immovableElements) {
            if (element == e.target || element.contains(e.target)) {
                return;
            }
        }
        const pointer = utils.getPointerPosition(e);
        var pageX = pointer.x, pageY = pointer.y;
        if (pageX < 0) {
            pageX = 0;
        } else if (pageX > viewport.width) {
            pageX = viewport.width;
        }
        if (pageY < 0) {
            pageY = 0;
        } else if (pageY > viewport.height) {
            pageY = viewport.height;
        }
        this.pointerDown = true;
        this.pointerMoved = false;

        const position = utils.getPosition(this.container);
        this.pointerPosition = [pageX, pageY];
        this.originalPosition = {
            x: position.x,
            y: position.y
        }
        this._emit('dragstart', {
            preventDefault: () => {
                this.handleEndMoving({}, 'preventDefault');
            },
            type: e.type,
            target: e.target
        })
        this.updateMica()
    }

    handleMoveMoving = (e) => {
        if (this.pointerDown) {
            try {
                document.getSelection().removeAllRanges();
            } catch (e) { };
            if (this.originalSnapSide != '' || this.isMaximized == true || this.browserWindow.window.offsetWidth != this.realWidth) {
                this.container.style.transition = 'transform 100ms ease-in-out, opacity 100ms ease-in-out';
                this.browserWindow.window.style.transition = 'none';
                this.container.removeAttribute('data-maximized');

                this.browserWindow.window.style.width = this.width + 'px';
                this.browserWindow.window.style.height = this.height + 'px';
                this.realWidth = this.width;
                this.realHeight = this.height;

                this.browserWindow.window.style.borderRadius = 'revert-layer';
                this.micaContainer.style.borderRadius = 'revert-layer';

                setVFSBackgroundImage(this.maximizeImage, icons.maxmin);
                this.isMaximized = false;
                this.originalSnapSide = '';
            }
            const pointer = utils.getPointerPosition(e);
            var pageX = pointer.x, pageY = pointer.y;
            if (pageX != this.pointerPosition[0] || pageY != this.pointerPosition[1]) {
                this.pointerMoved = true;
            }
            if (pageX < 0) {
                pageX = 0;
            } else if (pageX > viewport.width) {
                pageX = viewport.width;
            }
            if (pageY < 0) {
                pageY = 0;
            } else if (pageY > viewport.height) {
                pageY = viewport.height;
            }
            const side = getSnapSide(pageX, pageY);
            appWrapper.classList.add('moving');

            this.container.style.transition = 'none';
            this.container.style.transform = `translate(${this.originalPosition.x + pageX - this.pointerPosition[0]}px,${this.originalPosition.y + pageY - this.pointerPosition[1]}px)`;
            this.realX = this.originalPosition.x + pageX - this.pointerPosition[0];
            this.realY = this.originalPosition.y + pageY - this.pointerPosition[1];

            if (this.snappable == false) {
                this.snapSide = '';
            } else {
                if (side != '') {
                    snapPreview.style.position = 'fixed';
                    if (!this.showSnapPreview == true) {
                        snapPreview.style.width = this.container.offsetWidth + 'px';
                        snapPreview.style.height = this.container.offsetHeight + 'px';
                        snapPreview.style.left = utils.getPosition(this.container).x + 'px';
                        snapPreview.style.top = utils.getPosition(this.container).y + 'px';
                        snapPreview.classList.add('active');
                    }
                    const size = getSnapPreviewSize(side);
                    const position = getSnapPreviewPosition(side);
                    snapPreview.style.transition = 'all .15s ease-in-out';
                    snapPreview.style.zIndex = this.container.style.zIndex || maxZIndex;
                    snapPreview.style.left = position.left + 'px';
                    snapPreview.style.top = position.top + 'px';
                    snapPreview.style.width = size.width + 'px';
                    snapPreview.style.height = size.height + 'px';
                    this.showSnapPreview = true;
                } else {
                    if (this.showSnapPreview == true) {
                        snapPreview.style.width = this.container.offsetWidth + 'px';
                        snapPreview.style.height = this.container.offsetHeight + 'px';
                        snapPreview.style.left = utils.getPosition(this.container).x + 'px';
                        snapPreview.style.top = utils.getPosition(this.container).y + 'px';
                        setTimeout(() => {
                            if (this.showSnapPreview == true) return;
                            snapPreview.style.transition = 'none';
                            snapPreview.classList.remove('active');
                        }, 150)
                    }
                    this.showSnapPreview = false;
                }
                this.snapSide = side;
            }
            this._emit('dragging', {
                preventDefault: () => {
                    this.handleEndMoving({}, 'preventDefault');
                },
                type: e.type,
                target: e.target
            })
            this.updateMica()
        }
    }

    handleEndMoving = (e, type = 'user') => {
        if (this.pointerDown == false) return;
        if (this.pointerMoved == false) {
            return this.pointerDown = false;
        }
        this.pointerDown = false;
        this.showSnapPreview = false;
        snapPreview.style.width = this.container.offsetWidth + 'px';
        snapPreview.style.height = this.container.offsetHeight + 'px';
        snapPreview.style.left = utils.getPosition(this.container).x + 'px';
        snapPreview.style.top = utils.getPosition(this.container).y + 'px';
        setTimeout(() => {
            snapPreview.style.transition = 'none';
            snapPreview.classList.remove('active');
        }, 150)
        appWrapper.classList.remove('moving');
        if (this.snapSide != '') {
            if (this.snapSide.includes('t') && this.snapSide.includes('f')) {
                this.maximizeWindow();
            }
            const position = getSnapPosition(this.snapSide);
            const positionNum = getSnapPositionNum(this.snapSide);
            const size = getSnapSize(this.snapSide);
            const sizeNum = getSnapSizeNumber(this.snapSide);
            this.realX = positionNum.left;
            this.realY = positionNum.top;
            this.realWidth = sizeNum.width;
            this.realHeight = sizeNum.height;

            this.container.style.transform = `translate(${position.left},${position.top})`;
            this.container.style.transition = 'all 200ms cubic-bezier(.8,.01,.28,.99)';
            this.browserWindow.window.style.transition = 'all 200ms cubic-bezier(.8,.01,.28,.99)';
            setTimeout(() => {
                this.container.style.transition = 'transform 100ms ease-in-out, opacity 100ms ease-in-out';
                this.browserWindow.window.style.transition = 'none';
            }, 200)

            this.browserWindow.window.style.width = size.width;
            this.browserWindow.window.style.height = size.height;
            this.browserWindow.window.style.borderRadius = '0';
            this.micaContainer.style.borderRadius = '0';
        } else if (type == 'user') {
            let pageX = e.pageX;
            let pageY = e.pageY;
            if (e.type.startsWith('touch')) {
                var touch = e.touches[0] || e.changedTouches[0];
                pageX = touch.pageX;
                pageY = touch.pageY;
            }
            if (pageX < 0) {
                pageX = 0;
            } else if (pageX > viewport.width) {
                pageX = viewport.width;
            }
            if (pageY < 0) {
                pageY = 0;
            } else if (pageY > viewport.height) {
                pageY = viewport.height;
            }
            this.x = this.originalPosition.x + pageX - this.pointerPosition[0];
            this.y = this.originalPosition.y + pageY - this.pointerPosition[1];
            this.realX = this.x;
            this.realY = this.y;

            this.container.style.transition = 'none';
            this.container.style.transform = `translate(${this.realX}px,${this.realY}px)`;
        }
        this.originalSnapSide = this.snapSide;
        this.snapSide = '';
        this._emit('dragend', {
            preventDefault: () => {

            },
            type: e.type,
            target: e.target
        })
        this.updateMica();
    }

    updateData = () => {
        if (!this.originalSnapSide) return;
        const positionNum = getSnapPositionNum(this.originalSnapSide);
        const sizeNum = getSnapSizeNumber(this.originalSnapSide);
        this.realX = positionNum.left;
        this.realY = positionNum.top;
        this.realWidth = sizeNum.width;
        this.realHeight = sizeNum.height;
    }

    updateMica = () => {
        if (this.mica == true) {
            requestAnimationFrame(() => {
                const rect = this.container.getBoundingClientRect();
                this.micaElement.style.clipPath = `inset(${rect.top + 1}px ${viewport.width - rect.right + 1}px ${viewport.height - rect.bottom + 1}px ${rect.left + 1}px)`;
                this.micaElement.style.transform = `translate(${-rect.left}px,${-rect.top}px)`;
            });
        }
    }

    minimize = (condition = () => true) => {
        var position = utils.getPosition(this.taskbarIconElement);
        var width = this.container.offsetWidth;
        var height = this.container.offsetHeight;

        this.container.style.transition = 'none';
        this.container.classList.remove('active');
        this.isMinimized = true;

        this.blur();

        var scaleX = 180 / width;
        var scaleY = 120 / height;
        var scale = scaleX;

        if (scaleY < scaleX) {
            scale = scaleY
        }

        var windowWidth = width * scale;
        var windowHeight = height * scale;

        this.animate({
            to: {
                x: position.x - width * (1 - scale) / 2 - windowWidth / 2 + this.taskbarIconElement.offsetWidth / 2,
                y: viewport.height - 48 - 8 - height * (1 - scale) / 2 - windowHeight,
                scaleX: scale,
                scaleY: scale,
                // opacity: 0
            },
            profile: 'window-hide'
        });
        this._emit('minimize');

        setTimeout(() => {
            if (this.isMinimized == true && condition?.() !== false) {
                this.container.style.setProperty('z-index', '-1', 'important');
                this.container.style.setProperty('visibility', 'hidden');
                this.container.hidden = true;
            }
        }, animateProfiles['window-hide'].duration);
    }

    unminimize = () => {
        let x = this.realX,
            y = this.realY;
        if (this.originalSnapSide != '') {
            x = 0; y = 0;
            if (this.originalSnapSide.includes('r')) {
                x = viewport.width / 2;
            }
            if (this.originalSnapSide.includes('b')) {
                y = (viewport.height - 48) / 2;
            }
        }
        this.isMinimized = false;
        this.container.style.transition = 'none';
        this.container.hidden = false;
        this.container.style.visibility = 'visible';
        this.focus();
        this.animate({
            to: {
                x, y,
                scaleX: 1,
                scaleY: 1,
                opacity: 1
            },
            profile: 'window-show'
        });
        this._emit('unminimize');

        setTimeout(() => {
            if (this.isMinimized == false) {
                this.focus();
            }
        }, animateProfiles['window-show'].duration);
    }

    maximizeWindow = (animation = true) => {
        this.originalSnapSide = 'f';
        this.isMaximized = true;
        this.container.setAttribute('data-maximized', 'true');
        //this.container.style.transform = `translate(0px,0px)`;
        this.realX = 0;
        this.realY = 0;
        // hostElement.style.width = 'var(--viewport-width)';
        // hostElement.style.height = 'calc(var(--viewport-height) - var(--taskbar-height))';

        if (animation == true) {
            this.container.style.transition = `all ${animateProfiles['window-unmaximize'].duration}ms cubic-bezier(.8,.01,.28,.99)`;
            this.browserWindow.window.style.transition = `all ${animateProfiles['window-unmaximize'].duration}ms cubic-bezier(.8,.01,.28,.99)`;
            this.container.style.transitionProperty = 'width, height, border-radius';
            this.browserWindow.window.style.transitionProperty = 'width, height, border-radius';
            setTimeout(() => {
                //this.container.style.transition = 'transform 100ms ease-in-out, opacity 100ms ease-in-out';
                this.browserWindow.window.style.transition = 'none';
            }, 200)
        } else {
            //this.container.style.transition = 'transform 100ms ease-in-out, opacity 100ms ease-in-out';
            this.browserWindow.window.style.transition = 'none';
        }

        this.animate({
            to: {
                x: 0,
                y: 0,
                scaleX: 1,
                scaleY: 1,
                opacity: 1
            },
            profile: animation === true ? 'window-maximize' : 'no-animation'
        });

        this.browserWindow.window.style.width = 'var(--viewport-width)';
        this.browserWindow.window.style.height = 'calc(var(--viewport-height) - var(--taskbar-height))';
        this.realWidth = viewport.width;
        this.realHeight = viewport.height - 48;

        this.browserWindow.window.style.borderRadius = '0';
        this.micaContainer.style.borderRadius = '0';
        setVFSBackgroundImage(this.maximizeImage, icons.maximize);
        this.updateMica();
    }

    unmaximizeWindow = (animation = true) => {
        this.originalSnapSide = '';
        this.isMaximized = false;
        this.container.removeAttribute('data-maximized');
        //this.container.style.transform = `translate(${this.x}px,${this.y}px)`;
        this.realX = this.x;
        this.realY = this.y;

        if (animation == true) {
            this.container.style.transition = `all ${animateProfiles['window-unmaximize'].duration}ms cubic-bezier(.8,.01,.28,.99)`;
            this.browserWindow.window.style.transition = `all ${animateProfiles['window-unmaximize'].duration}ms cubic-bezier(.8,.01,.28,.99)`;
            this.container.style.transitionProperty = 'width, height, border-radius';
            this.browserWindow.window.style.transitionProperty = 'width, height, border-radius';

            setTimeout(() => {
                //this.container.style.transition = 'transform 100ms ease-in-out, opacity 100ms ease-in-out';
                this.browserWindow.window.style.transition = 'none';
            }, 200)
        } else {
            //this.container.style.transition = 'transform 100ms ease-in-out, opacity 100ms ease-in-out';
            this.browserWindow.window.style.transition = 'none';
        }

        this.animate({
            to: {
                x: this.x,
                y: this.y,
                scaleX: 1,
                scaleY: 1,
                opacity: 1
            },
            profile: animation === true ? 'window-unmaximize' : 'no-animation'
        });

        this.browserWindow.window.style.width = this.width + 'px';
        this.browserWindow.window.style.height = this.height + 'px';
        this.realWidth = this.width;
        this.realHeight = this.height;

        this.browserWindow.window.style.borderRadius = 'revert-layer';
        this.micaContainer.style.borderRadius = 'revert-layer';
        setVFSBackgroundImage(this.maximizeImage, icons.maxmin);
        this.updateMica();
    }

    close = () => {
        if (this.isClosed) return;
        this.isClosed = true;
        if (window.modes.debug == true) {

        }
        this.container.style.transition = 'none';
        const position = utils.getPosition(this.container);
        this.animate({
            to: {
                x: position.x,
                y: position.y,
                scaleX: .9,
                scaleY: .9,
                opacity: 0
            },
            profile: 'window-close'
        });
        this._emit('close');
        WindowManager.remove(this.id);

        setTimeout(() => {
            this.container.remove();
        }, animateProfiles['window-close'].duration);
    }

    changeTitle = (title = i18n.t('browserwindow.defaultTitle')) => {
        if (!title) return;
        this.title = title;
        this.toolbarTitle.innerHTML = utils.replaceHTMLTags(title);
        this._emit('change:title', {
            value: title
        });
    }

    /**
     * @param {string} url Blob URL or Data URL
     * @returns 
     */
    changeIcon = (url = '') => {
        if (!url || typeof url !== 'string') return;
        if (!url.startsWith('blob:') && !url.startsWith('data:')) return;
        this.iconUrl = url;
        this.toolbarIcon.style.backgroundImage = `url(${url})`;
        this._emit('change:icon', {
            value: url
        });
    }

    setTheme = (theme) => {
        this.windowTheme = theme == 'dark' ? 'dark' : 'light';
        this.browserWindow.window.setAttribute('data-theme', this.windowTheme);
    }

    getTheme = () => {
        return this.windowTheme;
    }

    setSnappable = (value) => {
        this.snappable = value == true;
    }

    setMovable = (element) => {
        events.start.forEach(event => {
            element.addEventListener(event, this.handleStartMoving);
        })
    }

    unsetMovable = (element) => {
        events.start.forEach(event => {
            element.removeEventListener(event, this.handleStartMoving);
        })
    }

    setImmovable = (element) => {
        if (!this.immovableElements.includes(element)) {
            this.immovableElements.push(element);
        }
    }

    unsetImmovable = (element) => {
        if (this.immovableElements.includes(element)) {
            this.immovableElements.splice(this.immovableElements.indexOf(element), 1);
        }
    }

    addEventListener = (event, listener) => {
        console.warn('%cBrowserWindow.addEventListener()%c has been deprecated.\nPlease use %cBrowserWindow.on()%c instead', 'font-family:monospace;background:rgb(24,24,24);color:#fff;border-radius:4px;padding:4px 6px;', '', 'font-family:monospace;background:rgb(24,24,24);color:#fff;border-radius:4px;padding:4px 6px;', '')
        this.on(event, listener);
    }

    useTabview = (options = { icon: true }) => {
        const tabview = document.createElement('div');
        const tabStrip = document.createElement('div');
        const tabStripTabs = document.createElement('div');
        const tabStripCreate = document.createElement('div');
        const tabStripCreateButton = document.createElement('button');

        tabview.className = 'tabview';
        tabStrip.className = 'tabview-tabstrip';
        tabStripTabs.className = 'tabview-tabstrip-tabs';
        tabStripCreate.className = 'tabview-tabstrip-create';
        tabStripCreateButton.className = 'tabview-tabstrip-create-button';

        this.browserWindow.content.appendChild(tabview);
        if (options.icon === false) {
            this.browserWindow.toolbar.replaceChild(tabStrip, this.toolbarInfo);
        } else {
            this.toolbarInfo.replaceChild(tabStrip, this.toolbarTitle);
        }

        tabStrip.appendChild(tabStripTabs);
        tabStrip.appendChild(tabStripCreate);
        tabStripCreate.appendChild(tabStripCreateButton);

        const order = [];
        const tabs = {};
        const listeners = {};

        const tabAnimation = options.tabAnimation !== false;
        const tabAnimationProfiles = {
            reorder: options.tabAnimationProfile || {
                duration: 180,
                easing: t => 1 - Math.pow(1 - t, 3)
            },
            instant: {
                duration: 0,
                easing: () => 1
            }
        };

        let draggingTab = null;
        let iconVersion = 0;
        let destroyed = false;

        function randomID() {
            const patterns = '0123456789abcdef';
            let id = '_';
            for (let i = 0; i < 6; i++) id += patterns.charAt(Math.floor(Math.random() * patterns.length));
            return tabs[id] ? randomID() : id;
        }

        function on(event, listener) {
            if (!listeners[event]) listeners[event] = [];
            listeners[event].push(listener);
        }

        function triggerEvent(event, detail) {
            if (!listeners[event]) return;
            listeners[event].forEach(listener => listener(detail));
        }

        function moveArrayItem(arr, from, to) {
            if (from < 0 || from >= arr.length || to < 0 || to >= arr.length || from === to) return;
            const [item] = arr.splice(from, 1);
            arr.splice(to, 0, item);
        }

        function getGap() {
            const style = getComputedStyle(tabStripTabs);
            return parseFloat(style.columnGap) || parseFloat(style.gap) || 0;
        }

        function getLayoutPositions(layoutOrder) {
            const children = Array.from(tabStripTabs.children);
            const positions = new Map();
            if (!children.length) return positions;

            const gap = getGap();
            let left = children[0].offsetLeft;

            for (const id of layoutOrder) {
                const tab = tabs[id];
                if (!tab) continue;
                positions.set(id, left);
                left += tab.tab.offsetWidth + gap;
            }

            return positions;
        }

        function animateTab(tab, x, animate = true) {
            if (!tab?.animation) return;
            tab.animation.animate({
                to: { x },
                profile: animate && tabAnimation ? tabAnimationProfiles.reorder : tabAnimationProfiles.instant
            });
        }

        function moveTabInStrip(tab, from, to) {
            if (from === to) return;

            const siblings = Array.from(tabStripTabs.children);
            const previousOffsets = Object.values(tabs).map(item => [item, item.tab.offsetLeft]);

            // Match the preview order for separator selectors while keeping pointer capture on the dragged tab.
            if (from < to) {
                for (const sibling of siblings.slice(from + 1, to + 1)) {
                    tabStripTabs.insertBefore(sibling, tab.tab);
                }
            } else {
                const nextSibling = tab.tab.nextSibling;
                for (const sibling of siblings.slice(to, from)) {
                    tabStripTabs.insertBefore(sibling, nextSibling);
                }
            }

            // Rebase the transforms so the next animation starts from the displayed positions.
            const shifts = previousOffsets.map(([item, left]) => [item, left - item.tab.offsetLeft]);
            for (const [item, shift] of shifts) {
                if (shift === 0) continue;
                animateTab(item, item.animation.current.x + shift, false);
                if (item !== tab) animateTab(item, 0);
            }
        }

        function getPointerX(e) {
            return e.clientX;
        }

        function startDrag(tab, e) {
            if (e.isPrimary === false || (e.button !== undefined && e.button !== 0)) return;
            if (tab.tabClose.contains(e.target) || draggingTab) return;

            const index = order.indexOf(tab.id);
            if (index === -1) return;

            tab.focus();

            // Settle any previous drag animations before measuring the next one.
            for (const item of Object.values(tabs)) animateTab(item, 0, false);

            draggingTab = {
                tab,
                pointerId: e.pointerId,
                startX: getPointerX(e),
                originalPosition: index,
                currentPosition: index,
                originalOrder: order.slice()
            };

            try {
                tab.tab.setPointerCapture(e.pointerId);
            } catch { }
        }

        function updateDrag(e) {
            const state = draggingTab;
            if (!state) return;
            if (e.pointerId !== undefined && e.pointerId !== state.pointerId) return;

            e.preventDefault();

            try {
                document.getSelection()?.removeAllRanges();
            } catch { }

            const tab = state.tab;
            const deltaX = getPointerX(e) - state.startX;
            const originalPositions = getLayoutPositions(state.originalOrder);
            const originalLeft = originalPositions.get(tab.id);

            if (originalLeft === undefined) return;

            const draggedLeft = originalLeft + deltaX;
            const draggedRight = draggedLeft + tab.tab.offsetWidth;
            const remaining = state.originalOrder.filter(id => id !== tab.id);
            let target = 0;

            for (let i = 0; i < remaining.length; i++) {
                const other = tabs[remaining[i]];
                if (!other) continue;

                const otherLeft = originalPositions.get(other.id);
                if (otherLeft === undefined) continue;

                const midpoint = otherLeft + other.tab.offsetWidth / 2;

                if (deltaX > 0) {
                    if (draggedRight > midpoint) target++;
                } else {
                    if (draggedLeft > midpoint) target++;
                }
            }

            target = Math.max(0, Math.min(remaining.length, target));

            moveTabInStrip(tab, state.currentPosition, target);
            state.currentPosition = target;

            // The dragged tab follows the pointer even when its layout position changes.
            animateTab(tab, draggedLeft - tab.tab.offsetLeft, false);
        }

        function finishDrag(cancel = false) {
            const state = draggingTab;
            if (!state) return;

            draggingTab = null;

            const tab = state.tab;
            if (cancel) moveTabInStrip(tab, state.currentPosition, state.originalPosition);
            animateTab(tab, 0);

            if (!cancel && tabs[tab.id] && state.currentPosition !== state.originalPosition) {
                moveArrayItem(order, state.originalPosition, state.currentPosition);

                const detail = {
                    from: state.originalPosition,
                    to: state.currentPosition,
                    order: order.slice()
                };

                tab._emit('reorder', detail);
                triggerEvent('reorder', {
                    tab,
                    ...detail
                });
            }
        }

        function endDrag(e) {
            if (!draggingTab) return;
            if (e?.pointerId !== undefined && e.pointerId !== draggingTab.pointerId) return;

            // Account for the final pointer position before committing.
            if (e && e.pointerId !== undefined) updateDrag(e);
            finishDrag(false);
        }

        function cancelDrag(e) {
            if (!draggingTab) return;
            if (e?.pointerId !== undefined && e.pointerId !== draggingTab.pointerId) return;
            finishDrag(true);
        }

        function cleanup() {
            if (destroyed) return;
            destroyed = true;
            window.removeEventListener('pointermove', updateDrag);
            window.removeEventListener('pointerup', endDrag);
            window.removeEventListener('pointercancel', cancelDrag);
            window.removeEventListener('blur', cancelDrag);
        }

        window.addEventListener('pointermove', updateDrag, { passive: false });
        window.addEventListener('pointerup', endDrag);
        window.addEventListener('pointercancel', cancelDrag);
        window.addEventListener('blur', cancelDrag);

        tabStripCreateButton.addEventListener('click', () => {
            triggerEvent('requestCreateTab', {
                active: true,
                target: tabStripCreateButton
            });
        });

        this.on('dragstart', e => {
            if (e.target === tabStripCreateButton || tabStripTabs.contains(e.target)) {
                e.preventDefault();
            }
        });

        const closeBrowserWindow = () => {
            cleanup();
            this.close();
        };

        const setBrowserWindowIcon = icon => {
            const version = ++iconVersion;

            if (!icon || typeof icon !== 'string') {
                this.changeIcon(fallbackImage);
                return;
            }

            IconResolver.resolve(icon).then(url => {
                if (version !== iconVersion) return;
                this.changeIcon(url);
            }).catch(() => {
                if (version !== iconVersion) return;
                this.changeIcon(fallbackImage);
            });
        };

        const setBrowserWindowTitle = title => {
            this.changeTitle(title);
        };

        class Tab extends EventEmitter {
            tab = document.createElement('div');
            tabInfo = document.createElement('div');
            tabIcon = document.createElement('div');
            tabHeader = document.createElement('div');
            tabClose = document.createElement('div');
            tabviewItem = document.createElement('div');
            id = randomID();
            animation = null;

            constructor(options = {
                active: true,
                icon: true,
                tabAnimation: true,
                syncTitle: true,
                syncIcon: true
            }) {
                super();

                order.push(this.id);

                this.options = {
                    syncTitle: options.syncTitle !== false,
                    syncIcon: options.syncIcon !== false
                };

                this.icon = typeof options.icon === 'string' ? options.icon : '';
                this.title = options.title || i18n.t('browserwindow.newTab');

                this.tab.className = 'tabview-tabstrip-tab';
                this.tabInfo.className = 'tabview-tabstrip-tab-info';
                this.tabIcon.className = 'tabview-tabstrip-tab-icon';
                this.tabHeader.className = 'tabview-tabstrip-tab-header';
                this.tabClose.className = 'tabview-tabstrip-tab-close';
                this.tabviewItem.className = 'tabview-item';

                this.animation = new AnimationEngine(this.tab, {
                    profile: tabAnimationProfiles.instant
                });

                tabs[this.id] = this;

                this.tab.addEventListener('pointerdown', e => {
                    startDrag(this, e);
                });

                this.tab.addEventListener('click', e => {
                    if (this.tabClose.contains(e.target)) return;
                    this.focus();
                });

                this.tabClose.addEventListener('click', () => {
                    this.close();
                });

                this.tab.appendChild(this.tabInfo);
                this.tab.appendChild(this.tabClose);
                this.tabInfo.appendChild(this.tabIcon);
                this.tabInfo.appendChild(this.tabHeader);

                tabStripTabs.appendChild(this.tab);
                tabview.appendChild(this.tabviewItem);

                if (options.icon === false) this.tabIcon.remove();

                this.changeTitle(this.title);
                this.changeIcon(this.icon);

                if (options.active !== false) this.focus();
            }

            getContainer() {
                return this.tabviewItem;
            }

            focus() {
                Object.values(tabs).forEach(tab => {
                    if (tab.id !== this.id) tab.blur();
                });

                this.tab.classList.add('active');
                this.tabviewItem.classList.add('active');
                this._emit('focus');

                if (this.options.syncIcon) setBrowserWindowIcon(this.icon);
                if (this.options.syncTitle) setBrowserWindowTitle(this.title);
            }

            changeTitle(header) {
                this.title = header;
                this.tabHeader.innerHTML = utils.replaceHTMLTags(header);

                if (this.options.syncTitle && this.tab.classList.contains('active')) {
                    setBrowserWindowTitle(this.title);
                }
            }

            changeIcon(icon) {
                this.icon = icon;
                this.tabIcon.style.backgroundImage = icon ? `url("${icon}")` : '';

                if (this.options.syncIcon && this.tab.classList.contains('active')) {
                    setBrowserWindowIcon(this.icon);
                }
            }

            close() {
                if (draggingTab) cancelDrag();

                const index = order.indexOf(this.id);

                this.animation.cancel();
                this.tab.remove();
                this.tabviewItem.remove();

                delete tabs[this.id];

                if (index !== -1) order.splice(index, 1);
                this._emit('close');

                if (order.length === 0) {
                    cleanup();
                    return closeBrowserWindow();
                }

                const nextTab = order[index] || order[index - 1] || order[0];
                if (nextTab) tabs[nextTab].focus();
            }

            blur() {
                this.tab.classList.remove('active');
                this.tabviewItem.classList.remove('active');
                this._emit('blur');
            }
        }

        return {
            Tab,
            on,
            get order() {
                return order.slice();
            }
        };
    };
}

ModuleManager.register('BrowserWindow', BrowserWindow, 'original');
ModuleManager.register('BrowserWindow.internal.animationProfiles', animateProfiles, 'original');
