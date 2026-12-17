import { mountExplorerLayout } from '../shared/explorer/layout.js';
import { driveIcon, folderIcon, formatBytes, getImageURL, renderDirectory } from '../shared/explorer/file-system.js';
import { bindNavigationButtons, loadExplorerPage, mountSidebar, renderVolumes, updateNavigationButtons } from '../shared/explorer/navigation.js';
import { createDirectoryItemRenderer } from '../shared/explorer/items.js';
import { bindMarqueeSelection } from '../shared/explorer/selection.js';
import { localize } from '../shared/explorer/localize.js';

export async function setupTab(browserWindow, tab, page = 'pages://home') {
    const layout = mountExplorerLayout(tab.tabviewItem, {
        showCreateButton: true
    });
    const { canvas, footerPageItems, footerPageSize, navigationButtons, sidebar, viewerContainer } = layout;

    const router = (await requireAsync('./_router.js'))(tab.id);
    const sidebarNavigation = mountSidebar(sidebar, router);
    let selected = [];
    const setSelected = paths => { selected = paths; };
    const itemRenderer = createDirectoryItemRenderer({
        navigate: router.push,
        getSelected: () => selected,
        setSelected
    });

    let pageData;
    let winTitle = Localization.t('app.explorer');
    let directorySizeAbortController = null;

    function updateTitle() {
        if (!pageData) return;
        tab.changeTitle(pageData.title);
        winTitle = Localization.t('app.explorerPage', { page: pageData.title });
        if (tab.tab.classList.contains('active')) browserWindow.changeTitle(winTitle);
    }
    const stopTitles = Localization.onChange(updateTitle);
    tab.on('close', () => {
        layout.stopLocalization();
        stopTitles();
        directorySizeAbortController?.abort();
    });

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
        const pagePath = e.path.split('?', 1)[0];
        layout.setPath(pagePath);
        updateNavigationButtons(router, pagePath, navigationButtons);

        let pageContent;
        try {
            if (pagePath === 'pages://this_pc') {
                pageContent = await renderVolumes(router, footerPageItems, footerPageSize);
            } else {
                pageContent = pagePath.startsWith('pages://')
                    ? await loadExplorerPage(pagePath, router)
                    : await renderLocalDirectory(pagePath);
                if (router.getCurrentRoute() != pagePath) return;
            }

            const isDriveRoot = /^[a-zA-Z]:(\/|\\)$/.test(pagePath);
            pageData = sidebarNavigation.pages.get(pagePath) ?? {
                title: isDriveRoot ? pagePath : path.basename(pagePath),
                icon: isDriveRoot ? driveIcon : folderIcon
            };
            updateTitle();

            getImageURL(pageData.icon).then(url => {
                tab.changeIcon(url);
                browserWindow.changeIcon(url);
            })
            sidebarNavigation.activate(pagePath);
        } catch (e) {
            const el = document.createElement('div');
            el.textContent = String(e);
            el.style = "width: 100%;text-align: center;color: var(--label-color);padding: 1rem;display: block;";
            pageContent = el;
        }

        // Remove selected items
        selected = [];

        layout.showPage(pagePath, pageContent);
    }

    router.on('change', updatePage);
    router.on('reload', updatePage);

    layout.pathField.addEventListener('keydown', (e) => {
        if (e.key == 'Enter' && !e.ctrlKey && !e.shiftKey && !e.altKey) {
            router.push(layout.pathField.value);
        }
    })

    // Initialize
    router.push(page || 'pages://home');

    bindNavigationButtons(router, navigationButtons);
    bindMarqueeSelection(viewerContainer, canvas, setSelected);

    function renderLocalDirectory(pagePath) {
        return renderDirectory(pagePath, { ...itemRenderer, updateSummary });
    }

    function updateSummary(pagePath, _stat, count) {
        localize(footerPageItems, 'directory.items', { count });
        localize(footerPageSize, 'directory.calculatingSize');
        const sizeAbortController = new AbortController();
        directorySizeAbortController = sizeAbortController;
        void getDirectorySize(pagePath, sizeAbortController.signal).then(size => {
            if (!sizeAbortController.signal.aborted && router.getCurrentRoute().replace(/\/$/, '') === pagePath.replace(/\/$/, '')) {
                delete footerPageSize.dataset.explorerText;
                footerPageSize.textContent = formatBytes(size);
            }
        }).catch(error => {
            if (sizeAbortController.signal.aborted || error?.name === 'AbortError') return;
            console.warn(`Failed to calculate size for ${pagePath}:`, error);
            if (router.getCurrentRoute().replace(/\/$/, '') === pagePath.replace(/\/$/, '')) {
                localize(footerPageSize, 'directory.sizeUnavailable');
            }
        }).finally(() => {
            if (directorySizeAbortController === sizeAbortController) {
                directorySizeAbortController = null;
            }
        });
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
                                router.reload();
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

