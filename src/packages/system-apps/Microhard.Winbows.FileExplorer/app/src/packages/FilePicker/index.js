import { applyExplorerWindowTheme } from '../shared/explorer/theme.js';
import { mountExplorerLayout } from '../shared/explorer/layout.js';
import './index.css';
import { formatBytes, renderDirectory } from '../shared/explorer/file-system.js';
import { bindNavigationButtons, loadExplorerPage, mountSidebar, renderVolumes, updateNavigationButtons } from '../shared/explorer/navigation.js';
import { createDirectoryItemRenderer } from '../shared/explorer/items.js';
import { bindSelection } from '../shared/explorer/selection.js';

applyExplorerWindowTheme(browserWindow);
function updateTitle() {
    process.title = Localization.t('app.picker');
}
updateTitle();
Localization.onChange(updateTitle);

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

let selected = [];
const layout = mountExplorerLayout(document.body, {
    showPageInfo: false,
    footerActions: [
        { id: 'cancel', label: 'picker.cancel', onClick: () => finishPicking('cancel', []) },
        { id: 'confirm', label: 'picker.confirm', onClick: () => finishPicking('confirm', selected) }
    ]
});
const { canvas, footerPageItems, footerPageSize, footerSelectedItems, navigationButtons, sidebar, viewerContainer } = layout;
footerSelectedItems.setAttribute('role', 'status');

function finishPicking(type, items) {
    try {
        channel.send({ type, items });
    } catch (error) { }
    process.exit();
}

const router = (await requireAsync('./_router.js'))('_');
const pageCache = new Map();
const sidebarNavigation = mountSidebar(sidebar, router);
const itemRenderer = createDirectoryItemRenderer({
    navigate: router.push,
    getSelected: () => selected,
    setSelected,
    isPicker: true
});

function setSelected(paths) {
    selected = paths;
    const names = paths.map(filePath => path.basename(filePath)).join(', ');
    if (footerSelectedItems.textContent !== names) {
        footerSelectedItems.textContent = names;
    }
}

async function updatePage(e) {
    resetSelection();
    const pagePath = e.path.split('?', 1)[0];
    layout.setPath(pagePath);
    updateNavigationButtons(router, pagePath, navigationButtons);

    let pageContent;
    if (pagePath === 'pages://this_pc') {
        pageContent = await renderVolumes(router, footerPageItems, footerPageSize);
    } else {
        pageContent = pagePath.startsWith('pages://')
            ? await loadExplorerPage(pagePath, router, pageCache)
            : await renderLocalDirectory(pagePath);
        if (router.getCurrentRoute() != pagePath) return;
    }

    if (router.getCurrentRoute() !== e.path) return;
    sidebarNavigation.activate(pagePath);
    layout.showPage(pagePath, pageContent);
}

router.on('change', updatePage);
router.on('reload', updatePage);

const { selectItems: resetSelection } = bindSelection(viewerContainer, canvas, setSelected, {
    multiple: process.env.multiple === 'true'
});

// Initialize
router.push(process.args.path || 'pages://home');

bindNavigationButtons(router, navigationButtons);

function renderLocalDirectory(pagePath) {
    return renderDirectory(pagePath, {
        excludedNames: ['.winbows-legacy-migration-v1'],
        ...itemRenderer,
        directorySummary: false
    });
}
