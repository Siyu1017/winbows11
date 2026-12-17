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

export function formatBytes(bytes, decimals = 2) {
    if (bytes === 0) return '0 Bytes';

    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB', 'ZB', 'YB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(decimals)) + ' ' + sizes[i];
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
        (stat.type === 'dir' ? folders : files).push(entryPath);
    }

    directorySummary && updateSummary(directory, directoryStat, folders.length + files.length);
    if (!folders.length && !files.length) {
        return folderMessage('directory.empty');
    }

    const viewer = document.createElement('div');
    viewer.className = 'explorer-item-viewer';
    for (const folderPath of folders.sort(compareEntryPaths)) {
        createFolderItem(viewer, { name: path.basename(folderPath) }, folderPath);
    }
    for (const filePath of files.sort(compareEntryPaths)) {
        const extension = path.extname(filePath).toLowerCase();
        await createFileItem(viewer, {
            name: path.basename(filePath),
            type: mimeTypes[extension] || 'application/octet-stream'
        }, filePath);
    }
    return viewer;
}
