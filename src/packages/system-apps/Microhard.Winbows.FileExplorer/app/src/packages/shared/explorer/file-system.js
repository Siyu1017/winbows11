import { localize } from './localize.js';

export function appPath(relativePath) {
    return path.resolve('C:/Winbows/SystemApps/Microhard.Winbows.FileExplorer/app/', relativePath);
}

export const iconRoot = appPath('./icons');
export const driveIcon = `${iconRoot}/devices/drives/Windows 11 Drive Unlocked.ico`;
export const folderIcon = `${iconRoot}/folders/folder.ico`;

const mimeTypes = {
    '.avif': 'image/avif', '.bmp': 'image/bmp', '.gif': 'image/gif',
    '.ico': 'image/x-icon', '.jpeg': 'image/jpeg', '.jpg': 'image/jpeg',
    '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp',
    '.js': 'text/javascript', '.json': 'application/json', '.txt': 'text/plain',
    '.wbsf': 'text/plain', '.wrt': 'text/javascript'
};
const imageURLs = new Map();

const fileExtensions = {
    images: ['.tif', '.tiff', '.heic', '.heif'],
    documents: ['.txt', '.md', '.rtf', '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.csv', '.odt', '.ods', '.odp'],
    audio: ['.mp3', '.wav', '.ogg', '.flac', '.aac', '.m4a', '.opus', '.wma'],
    videos: ['.mp4', '.webm', '.avi', '.mov', '.mkv', '.m4v', '.wmv', '.mpg', '.mpeg'],
    archives: ['.zip', '.tar', '.gz', '.tgz', '.7z', '.rar', '.bz2', '.xz']
};

function fileCategory(extension) {
    if (mimeTypes[extension]?.startsWith('image/')) return 'images';
    return Object.keys(fileExtensions).find(category => fileExtensions[category].includes(extension));
}

export async function getImageURL(image) {
    if (!imageURLs.has(image)) {
        const url = URL.createObjectURL(new Blob([await fs.readFile(image)]));
        imageURLs.set(image, url);
    }
    return imageURLs.get(image);
}

export async function removePath(target) {
    const details = await fs.stat(target);
    if (details.type === 'dir') {
        return fs.rmdir(target, { recursive: true });
    }
    return fs.rm(target);
}

export function formatByteCount(bytes, value = bytes) {
    return Localization.t(bytes === 1 ? 'size.byte' : 'size.bytes', { bytes: value });
}

export function formatBytes(bytes) {
    if (bytes < 1024) return formatByteCount(bytes);
    const sizes = ['', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB', 'ZB', 'YB'];
    let unit = 1;
    let value = bytes / 1024;
    while (unit < sizes.length - 1 && Math.round(value) >= 1000) {
        value /= 1024;
        unit++;
    }
    // Use the precision below each boundary to decide whether rounding crosses it.
    const decimals = Math.round(value * 10) >= 1000 ? 0 : Math.round(value * 100) >= 1000 ? 1 : 2;
    return value.toFixed(decimals) + ' ' + sizes[unit];
}

export function setSizeText(element, bytes, total) {
    delete element.dataset.explorerText;
    element.dataset.byteCount = bytes;
    element.textContent = formatBytes(bytes);
    if (total != null) {
        element.dataset.totalBytes = total;
        element.textContent += ' / ' + formatBytes(Number(total));
    }
}

function folderMessage(key) {
    const message = document.createElement('span');
    message.style = 'width: 100%;text-align: center;color: var(--label-color);padding: 1rem;display: block;';
    localize(message, key);
    return message;
}

function compareEntryPaths(a, b) {
    return a.toUpperCase().localeCompare(b.toUpperCase());
}

export async function renderDirectory(directory, {
    excludedNames = [],
    updateSummary,
    createFolderItem,
    createFileItem,
    metadata,
    directorySummary = true
}) {
    if (!directory.endsWith('/')) directory += '/';
    if (!await fs.exists(directory)) {
        return folderMessage('directory.notFound');
    }

    const names = await fs.readdir(directory);
    const directoryStat = directorySummary ? await fs.stat(directory) : null;
    const folders = [];
    const files = [];
    for (const name of names) {
        if (excludedNames.includes(name)) continue;
        const entryPath = path.resolve(directory, name);
        const stat = await fs.stat(entryPath);
        if (metadata) {
            const category = stat.type === 'dir' ? 'folders' : fileCategory(path.extname(entryPath).toLowerCase());
            metadata.set(entryPath, { modified: stat.mtimeMs, size: stat.size, category });
        }
        (stat.type === 'dir' ? folders : files).push(entryPath);
    }

    directorySummary && updateSummary(directory, directoryStat, folders.length + files.length);
    if (!folders.length && !files.length) {
        return folderMessage('directory.empty');
    }

    const viewer = document.createElement('div');
    viewer.className = 'explorer-item-viewer';
    if (!metadata) {
        folders.sort(compareEntryPaths);
        files.sort(compareEntryPaths);
    }
    for (const folderPath of folders) {
        createFolderItem(viewer, { name: path.basename(folderPath) }, folderPath);
    }
    for (const filePath of files) {
        const extension = path.extname(filePath).toLowerCase();
        await createFileItem(viewer, {
            name: path.basename(filePath),
            type: mimeTypes[extension] || 'application/octet-stream'
        }, filePath);
    }
    return viewer;
}
