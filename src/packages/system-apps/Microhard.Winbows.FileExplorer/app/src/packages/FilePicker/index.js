import '../shared/explorer.css';
import '../shared/pages/style.css';
import './index.css';

let theme = System.theme.get();
browserWindow.setTheme(theme);
if (theme == 'dark') {
    document.documentElement.classList.add('winui-dark');
} else {
    document.documentElement.classList.remove('winui-dark');
}

System.theme.onChange(theme => {
    browserWindow.setTheme(theme);
    if (theme == 'dark') {
        document.documentElement.classList.add('winui-dark');
    } else {
        document.documentElement.classList.remove('winui-dark');
    }
})

process.title = 'File Picker';
// fs.readFile('./app.ico').then(bytes => URL.createObjectURL(new Blob([bytes]))).then(url => browserWindow.changeIcon(url));

document.body.classList.add('winui');
document.body.classList.add('winui-no-background');

// const styles = ['./window.css', './filePicker.css', './pages/style.css'];

// for (let i in styles) {
//     await(function () {
//         return new Promise(async (resolve, reject) => {
//             try {
//                 let style = document.createElement('link');
//                 style.rel = 'stylesheet';
//                 style.type = 'text/css';
//                 style.href = URL.createObjectURL(new Blob([await fs.readFile(styles[i])]));
//                 document.head.appendChild(style);
//                 resolve();
//             } catch (e) {
//                 console.error(e);
//             }
//         })
//     })();
// }

const pipe = process.env.pipe;
const channel = IPC.connect(pipe);
channel.on('data', (e) => {
    const dt = e.data;
    if (dt.type == 'cancel') {
        process.exit();
    }
    if (dt.type == 'config') {
        // TODO
    }
})

const fsUtils = path;
const iconRoot = 'C:/Winbows/SystemApps/Microhard.Winbows.FileExplorer/app/icons/';

function getMimeType(filePath) {
    const extension = fsUtils.extname(filePath).toLowerCase();
    return ({
        '.avif': 'image/avif', '.bmp': 'image/bmp', '.gif': 'image/gif',
        '.ico': 'image/x-icon', '.jpeg': 'image/jpeg', '.jpg': 'image/jpeg',
        '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp',
        '.js': 'text/javascript', '.json': 'application/json', '.txt': 'text/plain',
        '.wbsf': 'text/plain', '.wrt': 'text/javascript'
    })[extension] || 'application/octet-stream';
}

async function removePath(target) {
    const details = await fs.stat(target);
    return details.type === 'dir'
        ? fs.rmdir(target, { recursive: true })
        : fs.rm(target);
}

// "null" refers to the group separator
const urlCaches = {};
const pageDatas = [
    {
        title: 'Home',
        path: 'pages://home',
        icon: iconRoot + '/home.ico'
    }, {
        title: 'Gallery',
        path: 'pages://gallery',
        icon: iconRoot + '/gallery.ico'
    }, null, {
        title: 'Desktop',
        path: 'C:/User/Desktop',
        icon: iconRoot + '/desktop.ico'
    }, {
        title: 'Downloads',
        path: 'C:/User/Downloads',
        icon: iconRoot + '/downloads.ico'
    }, {
        title: 'Documents',
        path: 'C:/User/Documents',
        icon: iconRoot + '/documents.ico'
    }, {
        title: 'Pictures',
        path: 'C:/User/Pictures',
        icon: iconRoot + '/pictures.ico'
    }, {
        title: 'Music',
        path: 'C:/User/Music',
        icon: iconRoot + '/music.ico'
    }, {
        title: 'Videos',
        path: 'C:/User/Videos',
        icon: iconRoot + '/videos.ico'
    }, null, {
        title: 'This PC',
        path: 'pages://this_pc',
        icon: iconRoot + '/monitor.ico'
    }, {
        title: 'Network',
        path: 'pages://network',
        icon: iconRoot + '/network.ico'
    }
];

function formatBytes(bytes, decimals = 2) {
    if (bytes === 0) return '0 Bytes';

    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB', 'ZB', 'YB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));

    return parseFloat((bytes / Math.pow(k, i)).toFixed(decimals)) + ' ' + sizes[i];
}

function canvasClarifier(canvas, ctx, width, height) {
    const originalSize = {
        width: (width ? width : canvas.offsetWidth),
        height: (height ? height : canvas.offsetHeight)
    }
    var ratio = window.devicePixelRatio || 1;
    canvas.width = originalSize.width * ratio;
    canvas.height = originalSize.height * ratio;
    ctx.scale(ratio, ratio);
    if (originalSize.width != canvas.offsetWidth || originalSize.height != canvas.offsetHeight) {
        canvas.style.width = originalSize.width + 'px';
        canvas.style.height = originalSize.height + 'px';
    }
}

function capitalizeFirstLetter(val) {
    return String(val).charAt(0).toUpperCase() + String(val).slice(1);
}

function hasParentFolder(fullPath) {
    if (fullPath.startsWith('pages://')) return false;
    return fullPath !== '/';
}

function getPosition(element) {
    function offset(el) {
        var rect = el.getBoundingClientRect(),
            scrollLeft = window.pageXOffset || document.documentElement.scrollLeft,
            scrollTop = window.pageYOffset || document.documentElement.scrollTop;
        return { top: rect.top + scrollTop, left: rect.left + scrollLeft }
    }
    return { x: offset(element).left, y: offset(element).top };
}

function getParentPath(fullPath) {
    if (fullPath.startsWith('pages://') || fullPath === '/') return null;
    return path.resolve(fullPath, '..');
}

async function getImageURL(image) {
    if (urlCaches[image]) {
        return urlCaches[image]
    } else {
        var url = URL.createObjectURL(new Blob([await fs.readFile(image)]));
        urlCaches[image] = url;
        return url;
    }
}

function getData(path) {
    for (let i in pageDatas) {
        var item = pageDatas[i];
        if (item != null && item.path == path) {
            return {
                title: item.title,
                icon: item.icon,
                active: item.active
            }
        }
    }
    return {
        title: capitalizeFirstLetter(fsUtils.basename(path)),
        icon: `${iconRoot}/folders/folder.ico`,
        active: pageDatas.filter(t => t != null).find(t => t.path == 'pages://this_pc').active
    }
}

// Path
var pathStrip = document.createElement('div');
var pathStripActions = document.createElement('div');
var pathStripActionBack = document.createElement('button');
var pathStripActionNext = document.createElement('button');
var pathStripActionUp = document.createElement('button');
var pathStripActionRefresh = document.createElement('button');
var pathStripPath = document.createElement('div');
var pathStripPathProtocol = document.createElement('div');
var pathStripPathText = document.createElement('div');
var pathStripSearch = document.createElement('input');

pathStrip.className = 'explorer-pathstrip';
pathStripActions.className = 'explorer-pathstrip-actions';
pathStripActionBack.className = 'explorer-pathstrip-action back';
pathStripActionNext.className = 'explorer-pathstrip-action next';
pathStripActionUp.className = 'explorer-pathstrip-action up';
pathStripActionRefresh.className = 'explorer-pathstrip-action refresh';
pathStripPath.className = 'explorer-pathstrip-path';
pathStripPathProtocol.className = 'explorer-pathstrip-path-protocol';
pathStripPathText.className = 'explorer-pathstrip-path-text';
pathStripSearch.className = 'explorer-pathstrip-search';

pathStripSearch.placeholder = 'Search...'

pathStrip.appendChild(pathStripActions);
pathStrip.appendChild(pathStripPath);
pathStrip.appendChild(pathStripSearch);
pathStripActions.appendChild(pathStripActionBack);
pathStripActions.appendChild(pathStripActionNext);
pathStripActions.appendChild(pathStripActionUp);
pathStripActions.appendChild(pathStripActionRefresh);
// pathStripPath.appendChild(pathStripPathProtocol);
pathStripPath.appendChild(pathStripPathText);

pathStripPathProtocol.setAttribute('data-protocol', 'this_pc');

const actionbar = document.createElement('div');
const actionbarCreate = document.createElement('div');
const actionbarCreateButton = document.createElement('button');
const actionbarQuickActions = document.createElement('div');
const content = document.createElement('div');
const sidebar = document.createElement('div');
const viewerContainer = document.createElement('div');
//const viewer = document.createElement('div');
//var viewerContent = document.createElement('div');
const footer = document.createElement('div');
const footerLeft = document.createElement('div');
const footerRight = document.createElement('div');
const footerPageItems = document.createElement('div');
const footerPageSize = document.createElement('div');
const footerSelectedItems = document.createElement('div');
const footerButtonGroup = document.createElement('div');
const footerButtonCancel = document.createElement('button');
const footerButtonConfirm = document.createElement('button');

footerLeft.className = 'explorer-footer-left';
footerRight.className = 'explorer-footer-right';
footerPageItems.className = 'explorer-footer-page-items';
footerPageSize.className = 'explorer-footer-page-size';
footerSelectedItems.className = 'explorer-footer-selected-items';
footerButtonGroup.className = 'explorer-footer-button-group';
footerButtonCancel.className = 'explorer-footer-button cancel';
footerButtonConfirm.className = 'explorer-footer-button confirm';

footerButtonCancel.innerHTML = 'Cancel';
footerButtonConfirm.innerHTML = 'Confirm';

footerButtonCancel.addEventListener('click', (e) => {
    try {
        channel.send({
            type: 'cancel',
            items: []
        })
    } catch (e) { }
    process.exit();
})

footerButtonConfirm.addEventListener('click', (e) => {
    try {
        channel.send({
            type: 'confirm',
            items: selected
        })
    } catch (e) { }
    process.exit();
})

// Selection canvas
const canvas = document.createElement('canvas');

actionbar.className = 'explorer-actionbar';
actionbarCreate.className = 'explorer-actionbar-group';
actionbarCreateButton.className = 'explorer-actionbar-button create';
actionbarQuickActions.className = 'explorer-actionbar-group';
content.className = 'explorer-content';
sidebar.className = 'explorer-sidebar';
viewerContainer.className = 'explorer-viewer-container';
//viewer.className = 'explorer-viewer';
//viewerContent.className = 'explorer-viewer-content';
footer.className = 'explorer-footer';
footerLeft.className = 'explorer-footer-left';
footerRight.className = 'explorer-footer-right';
footerPageItems.className = 'explorer-footer-page-items';
footerPageSize.className = 'explorer-footer-page-size';
footerSelectedItems.className = 'explorer-footer-selected-items';

document.body.appendChild(pathStrip);
document.body.appendChild(actionbar);
actionbar.appendChild(actionbarCreate);
actionbar.appendChild(actionbarQuickActions);
//actionbarCreate.appendChild(actionbarCreateButton);
document.body.appendChild(content);
document.body.appendChild(footer);
content.appendChild(sidebar);
content.appendChild(viewerContainer);
//viewerContainer.appendChild(viewer);
//viewer.appendChild(viewerContent);

footer.appendChild(footerLeft);
footer.appendChild(footerRight);
footerLeft.appendChild(footerPageItems);
footerLeft.appendChild(footerPageSize);
footerLeft.appendChild(footerSelectedItems);
footerRight.appendChild(footerButtonGroup);
footerButtonGroup.appendChild(footerButtonCancel);
footerButtonGroup.appendChild(footerButtonConfirm);

setSidebar(true);

const router = (await requireAsync('./_router.js'))('_');
let pageContents = {};

async function updatePage(e) {
    const path = e.path.includes('?') ? e.path.slice(0, e.path.indexOf('?')) : e.path;
    //const pageItem = Object.values(pageListItems).filter(item => item.path === path);
    //if (pageItem.length == 0) return;
    pathStripPathText.innerHTML = path;

    if (router.historyIndex <= 0) {
        pathStripActionBack.disabled = true;
    } else {
        pathStripActionBack.disabled = false;
    }
    if (router.history.length > 1 && router.historyIndex < router.history.length - 1) {
        pathStripActionNext.disabled = false;
    } else {
        pathStripActionNext.disabled = true;
    }
    if (hasParentFolder(path)) {
        pathStripActionUp.disabled = false;
    } else {
        pathStripActionUp.disabled = true;
    }

    let pageContent = pageContents[path];
    if (!pageContents[path]) {
        if (path == 'pages://this_pc') {
            const itemViewer = document.createElement('div');
            itemViewer.className = 'explorer-item-viewer';
            const volumes = await System.storage.enumerateVolumes();
            footerPageItems.innerHTML = `${volumes.length} Items`;
            for (const volume of volumes) {
                const stat = await fs.stat(volume.mountPath);
                var itemElement = document.createElement('div');
                var iconElement = document.createElement('div');
                var infoElement = document.createElement('div');
                var diskName = document.createElement('div');
                var totalSizeBar = document.createElement('div');
                var usedSizeBar = document.createElement('div');
                var usedSizeText = document.createElement('div');

                itemElement.className = 'explorer-viewer-disk-item';
                iconElement.className = 'explorer-viewer-disk-icon';
                infoElement.className = 'explorer-viewer-disk-info';
                diskName.className = 'explorer-viewer-disk-name';
                totalSizeBar.className = 'explorer-viewer-disk-total-bar';
                usedSizeBar.className = 'explorer-viewer-disk-used-bar';
                usedSizeText.className = 'explorer-viewer-disk-used-text';

                getImageURL(`${iconRoot}/devices/drives/Windows 11 Drive Unlocked.ico`).then(url => {
                    iconElement.style.backgroundImage = `url(${url})`;
                })

                diskName.innerHTML = volume.label || `${volume.id}:`;

                itemViewer.appendChild(itemElement);
                itemElement.appendChild(iconElement);
                itemElement.appendChild(infoElement);
                infoElement.appendChild(diskName);
                infoElement.appendChild(totalSizeBar);
                totalSizeBar.appendChild(usedSizeBar);
                infoElement.appendChild(usedSizeText);

                itemElement.addEventListener('click', () => {
                    router.push(volume.mountPath);
                })

                const size = volume.capacity?.used ?? stat.size ?? 0;
                let total = volume.capacity?.total;
                if (total == null || total <= 0) {
                    try {
                        total = (await navigator?.storage?.estimate?.())?.quota ?? 0;
                    } catch (e) {
                        total = 0;
                        console.warn('Storage estimate failed:', e);
                    }
                }

                const hasTotal = Number.isFinite(total) && total >= 0;
                usedSizeBar.style.width = hasTotal ? Math.min(size / total * 100, 100) + '%' : '0%';
                usedSizeText.textContent = hasTotal ? `${formatBytes(size)} / ${formatBytes(total)}` : formatBytes(size);

                footerPageSize.innerHTML = formatBytes(size);
            }
            pageContent = itemViewer;
        } else if (path.startsWith('pages://')) {
            try {
                const mod = await requireAsync(`./pages/` + path.replace('pages://', '') + '.js');
                pageContents[path] = mod(router);
                pageContent = pageContents[path] || document.createElement('div');
            } catch (e) {
                // Page not found
                const el = document.createElement('div');
                el.innerHTML = 'Not found!';
                el.style = "width: 100%;text-align: center;color: var(--label-color);padding: 1rem;display: block;";
                pageContent = el;
                console.warn(e);
            }
            if (router.getCurrentRoute() != path) {
                return;
            }
        } else {
            pageContent = await localPageCrafter(path);
            if (router.getCurrentRoute() != path) {
                return;
            }
        }
    }

    try {
        const pageData = getData(path);
        pageData.active();
    } catch (e) { }

    // Remove selected items
    selected = [];

    if (!path.startsWith('pages://')) {
        viewerContainer.replaceChildren(...[pageContent, canvas]);
    } else {
        viewerContainer.replaceChildren(...[pageContent]);
    }
}

router.on('change', updatePage);
router.on('reload', updatePage);

// Initialize
router.push(process.args.path || 'pages://home');

pathStripActionBack.disabled = true;
pathStripActionNext.disabled = true;
pathStripActionUp.disabled = true;

pathStripActionBack.addEventListener('click', () => {
    router.back();
})

pathStripActionNext.addEventListener('click', () => {
    router.forward();
})

pathStripActionUp.addEventListener('click', () => {
    const path = router.getCurrentRoute();
    if (hasParentFolder(router.getCurrentRoute())) {
        router.push(getParentPath(path));
    }
})

pathStripActionRefresh.addEventListener('click', () => {
    router.reload();
})

function setSidebar(initialize = false) {
    if (initialize) {
        var group = document.createElement('div');
        group.className = 'explorer-sidebar-group';
        pageDatas.forEach(async (item, i) => {
            if (item == null) {
                sidebar.appendChild(group);
                group = document.createElement('div');
                group.className = 'explorer-sidebar-group';
            } else {
                var itemElement = document.createElement('div');
                var itemIcon = document.createElement('div');
                var itemHeader = document.createElement('div');
                itemElement.className = 'explorer-sidebar-item';
                itemIcon.className = 'explorer-sidebar-item-icon';
                itemHeader.className = 'explorer-sidebar-item-header';
                itemElement.addEventListener('click', () => {
                    sidebar.querySelectorAll('.explorer-sidebar-item.active').forEach(active => {
                        active.classList.remove('active');
                    })
                    //currentPage = item.path;
                    router.push(item.path);
                    //addToHistory(currentPage);
                    //getPage(currentPage);
                    itemElement.classList.add('active');
                })
                group.appendChild(itemElement);
                itemElement.appendChild(itemIcon);
                itemElement.appendChild(itemHeader);
                getImageURL(item.icon).then(url => {
                    itemIcon.style.backgroundImage = `url(${url})`;
                })
                itemHeader.innerHTML = item.title;
                pageDatas[i].active = function () {
                    sidebar.querySelectorAll('.explorer-sidebar-item.active').forEach(active => {
                        active.classList.remove('active');
                    })
                    itemElement.classList.add('active');
                }
            }
        })
        if (group.innerHTML != '') {
            sidebar.appendChild(group);
        }
    }
}

var selected = [];
var createdItems = [];

// Select file / folder
; (() => {
    var startXInCanvas = 0;
    var startYInCanvas = 0;
    var startX = 0;
    var startY = 0;
    var pointerXInCanvas = 0;
    var pointerYInCanvas = 0;
    var pointerX = 0;
    var pointerY = 0;
    var selecting = false;
    const ctx = canvas.getContext('2d', {
        willReadFrequently: true
    })

    canvas.style.position = 'absolute';
    canvas.style.left = '0';
    canvas.style.top = '0';
    canvas.style.pointerEvents = 'none';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    viewerContainer.appendChild(canvas);

    function selectionStart(e) {
        if (e.button == 2) {
            // Right click
            return;
        }
        if (e.type.startsWith('touch')) {
            var touch = e.touches[0] || e.changedTouches[0];
            e.pageX = touch.pageX;
            e.pageY = touch.pageY;
        }
        var viewer = viewerContainer.querySelector('.explorer-item-viewer');
        if (!viewer) return;
        selecting = true;

        // For items
        startX = e.pageX;
        startY = e.pageY + viewer.scrollTop;
        pointerX = e.pageX;
        pointerY = e.pageY + viewer.scrollTop;

        // For canvas
        startXInCanvas = e.pageX;
        startYInCanvas = e.pageY + viewer.scrollTop;
        pointerXInCanvas = e.pageX;
        pointerYInCanvas = e.pageY + viewer.scrollTop;

        selected = [];
        createdItems.forEach(item => {
            item.item.classList.remove('active');
        })
    }

    function selectionMove(e) {
        if (selecting == false) return;
        var viewer = viewerContainer.querySelector('.explorer-item-viewer');
        if (!viewer) return;
        document.getSelection().removeAllRanges();
        if (e.type.startsWith('touch')) {
            var touch = e.touches[0] || e.changedTouches[0];
            e.pageX = touch.pageX;
            e.pageY = touch.pageY;
        }
        pointerX = e.pageX;
        pointerY = e.pageY + viewer.scrollTop;
        pointerXInCanvas = e.pageX;
        pointerYInCanvas = e.pageY;

        render();

        var rectX = startX;
        var rectY = startY;
        var rectWidth = Math.abs(pointerX - startX);
        var rectHeight = Math.abs(pointerY - startY);

        if (pointerX < startX) {
            rectX = pointerX;
        }
        if (pointerY < startY) {
            rectY = pointerY;
        }

        selected = [];
        createdItems.forEach(item => {
            var position = getPosition(item.item);
            var itemWidth = item.item.offsetWidth;
            var itemHeight = item.item.offsetHeight;

            position.y += viewer.scrollTop;

            if (position.x <= rectX && rectX <= position.x + itemWidth && position.y <= rectY && rectY <= position.y + itemHeight) {
                // Start point in item
                item.item.classList.add('active');
                selected.push(item.path);
            } else if (position.x >= rectX && position.y >= rectY && position.x + itemWidth <= pointerX && position.y + itemHeight <= pointerY) {
                // Rect in Selection
                item.item.classList.add('active');
                selected.push(item.path);
            } else if (!(position.x + itemWidth < rectX ||
                position.x > rectX + rectWidth ||
                position.y + itemHeight < rectY ||
                position.y > rectY + rectHeight)) {
                // Overlap
                item.item.classList.add('active');
                selected.push(item.path);
            } else {
                item.item.classList.remove('active');
            }
        })
    }

    function selectionEnd(e) {
        selecting = false;
        canvasClarifier(canvas, ctx);
    }

    function render() {
        canvasClarifier(canvas, ctx);
        if (selecting == false) return;

        var viewer = viewerContainer.querySelector('.explorer-item-viewer');
        if (!viewer) return;

        var position = getPosition(canvas);

        ctx.save();
        ctx.beginPath();
        ctx.fillStyle = '#298de547';
        ctx.strokeStyle = '#298de5';
        ctx.lineWidth = .75;
        ctx.fillRect(startXInCanvas - position.x, startYInCanvas - position.y - viewer.scrollTop, pointerXInCanvas - startXInCanvas, pointerYInCanvas + viewer.scrollTop - startYInCanvas);
        ctx.strokeRect(startXInCanvas - position.x, startYInCanvas - position.y - viewer.scrollTop, pointerXInCanvas - startXInCanvas, pointerYInCanvas + viewer.scrollTop - startYInCanvas);
        ctx.closePath();
        ctx.restore();
    }

    const events = {
        "start": ["mousedown", "touchstart", "pointerdown"],
        "move": ["mousemove", "touchmove", "pointermove"],
        "end": ["mouseup", "touchend", "pointerup", "blur"]
    }

    events.start.forEach(event => {
        viewerContainer.addEventListener(event, e => selectionStart(e))
    })
    events.move.forEach(event => {
        window.addEventListener(event, e => selectionMove(e))
    })
    events.end.forEach(event => {
        window.addEventListener(event, e => selectionEnd(e))
    })

    var resizeObserver = new ResizeObserver(render);
    resizeObserver.observe(viewerContainer);
})();

// Contextmenu for selected items
function generateMultipleMenu(e) {
    const selectedItems = selected;
    const menu = WinUI.contextMenu([
        {
            icon: "delete",
            className: "delete",
            text: "Delete",
            action: () => {
                selectedItems.forEach(item => {
                    const itemPath = typeof item === 'string' ? item : item.path;
                    removePath(itemPath).then(() => {
                        createdItems.find(entry => entry.path === itemPath)?.item.remove();
                    });
                })
                selected = [];
                createdItems.forEach(item => {
                    item.item.classList.remove('active');
                })
            }
        }
    ])
    e.preventDefault();
    if (e.type.startsWith('touch')) {
        var touch = e.touches[0] || e.changedTouches[0];
        e.pageX = touch.pageX;
        e.pageY = touch.pageY;
    }
    menu.container.style.setProperty('--contextmenu-bg', 'var(--winbows-taskbar-bg)');
    menu.container.style.setProperty('--contextmenu-backdrop-filter', 'saturate(3) blur(20px)');
    menu.open(e.pageX, e.pageY, 'left-top');
    new Array("mousedown", "touchstart", "pointerdown").forEach(event => {
        window.addEventListener(event, (e) => {
            if (menu.container.contains(e.target)) return;
            menu.close();
        })
    })
}

async function createFolderItem(parent, details, path) {
    var item = document.createElement('div');
    var itemIcon = document.createElement('div');
    var itemName = document.createElement('div');
    var isSelected = false;

    item.className = 'explorer-viewer-item';
    itemIcon.className = 'explorer-viewer-item-icon';
    itemName.className = 'explorer-viewer-item-name';

    getImageURL(`${iconRoot}/folders/folder.ico`).then(url => {
        itemIcon.style.backgroundImage = `url(${url})`;
    })
    itemName.innerHTML = details.name;

    // var hasMouse = matchMedia('(pointer:fine)').matches;

    item.addEventListener('click', async () => {
        if (isSelected == false) {
            selected = [path];
            isSelected = true;
            item.classList.add('active');
        } else {
            selected = [];
            isSelected = false;
            item.classList.remove('active');
        }
    })

    item.addEventListener('dblclick', () => {
        selected = [];
        router.push(path);
    })

    item.addEventListener('contextmenu', async (e) => {
        if (selected.length > 1) {
            return generateMultipleMenu(e);
        }
        const menu = WinUI.contextMenu([
                /*{
                    type: 'label',
                    text: details.name
                }, {
                    type: 'separator'
                }, */{
                icon: "delete",
                className: "delete",
                text: "Delete",
                action: () => {
                    removePath(path).then(() => {
                        item.remove();
                    });
                }
            }
        ])
        e.preventDefault();
        if (e.type.startsWith('touch')) {
            var touch = e.touches[0] || e.changedTouches[0];
            e.pageX = touch.pageX;
            e.pageY = touch.pageY;
        }
        menu.container.style.setProperty('--contextmenu-bg', 'var(--winbows-taskbar-bg)');
        menu.container.style.setProperty('--contextmenu-backdrop-filter', 'saturate(3) blur(20px)');
        menu.open(e.pageX, e.pageY, 'left-top');
        new Array("mousedown", "touchstart", "pointerdown").forEach(event => {
            window.addEventListener(event, (e) => {
                if (menu.container.contains(e.target)) return;
                menu.close();
            })
        })
    })

    createdItems.push({
        item, path, type: 'folder', details
    })

    item.appendChild(itemIcon);
    item.appendChild(itemName);
    parent.appendChild(item);
    return item;
}

async function createFileItem(parent, details, path) {
    var item = document.createElement('div');
    var itemIcon = document.createElement('div');
    var itemName = document.createElement('div');
    var fontExtensions = ['.ttf', '.otf', '.woff', '.woff2', '.eot'];

    item.className = 'explorer-viewer-item';
    itemIcon.className = 'explorer-viewer-item-icon';
    itemName.className = 'explorer-viewer-item-name';

    if (details.type == 'application/winbows-link') {
        fs.readFile(path, 'utf-8').then(content => {
            try {
                const link = JSON.parse(content);
                itemIcon.style.backgroundImage = `url(${link.icon})`;
                itemIcon.classList.add('shortcut');
                itemName.innerHTML = link.name;
                getImageURL(`${iconRoot}/emblems/shortcut.ico`).then(url => {
                    itemIcon.style.setProperty('--shortcut-icon', `url(${url})`);
                })
            } catch (e) {
                getImageURL(System.fileIcons.getIcon(path)).then(url => {
                    itemIcon.style.backgroundImage = `url(${url})`;
                })
                itemName.innerHTML = fsUtils.basename(path);
                console.error(`An error occurred while parsing file ( ${path} )`)
            }
        })
    } else {
        getImageURL(System.fileIcons.getIcon(path)).then(url => {
            itemIcon.style.backgroundImage = `url(${url})`;
            if (details.type.startsWith('image/')) {
                try {
                    getImageURL(path).then(url => {
                        itemIcon.style.backgroundImage = `url(${url})`;
                    })
                } catch (e) {
                    if (window.modes.debug == true) {
                        console.log('Failed to load image.');
                    }
                }
            }
        })
        itemName.innerHTML = details.name;
    }

    var isSelected = false;
    item.addEventListener('click', () => {
        if (isSelected == false) {
            selected = [path];
            isSelected = true;
            item.classList.add('active');
        } else {
            selected = [];
            isSelected = false;
            item.classList.remove('active');
        }
    })

    item.addEventListener('contextmenu', async (e) => {
        if (selected.length > 1) {
            return generateMultipleMenu(e);
        }
        var items = [
                    /*
                    {
                        type: 'label',
                        text: details.name
                    }, {
                        type: 'separator'
                    }, */{
                className: "open",
                text: "Open",
                action: () => {
                    var defaultViewer = System.fileViewers.getDefaultViewer(path);
                    if (defaultViewer != null) {
                        System.shell.execCommand(`"${defaultViewer.script}" --path="${path}"`);
                    } else {
                        System.shell.execCommand(`"C:/Winbows/SystemApps/Microhard.Winbows.FileExplorer/chooseViewer.wrt" --path="${path}"`);
                    }
                }
            }, {
                icon: "open-with",
                className: "open-with",
                text: "Open with...",
                action: () => {
                    System.shell.execCommand(`"C:/Winbows/SystemApps/Microhard.Winbows.FileExplorer/chooseViewer.wrt" --path="${path}"`);
                }
            }, {
                icon: "delete",
                className: "delete",
                text: "Delete",
                action: () => {
                    removePath(path).then(() => {
                        item.remove();
                    });
                }
            }
        ]
        if (details.type.startsWith('image/')) {
            items.push({
                className: "set-as-background",
                text: "Set as background",
                action: async () => {
                    await Explorer.backgroundImage.set(path);
                }
            })
        } else if (details.type.search('javascript') > -1 || ['.wrt'].includes(fsUtils.extname(path))) {
            items.push({
                className: "run-as-an-app",
                icon: 'window-snipping',
                text: "Run as an application",
                action: async () => {
                    System.shell.execCommand(`"${path}"`);
                }
            })
        } else if (fsUtils.extname(path) == '.wbsf') {
            items.push({
                icon: 'window-snipping',
                text: 'Run file',
                action: async () => {
                    const script = await fs.readFile(path, 'utf-8');
                    script.split('\n').filter(t => t.trim().length > 0).forEach(line => {
                        System.shell.execCommand(line.trim());
                    })
                }
            })
        } else if (fontExtensions.includes(fsUtils.extname(path))) {
            items.push({
                className: "set-as-default-font",
                icon: 'font',
                text: "Set as default font",
                action: async () => {
                    try {
                        const fontName = 'WINBOWS_FONT_' + [...Array(12)].map(() => Math.floor(Math.random() * 16).toString(16)).join('');
                        const fontURL = URL.createObjectURL(new Blob([await fs.readFile(path)]));
                        const myFont = new FontFace(fontName, `url(${fontURL})`);
                        await myFont.load();

                        window.document.fonts.add(myFont);
                        window.document.body.style.setProperty('--winbows-font-default', fontName);

                    } catch (error) {
                        if (window.modes.debug == true) {
                            console.error('Failed to load font', error);
                        }
                    }
                    return;
                }
            })
        }
        const menu = WinUI.contextMenu(items)
        e.preventDefault();
        if (e.type.startsWith('touch')) {
            var touch = e.touches[0] || e.changedTouches[0];
            e.pageX = touch.pageX;
            e.pageY = touch.pageY;
        }
        menu.container.style.setProperty('--contextmenu-bg', 'var(--winbows-taskbar-bg)');
        menu.container.style.setProperty('--contextmenu-backdrop-filter', 'saturate(3) blur(20px)');
        menu.open(e.pageX, e.pageY, 'left-top');
        new Array("mousedown", "touchstart", "pointerdown").forEach(event => {
            window.addEventListener(event, (e) => {
                if (menu.container.contains(e.target)) return;
                menu.close();
            })
        })
    })

    createdItems.push({
        item, path, type: 'file', details
    })

    item.appendChild(itemIcon);
    item.appendChild(itemName);
    parent.appendChild(item);
}

async function localPageCrafter(path) {
    path = path.endsWith('/') ? path : path + '/';
    if (!await fs.exists(path)) {
        const el = document.createElement('span');
        el.style = "width: 100%;text-align: center;color: var(--label-color);padding: 1rem;display: block;";
        el.innerHTML = "This folder can not be found.";
        return el;
    }
    const res = (await fs.readdir(path)).filter(name => name !== '.winbows-legacy-migration-v1');
    const pageStat = await fs.stat(path);
    let dirs = [];
    let files = [];
    let stats = {};

    for (const name of res) {
        const itemPath = fsUtils.resolve(path, name);
        const stat = await fs.stat(itemPath);
        stats[itemPath] = stat;
        if (stat.type === 'dir') {
            dirs.push(itemPath);
        } else {
            files.push(itemPath);
        }
    }

    const items = dirs.sort((a, b) => {
        try {
            return a.toUpperCase().localeCompare(b.toUpperCase());
        } catch (e) { };
    }).concat(files.sort((a, b) => {
        try {
            return a.toUpperCase().localeCompare(b.toUpperCase());
        } catch (e) { };
    }))
    footerPageItems.innerHTML = `${items.length} Items`;
    footerPageSize.innerHTML = formatBytes(pageStat.size || 0);

    if (items.length == 0) {
        const el = document.createElement('span');
        el.style = "width: 100%;text-align: center;color: var(--label-color);padding: 1rem;display: block;";
        el.innerHTML = "This folder is empty.";
        return el;
    }

    const itemViewer = document.createElement('div');
    itemViewer.className = 'explorer-item-viewer';

    for (let i in items) {
        const path = items[i];
        const stat = stats[path]
        if (stat.type === 'dir') {
            await createFolderItem(itemViewer, {
                name: fsUtils.basename(path)
            }, path)
        } else {
            if (window.modes.debug == true) {
                console.log(stat.mimeType)
            }
            await createFileItem(itemViewer, {
                name: fsUtils.basename(path),
                type: getMimeType(path)
            }, path)
        }
    }
    return itemViewer;
}
