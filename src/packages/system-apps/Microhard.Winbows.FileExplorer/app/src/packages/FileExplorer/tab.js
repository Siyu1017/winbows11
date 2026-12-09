// "null" refers to the group separator
const path = await requireAsync('node:path');
const caches = {};

const appRoot = 'C:/Winbows/SystemApps/Microhard.Winbows.FileExplorer/app/';
const iconRoot = appPath('./icons');

function appPath(relativePath) {
    return path.resolve(appRoot, relativePath);
}

function getMimeType(filePath) {
    const extension = path.extname(filePath).toLowerCase();
    const types = {
        '.avif': 'image/avif', '.bmp': 'image/bmp', '.gif': 'image/gif',
        '.ico': 'image/x-icon', '.jpeg': 'image/jpeg', '.jpg': 'image/jpeg',
        '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp',
        '.js': 'text/javascript', '.json': 'application/json', '.txt': 'text/plain',
        '.wbsf': 'text/plain', '.wrt': 'text/javascript'
    };
    return types[extension] || 'application/octet-stream';
}

async function removePath(target) {
    const details = await fs.stat(target);
    if (details.type === 'dir') {
        return fs.rmdir(target, { recursive: true });
    }
    return fs.rm(target);
}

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

const genericFileIconURL = await getImageURL(appPath('./icons/files/generic.ico'));

async function copyToClipboard(text) {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch (error) {
        console.error('Failed to copy:', error);
        return false;
    }
}

async function chooseViewer(__path) {
    return System.shell.execCommand(`C:/Winbows/SystemApps/Microhard.Winbows.FileExplorer/app/bin/FileViewerChooser.wrt --path="${__path}"`)

    const win = new WApplication.BrowserWindow({
        width: 360,
        height: 540,
        x: 'center',
        y: 'center',
        fullscreenable: false,
        resizable: false,
        closable: false,
        minimizable: false,
        title: 'Open with...',
        type: 'popup',
        mica: true,
        theme: 'system'
    });
    const { browserWindow, document } = await win.expose();

    const style = document.createElement('link');
    style.rel = 'stylesheet';
    style.type = 'text/css';
    style.href = URL.createObjectURL(new Blob([await fs.readFile(appPath('./chooseViewerWindow.css'))]));
    document.head.appendChild(style);

    function getCategoryString() {
        const file = __path || '';
        const extension = path.extname(file);
        if (extension != '') {
            return `${extension}`;
        } else {
            return `[${file.split('/').pop()}]`;
        }
    }

    const extension = path.extname(__path || '');

    var selected = null;

    var container = document.createElement('div');
    var header = document.createElement('div');
    var content = document.createElement('div');
    // var recommended = document.createElement('div');
    // var recommendedLabel = document.createElement('div');
    // var moreOption = document.createElement('div');
    // var moreOptionLabel = document.createElement('div');
    var footer = document.createElement('div');
    var alwaysButton = document.createElement('button');
    var onceButton = document.createElement('button');

    header.innerHTML = `Select the application to open the ${getCategoryString()} file`;
    // recommendedLabel.innerHTML = 'Suggested apps';
    // moreOptionLabel.innerHTML = 'More options';
    alwaysButton.innerHTML = 'Always';
    onceButton.innerHTML = 'Once';

    container.className = 'container';
    header.className = 'header';
    content.className = 'content';
    // recommended.className = 'recommended';
    // recommendedLabel.className = 'recommended-label';
    // moreOption.className = 'more-option';
    // moreOptionLabel.className = 'more-option-label';
    footer.className = 'footer';
    alwaysButton.className = 'footer-button';
    onceButton.className = 'footer-button';

    alwaysButton.disabled = true;
    onceButton.disabled = true;

    document.body.appendChild(container);
    container.appendChild(header);
    container.appendChild(content);
    container.appendChild(footer);
    // content.appendChild(recommended);
    // content.appendChild(moreOption);
    // recommended.appendChild(recommendedLabel);
    // moreOption.appendChild(moreOptionLabel);
    footer.appendChild(alwaysButton);
    footer.appendChild(onceButton);

    var theme = System.theme.get()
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

    var self = false;
    var focus = false;

    browserWindow.addEventListener('focus', (e) => {
        focus = true;
    })

    browserWindow.addEventListener('blur', (e) => {
        if (focus == true) {
            return focus = false;
        }
        if (self == true) return;
        self = true;
        browserWindow.close();
    })

    const viewers = System.fileViewers.getViewers(__path);

    Object.keys(viewers).forEach(viewer => {
        var item = document.createElement('div');
        var itemIcon = document.createElement('div');
        var itemName = document.createElement('div');
        var app = appRegistry.getInfoByPath(viewers[viewer].script);

        item.className = 'viewer';
        itemIcon.className = 'viewer-icon';
        itemName.className = 'viewer-name';
        itemName.innerHTML = viewers[viewer].name;
        fs.readFile(app.icon).then(bytes => URL.createObjectURL(new Blob([bytes]))).then(url => {
            itemIcon.style.backgroundImage = `url(${url})`;
        })
        item.addEventListener('click', () => {
            document.querySelectorAll('.viewer.active').forEach(active => {
                active.classList.remove('active');
            })
            item.classList.add('active');
            alwaysButton.disabled = false;
            onceButton.disabled = false;
            selected = viewer;
        })
        content.appendChild(item);
        item.appendChild(itemIcon);
        item.appendChild(itemName);
    })

    if (extension == '') {
        alwaysButton.remove();
    }

    browserWindow.setMovable(header);
    browserWindow.setSnappable(false);

    alwaysButton.addEventListener('click', () => {
        if (selected == null) return;
        if (extension == '') {
            return;
        }
        if (window.modes.debug == true) {
            console.log(selected)
        }
        System.fileViewers.setDefaultViewer(extension, selected);
        System.shell.execCommand(`"${viewers[selected].script}" --path="${__path}"`);
        self = true;
        browserWindow.close();
    })

    onceButton.addEventListener('click', () => {
        if (selected == null) return;
        System.shell.execCommand(`"${viewers[selected].script}" --path="${__path}"`);
        self = true;
        browserWindow.close();
    })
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

function getParentPath(fullPath) {
    if (fullPath.startsWith('pages://') || fullPath === '/') return null;
    return path.resolve(fullPath, '..');
}

async function getImageURL(image) {
    if (caches[image]) {
        return caches[image]
    } else {
        var url = URL.createObjectURL(new Blob([await fs.readFile(image)]));
        caches[image] = url;
        return url;
    }
}

function getData(filePath) {
    for (const item of pageDatas) {
        if (item != null && item.path == filePath) {
            return {
                title: item.title,
                icon: item.icon,
                active: item.active
            }
        }
    }

    const isRoot = /^[a-zA-Z]:(\/|\\)$/.test(filePath)

    return {
        title: isRoot ? filePath : path.basename(filePath),
        icon: isRoot ? `${iconRoot}/devices/drives/Windows 11 Drive Unlocked.ico` : `${iconRoot}/folders/folder.ico`,
        active: pageDatas.filter(t => t != null).find(t => t.path == 'pages://this_pc').active
    }
}

export async function setupTab(browserWindow, tab, page = 'pages://home') {
    // Path
    const pathStrip = document.createElement('div');
    const pathStripActions = document.createElement('div');
    const pathStripActionBack = document.createElement('button');
    const pathStripActionNext = document.createElement('button');
    const pathStripActionUp = document.createElement('button');
    const pathStripActionRefresh = document.createElement('button');
    const pathStripPath = document.createElement('div');
    const pathStripPathProtocol = document.createElement('div');
    const pathStripPathText = document.createElement('input');
    const pathStripSearch = document.createElement('input');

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

    tab.tabviewItem.appendChild(pathStrip);
    tab.tabviewItem.appendChild(actionbar);
    actionbar.appendChild(actionbarCreate);
    actionbar.appendChild(actionbarQuickActions);
    actionbarCreate.appendChild(actionbarCreateButton);
    tab.tabviewItem.appendChild(content);
    tab.tabviewItem.appendChild(footer);
    content.appendChild(sidebar);
    content.appendChild(viewerContainer);
    //viewerContainer.appendChild(viewer);
    //viewer.appendChild(viewerContent);
    footer.appendChild(footerLeft);
    footer.appendChild(footerRight);
    footerLeft.appendChild(footerPageItems);
    footerLeft.appendChild(footerPageSize);
    footerLeft.appendChild(footerSelectedItems);

    const actionButtons = {};
    //var currentPage = page || 'pages://home';

    /*
    getData(currentPage).then(pageData => {
        tab.changeTitle(pageData.title);
        tab.changeIcon(pageData.icon);
    });
    getPage(currentPage);
    addToHistory(currentPage);
    */

    setSidebar(true);

    const router = (await requireAsync('./_router.js'))(tab.id);
    let pageContents = {};
    let winTitle = 'File Explorer';
    let directorySizeAbortController = null;

    function throwIfDirectorySizeCalculationAborted(signal) {
        if (signal?.aborted) {
            throw signal.reason || new DOMException('Directory size calculation was cancelled.', 'AbortError');
        }
    }

    async function getDirectorySize(directory, signal) {
        throwIfDirectorySizeCalculationAborted(signal);
        const rootStat = await fs.stat(directory);
        throwIfDirectorySizeCalculationAborted(signal);
        if (rootStat.isFile()) return rootStat.size;

        // Walk incrementally so navigation can cancel before another directory
        // or file is queued.  The old recursive readdir + Promise.all approach
        // queued work for every entry before a route change could stop it.
        const directories = [directory];
        let totalSize = 0;
        let visited = 0;
        while (directories.length) {
            throwIfDirectorySizeCalculationAborted(signal);
            const currentDirectory = directories.pop();
            const entries = await fs.readdir(currentDirectory);

            for (const entry of entries) {
                throwIfDirectorySizeCalculationAborted(signal);
                const entryPath = path.resolve(currentDirectory, entry);
                const stat = await fs.stat(entryPath);
                if (stat.isFile()) {
                    totalSize += stat.size;
                } else if (stat.isDirectory()) {
                    directories.push(entryPath);
                }

                // Let route-change events run even when the active FS driver
                // resolves its operations in microtasks.
                if (++visited % 64 === 0) {
                    await new Promise(resolve => setTimeout(resolve, 0));
                }
            }
        }
        return totalSize;
    }

    tab.on('focus', () => {
        browserWindow.changeTitle(winTitle);
    })

    async function updatePage(e) {
        directorySizeAbortController?.abort();
        directorySizeAbortController = null;
        const pagePath = e.path.includes('?') ? e.path.slice(0, e.path.indexOf('?')) : e.path;
        //const pageItem = Object.values(pageListItems).filter(item => item.path === path);
        //if (pageItem.length == 0) return;
        pathStripPathText.value = pagePath;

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
        if (hasParentFolder(pagePath)) {
            pathStripActionUp.disabled = false;
        } else {
            pathStripActionUp.disabled = true;
        }

        let pageContent = pageContents[pagePath];
        try {
            if (pagePath.startsWith('pages://')) {
                if (pagePath == 'pages://this_pc') {
                    const itemViewer = document.createElement('div');
                    itemViewer.className = 'explorer-item-viewer';
                    const volumes = await System.storage.enumerateVolumes();
                    footerPageItems.innerHTML = `${volumes.length} Items`;
                    for (const volume of volumes) {
                        const stat = await fs.stat(volume.mountPath);
                        const itemElement = document.createElement('div');
                        const iconElement = document.createElement('div');
                        const infoElement = document.createElement('div');
                        const diskName = document.createElement('div');
                        const totalSizeBar = document.createElement('div');
                        const usedSizeBar = document.createElement('div');
                        const usedSizeText = document.createElement('div');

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
                } else {
                    try {
                        const page = await requireAsync(appPath(`./dist/pages/` + pagePath.replace('pages://', '') + '.js'));
                        pageContents[pagePath] = page(router);
                        pageContent = pageContents[pagePath] || document.createElement('div');
                    } catch (e) {
                        // Page not found
                        const el = document.createElement('div');
                        el.innerHTML = 'Not found!';
                        el.style = "width: 100%;text-align: center;color: var(--label-color);padding: 1rem;display: block;";
                        pageContent = el;
                        console.warn(e);
                    }
                    if (router.getCurrentRoute() != pagePath) {
                        return;
                    }
                }
            } else {
                pageContent = await localPageCrafter(pagePath);
                if (router.getCurrentRoute() != pagePath) {
                    return;
                }
            }

            const pageData = getData(pagePath);
            tab.changeTitle(pageData.title);
            browserWindow.changeTitle(pageData.title + ' - File Explorer');
            winTitle = pageData.title + ' - File Explorer';

            getImageURL(pageData.icon).then(url => {
                tab.changeIcon(url);
                browserWindow.changeIcon(url);
            })
            pageData.active();
        } catch (e) {
            const el = document.createElement('div');
            el.textContent = String(e);
            el.style = "width: 100%;text-align: center;color: var(--label-color);padding: 1rem;display: block;";
            pageContent = el;
        }

        // Remove selected items
        selected = [];

        if (!pagePath.startsWith('pages://')) {
            viewerContainer.replaceChildren(...[pageContent, canvas]);
        } else {
            viewerContainer.replaceChildren(...[pageContent]);
        }
    }

    router.on('change', updatePage);
    router.on('reload', updatePage);

    pathStripPathText.addEventListener('keydown', (e) => {
        if (e.key == 'Enter' && !e.ctrlKey && !e.shiftKey && !e.altKey) {
            router.push(pathStripPathText.value);
        }
    })

    // Initialize
    router.push(page || 'pages://home');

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
                    selected.push(item);
                } else if (position.x >= rectX && position.y >= rectY && position.x + itemWidth <= pointerX && position.y + itemHeight <= pointerY) {
                    // Rect in Selection
                    item.item.classList.add('active');
                    selected.push(item);
                } else if (!(position.x + itemWidth < rectX ||
                    position.x > rectX + rectWidth ||
                    position.y + itemHeight < rectY ||
                    position.y > rectY + rectHeight)) {
                    // Overlap
                    item.item.classList.add('active');
                    selected.push(item);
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

            const viewer = viewerContainer.querySelector('.explorer-item-viewer');
            if (!viewer) return;

            const position = getPosition(canvas);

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
        const item = document.createElement('div');
        const itemIcon = document.createElement('div');
        const itemName = document.createElement('div');

        item.className = 'explorer-viewer-item';
        itemIcon.className = 'explorer-viewer-item-icon';
        itemName.className = 'explorer-viewer-item-name';

        getImageURL(`${iconRoot}/folders/folder.ico`).then(url => {
            itemIcon.style.backgroundImage = `url(${url})`;
        })
        itemName.innerHTML = details.name;

        // var hasMouse = matchMedia('(pointer:fine)').matches;

        item.addEventListener('click', async () => {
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
                    className: "open",
                    text: "Open",
                    icon: 'open-in-new-window',
                    action: () => {
                        System.shell.execCommand(`explorer --path=\"${path}\"`);
                    }
                }, {
                    className: 'copy-as-path',
                    icon: 'path',
                    text: 'Copy as path',
                    action: () => {
                        copyToClipboard(path);
                    }
                }, {
                    className: 'properties',
                    icon: 'info',
                    text: 'Properties',
                    action: () => {
                        System.shell.execCommand(`C:/Winbows/SystemApps/Microhard.Winbows.FileExplorer/app/bin/Properties.wrt --entry="${path}"`);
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

    async function createFileItem(parent, details, filePath) {
        var item = document.createElement('div');
        var itemIcon = document.createElement('div');
        var itemName = document.createElement('div');
        var fontExtensions = ['.ttf', '.otf', '.woff', '.woff2', '.eot'];

        item.className = 'explorer-viewer-item';
        itemIcon.className = 'explorer-viewer-item-icon';
        itemName.className = 'explorer-viewer-item-name';

        let isLink = false;
        if (path.extname(filePath) === '.link') {
            try {
                isLink = await System.Link.isLink(filePath);
            } catch (e) {
                isLink = false;
                console.error(e);
            }
        }

        if (isLink) {
            try {
                const link = await System.Link.open(filePath);
                const blob = new Blob([await fs.readFile(link.icon.path)]);
                const icon = URL.createObjectURL(blob);

                itemIcon.style.backgroundImage = `url(${icon})`;
                itemIcon.classList.add('shortcut');
                itemName.innerHTML = link.name;
                item.addEventListener('click', (e) => {
                    System.shell.execCommand(link.command);
                })
                getImageURL(`${iconRoot}/emblems/shortcut.ico`).then(url => {
                    itemIcon.style.setProperty('--shortcut-icon', `url(${url})`);
                })
            } catch (e) {
                getImageURL(System.fileIcons.getIcon(filePath)).then(url => {
                    itemIcon.style.backgroundImage = `url(${url})`;
                }).catch(e => {
                    console.error(e);
                    itemIcon.style.backgroundImage = `url(${genericFileIconURL})`
                })
                itemName.innerHTML = path.basename(filePath);
                console.error(`An error occurred while parsing file ( ${filePath} )`)
            }
        } else {
            getImageURL(System.fileIcons.getIcon(filePath)).then(url => {
                itemIcon.style.backgroundImage = `url(${url})`;
                if (details.type.startsWith('image/')) {
                    try {
                        getImageURL(filePath).then(url => {
                            itemIcon.style.backgroundImage = `url(${url})`;
                        })
                    } catch (e) {
                        console.error(e);
                    }
                }
            }).catch(e => {
                console.error(e);
                itemIcon.style.backgroundImage = `url(${genericFileIconURL})`
            })
            itemName.innerHTML = details.name;
            item.addEventListener('click', () => {
                if (['.wrt'].includes(path.extname(filePath))) {
                    System.shell.execCommand(`"${filePath}"`);
                    return;
                }
                var defaultViewer = System.fileViewers.getDefaultViewer(filePath);
                if (defaultViewer != null) {
                    System.shell.execCommand(`"${defaultViewer.script}" --path="${filePath}"`);
                } else {
                    chooseViewer(filePath);

                    // System.shell.execCommand(`C:/Winbows/SystemApps/Microhard.Winbows.FileExplorer/chooseViewer.wrt --path="${filePath}"`);
                }
            })
        }

        item.addEventListener('contextmenu', async (e) => {
            if (selected.length > 1) {
                return generateMultipleMenu(e);
            }
            const items = [
                    /*
                    {
                        type: 'label',
                        text: details.name
                    }, {
                        type: 'separator'
                    }, */{
                    className: "open",
                    text: "Open",
                    icon: 'open-in-new-window',
                    action: () => {
                        var defaultViewer = System.fileViewers.getDefaultViewer(filePath);
                        if (defaultViewer != null) {
                            System.shell.execCommand(`"${defaultViewer.script}" --path="${filePath}"`);
                        } else {
                            chooseViewer(filePath);

                            //System.shell.execCommand(`C:/Winbows/SystemApps/Microhard.Winbows.FileExplorer/chooseViewer.wrt --path="${filePath}"`);
                        }
                    }
                }, {
                    icon: "open-with",
                    className: "open-with",
                    text: "Open with...",
                    action: () => {
                        chooseViewer(filePath);

                        //System.shell.execCommand(`C:/Winbows/SystemApps/Microhard.Winbows.FileExplorer/chooseViewer.wrt --path="${filePath}"`);
                    }
                }, {
                    className: 'copy-as-path',
                    icon: 'copy',
                    text: 'Copy as path',
                    action: () => {
                        copyToClipboard(filePath);
                    }
                }, {
                    className: 'properties',
                    icon: 'info',
                    text: 'Properties',
                    action: () => {
                        System.shell.execCommand(`C:/Winbows/SystemApps/Microhard.Winbows.FileExplorer/app/bin/Properties.wrt --entry="${filePath}"`);
                    }
                }, {
                    icon: "delete",
                    className: "delete",
                    text: "Delete",
                    action: () => {
                        removePath(filePath).then(() => {
                            item.remove();
                        });
                    }
                }
            ]
            if (details.type.startsWith('image/')) {
                items.push({
                    type: 'separator'
                }, {
                    className: "set-as-background",
                    icon: 'photo',
                    text: "Set as background",
                    action: async () => {
                        await Explorer.backgroundImage.set(filePath);
                    }
                })
            } else if (details.type.search('javascript') > -1 || path.extname(filePath) == '.wrt') {
                items.push({
                    type: 'separator'
                }, {
                    className: "run-as-an-app",
                    icon: 'window-snipping',
                    text: "Run as an application",
                    action: async () => {
                        if (path.extname(filePath) == '.wrt') {
                            return System.shell.execCommand(`"${filePath}"`);
                        }
                        const tmp = `C:/User/tmp/${crypto.randomUUID()}.wrt`;
                        const file = await fs.readFile(filePath, 'utf-8');
                        await fs.ensureDirectory('C:/User/tmp');
                        await fs.writeFile(tmp, file);
                        await System.shell.execCommand(`"${tmp}"`);
                        setTimeout(() => fs.rm(tmp), 1000);
                    }
                })
            } else if (path.extname(filePath) == '.wbsf') {
                items.push({
                    type: 'separator'
                }, {
                    icon: 'window-snipping',
                    text: 'Run file',
                    action: async () => {
                        const script = await fs.readFile(filePath, 'utf-8');
                        script.split('\n').filter(t => t.trim().length > 0).forEach(line => {
                            System.shell.execCommand(line.trim());
                        })
                    }
                })
            } else if (fontExtensions.includes(path.extname(filePath))) {
                items.push({
                    type: 'separator'
                }, {
                    className: "set-as-default-font",
                    icon: 'font',
                    text: "Set as default font",
                    action: async () => {
                        try {
                            const fontName = 'WINBOWS_FONT_' + [...Array(12)].map(() => Math.floor(Math.random() * 16).toString(16)).join('');
                            const fontURL = URL.createObjectURL(new Blob([await fs.readFile(filePath)]));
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
            item, path: filePath, type: 'file', details
        })

        item.appendChild(itemIcon);
        item.appendChild(itemName);
        parent.appendChild(item);
    }

    async function localPageCrafter(pagePath) {
        pagePath = pagePath.endsWith('/') ? pagePath : pagePath + '/';
        if (!await fs.exists(pagePath)) {
            const el = document.createElement('span');
            el.style = "width: 100%;text-align: center;color: var(--label-color);padding: 1rem;display: block;";
            el.innerHTML = "This folder can not be found.";
            return el;
        }
        const res = await fs.readdir(pagePath);
        const pageStat = await fs.stat(pagePath);
        let dirs = [];
        let files = [];
        let stats = {};

        for (const name of res) {
            const itemPath = path.resolve(pagePath, name);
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
        footerPageSize.innerHTML = 'Calculating size…';
        const sizeAbortController = new AbortController();
        directorySizeAbortController = sizeAbortController;
        void getDirectorySize(pagePath, sizeAbortController.signal).then(size => {
            if (!sizeAbortController.signal.aborted && router.getCurrentRoute().replace(/\/$/, '') === pagePath.replace(/\/$/, '')) {
                footerPageSize.innerHTML = formatBytes(size);
            }
        }).catch(error => {
            if (sizeAbortController.signal.aborted || error?.name === 'AbortError') return;
            console.warn(`Failed to calculate size for ${pagePath}:`, error);
            if (router.getCurrentRoute().replace(/\/$/, '') === pagePath.replace(/\/$/, '')) {
                footerPageSize.innerHTML = 'Size unavailable';
            }
        }).finally(() => {
            if (directorySizeAbortController === sizeAbortController) {
                directorySizeAbortController = null;
            }
        });

        if (items.length == 0) {
            const el = document.createElement('span');
            el.style = "width: 100%;text-align: center;color: var(--label-color);padding: 1rem;display: block;";
            el.innerHTML = "This folder is empty.";
            return el;
        }

        const itemViewer = document.createElement('div');
        itemViewer.className = 'explorer-item-viewer';

        for (let i in items) {
            const itemPath = items[i];
            const stat = stats[itemPath];
            if (stat.type === 'dir') {
                await createFolderItem(itemViewer, {
                    name: path.basename(itemPath)
                }, itemPath)
            } else {
                /*
                if (window.modes.debug == true) {
                    console.log(stat.mimeType)
                }
                    */
                await createFileItem(itemViewer, {
                    name: path.basename(itemPath),
                    type: getMimeType(itemPath)
                }, itemPath)
            }
        }
        return itemViewer;
    }

    const dropZone = viewerContainer;
    dropZone.addEventListener('dragover', (event) => {
        event.preventDefault();
        dropZone.classList.add('dragover');
    });
    dropZone.addEventListener('dragenter', (event) => {
        event.preventDefault();
        dropZone.classList.add('dragover');
    });
    dropZone.addEventListener('dragleave', (event) => {
        event.preventDefault();
        dropZone.classList.remove('dragover');
    });
    dropZone.addEventListener('drop', async (event) => {
        event.preventDefault();
        dropZone.classList.remove('dragover');

        let completed = 0;
        let total = 0;
        let target = router.getCurrentRoute();

        if (target == '' || target.startsWith('pages://')) return;
        if (!target.endsWith('/')) {
            target += '/';
        }

        /*
        if (window.modes.debug == true) {
            console.log(currentPage, target)
        }
            */

        const items = event.dataTransfer.items;
        // console.info(items, target);

        total = items.length;
        for (let i = 0; i < items.length; i++) {
            const item = items[i].webkitGetAsEntry();
            if (item) {
                if (item.isFile) {
                    await handleFile(item, "");
                } else if (item.isDirectory) {
                    await handleDirectory(item, item.name);
                }
            }
        }

        async function handleFile(fileEntry, path) {
            return new Promise((resolve, reject) => {
                fileEntry.file(file => {
                    const filePath = (path ? path + "/" : '') + file.name;
                    const reader = new FileReader();
                    reader.onload = async function (event) {
                        const arrayBuffer = event.target.result;
                        const blob = new Blob([arrayBuffer], { type: file.type });
                        const fullPath = `${target}${filePath}`;
                        await fs.writeFile(fullPath, arrayBuffer).then(() => {
                            completed++;
                            /*
                            if (window.modes.debug == true) {
                                console.log(`File: ${file.name} (Type: ${file.type}, Size: ${file.size} bytes)`);
                            }*/
                            if (completed == total) {
                                getPage(currentPage);
                            }
                            resolve({
                                type: 'update',
                                status: 'ok',
                                name: file.name,
                                path: fullPath,
                                message: '',
                                size: blob.size,
                                blob: blob,
                                completed: completed
                            });
                        });
                    };
                    reader.readAsArrayBuffer(file);
                });
            })
        }

        async function handleDirectory(directoryEntry, path) {
            const reader = directoryEntry.createReader();
            const entries = await new Promise((resolve, reject) => {
                reader.readEntries(resolve, reject);
            });
            completed++;
            total += entries.length;
            for (const entry of entries) {
                if (entry.isFile) {
                    handleFile(entry, path);
                } else if (entry.isDirectory) {
                    await handleDirectory(entry, path + "/" + entry.name);
                }
            }
        }
    });
}

