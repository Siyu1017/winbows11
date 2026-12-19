import i18n from "../../i18n/i18n.ts";
import { desktopEl, desktopItemsEl } from "./init.js";
import * as utils from "../../../shared/utils.ts";
import { fallbackImage } from "../../ui/fallbackImage.js";
import { getSystemFS } from "../../fs/systemFs.ts";
import { createFileURL } from "../../fs/fileUrl.ts";
import fsUtils from "../../fs/path.ts";
import WinUI from "../../../lib/winui/winui.js";
import ModuleManager from "../../moduleManager.js";
import { viewport } from "../../ui/viewport.js";
import DropHandler from "./dropHandler.js";
import { Link } from "../../system/link/index.ts";
import { WinbowsDebugLog } from "../../runtime/logger.js";

const desktop = {
    init
};

export default desktop;

async function init(wrt) {
    const fs = getSystemFS();
    const System = ModuleManager.get('System');
    const BrowserWindow = ModuleManager.get('BrowserWindow');

    const imageExtnames = [".jpg", ".jpeg", ".png", ".gif", ".webp", ".svg", ".ico"];
    const executableExtnames = [".wrt", ".js"];

    const dekstopState = {
        fileTransfers: 0,
        selection: {
            startX: 0,
            startY: 0,
            pointerX: 0,
            pointerY: 0
        }
    }
    const desktopMethods = {
        update: updateDesktop
    };

    desktop.update = updateDesktop;

    async function copyToClipboard(text) {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch (error) {
            console.error('Failed to copy:', error);
            return false;
        }
    }

    var createdItems = [];
    var originalContent = [];
    var updating = false;
    var fileTransfer = 0;

    var startXInCanvas = 0;
    var startYInCanvas = 0;
    var startX = 0;
    var startY = 0;
    var pointerXInCanvas = 0;
    var pointerYInCanvas = 0;
    var pointerX = 0;
    var pointerY = 0;
    var selected = [];
    var selecting = false;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', {
        willReadFrequently: true
    })

    const selection = document.createElement('div');
    selection.style.position = 'absolute';
    selection.style.backgroundColor = '#298de547';
    selection.style.border = '1px solid #298de5';
    selection.style.pointerEvents = 'none';
    desktopEl.appendChild(selection);

    canvas.style.position = 'absolute';
    canvas.style.left = '0';
    canvas.style.top = '0';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.pointerEvents = 'none';
    desktopEl.appendChild(canvas);

    function selectionStart(e) {
        if (e.button == 2) {
            // Right click
            return;
        }
        let pageX = e.pageX;
        let pageY = e.pageY;
        if (e.type.startsWith('touch')) {
            const touch = e.touches[0] || e.changedTouches[0];
            pageX = touch.pageX;
            pageY = touch.pageY;
        }
        selecting = true;

        // For items
        startX = pageX + desktopItemsEl.scrollLeft;
        startY = pageY;
        pointerX = pageX + desktopItemsEl.scrollLeft;
        pointerY = pageY;

        // For canvas
        startXInCanvas = pageX + desktopItemsEl.scrollLeft;
        startYInCanvas = pageY;
        pointerXInCanvas = pageX + desktopItemsEl.scrollLeft;
        pointerYInCanvas = pageY;

        selected = [];
        createdItems.forEach(item => {
            item.item.classList.remove('active');
        })
    }

    function selectionMove(e) {
        if (selecting == false) return;
        let pageX = e.pageX;
        let pageY = e.pageY;
        if (e.type.startsWith('touch')) {
            var touch = e.touches[0] || e.changedTouches[0];
            pageX = touch.pageX;
            pageY = touch.pageY;
        }
        pointerX = pageX + desktopItemsEl.scrollLeft;
        pointerY = pageY;
        pointerXInCanvas = pageX;
        pointerYInCanvas = pageY;

        render();

        let rectX = startX;
        let rectY = startY;
        const rectWidth = Math.abs(pointerX - startX);
        const rectHeight = Math.abs(pointerY - startY);

        if (pointerX < startX) {
            rectX = pointerX;
        }
        if (pointerY < startY) {
            rectY = pointerY;
        }

        selected = [];
        createdItems.forEach(item => {
            const position = utils.getPosition(item.item);
            const itemWidth = item.item.offsetWidth;
            const itemHeight = item.item.offsetHeight;

            position.x += desktopItemsEl.scrollLeft;

            if (position.x <= rectX && rectX <= position.x + itemWidth && position.y <= rectY && rectY <= position.y + itemHeight) {
                // Start point in item
                item.item.classList.add('active');
                selected.push({
                    path: item.getPath(),
                    command: item.getCommand(),
                    action: item.getAction(),
                    remove: item.remove
                });
            } else if (position.x >= rectX && position.y >= rectY && position.x + itemWidth <= pointerX && position.y + itemHeight <= pointerY) {
                // Rect in Selection
                item.item.classList.add('active');
                selected.push({
                    path: item.getPath(),
                    command: item.getCommand(),
                    action: item.getAction(),
                    remove: item.remove
                });
            } else if (!(position.x + itemWidth < rectX ||
                position.x > rectX + rectWidth ||
                position.y + itemHeight < rectY ||
                position.y > rectY + rectHeight)) {
                // Overlap
                item.item.classList.add('active');
                selected.push({
                    path: item.getPath(),
                    command: item.getCommand(),
                    action: item.getAction(),
                    remove: item.remove
                });
            } else {
                item.item.classList.remove('active');
            }
        })
    }

    function selectionEnd(e) {
        selecting = false;
        // utils.canvasClarifier(canvas, ctx);
        selection.style.width = '0px';
        selection.style.height = '0px';
    }

    function render() {
        // utils.canvasClarifier(canvas, ctx);

        // if (selecting == false) return;

        // ctx.save();
        // ctx.beginPath();
        // ctx.fillStyle = '#298de547';
        // ctx.strokeStyle = '#298de5';
        // ctx.lineWidth = .75;
        // ctx.fillRect(startXInCanvas - desktopItemsEl.scrollLeft, startYInCanvas, pointerXInCanvas + desktopItemsEl.scrollLeft - startXInCanvas, pointerYInCanvas - startYInCanvas);
        // ctx.strokeRect(startXInCanvas - desktopItemsEl.scrollLeft, startYInCanvas, pointerXInCanvas + desktopItemsEl.scrollLeft - startXInCanvas, pointerYInCanvas - startYInCanvas);
        // ctx.closePath();
        // ctx.restore();

        if (selecting == false) {
            selection.style.width = '0px';
            selection.style.height = '0px';
        } else {
            selection.style.left = Math.min(startX, pointerX) + 'px';
            selection.style.top = Math.min(startY, pointerY) + 'px';
            selection.style.width = Math.abs(pointerX - startX) + 'px';
            selection.style.height = Math.abs(pointerY - startY) + 'px';
        }
    }

    const events = {
        "start": ["mousedown", "touchstart", "pointerdown"],
        "move": ["mousemove", "touchmove", "pointermove"],
        "end": ["mouseup", "touchend", "pointerup", "blur"]
    }

    events.start.forEach(event => {
        desktopEl.addEventListener(event, e => selectionStart(e))
    })
    events.move.forEach(event => {
        window.addEventListener(event, e => selectionMove(e))
    })
    events.end.forEach(event => {
        window.addEventListener(event, e => selectionEnd(e))
    })
    desktopItemsEl.addEventListener('scroll', render);

    async function preloadImage(url) {
        if (!url) throw new Error(`Unable to load image: ${url}`);
        return new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve(url);
            img.onerror = () => reject(new Error(`Unable to load image: ${url}`));
            img.src = url;
        });
    }

    function generateItem() {
        const item = document.createElement('div');
        const itemIcon = document.createElement('div');
        const itemName = document.createElement('div');
        let action = function () { };
        let name = '';
        let icon = '';
        let file = new Blob([]);
        let command = '';
        let type = 'unknown';
        let path = '';
        const id = [...Array(18)].map(() => Math.floor(Math.random() * 16).toString(16)).join('');

        const properties = {
            id, item,
            action, name, icon, file, command, type, path,
            setAction, setName, setIcon, setCommand, setFile, setType, setPath,
            getPath, getCommand, getAction,
            update, remove
        };

        item.className = 'desktop-item';
        itemIcon.className = 'desktop-item-icon';
        itemName.className = 'desktop-item-name';

        desktopItemsEl.appendChild(item);
        item.appendChild(itemIcon);
        item.appendChild(itemName);

        createdItems.push(properties);

        function isFunction(functionToCheck) {
            return functionToCheck && {}.toString.call(functionToCheck) === '[object Function]';
        }

        function getPath() {
            return path;
        }
        function getCommand() {
            return command;
        }
        function getAction() {
            return action;
        }

        function setName(value) {
            if (name == value) return true;
            itemName.textContent = value;
            name = value;
            return false;
        }
        async function setIcon(value) {
            if (icon == value) return true;
            icon = value;

            try {
                await preloadImage(value);
                icon == value && (itemIcon.style.backgroundImage = `url('${value}')`);
            } catch (e) {
                WinbowsDebugLog.append({
                    module: 'Explorer.Desktop', level: 'warn', args: [
                        { event: 'invalid-desktop-item-icon', icon: value }
                    ]
                });
            }
            return false;
        }
        function setAction(value) {
            if (action == value || !isFunction(value)) return true;
            action = value;
            return false;
        }
        function setCommand(value) {
            if (command == value) return true;
            command = value;
            return false;
        }
        function setType(value) {
            if (type == value) return true;
            type = value;
            return false;
        }
        function setPath(value) {
            if (path == value) return true;
            path = value;
            return false;
        }
        function setFile(value) {
            if (path == value) return true;
            file = value;
            return false;
        }

        function update(item) {
            itemIcon.style.removeProperty('--item-icon');

            const updateType = item.type;
            const updateIcon = item.icon;
            const updateFile = item.file;
            const updatePath = item.path;
            const updateName = item.name;
            const updateAction = item.action;
            const updateCommand = item.command;

            var sameName = setName(updateName);
            var sameIcon = setIcon(updateIcon);
            var sameAction = setAction(updateAction);
            var sameType = setType(updateType);
            var sameCommand = setCommand(updateCommand);
            var samePath = setPath(updatePath);
            var sameFile = setFile(updateFile);

            if (type == 'shortcut') {
                createFileURL(fs, 'C:/Winbows/System32/icons/emblems/shortcut.ico').then(url => {
                    itemIcon.style.setProperty('--item-icon', `url(${url})`);
                })
            } else if (type == 'directory') {
                createFileURL(fs, 'C:/Winbows/System32/icons/folders/folder.ico').then(url => {
                    setIcon(url);
                })
            } else {
                const isImage = imageExtnames.includes(fsUtils.extname(path));
                createFileURL(fs, System.fileIcons.getIcon(path)).then(url => {
                    setIcon(url);
                    if (isImage) {
                        try {
                            createFileURL(fs, path).then(url => {
                                setIcon(url);
                            })
                        } catch (e) { console.log('Failed to load image.'); }
                    }
                })
            }
        }

        function remove() {
            item.remove();
            createdItems = createdItems.filter(item => item.id != id);
        }

        item.addEventListener('click', (e) => {
            if (command) {
                System.shell.execCommand(command).catch(e => {
                    console.error(e);
                })
            } else if (action) {
                action();
            }
        })

        item.addEventListener('contextmenu', (e) => {
            const items = [
                {
                    className: "refresh",
                    icon: "refresh",
                    text: i18n.t('desktop.menu.refresh'),
                    action: () => {
                        desktop.update();
                    }
                }, {
                    className: 'sort',
                    icon: "sort",
                    text: i18n.t('desktop.menu.sortBy'),
                    submenu: [{
                        className: "name",
                        /*icon: "sort_by_name",*/
                        text: i18n.t('desktop.menu.name'),
                        action: () => {
                            desktop.update(true, 'name');
                        }
                    },/* {
                            className: "size",
                            icon: "sort_by_size",
                            text: i18n.t('desktop.menu.size'),
                            action: () => { }
                        }, {
                            className: "type",
                            icon: "sort_by_type",
                            text: i18n.t('desktop.menu.type'),
                            action: () => { }
                        }*/]
                }, {
                    type: 'separator'
                }
            ];
            if (selected.length <= 1) {
                items.push({
                    className: "open",
                    text: i18n.t('desktop.menu.open'),
                    action: () => {
                        if (command) {
                            System.shell.execCommand(command).catch(e => {
                                console.error(e);
                            })
                        } else if (action) {
                            action();
                        }
                    }
                })
                if (type == 'file' || type == 'shortcut') {
                    items.push({
                        className: "open-with",
                        icon: 'open-with',
                        text: i18n.t('desktop.menu.openWith'),
                        action: () => {
                            System.shell.execCommand(`C:/Winbows/SystemApps/Microhard.Winbows.FileExplorer/app/bin/FileViewerChooser.wrt --path="${path}"`)//.start(`const FILE_PATH="${path}";`);
                        }
                    });
                }
                items.push({
                    className: 'copy-as-path',
                    icon: 'copy',
                    text: i18n.t('desktop.menu.copyAsPath'),
                    action: () => {
                        copyToClipboard(path);
                    }
                }, {
                    className: 'properties',
                    icon: 'info',
                    text: i18n.t('desktop.menu.properties'),
                    action: () => {
                        System.shell.execCommand(`C:/Winbows/SystemApps/Microhard.Winbows.FileExplorer/app/bin/Properties.wrt --entry="${path}"`);
                    }
                })
                if (type != 'directory') {
                    items.push({
                        text: i18n.t('desktop.menu.openFileLocation'),
                        icon: 'folder-open',
                        action: () => {
                            System.shell.execCommand('explorer --path=\"C:/User/Desktop\"').catch(e => {
                                console.error(e);
                            })
                        }
                    })
                }
                items.push({
                    className: 'delete',
                    icon: "delete",
                    text: i18n.t('desktop.menu.delete'),
                    action: () => {
                        fs.rm(path, { recursive: true }).then(res => {
                            desktop.update();
                        });
                    }
                })
            } else {
                items.push({
                    className: "open",
                    text: i18n.t('desktop.menu.open'),
                    action: () => {
                        selected.forEach(item => {
                            if (item.command) {
                                System.shell.execCommand(item.command).catch(e => {
                                    console.error(e);
                                })
                            } else if (item.action) {
                                item.action();
                            }
                        })
                        selected = [];
                        createdItems.forEach(item => {
                            item.item.classList.remove('active');
                        })
                    }
                }, {
                    className: 'delete',
                    icon: "delete",
                    text: i18n.t('desktop.menu.delete'),
                    action: async () => {
                        var temp = selected;
                        for (let i = 0; i < temp.length; i++) {
                            var item = temp[i];
                            await fs.rm(item.path, { recursive: true }).then(res => {
                                item.remove();
                            });
                        }
                        desktop.update();
                        selected = [];
                        createdItems.forEach(item => {
                            item.item.classList.remove('active');
                        })
                    }
                })
            }

            if (selected.length <= 1) {
                const extname = fsUtils.extname(path);
                if (imageExtnames.includes(extname)) {
                    // Alternative : item.splice(<position>,0,<item>)
                    items.push({
                        type: 'separator'
                    }, {
                        className: "set-as-background",
                        icon: "photo",
                        text: i18n.t('desktop.menu.background'),
                        action: async () => {
                            await window.setBackgroundImage(path);
                        }
                    })
                } else if (executableExtnames.includes(extname)) {
                    // items.push({
                    //     type: 'separator'
                    // })
                    // items.push({
                    //     className: "run-as-an-app",
                    //     icon: 'window-snipping',
                    //     text: "Run as an application",
                    //     action: async () => {
                    //         new WRT().runFile(path);
                    //     }
                    // })
                } else if (extname == '.wbsf') {
                    items.push({
                        type: 'separator'
                    }, {
                        icon: 'window-snipping',
                        text: i18n.t('desktop.menu.runFile'),
                        action: async () => {
                            const script = await fs.readFile(path, 'utf-8');
                            const commands = script.split('\n').filter(t => t.trim().length > 0);
                            try {
                                for (const command of commands) {
                                    await System.shell.execCommand(command.trim());
                                }
                            } catch (e) { };
                        }
                    })
                } else if (['.ttf', '.otf', '.woff', '.woff2', '.eot'].includes(extname)) {
                    items.push({
                        type: 'separator'
                    }, {
                        className: "set-as-default-font",
                        icon: 'font',
                        text: i18n.t('desktop.menu.defaultFont'),
                        action: async () => {
                            try {
                                const fontName = 'WINBOWS_FONT_' + [...Array(12)].map(() => Math.floor(Math.random() * 16).toString(16)).join('');
                                const fontURL = await createFileURL(fs, path);
                                const myFont = new FontFace(fontName, `url(${fontURL})`);
                                await myFont.load();

                                window.document.fonts.add(myFont);
                                viewport.root.style.setProperty('--winbows-font-default', fontName);

                            } catch (error) {
                                console.error('Failed to load font', error);
                            }
                            return;
                        }
                    })
                }
            }
            const menu = WinUI.contextMenu(items, {
                // showIcon: false
            })
            e.preventDefault();
            e.stopPropagation();
            let pageX = e.pageX;
            let pageY = e.pageY;
            if (e.type.startsWith('touch')) {
                var touch = e.touches[0] || e.changedTouches[0];
                pageX = touch.pageX;
                pageY = touch.pageY;
            }
            menu.container.style.setProperty('--contextmenu-bg', 'var(--winbows-taskbar-bg)');
            menu.container.style.setProperty('--contextmenu-backdrop-filter', 'saturate(3) blur(20px)');
            menu.open(pageX, pageY, 'left-top');
            if (utils.getPosition(menu.container).x + menu.container.offsetWidth > window.innerWidth) {
                menu.container.style.left = 'unset';
                menu.container.style.right = '4px';
            }
            if (utils.getPosition(menu.container).y + menu.container.offsetHeight > window.innerHeight - 48) {
                menu.container.style.top = 'unset';
                menu.container.style.bottom = 'calc(var(--taskbar-height) + 4px)';
            }
            new Array("mousedown", "touchstart", "pointerdown").forEach(event => {
                window.addEventListener(event, (e) => {
                    if (menu.container.contains(e.target)) return;
                    menu.close();
                })
            })
        }, false);

        return;
    }

    async function updateDesktop(force = true, sort = 'default') {
        if (window.modes.debug == true) {
            console.log('Updating Desktop', '\nForce : ' + force);
        }
        fs.readdir('C:/User/Desktop').then(async items => {
            if (items == originalContent && force == false || updating == true) return;
            originalContent = items;
            updating = true;
            var results = [];
            var count = Math.abs(items.length - createdItems.length);
            if (createdItems.length < items.length) {
                for (let i = 0; i < count; i++) {
                    generateItem();
                }
            } else if (createdItems.length > items.length) {
                for (let i = 0; i < count; i++) {
                    if (createdItems[i]) {
                        createdItems[i].remove();
                    }
                }
            }
            for (let i = 0; i < items.length; i++) {
                const path = fsUtils.join('C:/User/Desktop', items[i]);
                const stat = await fs.stat(path);
                results.push({
                    stat,
                    path,
                    name: fsUtils.basename(path),
                    content: stat.isFile() ? new Blob([await fs.readFile(path)]) : new Blob([])
                });
            }
            if (sort == 'name') {
                // TODO
            }
            for (let i = 0; i < results.length; i++) {
                ; await (async (i) => {
                    const { stat, path, name, content } = results[i];
                    const type = fsUtils.extname(path) == '.link' ? 'shortcut' : stat.isFile() ? 'file' : 'directory';
                    let detail = {};
                    try {
                        if (type == 'directory') {
                            detail = {
                                name: name,
                                command: `explorer --path=\"${path}\"`
                            };
                        } else if (type === 'shortcut' && await Link.isLink(path)) {
                            detail = await Link.open(path);
                            detail.icon = detail.icon?.path ? await createFileURL(fs, detail.icon.path).catch(() => fallbackImage) : fallbackImage;
                        } else {
                            detail = {
                                name: name,
                                action: () => {
                                    var defaultViewer = System.fileViewers.getDefaultViewer(path);
                                    if (defaultViewer != null) {
                                        System.shell.execCommand(`"${defaultViewer.script}" --path=\"${path}\"`)//.start(`const FILE_PATH="${path}";`);
                                    } else {
                                        System.shell.execCommand(`C:/Winbows/SystemApps/Microhard.Winbows.FileExplorer/app/bin/FileViewerChooser.wrt --path="${path}"`)
                                    }
                                }
                            };
                        }
                    } catch (e) { console.error(e) };
                    detail.path = path;
                    detail.type = type;
                    detail.file = content;
                    function update() {
                        createdItems[i].update(detail);
                        clearTimeout(update);
                    }
                    setTimeout(update, i);
                    return;
                })(i);
            }
            updating = false;
        })
    }

    DropHandler({ wrt, fs, System, dekstopState, desktopMethods }, { dropZone: desktopEl });

    desktopEl.addEventListener('contextmenu', (e) => {
        const menu = WinUI.contextMenu([
            {
                className: "refresh",
                icon: "refresh",
                text: i18n.t('desktop.menu.refresh'),
                action: () => {
                    desktop.update();
                }
            }, {
                className: 'sort',
                icon: "sort",
                text: i18n.t('desktop.menu.sortBy'),
                submenu: [{
                    className: "name",
                    /*icon: "sort_by_name",*/
                    text: i18n.t('desktop.menu.name'),
                    action: () => {
                        desktop.update(true, 'name');
                    }
                }]
            }
        ])
        e.preventDefault();
        let pageX = e.pageX;
        let pageY = e.pageY;
        if (e.type.startsWith('touch')) {
            var touch = e.touches[0] || e.changedTouches[0];
            pageX = touch.pageX;
            pageY = touch.pageY;
        }
        menu.container.style.setProperty('--contextmenu-bg', 'var(--winbows-taskbar-bg)');
        menu.container.style.setProperty('--contextmenu-backdrop-filter', 'saturate(3) blur(20px)');
        menu.open(pageX, pageY, 'left-top');
        if (utils.getPosition(menu.container).x + menu.container.offsetWidth > window.innerWidth) {
            menu.container.style.left = 'unset';
            menu.container.style.right = '4px';
        }
        if (utils.getPosition(menu.container).y + menu.container.offsetHeight > window.innerHeight - 48) {
            menu.container.style.top = 'unset';
            menu.container.style.bottom = 'calc(var(--taskbar-height) + 4px)';
        }
        new Array("mousedown", "touchstart", "pointerdown").forEach(event => {
            window.addEventListener(event, (e) => {
                if (menu.container.contains(e.target)) return;
                menu.close();
            })
        })
    })

    const branch = location.hostname === 'winbows11.vercel.app' ? 'main' : 'beta';
    const defaultShortcuts = [{
        path: 'C:/User/Desktop/desktop.link',
        icon: 'C:/Winbows/SystemApps/Microhard.Winbows.FileExplorer/app/icons/desktop.ico',
        name: 'Desktop',
        command: 'explorer --path=C:/User/Desktop'
    }, {
        path: 'C:/User/Desktop/github.link',
        icon: 'C:/Winbows/System32/icons/github.png',
        name: 'Github',
        command: `start "https://github.com/Siyu1017/winbows11/tree/${branch}" --new-window`
    }, {
        path: 'C:/User/Desktop/store.link',
        icon: 'C:/Winbows/SystemApps/Microhard.Winbows.MicrohardStore/favicon.ico',
        name: 'Microhard Store',
        command: 'store'
    }, {
        path: 'C:/User/Desktop/author.link',
        icon: 'C:/Winbows/System32/icons/author.ico',
        name: 'Siyu',
        command: 'start "https://siyu1017.github.io/" --new-window'
    }]

    for (const shortcut of defaultShortcuts) {
        await Link.create(shortcut.path, {
            command: shortcut.command,
            name: shortcut.name,
            icon: {
                path: shortcut.icon,
                index: 0
            }
        });
        // let content = defaultShortcuts[i].content;
        // try {
        //     content.icon = await createFileURL(fs, content.icon);
        // } catch (e) {
        //     content.icon = fallbackImage;
        //     console.error(e);
        // }
        // try {
        //     await fs.writeFile(defaultShortcuts[i].path, new Blob([JSON.stringify(content)], {
        //         type: 'application/winbows-link'
        //     }));
        // } catch (e) {
        //     console.error('Failed to create shortcut', e);
        // }
    }
    updateDesktop();

    let lastTime = Date.now();
    fs.watch('C:/User/Desktop', () => {
        if (fileTransfer !== 0) return;
        setTimeout(() => {
            const now = Date.now();
            if (now - lastTime < 1000) return;
            lastTime = now;
            updateDesktop(false);
        }, 1000);
    });

    desktopItemsEl.addEventListener('wheel', function (event) {
        const delta = event.deltaY || event.detail || event.wheelDelta;
        if (delta < 0) {
            desktopItemsEl.scrollTo({
                behavior: "smooth",
                left: desktopItemsEl.scrollLeft - 300
            })
        } else {
            desktopItemsEl.scrollTo({
                behavior: "smooth",
                left: desktopItemsEl.scrollLeft + 300
            })
        }
        event.preventDefault();
    });
}
