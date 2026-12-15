import { appPath, driveIcon, formatBytes, getImageURL, iconRoot } from './file-system.js';

const thisPC = 'pages://this_pc';
const sidebarGroups = [
    [
        ['Home', 'pages://home', 'home.ico'],
        ['Gallery', 'pages://gallery', 'gallery.ico']
    ],
    [
        ['Desktop', 'C:/User/Desktop', 'desktop.ico'],
        ['Downloads', 'C:/User/Downloads', 'downloads.ico'],
        ['Documents', 'C:/User/Documents', 'documents.ico'],
        ['Pictures', 'C:/User/Pictures', 'pictures.ico'],
        ['Music', 'C:/User/Music', 'music.ico'],
        ['Videos', 'C:/User/Videos', 'videos.ico']
    ],
    [
        ['This PC', thisPC, 'monitor.ico'],
        ['Network', 'pages://network', 'network.ico']
    ]
];

export function mountSidebar(sidebar, router) {
    const pages = new Map();
    const items = new Map();
    function activate(pagePath) {
        sidebar.querySelectorAll('.explorer-sidebar-item.active').forEach(item => {
            item.classList.remove('active');
        });
        (items.get(pagePath) ?? items.get(thisPC)).classList.add('active');
    }

    for (const entries of sidebarGroups) {
        const group = document.createElement('div');
        group.className = 'explorer-sidebar-group';
        for (const [title, pagePath, iconName] of entries) {
            const icon = `${iconRoot}/${iconName}`;
            pages.set(pagePath, { title, icon });
            const item = document.createElement('div');
            const itemIcon = document.createElement('div');
            const itemHeader = document.createElement('div');
            item.className = 'explorer-sidebar-item';
            itemIcon.className = 'explorer-sidebar-item-icon';
            itemHeader.className = 'explorer-sidebar-item-header';
            itemHeader.textContent = title;
            item.addEventListener('click', () => {
                router.push(pagePath);
                activate(pagePath);
            });
            getImageURL(icon).then(url => {
                itemIcon.style.backgroundImage = `url(${url})`;
            });
            item.append(itemIcon, itemHeader);
            group.appendChild(item);
            items.set(pagePath, item);
        }
        sidebar.appendChild(group);
    }
    return { pages, activate };
}

function hasParentFolder(pagePath) {
    return !pagePath.startsWith('pages://') && pagePath !== '/';
}

export function bindNavigationButtons(router, { back, next, up, refresh }) {
    back.disabled = true;
    next.disabled = true;
    up.disabled = true;

    back.addEventListener('click', () => router.back());
    next.addEventListener('click', () => router.forward());
    up.addEventListener('click', () => {
        const pagePath = router.getCurrentRoute();
        if (hasParentFolder(pagePath)) {
            router.push(path.resolve(pagePath, '..'));
        }
    });
    refresh.addEventListener('click', () => router.reload());
}

export function updateNavigationButtons(router, pagePath, { back, next, up }) {
    back.disabled = router.historyIndex <= 0;
    next.disabled = router.history.length <= 1 || router.historyIndex >= router.history.length - 1;
    up.disabled = !hasParentFolder(pagePath);
}

export async function loadExplorerPage(pagePath, router, pageCache) {
    const cachedPage = pageCache?.get(pagePath);
    if (cachedPage) return cachedPage;

    try {
        const loadPage = await requireAsync(appPath('./dist/pages/' + pagePath.replace('pages://', '') + '.js'));
        const page = loadPage(router);
        if (page) pageCache?.set(pagePath, page);
        return page || document.createElement('div');
    } catch (error) {
        const message = document.createElement('div');
        message.textContent = 'Not found!';
        message.style = 'width: 100%;text-align: center;color: var(--label-color);padding: 1rem;display: block;';
        console.warn(error);
        return message;
    }
}

export async function renderVolumes(router, footerPageItems, footerPageSize) {
    const viewer = document.createElement('div');
    viewer.className = 'explorer-item-viewer';
    const volumes = await System.storage.enumerateVolumes();
    if (footerPageItems) {
        footerPageItems.textContent = `${volumes.length} Items`;
    }

    for (const volume of volumes) {
        const stat = await fs.stat(volume.mountPath);
        const item = document.createElement('div');
        const icon = document.createElement('div');
        const info = document.createElement('div');
        const name = document.createElement('div');
        const totalBar = document.createElement('div');
        const usedBar = document.createElement('div');
        const usedText = document.createElement('div');

        item.className = 'explorer-viewer-disk-item';
        icon.className = 'explorer-viewer-disk-icon';
        info.className = 'explorer-viewer-disk-info';
        name.className = 'explorer-viewer-disk-name';
        totalBar.className = 'explorer-viewer-disk-total-bar';
        usedBar.className = 'explorer-viewer-disk-used-bar';
        usedText.className = 'explorer-viewer-disk-used-text';
        getImageURL(driveIcon).then(url => {
            icon.style.backgroundImage = `url(${url})`;
        });

        name.innerHTML = volume.label || `${volume.id}:`;
        item.append(icon, info);
        info.append(name, totalBar, usedText);
        totalBar.appendChild(usedBar);
        viewer.appendChild(item);
        item.addEventListener('click', () => router.push(volume.mountPath));

        const size = volume.capacity?.used ?? stat.size ?? 0;
        let total = volume.capacity?.total;
        if (total == null || total <= 0) {
            try {
                total = (await navigator?.storage?.estimate?.())?.quota ?? 0;
            } catch (error) {
                total = 0;
                console.warn('Storage estimate failed:', error);
            }
        }
        const hasTotal = Number.isFinite(total) && total >= 0;
        usedBar.style.width = hasTotal ? Math.min(size / total * 100, 100) + '%' : '0%';
        usedText.textContent = hasTotal ? `${formatBytes(size)} / ${formatBytes(total)}` : formatBytes(size);
        if (footerPageSize) {
            footerPageSize.textContent = formatBytes(size);
        }
    }
    return viewer;
}
