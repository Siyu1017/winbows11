import fsUtils from "../fs/path.ts"

const fileIcons = {
    getIcon: (path = '') => {
        const ext = fsUtils.extname(path);
        if (fileIcons.registeredIcons[ext]) {
            return fileIcons.registeredIcons[ext];
        } else {
            return fileIcons.registeredIcons['*'];
        }
    },
    registeredIcons: {
        // Default
        '*': 'C:/Winbows/System32/icons/files/generic.ico',
        '.jpg': 'C:/Winbows/System32/icons/files/image.ico',
        '.png': 'C:/Winbows/System32/icons/files/image.ico',
        '.gif': 'C:/Winbows/System32/icons/files/image.ico',
        '.svg': 'C:/Winbows/System32/icons/files/image.ico',
        '.webp': 'C:/Winbows/System32/icons/files/image.ico',
        '.jpeg': 'C:/Winbows/System32/icons/files/image.ico',
        '.ico': 'C:/Winbows/System32/icons/files/image.ico',
        '.bmp': 'C:/Winbows/System32/icons/files/image.ico',
        '.mp3': 'C:/Winbows/System32/icons/files/audio.ico',
        '.wav': 'C:/Winbows/System32/icons/files/audio.ico',
        '.ogg': 'C:/Winbows/System32/icons/files/audio.ico',
        '.mp4': 'C:/Winbows/System32/icons/files/video.ico',
        '.webm': 'C:/Winbows/System32/icons/files/video.ico',
        '.avi': 'C:/Winbows/System32/icons/files/video.ico',
        '.mov': 'C:/Winbows/System32/icons/files/video.ico',
        '.txt': 'C:/Winbows/System32/icons/files/text.ico',
        '.exe': 'C:/Winbows/System32/icons/files/program.ico',
        '.zip': 'C:/Winbows/System32/icons/folders/zip.ico',
        '.ttf': 'C:/Winbows/System32/icons/files/font.ico',
        '.otf': 'C:/Winbows/System32/icons/files/font.ico',
        '.woff': 'C:/Winbows/System32/icons/files/font.ico',
        '.woff2': 'C:/Winbows/System32/icons/files/font.ico',
        '.eot': 'C:/Winbows/System32/icons/files/font.ico',
        '.doc': 'C:/Winbows/System32/icons/files/office/worddocument.ico',
        '.docx': 'C:/Winbows/System32/icons/files/office/worddocument.ico',
        '.xls': 'C:/Winbows/System32/icons/files/office/excelsheet.ico',
        '.xlsx': 'C:/Winbows/System32/icons/files/office/excelsheet.ico',
        '.ppt': 'C:/Winbows/System32/icons/files/office/powerpointopen.ico',
        '.pptx': 'C:/Winbows/System32/icons/files/office/powerpointopen.ico',
        // Edge
        '.html': 'C:/Winbows/System32/icons/applications/tools/edge.ico',
        // VSCode
        '.css': 'C:/Program Files/VSCode/File Icons/css.ico',
        '.js': 'C:/Program Files/VSCode/File Icons/javascript.ico',
        '.json': 'C:/Program Files/VSCode/File Icons/json.ico',
        // Winbows script files
        '.wbsf': 'C:/Winbows/System32/icons/files/executable.ico',
        '.wrt': 'C:/Winbows/System32/icons/files/program.ico',
        '.wrt': 'C:/Winbows/System32/icons/files/program.ico',
    },
    register: (ext, icon) => {
        if (ext == '*') return;
        fileIcons.registeredIcons[ext] = icon;
    }
}

const mimeTypes = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.bmp': 'image/bmp',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.pdf': 'application/pdf',
    '.txt': 'text/plain',
    '.html': 'text/html',
    '.css': 'text/css',
    '.js': 'application/javascript',
    '.json': 'application/json',
    '.xml': 'application/xml',
    '.zip': 'application/zip',
    '.tar': 'application/x-tar',
    '.gz': 'application/gzip',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.ogg': 'audio/ogg',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.avi': 'video/x-msvideo',
    '.mov': 'video/quicktime'
};
function getMimeType(extension) {
    return mimeTypes[extension.toLowerCase()] || 'application/octet-stream';
}

export default fileIcons;