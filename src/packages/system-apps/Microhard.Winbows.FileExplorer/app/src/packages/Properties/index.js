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

function formatDate(date) {
    return date.toLocaleString(Localization.locale, { dateStyle: 'short', timeStyle: 'medium' });
}

function formatSize(size) {
    return Localization.t('properties.bytes', { size: formatBytes(size), bytes: size.toLocaleString(Localization.locale) });
}

function formatBytes(bytes, decimals = 2) {
    if (bytes === 0) return '0Bytes';
    const k = 1024;
    const dm = decimals < 0 ? 0 : decimals;
    const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB', 'ZB', 'YB'];

    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];
}

function getFileSlots(entry, stat) {
    return [
        {
            title: Localization.t('properties.general'),
            items: [
                { type: 'row', name: 'properties.name', value: path.basename(entry) },
                { type: 'row', name: 'properties.fileType', value: path.extname(entry) || Localization.t('transfer.unknown') },
                { type: 'separator' },
                { type: 'row', name: 'properties.location', value: path.dirname(entry) },
                { type: 'row', name: 'properties.size', value: formatSize(stat.size) },
                { type: 'row', name: 'properties.diskSize', value: formatSize(stat.size) },
                { type: 'separator' },
                { type: 'row', name: 'properties.created', value: formatDate(stat.birthtime) },
                { type: 'row', name: 'properties.modified', value: formatDate(stat.mtime) },
                { type: 'row', name: 'properties.accessed', value: formatDate(stat.atime) },
            ]
        }
    ]
}

function getFolderSlots(entry, stat) {
    return [
        {
            title: Localization.t('properties.general'),
            items: [
                { type: 'row', name: 'properties.name', value: path.basename(entry) },
                { type: 'row', name: 'properties.type', value: Localization.t('properties.folder') },
                { type: 'row', name: 'properties.location', value: path.dirname(entry) },
                { type: 'row', id: 'size', name: 'properties.size', value: Localization.t('properties.calculating') },
                { type: 'row', id: 'size-on-disk', name: 'properties.diskSize', value: Localization.t('properties.calculating') },
                { type: 'row', id: 'contains', name: 'properties.contains', value: Localization.t('properties.calculating') },
                { type: 'separator' },
                { type: 'row', name: 'properties.created', value: formatDate(stat.birthtime) },
            ]
        }
    ]
}

function renderSlots(slots) {
    const container = document.createElement('div');
    container.className = 'container'

    for (const slot of slots) {
        for (const item of slot.items) {
            if (item.type === 'separator') {
                const el = document.createElement('div');
                el.className = 'separator';
                container.append(el);
                continue;
            }

            if (item.type === 'row') {
                const row = document.createElement('div');
                row.className = 'row';

                const name = document.createElement('div');
                name.className = 'row-cell';
                name.textContent = Localization.t('properties.label', { name: Localization.t(item.name) });

                const value = document.createElement('div');
                value.className = 'row-cell';
                value.textContent = item.value ?? '';

                if (item.id) row.dataset.id = item.id;

                row.append(name, value);
                container.append(row);
            }
        }
    }

    return container;
}

async function getFolderInfo(entry, onUpdate) {
    let files = 0;
    let folders = 0;
    let lastUpdate = 0;
    let size = 0;

    function update(force = false) {
        const now = Date.now();
        if (!force && now - lastUpdate < 100) return;
        lastUpdate = now;
        onUpdate?.({ files, folders, size });
    }

    async function traverse(directory) {
        const entries = await fs.readdir(directory, { withFileTypes: true });

        for (const item of entries) {
            if (item.isDirectory()) {
                folders++;
                update();
                await traverse(path.join(directory, item.name));
            } else if (item.isFile()) {
                files++;
                size += (await fs.stat(path.join(directory, item.name))).size;
                update();
            }
        }
    }

    try {
        await traverse(entry);
    } finally {
        update(true);
    }

    return { files, folders, size };
}

// Initialize
const entry = process.args?.entry || process.env?.entry || '';
if (!entry) throw new Error('No entry specified');

process.title = Localization.t('properties.title', { name: path.basename(entry) });

const stat = await fs.stat(entry);
const isDirectory = stat.isDirectory();

const slots = isDirectory ? getFolderSlots(entry, stat) : getFileSlots(entry, stat);
const container = renderSlots(slots);

const style = document.createElement('style');
style.textContent = `
.window-content {
    padding: 1rem;
}

.container {
    display: flex;
    flex-direction: column;
    gap: .75rem;
}

.separator {
    display: block;
    margin-block-start: 0.175em;
    margin-block-end: 0.175em;
    margin-inline-start: auto;
    margin-inline-end: auto;
    background: rgba(0,0,0,.07);
    unicode-bidi: isolate;
    overflow: hidden;
    min-height: 1.5px;
    height: 1.5px;
    width: 100%;
}

[data-theme="dark"] .separator {
    background: rgba(255,255,255,.1);
}

.row {
    display: grid;
    grid-template-columns: 7rem 1fr;
    font-size: .875rem;
}

.row-cell {
    overflow: hidden;
    text-overflow: ellipsis;
}
`;
document.head.append(style);

document.body.innerHTML = '';
document.body.append(container);

if (isDirectory) {
    const contains = container.querySelector('[data-id="contains"] .row-cell:last-child');
    const sizeEl = container.querySelector('[data-id="size"] .row-cell:last-child');
    const sizeOnDisk = container.querySelector('[data-id="size-on-disk"] .row-cell:last-child');

    getFolderInfo(entry, ({ files, folders, size }) => {
        if (contains) contains.textContent = Localization.t('properties.itemCount', { files, folders });
        if (sizeEl) sizeEl.textContent = formatSize(size);
        if (sizeOnDisk) sizeOnDisk.textContent = formatSize(size);
    }).catch(error => {
        if (contains) contains.textContent = Localization.t('properties.calculationFailed');
        if (sizeEl) sizeEl.textContent = Localization.t('properties.calculationFailed');
        if (sizeOnDisk) sizeOnDisk.textContent = Localization.t('properties.calculationFailed');
        console.error(error);
    });
}
