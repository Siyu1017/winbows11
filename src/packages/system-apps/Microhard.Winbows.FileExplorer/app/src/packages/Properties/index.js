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

function safeEscape(html) {
    return html.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function numberWithCommas(x) {
    return x.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function formatDate(date, fmt = 'yyyy-MM-dd hh:mm:ss') {
    const o = {
        'M+': date.getMonth() + 1,
        'd+': date.getDate(),
        'h+': date.getHours(),
        'm+': date.getMinutes(),
        's+': date.getSeconds(),
        'q+': Math.floor((date.getMonth() + 3) / 3),
        S: date.getMilliseconds()
    };
    if (/(y+)/.test(fmt)) fmt = fmt.replace(RegExp.$1, String(date.getFullYear()).slice(4 - RegExp.$1.length));
    for (const k in o) {
        if (new RegExp(`(${k})`).test(fmt)) {
            fmt = fmt.replace(RegExp.$1, RegExp.$1.length === 1 ? o[k] : `00${o[k]}`.slice(String(o[k]).length));
        }
    }
    return fmt;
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
            title: 'General',
            items: [
                { type: 'row', name: 'Name', value: path.basename(entry) },
                { type: 'row', name: 'Type of file', value: path.extname(entry) || 'Unknown' },
                { type: 'separator' },
                { type: 'row', name: 'Location', value: path.dirname(entry) },
                { type: 'row', name: 'Size', value: `${formatBytes(stat.size)} (${numberWithCommas(stat.size)} Bytes)` },
                { type: 'row', name: 'Size on disk', value: `${formatBytes(stat.size)} (${numberWithCommas(stat.size)} Bytes)` },
                { type: 'separator' },
                { type: 'row', name: 'Created', value: formatDate(stat.birthtime, 'yyyy/MM/dd, hh:mm:ss') },
                { type: 'row', name: 'Modified', value: formatDate(stat.mtime, 'yyyy/MM/dd, hh:mm:ss') },
                { type: 'row', name: 'Accessed', value: formatDate(stat.atime, 'yyyy/MM/dd, hh:mm:ss') },
            ]
        }
    ]
}

function getFolderSlots(entry, stat) {
    return [
        {
            title: 'General',
            items: [
                { type: 'row', name: 'Name', value: path.basename(entry) },
                { type: 'row', name: 'Type', value: 'File folder' },
                { type: 'row', name: 'Location', value: path.dirname(entry) },
                { type: 'row', id: 'size', name: 'Size', value: 'Calculating...' },
                { type: 'row', id: 'size-on-disk', name: 'Size on disk', value: 'Calculating...' },
                { type: 'row', id: 'contains', name: 'Contains', value: 'Calculating...' },
                { type: 'separator' },
                { type: 'row', name: 'Created', value: formatDate(stat.birthtime, 'yyyy/MM/dd, hh:mm:ss') },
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
                name.textContent = `${item.name}:`;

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

process.title = `${safeEscape(path.basename(entry))} Properties`;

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
        if (contains) contains.textContent = `${files} Files, ${folders} Folders`;
        if (sizeEl) sizeEl.textContent = `${formatBytes(size)} (${numberWithCommas(size)} Bytes)`;
        if (sizeOnDisk) sizeOnDisk.textContent = `${formatBytes(size)} (${numberWithCommas(size)} Bytes)`;
    }).catch(error => {
        if (contains) contains.textContent = 'Unable to calculate';
        if (sizeEl) sizeEl.textContent = 'Unable to calculate';
        if (sizeOnDisk) sizeOnDisk.textContent = 'Unable to calculate';
        console.error(error);
    });
}
