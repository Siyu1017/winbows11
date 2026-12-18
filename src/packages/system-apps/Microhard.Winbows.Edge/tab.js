const fsUtils = await requireAsync('node:path');

async function isLocalFile(page) {
    const drive = /^([A-Za-z]):\//.exec(page);
    if (!drive) return false;
    return (await System.storage.enumerateVolumes()).some(volume => volume.id === drive[1].toUpperCase());
}

const caches = {};
async function getImageURL(image) {
    if (caches[image]) {
        return caches[image]
    } else {
        var url = URL.createObjectURL(new Blob([await fs.readFile(image)]));
        caches[image] = url;
        return url;
    }
}

function isWebDomain(url) {
    const link = document.createElement('a');
    link.href = url;
    return {
        valid: link.protocol === "http:" || link.protocol === "https:",
        protocol: link.protocol
    };
}

function isValidURL(str) {
    const pattern = new RegExp('^(https?:\\/\\/)?' + // Protocol (optional)
        '((([a-zA-Z0-9$_.+!*\',;:&=-]|%[0-9a-fA-F]{2})+)(:([a-zA-Z0-9$_.+!*\',;:&=-]|%[0-9a-fA-F]{2})+)?@)?' + // User and password (optional)
        '([a-zA-Z0-9.-]+|\\[[a-fA-F0-9:]+\\])' + // Domain or IPv6
        '(\\:[0-9]+)?' + // Port (optional)
        '(\\/([a-zA-Z0-9$_.+!*\',;:@&=-]|%[0-9a-fA-F]{2})*)*' + // Path (optional)
        '(\\?([a-zA-Z0-9$_.+!*\',;:@&=-]|%[0-9a-fA-F]{2})*)?' + // Query string (optional)
        '(#([a-zA-Z0-9$_.+!*\',;:@&=-]|%[0-9a-fA-F]{2})*)?$'); // Fragment (optional)

    return !!pattern.test(str);
}

function detectAddress(value) {
    if (typeof value !== 'string') return null;
    value = value.trim();

    try {
        const url = new URL(value);
        if (['http:', 'https:'].includes(url.protocol) && url.hostname.includes('.')) return 'url';
    } catch { }

    if (/^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$/.test(value)) return 'domain';

    return null;
}

function randomID() {
    var patterns = '0123456789abcdef';
    var id = '_';
    for (var i = 0; i < 6; i++) {
        id += patterns.charAt(Math.floor(Math.random() * patterns.length));
    }
    if (tabs[id]) {
        return randomID();
    }
    return id;
}

async function getHeader(page) {
    return fetch(page).then(res => {
        return res.text();
    }).then(res => {
        var title = page;
        if (res.match(/<title>.*<\/title>/gi)) {
            title = res.match(/<title>.*<\/title>/gi)[0].replaceAll(/<.?title>/gi, "");
        }
        /*if (res.match(/<link.*rel=('|").*icon.*('|")>/gi)) {
            icon = "https://yt-dler.vercel.app" + res.match(/<link.*rel=('|").*icon.*('|")>/gi)[0].match(/href=('|").*('|")/gi)[0].replace("href=", "").replaceAll(/('|")/gi, "");
        }*/
        return title;
        // browseWindow.changeIcon(icon);
        // console.log(title, icon)
    }).catch(err => {
        console.error(err);
        return page;
    })
}

async function setupTab(browserWindow, tab, page) {
    if (typeof page !== 'string') {
        page = 'edge://home';
    }

    fs.readFile('./favicon.ico').then(bytes => URL.createObjectURL(new Blob([bytes]))).then(icon => {
        tab.changeIcon(icon);
    })

    function changeTitle(header) {
        tab.changeTitle(header);
        browserWindow.changeTitle(header);
    }

    const pathStrip = document.createElement('div');
    const pathStripActions = document.createElement('div');
    const pathStripActionBack = document.createElement('button');
    const pathStripActionNext = document.createElement('button');
    const pathStripActionRefresh = document.createElement('button');
    const pathStripSearch = document.createElement('input');
    pathStrip.className = 'explorer-pathstrip';
    pathStripActions.className = 'explorer-pathstrip-actions';
    pathStripActionBack.className = 'explorer-pathstrip-action back';
    pathStripActionNext.className = 'explorer-pathstrip-action next';
    pathStripActionRefresh.className = 'explorer-pathstrip-action refresh';
    pathStripSearch.className = 'explorer-pathstrip-search';
    pathStrip.appendChild(pathStripActions);
    pathStrip.appendChild(pathStripSearch);
    pathStripActions.appendChild(pathStripActionBack);
    pathStripActions.appendChild(pathStripActionNext);
    pathStripActions.appendChild(pathStripActionRefresh);

    pathStripActionBack.addEventListener('click', () => {
        router.back();
    })
    pathStripActionNext.addEventListener('click', () => {
        router.forward();
    })

    pathStripActionRefresh.addEventListener('click', () => {
        router.reload();
    })
    pathStripSearch.addEventListener('keydown', (e) => {
        if (e.key == 'Enter') {
            router.push(pathStripSearch.value);
        }
    })

    const content = document.createElement('div');
    const viewer = document.createElement('div');
    const viewerTitle = document.createElement('div');
    const viewerList = document.createElement('div');
    const iframe = document.createElement('iframe');
    const edgePages = document.createElement('div');
    content.className = 'explorer-content';
    viewer.className = 'explorer-content-viewer';
    viewerTitle.className = 'explorer-content-viewer-title';
    viewerList.className = 'explorer-content-viewer-list';
    iframe.className = 'explorer-content-iframe';
    edgePages.className = 'explorer-content-edgepages';
    tab.tabviewItem.appendChild(pathStrip);
    tab.tabviewItem.appendChild(content);
    content.appendChild(iframe);
    content.appendChild(viewer);
    content.appendChild(edgePages);
    viewer.appendChild(viewerTitle);
    viewer.appendChild(viewerList);

    const router = (await requireAsync('./_router.js'))(tab.id);

    router.on('change', updatePage);
    router.on('reload', updatePage);

    // Initialize
    router.push(page);

    function showIframe() {
        iframe.style.display = 'block';
        viewer.style.display = 'none';
        edgePages.style.display = 'none';
    }

    function showViewer() {
        iframe.style.display = 'none';
        viewer.style.display = 'flex';
        edgePages.style.display = 'none';
    }

    function showEdgePages() {
        iframe.style.display = 'none';
        viewer.style.display = 'none';
        edgePages.style.display = 'flex';
    }

    function update() {
        try {
            if (router.historyIndex < router.history.length - 1) {
                pathStripActionNext.disabled = false;
            } else {
                pathStripActionNext.disabled = true;
            }
            if (router.historyIndex > 0) {
                pathStripActionBack.disabled = false;
            } else {
                pathStripActionBack.disabled = true;
            }
        } catch (e) { };
    }

    const homePageEl = document.createElement('div');
    const homePageContentEl = document.createElement('div');
    const homePageTitleEl = document.createElement('h1');
    const homePageSearchEl = document.createElement('input');
    const homePageBookmarksEl = document.createElement('div');
    homePageEl.className = 'edge-homepage';
    homePageContentEl.className = 'edge-homepage-content';
    homePageTitleEl.className = 'edge-homepage-title';
    homePageSearchEl.className = 'edge-homepage-search';
    homePageBookmarksEl.className = 'edge-homepage-bookmarks';
    edgePages.appendChild(homePageEl);
    homePageEl.appendChild(homePageContentEl);
    homePageContentEl.append(homePageTitleEl, homePageSearchEl, homePageBookmarksEl);

    homePageTitleEl.textContent = 'Microhard Edge';
    const localizedBookmarks = new Map();
    function updateLabels() {
        homePageSearchEl.placeholder = Localization.t('navigation.search');
        for (const [button, key] of [[pathStripActionBack, 'back'], [pathStripActionNext, 'next'], [pathStripActionRefresh, 'refresh']]) {
            button.title = Localization.t(`navigation.${key}`);
            button.setAttribute('aria-label', button.title);
        }
        for (const [key, element] of localizedBookmarks) element.textContent = Localization.t(key);
    }

    homePageSearchEl.addEventListener('keydown', (e) => {
        if (e.key == 'Enter' && !e.ctrlKey && !e.shiftKey && !e.altKey) {
            router.push(`https://www.bing.com/search?q=${encodeURI(homePageSearchEl.value)}`);
        }
    })

    const bookmarks = [
        { name: 'C:/', href: 'C:/' },
        { key: 'bookmark.author', href: 'siyu1017.github.io' },
        { name: 'Winbows11', href: 'https://winbows11.vercel.app' },
        { name: 'Winbows11 Beta', href: 'https://winbows11-beta.vercel.app' },
        { key: 'bookmark.shader', href: 'https://cznull.github.io/vsbm' }
    ];
    const colors = ['#48b2e4', '#4765eb', '#e048b2', '#eb4765', '#b2e048', '#65eb47', '#e0b248', '#eb6547'];

    for (const bookmark of bookmarks) {
        const bookmarkEl = document.createElement('div');
        const bookmarkIconEl = document.createElement('div');
        const bookmarkNameEl = document.createElement('span');
        bookmarkEl.className = 'edge-homepage-bookmark';
        bookmarkIconEl.className = 'edge-homepage-bookmark-icon';
        bookmarkNameEl.className = 'edge-homepage-bookmark-name';
        bookmarkIconEl.style.backgroundImage = `linear-gradient(45deg, ${colors[~~(Math.random() * colors.length)]}, ${colors[~~(Math.random() * colors.length)]})`;
        if (bookmark.key) localizedBookmarks.set(bookmark.key, bookmarkNameEl);
        else bookmarkNameEl.textContent = bookmark.name;
        bookmarkEl.addEventListener('click', () => {
            router.push(bookmark.href);
        });
        homePageBookmarksEl.appendChild(bookmarkEl);
        bookmarkEl.append(bookmarkIconEl, bookmarkNameEl);
    }

    updateLabels();
    tab.on('close', Localization.onChange(updateLabels));

    async function handleLocalURL(page) {
        viewerTitle.innerHTML = '';
        viewerList.innerHTML = '';
        changeTitle(page);
        try {
            const stat = await fs.stat(page);
            if (stat.isDirectory()) {
                viewerTitle.textContent = Localization.t('viewer.index', { path: page });
                const items = await fs.readdir(page);
                const dirs = [];
                const files = [];
                const stats = {};

                for (let index = 0; index < items.length; index++) {
                    const item = path.resolve(page, items[index]);
                    items[index] = item;
                    const stat = await fs.stat(item);
                    if (stat.isDirectory()) {
                        dirs.push(item);
                    } else {
                        files.push(item);
                    }
                    stats[item] = stat;
                }

                /*
                var items = dirs.sort((a, b) => {
                    try {
                        return a.path.toUpperCase().localeCompare(b.path.toUpperCase());
                    } catch (e) { };
                }).concat(files.sort((a, b) => {
                    try {
                        return a.path.toUpperCase().localeCompare(b.path.toUpperCase());
                    } catch (e) { };
                }))
                    */

                items.forEach(item => {
                    const itemElement = document.createElement('div');
                    const itemIcon = document.createElement('div');
                    const itemName = document.createElement('div');
                    itemElement.className = 'edge-file-item';
                    itemIcon.className = 'edge-file-item-icon';
                    itemName.className = 'edge-file-item-name';

                    fs.readFile(stats[item].isDirectory() ? 'C:/Winbows/System32/icons/folders/folder.ico' : 'C:/Winbows/System32/icons/files/generic.ico').then(bytes => URL.createObjectURL(new Blob([bytes]))).then(url => {
                        itemIcon.style.backgroundImage = `url(${url})`;
                    })
                    itemName.innerHTML = fsUtils.basename(item);
                    itemElement.addEventListener('click', () => {
                        router.push(item);
                    })
                    viewerList.appendChild(itemElement);
                    itemElement.appendChild(itemIcon);
                    itemElement.appendChild(itemName);
                })

                if (items.length == 0) {
                    const emptyMessage = document.createElement('span');
                    emptyMessage.style.color = 'var(--label-color)';
                    emptyMessage.textContent = Localization.t('viewer.empty');
                    viewerList.replaceChildren(emptyMessage);
                }

                showViewer();
            } else {
                const url = URL.createObjectURL(new Blob([await fs.readFile(page)]));
                getHeader(url).then(header => {
                    if (header == url) return;
                    changeTitle(header);
                })
                showIframe();
                iframe.src = url;
            }
        } catch (e) {
            viewerList.textContent = Localization.t('viewer.notFound');
            showViewer();
            throw e;

        }
    }

    async function updatePage(e) {
        let path = e.path;

        iframe.src = 'about:blank';
        const isLocalFileURL = await isLocalFile(path);
        pathStripSearch.value = path == 'edge://home' ? '' : path;
        update();

        if (path.trim() == '' || path.trim() == 'edge://home') {
            showEdgePages();
            changeTitle('New Tab');
        } else if (isLocalFileURL == true) {
            handleLocalURL(path);
        } else {
            const status = isWebDomain(path);
            if (detectAddress(path) == null) {// if (!isValidURL(path) || status.valid == false) {
                path = `https://www.bing.com/search?q=${encodeURI(path)}`;
            } else if (status.valid == true) {
                if (!path.startsWith('https://') && !path.startsWith('http://')) {
                    path = status.protocol + '//' + path;
                } else if (path.startsWith('//')) {
                    path = status.protocol + path;
                }
            }
            /*
            fetch('https://winbows11-proxy-api.vercel.app/api/view', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ url: path }),
            }).then(res => {
                return res.text();
            }).then(res => {
                var blob = new Blob([res], {
                    type: 'text/html'
                })
                var path = URL.createObjectURL(blob);
                try {
                    getHeader(path).then(header => {
                        changeTitle(header);
                    })
                } catch (e) {
                    changeTitle(path);
                }
                showIframe();
                iframe.src = path;
            })
            */
            try {
                changeTitle('New Tab');
                getHeader(path).then(header => {
                    changeTitle(header);
                })
            } catch (e) {
                changeTitle(path);
            }
            showIframe();
            iframe.src = path;
        }
        return;
    }
}

module.exports = { setupTab };
