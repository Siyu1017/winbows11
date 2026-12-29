import { mountExplorerLayout } from '../shared/explorer/layout.js';
import { driveIcon, folderIcon, formatBytes, getImageURL, renderDirectory, setSizeText } from '../shared/explorer/file-system.js';
import { bindNavigationButtons, loadExplorerPage, mountSidebar, renderVolumes, updateNavigationButtons } from '../shared/explorer/navigation.js';
import { createDirectoryItemRenderer, itemPathActions, openItemMenu, openProperties } from '../shared/explorer/items.js';
import { transferFiles } from './transfer.js';
import { bindSelection } from '../shared/explorer/selection.js';
import { localize } from '../shared/explorer/localize.js';
import './view.css';

const naturalOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const criteria = { name: 'rename', modified: 'calendar', type: 'document', size: 'hard-drive' };
const views = { large: 'grid-view', medium: 'grid-view-small', list: 'list', details: 'bulleted-list' };
const filters = {
    folders: 'folder', files: 'document', images: 'photo', documents: 'document-management',
    audio: 'music-note', videos: 'video', archives: 'zip-folder'
};

export async function setupTab(browserWindow, tab, page = 'pages://home') {
    const layout = mountExplorerLayout(tab.tabviewItem, {
        showCommandBar: true
    });
    const { canvas, newButton, sortButton, viewButton, filterButton, moreButton, detailsButton,
        cutButton, copyButton, pasteButton, deleteButton, renameButton,
        footerPageItems, footerPageSize, footerSelectedItems,
        navigationButtons, sidebar, viewerContainer } = layout;

    const router = (await requireAsync('./_router.js'))(tab.id);
    if (!tab.tab.parentNode) {
        layout.stopLocalization();
        return;
    }
    const sidebarNavigation = mountSidebar(sidebar, router);
    let selected = [];
    let listing = null;
    let metadata;
    let view = 'medium';
    let paneOpen = false;
    let filter = 'all';
    let sortBy = 'name';
    let ascending = true;
    let directory = null;
    let pageRevision = 0;
    let watcher = null;
    let refreshTimer = null;
    let dirty = false;
    let loading = null;
    let background = !tab.tab.classList.contains('active');
    let disposed = false;
    let pasting = false;
    let transferRefresh;
    const clipboard = Explorer.fileClipboard;
    let deleting = false;
    let creating = false;
    let editing = null;
    let renaming = false;

    function operationInProgress() {
        return creating || deleting || editing || renaming || pasting;
    }

    function commandsUnavailable() {
        return operationInProgress() || !directory || !tab.tab.classList.contains('active');
    }

    function clearRefresh() {
        clearTimeout(refreshTimer);
        refreshTimer = null;
        dirty = false;
    }

    function stopWatching() {
        clearRefresh();
        const previous = watcher;
        watcher = null;
        previous?.close();
    }

    function scheduleRefresh() {
        if (disposed || background || !dirty || loading || operationInProgress() || refreshTimer !== null) return;
        refreshTimer = setTimeout(() => {
            refreshTimer = null;
            if (!dirty || disposed || background || loading || operationInProgress()) return;
            void updatePage({ path: router.getCurrentRoute(), type: 'watch' }).catch(console.error);
        }, 100);
    }

    function watchDirectory(pagePath) {
        if (watcher?.path === pagePath) return;
        stopWatching();
        if (pagePath.startsWith('pages://') || background || disposed) return;
        try {
            const current = { path: pagePath };
            const handle = fs.watch(pagePath, () => {
                if (watcher !== current || disposed || background) return;
                clearRefresh();
                dirty = true;
                scheduleRefresh();
            });
            current.close = () => handle.close();
            watcher = current;
        } catch (error) {
            console.error('Failed to watch directory:', pagePath, error);
        }
    }

    function updateCommands() {
        const unavailable = commandsUnavailable();
        newButton.disabled = sortButton.disabled = viewButton.disabled = filterButton.disabled = moreButton.disabled = unavailable;
        detailsButton.disabled = unavailable;
        cutButton.disabled = copyButton.disabled = deleteButton.disabled = unavailable || !listing || !selected.length;
        renameButton.disabled = unavailable || !listing || selected.length !== 1;
        pasteButton.disabled = unavailable || !clipboard.hasFiles();
        scheduleRefresh();
    }

    function updateClipboard() {
        const current = clipboard.get();
        const cut = new Set(current?.operation === 'cut' ? current.paths : []);
        listing?.querySelectorAll('.explorer-viewer-item').forEach(item => {
            item.classList.toggle('cut', cut.has(item.dataset.path));
        });
        updateCommands();
    }

    function copySelection(operation) {
        if (cutButton.disabled || !listing?.isConnected) return;
        const paths = [...listing.querySelectorAll('.explorer-viewer-item.active:not([hidden])')].map(item => item.dataset.path);
        if (paths.length && paths.length === selected.length) clipboard.set(operation, paths);
    }

    async function paste() {
        if (pasteButton.disabled || !tab.tabviewItem.isConnected) return;
        const target = directory;
        transferRefresh = null;
        pasting = true;
        updateSelectionStatus();
        updateCommands();
        try {
            const error = await transferFiles(clipboard.get(), target);
            await transferRefresh;
            if (error && directory === target) localize(footerSelectedItems, error);
        } catch (error) {
            console.error(error);
            if (directory === target) localize(footerSelectedItems, 'transfer.failed');
        } finally {
            pasting = false;
            updateCommands();
        }
    }

    const commands = {
        cut: [cutButton, () => copySelection('cut')],
        copy: [copyButton, () => copySelection('copy')],
        paste: [pasteButton, paste]
    };
    for (const [button, action] of Object.values(commands)) button.addEventListener('click', action);

    function fileActions(item) {
        const names = item ? ['cut', 'copy', 'paste'] : ['paste'];
        return names.map(name => ({
            icon: name,
            text: Localization.t('command.' + name),
            disabled: commands[name][0].disabled || (name !== 'paste' && !selected.includes(item.dataset.path)),
            action: commands[name][1]
        }));
    }

    viewerContainer.addEventListener('contextmenu', event => {
        if (directory && !event.target.closest('.explorer-viewer-item, .explorer-details-header, input, textarea, [contenteditable]')) {
            openItemMenu(event, fileActions());
        }
    });
    tab.tabviewItem.addEventListener('keydown', event => {
        if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey ||
            event.target.closest('input, textarea, [contenteditable]') || !tab.tab.classList.contains('active')) return;
        if (event.key === 'Escape' && !event.ctrlKey && clipboard.get()?.operation === 'cut') {
            clipboard.set('cut', []);
            event.preventDefault();
        } else if (event.ctrlKey && !event.repeat) {
            const name = { x: 'cut', c: 'copy', v: 'paste' }[event.key.toLowerCase()];
            if (name && !commands[name][0].disabled) {
                event.preventDefault();
                commands[name][1]();
            }
        }
    });

    const stopClipboard = clipboard.onChange(updateClipboard);
    const stopTransfer = Explorer.onTransfer(directories => {
        if (background || disposed) return;
        const route = router.getCurrentRoute();
        if (route.startsWith('pages://')) return;
        const current = directory ?? path.normalize(route);
        if (!directories.some(dir => current === dir || current.startsWith(dir + '/'))) return;
        if (editing || loading || creating || renaming || deleting) {
            dirty = true;
            scheduleRefresh();
            return;
        }
        transferRefresh = updatePage({ path: route, type: 'transfer' });
    });
    function stopFileEvents() {
        disposed = true;
        pageRevision++;
        stopWatching();
        directorySizeAbortController?.abort();
        iconObserver.disconnect();
        stopTitles();
        finishResize(true);
        layout.stopLocalization();
        stopClipboard();
        stopTransfer();
        process.off('exit', stopFileEvents);
    }
    process.on('exit', stopFileEvents);

    function updateSelectionStatus() {
        if (selected.length) {
            localize(footerSelectedItems, 'directory.selected', { count: selected.length });
            return;
        }
        delete footerSelectedItems.dataset.explorerText;
        footerSelectedItems.textContent = '';
    }

    function setSelected(paths) {
        selected = listing ? paths : [];
        updateSelectionStatus();
        updateCommands();
        updatePane();
    }

    const pane = document.createElement('aside');
    pane.className = 'explorer-details-pane';
    pane.hidden = true;
    const splitter = document.createElement('div');
    splitter.className = 'explorer-details-splitter';
    splitter.setAttribute('role', 'separator');
    splitter.setAttribute('aria-orientation', 'vertical');
    const paneContent = document.createElement('div');
    paneContent.className = 'explorer-details-content';
    const propertiesButton = document.createElement('button');
    propertiesButton.type = 'button';
    propertiesButton.disabled = true;
    const propertiesLabel = document.createElement('span');
    localize(propertiesLabel, 'menu.properties');
    propertiesButton.append(WinUI.createIcon('info', 16), propertiesLabel);
    pane.append(splitter, paneContent, propertiesButton);
    viewerContainer.after(pane);

    let resize;
    function finishResize(cancelled) {
        if (!resize) return;
        const { originalWidth } = resize;
        resize = null;
        if (cancelled) pane.style.width = originalWidth;
        window.removeEventListener('pointermove', moveSplitter);
        window.removeEventListener('pointerup', endResize);
        window.removeEventListener('pointercancel', cancelResize);
        window.removeEventListener('blur', cancelResize);
    }

    function cancelResize() {
        finishResize(true);
    }

    splitter.addEventListener('pointerdown', event => {
        if (event.button !== 0 || !event.isPrimary || resize) return;
        event.preventDefault();
        resize = {
            pointerId: event.pointerId, startX: event.clientX,
            width: pane.getBoundingClientRect().width, originalWidth: pane.style.width
        };
        window.addEventListener('pointermove', moveSplitter);
        window.addEventListener('pointerup', endResize);
        window.addEventListener('pointercancel', cancelResize);
        window.addEventListener('blur', cancelResize);
    });

    function moveSplitter(event) {
        if (resize?.pointerId !== event.pointerId) return;
        const maximum = (pane.parentElement.clientWidth - sidebar.offsetWidth) / 2;
        if (maximum < 180) return;
        const width = resize.width + resize.startX - event.clientX;
        pane.style.width = Math.min(maximum, Math.max(180, width)) + 'px';
    }

    function endResize(event) {
        if (resize?.pointerId === event.pointerId) finishResize(false);
    }

    function selectedItem() {
        if (selected.length !== 1) return null;
        const item = listing?.querySelector('.explorer-viewer-item.active:not([hidden])');
        return item?.dataset.path === selected[0] ? item : null;
    }

    propertiesButton.addEventListener('click', () => {
        const item = selectedItem();
        if (item && !pane.hidden && !commandsUnavailable()) openProperties(item.dataset.path);
    });

    detailsButton.addEventListener('click', () => {
        if (detailsButton.disabled) return;
        paneOpen = !paneOpen;
        updatePane();
        viewerContainer.focus({ preventScroll: true });
    });

    // The original icon may finish loading after the item is selected.
    const iconObserver = new MutationObserver(([change]) => {
        paneContent.querySelector('.explorer-viewer-item-icon').style.cssText = change.target.style.cssText;
    });

    function updatePane() {
        iconObserver.disconnect();
        pane.hidden = !directory || !paneOpen;
        if (pane.hidden) cancelResize();
        detailsButton.setAttribute('aria-pressed', String(!pane.hidden));
        paneContent.replaceChildren();
        propertiesButton.disabled = true;
        if (pane.hidden) return;
        pane.setAttribute('aria-label', Localization.t('command.details'));
        const item = selectedItem();
        if (!item) {
            const message = document.createElement('p');
            if (selected.length > 1) localize(message, 'directory.selected', { count: selected.length });
            else localize(message, 'details.selectItem');
            paneContent.append(message);
            return;
        }

        const filePath = item.dataset.path;
        const { size, modified } = metadata.get(filePath);
        const icon = item.querySelector('.explorer-viewer-item-icon');
        const name = document.createElement('div');
        name.className = 'explorer-details-name';
        name.textContent = item.querySelector('.explorer-viewer-item-name').textContent;
        const fields = document.createElement('dl');
        function addField(key, value) {
            const label = document.createElement('dt');
            const text = document.createElement('dd');
            localize(label, key);
            text.textContent = value;
            fields.append(label, text);
        }
        addField('properties.type', itemType(item));
        if (item.dataset.directory !== 'true') addField('properties.size', formatBytes(size));
        addField('properties.location', path.dirname(filePath));
        addField('sort.modified', modifiedDateFormat().format(modified));
        paneContent.append(icon.cloneNode(false), name, fields);
        iconObserver.observe(icon, { attributes: true, attributeFilter: ['style'] });
        propertiesButton.disabled = false;
    }

    footerSelectedItems.setAttribute('role', 'status');
    const itemRenderer = createDirectoryItemRenderer({
        navigate: router.push,
        getSelected: () => selected,
        setSelected,
        fileActions,
        onDeleteItems: deleteItems,
        rename: startRename
    });

    moreButton.addEventListener('click', event => {
        if (moreButton.disabled) return;
        const revision = pageRevision;
        const visible = listing?.querySelectorAll('.explorer-viewer-item:not([hidden])') ?? [];
        const item = selectedItem();
        const submenus = { new: newItems, sort: sortItems, view: viewItems, filter: filterItems };
        const overflow = layout.getOverflow().map(({ name, icon, button }) => {
            const entry = { icon, text: Localization.t('command.' + name), disabled: button.disabled };
            if (submenus[name]) entry.submenu = submenus[name]();
            else entry.action = () => button.click();
            return entry;
        });
        const entries = [
            ...overflow,
            ...(overflow.length ? [{ type: 'separator' }] : []),
            ...itemPathActions(item?.dataset.path),
            { type: 'separator' },
            { icon: 'select-all', text: Localization.t('menu.selectAll'), disabled: selected.length === visible.length, action: selectAll },
            { icon: 'clear-selection', text: Localization.t('menu.selectNone'), disabled: !selected.length, action: () => selectItems() },
            { icon: 'switch', text: Localization.t('menu.invertSelection'), disabled: !visible.length, action: invertSelection }
        ];
        for (const entry of entries) {
            if (!entry.action) continue;
            const action = entry.action;
            entry.action = () => {
                if (moreButton.disabled || revision !== pageRevision) return;
                viewerContainer.focus({ preventScroll: true });
                action();
            };
        }
        openItemMenu(event, entries, moreButton);
    });

    function applyFilter() {
        if (!listing) return;
        for (const item of listing.querySelectorAll('.explorer-viewer-item')) {
            const { category } = metadata.get(item.dataset.path);
            item.hidden = filter !== 'all' && filter !== category && !(filter === 'files' && category !== 'folders');
        }
        selectItems([...listing.querySelectorAll('.explorer-viewer-item.active')], { preserveAnchor: true });
    }

    function filterItems() {
        const revision = pageRevision;
        function option(key, icon) {
            return {
                icon, text: Localization.t('filter.' + key), selected: filter === key,
                action: () => {
                    if (filterButton.disabled || revision !== pageRevision) return;
                    filter = key;
                    applyFilter();
                    viewerContainer.focus({ preventScroll: true });
                }
            };
        }
        return [
            option('all', 'view-all'),
            { type: 'separator' },
            ...Object.entries(filters).map(([key, icon]) => option(key, icon))
        ];
    }

    function sortListing() {
        if (!listing) return;
        const entries = [...listing.querySelectorAll('.explorer-viewer-item')].map(item => {
            const filePath = item.dataset.path;
            return {
                item,
                folder: item.dataset.directory === 'true',
                name: item.querySelector('.explorer-viewer-item-name').textContent,
                type: path.extname(filePath),
                ...metadata.get(filePath)
            };
        });
        const direction = ascending ? 1 : -1;
        entries.sort((a, b) => {
            if (a.folder !== b.folder) return a.folder ? -1 : 1;
            const byName = naturalOrder.compare(a.name, b.name);
            if (sortBy === 'name') return direction * byName;
            if (a.folder && sortBy !== 'modified') return byName;
            const result = sortBy === 'type'
                ? naturalOrder.compare(a.type, b.type)
                : a[sortBy] - b[sortBy];
            return direction * result || byName;
        });
        for (const { item } of entries) listing.appendChild(item);
        updateSortIndicator();
    }

    function updateSortIndicator() {
        for (const button of listing.querySelectorAll('.explorer-details-header button')) {
            const selected = button.dataset.column === sortBy;
            button.setAttribute('aria-sort', selected ? (ascending ? 'ascending' : 'descending') : 'none');
            button.querySelector('.system-icon')?.remove();
            if (selected) button.append(WinUI.createIcon(ascending ? 'chevron-up-small' : 'chevron-down-small', 10));
        }
    }

    function itemType(item) {
        if (item.dataset.directory === 'true') return Localization.t('properties.folder');
        const extension = path.extname(item.dataset.path).slice(1).toUpperCase();
        return extension ? Localization.t('view.fileType', { extension }) : Localization.t('view.file');
    }

    function modifiedDateFormat() {
        return new Intl.DateTimeFormat(Localization.locale, { dateStyle: 'short', timeStyle: 'short' });
    }

    function showDetails() {
        if (!listing.querySelector('.explorer-details-header')) {
            const header = document.createElement('div');
            header.className = 'explorer-details-header';
            for (const key of Object.keys(criteria)) {
                const button = document.createElement('button');
                button.type = 'button';
                button.dataset.column = key;
                const label = document.createElement('span');
                localize(label, 'sort.' + key);
                button.append(label);
                button.addEventListener('click', () => {
                    if (sortButton.disabled) return;
                    ascending = sortBy === key ? !ascending : true;
                    sortBy = key;
                    sortListing();
                    viewerContainer.focus({ preventScroll: true });
                });
                header.append(button);
            }
            listing.prepend(header);
            updateSortIndicator();
        }
        const date = modifiedDateFormat();
        for (const item of listing.querySelectorAll('.explorer-viewer-item')) {
            const folder = item.dataset.directory === 'true';
            const { modified, size } = metadata.get(item.dataset.path);
            let cells = item.querySelectorAll('.explorer-detail');
            if (!cells.length) {
                cells = ['modified', 'type', 'size'].map(key => {
                    const cell = document.createElement('span');
                    cell.className = 'explorer-detail ' + key;
                    item.append(cell);
                    return cell;
                });
            }
            cells[0].textContent = date.format(modified);
            cells[1].textContent = itemType(item);
            cells[2].textContent = folder ? '' : formatBytes(size);
        }
    }

    function applyView() {
        if (!listing) return;
        listing.dataset.view = view;
        if (view === 'details') showDetails();
    }

    function viewItems() {
        const revision = pageRevision;
        return Object.entries(views).map(([key, icon]) => ({
            icon, text: Localization.t('view.' + key), selected: key === view,
            action: () => {
                if (viewButton.disabled || revision !== pageRevision) return;
                view = key;
                applyView();
                viewerContainer.focus({ preventScroll: true });
            }
        }));
    }

    function sortItems() {
        const revision = pageRevision;
        function option(key, icon, selected, apply) {
            return {
                icon, selected, text: Localization.t('sort.' + key),
                action: () => {
                    if (sortButton.disabled || revision !== pageRevision) return;
                    apply();
                    sortListing();
                    viewerContainer.focus({ preventScroll: true });
                }
            };
        }
        return [
            ...Object.entries(criteria).map(([key, icon]) => option(key, icon, sortBy === key, () => { sortBy = key; })),
            { type: 'separator' },
            option('ascending', 'up', ascending, () => { ascending = true; }),
            option('descending', 'down', !ascending, () => { ascending = false; })
        ];
    }

    function newItems() {
        const revision = pageRevision;
        return [
            { icon: 'folder', text: Localization.t('new.folder'), action: () => createItem('folder', revision) },
            { icon: 'document', text: Localization.t('new.text'), action: () => createItem('text', revision) }
        ];
    }

    for (const [button, getItems] of [[newButton, newItems], [sortButton, sortItems], [viewButton, viewItems], [filterButton, filterItems]]) {
        button.addEventListener('click', event => {
            if (!button.disabled) openItemMenu(event, getItems(), button);
        });
    }

    async function createItem(type, revision) {
        if (newButton.disabled || revision !== pageRevision || !tab.tabviewItem.isConnected) return;
        const route = router.getCurrentRoute();
        const target = directory;
        const folder = type === 'folder';
        const stem = Localization.t(folder ? 'new.folderName' : 'new.textName');
        const extension = folder ? '' : '.txt';
        let created;
        creating = true;
        updateSelectionStatus();
        updateCommands();
        try {
            for (let index = 1; ; index++) {
                const suffix = index === 1 ? '' : ' (' + index + ')';
                created = path.join(target, stem + suffix + extension);
                try {
                    if (folder) {
                        await fs.mkdir(created);
                    } else {
                        const file = await fs.open(created, 'wx');
                        await file.close();
                    }
                    break;
                } catch (error) {
                    if (error.code !== 'EEXIST') throw error;
                }
            }
            if (revision !== pageRevision || !tab.tabviewItem.isConnected) return;
            await updatePage({ path: route }, { paths: [created], scrollTop: listing?.scrollTop });
        } catch (error) {
            console.error(error);
            if (router.getCurrentRoute() === route) localize(footerSelectedItems, 'new.failed');
            return;
        } finally {
            creating = false;
            updateCommands();
        }
        if (selected[0] !== created || renameButton.disabled || !tab.tabviewItem.isConnected) return;
        const item = listing.querySelector('.explorer-viewer-item.active');
        item?.scrollIntoView({ block: 'nearest' });
        startRename(item);
    }

    function startRename(item = listing?.querySelector('.explorer-viewer-item.active')) {
        if (renameButton.disabled || !item || item.hidden || item.parentElement !== listing || selected[0] !== item.dataset.path) return;
        const source = item.dataset.path;
        const name = path.basename(source);
        const directory = item.dataset.directory === 'true';
        const label = item.querySelector('.explorer-viewer-item-name');
        const originalText = label.textContent;
        const input = document.createElement('input');
        input.value = name;
        input.setAttribute('aria-label', Localization.t('command.rename'));
        label.style.height = label.offsetHeight + 'px';
        label.replaceChildren(input);
        updateSelectionStatus();

        function finish(commit) {
            if (editing !== finish) return;
            editing = null;
            label.textContent = originalText;
            label.style.height = '';
            updateCommands();
            if (commit && input.value !== name) void renameItem(source, input.value);
        }

        editing = finish;
        updateCommands();
        for (const type of ['pointerdown', 'mousedown', 'touchstart', 'click', 'dblclick', 'contextmenu']) {
            input.addEventListener(type, event => event.stopPropagation());
        }
        input.addEventListener('keydown', event => {
            if (event.isComposing || !['Enter', 'Escape'].includes(event.key)) return;
            event.preventDefault();
            finish(event.key === 'Enter');
            viewerContainer.focus({ preventScroll: true });
        });
        input.addEventListener('blur', () => finish(true));
        input.focus({ preventScroll: true });
        input.setSelectionRange(0, name.length - (directory ? 0 : path.extname(name).length));
    }

    async function renameItem(source, name) {
        if (!name || name === '.' || name === '..' || /[\\/]/.test(name)) {
            localize(footerSelectedItems, 'rename.invalid');
            return;
        }
        const destination = path.join(path.dirname(source), name);
        const route = router.getCurrentRoute();
        let errorKey;
        renaming = true;
        updateCommands();
        try {
            if (await fs.exists(destination)) {
                errorKey = 'rename.exists';
            } else {
                await fs.rename(source, destination, { overwrite: false });
            }
        } catch (error) {
            console.error(error);
            if (error.code === 'EEXIST') errorKey = 'rename.exists';
            else if (error.code === 'EINVAL') errorKey = 'rename.invalid';
            else errorKey = 'rename.failed';
        } finally {
            renaming = false;
            updateCommands();
        }
        if (!tab.tabviewItem.isConnected || router.getCurrentRoute() !== route) return;
        if (errorKey) {
            localize(footerSelectedItems, errorKey);
            return;
        }
        const restore = selected.map(value => value === source ? destination : value);
        await updatePage({ path: route }, { paths: restore, scrollTop: listing?.scrollTop });
    }

    renameButton.addEventListener('click', () => startRename());
    tab.tabviewItem.addEventListener('keydown', event => {
        if (event.key !== 'F2' || event.repeat || event.ctrlKey || event.altKey || event.shiftKey ||
            event.target.closest('input, textarea, [contenteditable]') || renameButton.disabled) return;
        event.preventDefault();
        startRename();
    });

    function deleteSelected() {
        if (deleteButton.disabled || !tab.tab.classList.contains('active') || !listing?.isConnected) return;
        const paths = new Set(selected);
        const items = [...listing.querySelectorAll('.explorer-viewer-item.active:not([hidden])')]
            .filter(item => paths.has(item.dataset.path));
        if (items.length !== paths.size) return;
        return deleteItems(items);
    }

    async function deleteItems(items) {
        if (commandsUnavailable() || !listing?.isConnected || items.some(item => item.hidden || item.parentElement !== listing)) return;
        deleting = true;
        updateCommands();
        try {
            await itemRenderer.deleteItems(items);
        } finally {
            deleting = false;
            updateCommands();
        }
    }

    deleteButton.addEventListener('click', deleteSelected);
    viewerContainer.addEventListener('keydown', event => {
        if (event.key !== 'Delete' || event.target !== viewerContainer || event.isComposing || event.repeat ||
            event.ctrlKey || event.altKey || event.shiftKey || event.metaKey || deleteButton.disabled) return;
        event.preventDefault();
        deleteSelected();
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
    const stopTitles = Localization.onChange(() => {
        updateTitle();
        if (listing && view === 'details') showDetails();
        updatePane();
    });
    tab.on('close', () => {
        stopFileEvents();
        editing?.(false);
    });

    function throwIfDirectorySizeCalculationAborted(signal) {
        if (signal?.aborted) {
            throw signal.reason || new DOMException('Directory size calculation was cancelled.', 'AbortError');
        }
    }

    async function getDirectorySize(entries, signal) {
        throwIfDirectorySizeCalculationAborted(signal);

        // The listing already read the immediate children. Only walk their subfolders.
        const directories = [];
        let totalSize = 0;
        for (const [entryPath, entry] of entries) {
            if (entry.category === 'folders') directories.push(entryPath);
            else totalSize += entry.size;
        }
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
        const route = router.getCurrentRoute();
        const resume = background && route && !route.startsWith('pages://');
        background = false;
        if (resume) {
            void updatePage({ path: route, type: 'watch' }).catch(console.error);
        }
        updateCommands();
    })
    tab.on('blur', () => {
        background = true;
        stopWatching();
        const route = router.getCurrentRoute();
        if (route && !route.startsWith('pages://')) {
            pageRevision++;
            loading = null;
            directorySizeAbortController?.abort();
        }
        cancelResize();
        editing?.(false);
        updateCommands();
    });

    async function updatePage(e, restore) {
        if (disposed || (background && !e.path.startsWith('pages://'))) return;
        const preserve = e.type === 'watch' || e.type === 'transfer';
        if (loading && (preserve || e.type === 'reload')) {
            dirty = true;
            return;
        }
        // New and Rename need their own selection restore after an in-flight refresh.
        if (loading && restore) {
            const revision = pageRevision;
            await loading;
            if (revision !== pageRevision || disposed || background) return;
        }
        loading = loadPage(e, restore, preserve);
        return loading;
    }

    async function loadPage(e, restore, preserve) {
        const revision = ++pageRevision;
        const pagePath = e.path.split('?', 1)[0];
        clearRefresh();
        watchDirectory(pagePath);
        if (!preserve) {
            editing?.(false);
            listing = null;
            metadata = null;
            directory = null;
            selectItems();
        }
        directorySizeAbortController?.abort();
        directorySizeAbortController = null;
        if (!preserve) {
            layout.setPath(pagePath);
            updateNavigationButtons(router, pagePath, navigationButtons);
        }

        let pageContent;
        const pageMetadata = new Map();
        let loadedDirectory = null;
        let itemCount;
        try {
            if (pagePath === 'pages://this_pc') {
                pageContent = await renderVolumes(router, footerPageItems, footerPageSize);
            } else {
                pageContent = pagePath.startsWith('pages://')
                    ? await loadExplorerPage(pagePath, router)
                    : await renderDirectory(pagePath, {
                        ...itemRenderer,
                        metadata: pageMetadata,
                        updateSummary: (directoryPath, _stat, count) => {
                            if (revision !== pageRevision) return;
                            loadedDirectory = path.normalize(directoryPath);
                            itemCount = count;
                        }
                    });
                if (revision !== pageRevision || router.getCurrentRoute() !== e.path) return;
                if (loadedDirectory) loadedDirectory = await fs.realpath(loadedDirectory);
            }

            if (revision !== pageRevision || router.getCurrentRoute() !== e.path) return;
            const isDriveRoot = /^[a-zA-Z]:(\/|\\)$/.test(pagePath);
            pageData = sidebarNavigation.pages.get(pagePath) ?? {
                title: isDriveRoot ? pagePath : path.basename(pagePath),
                icon: isDriveRoot ? driveIcon : folderIcon
            };
            updateTitle();

            getImageURL(pageData.icon).then(url => {
                if (revision !== pageRevision) return;
                tab.changeIcon(url);
                browserWindow.changeIcon(url);
            }).catch(console.error);
            sidebarNavigation.activate(pagePath);
        } catch (e) {
            loadedDirectory = null;
            const el = document.createElement('div');
            el.textContent = String(e);
            el.style = "width: 100%;text-align: center;color: var(--label-color);padding: 1rem;display: block;";
            pageContent = el;
        }

        if (revision !== pageRevision || router.getCurrentRoute() !== e.path) return;
        loading = null;
        if (preserve && (editing || creating || renaming || deleting)) {
            dirty = true;
            return;
        }
        if (!loadedDirectory && dirty) {
            scheduleRefresh();
            return;
        }
        if (preserve) {
            restore = { paths: selected, scrollTop: listing?.scrollTop, scrollLeft: listing?.scrollLeft };
        }
        if (loadedDirectory) {
            updateSummary(pagePath, pageMetadata, itemCount);
        } else {
            stopWatching();
            if (!pagePath.startsWith('pages://')) {
                delete footerPageItems.dataset.explorerText;
                delete footerPageSize.dataset.explorerText;
                delete footerPageSize.dataset.byteCount;
                footerPageItems.textContent = footerPageSize.textContent = '';
            }
        }
        layout.showPage(pagePath, pageContent);
        directory = loadedDirectory;
        listing = null;
        metadata = null;
        if (!pagePath.startsWith('pages://') && pageContent.matches('.explorer-item-viewer')) {
            listing = pageContent;
            metadata = pageMetadata;
            sortListing();
            applyView();
            applyFilter();
            if (restore) {
                listing.scrollTop = restore.scrollTop;
                listing.scrollLeft = restore.scrollLeft ?? 0;
                const items = [...listing.querySelectorAll('.explorer-viewer-item')];
                selectItems(items.filter(item => restore.paths.includes(item.dataset.path)), { preserveAnchor: preserve });
            }
        } else {
            selectItems();
        }
        updateClipboard();
    }

    router.on('change', updatePage);
    router.on('reload', updatePage);

    layout.pathField.addEventListener('keydown', (e) => {
        if (e.key == 'Enter' && !e.ctrlKey && !e.shiftKey && !e.altKey) {
            router.push(layout.pathField.value);
        }
    })

    const { selectItems, selectAll, invertSelection } = bindSelection(viewerContainer, canvas, setSelected);

    // Initialize
    router.push(page || 'pages://home');

    bindNavigationButtons(router, navigationButtons);

    function updateSummary(pagePath, entries, count) {
        localize(footerPageItems, 'directory.items', { count });
        delete footerPageSize.dataset.byteCount;
        localize(footerPageSize, 'directory.calculatingSize');
        const sizeAbortController = new AbortController();
        directorySizeAbortController = sizeAbortController;
        void getDirectorySize(entries, sizeAbortController.signal).then(size => {
            if (!sizeAbortController.signal.aborted && router.getCurrentRoute().replace(/\/$/, '') === pagePath.replace(/\/$/, '')) {
                setSizeText(footerPageSize, size);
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

