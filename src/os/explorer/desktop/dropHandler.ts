import i18n from "../../i18n/i18n";
import { randomID } from "../../../shared/utils";
import fsUtils from "../../fs/path";

import type { NodeFS } from "../../fs/nodeFs";
import type { ExplorerContext, ExplorerSystem } from "../types";

interface DropContext {
    wrt: ExplorerContext;
    fs: NodeFS;
    System: ExplorerSystem;
    desktopState: { fileTransfers: number };
    desktopMethods: { update(): Promise<void> };
}
interface DroppedFile {
    path: string;
    file: File;
}

export default function DropHandler(ctx: DropContext, parameters: { dropZone: HTMLElement }) {
    const target = ctx.wrt.process.knownFolders.Desktop + '/';
    const dropZone = parameters.dropZone;
    const { wrt, fs, System, desktopState, desktopMethods } = ctx;

    let checked = false;
    let allowed = false;

    function checkType(event: DragEvent) {
        const items = event.dataTransfer?.items;
        if (!items) return;
        let isFileOrFolder = false;
        allowed = false;

        for (let i = 0; i < items.length; i++) {
            if (items[i].kind === 'file') {
                isFileOrFolder = true;
                allowed = true;
            }
        }

        if (isFileOrFolder) {
            dropZone.classList.add('dragover');
        } else {
            dropZone.classList.remove('dragover');
        }
    }

    dropZone.addEventListener('dragover', (event) => {
        event.preventDefault();
        if (checked == false) {
            checkType(event);
            checked = true;
        }
    });

    dropZone.addEventListener('dragenter', (event) => {
        event.preventDefault();
        if (checked == false) {
            checkType(event);
            checked = true;
        }
    });

    dropZone.addEventListener('dragleave', (event) => {
        event.preventDefault();
        checked = false;
        dropZone.classList.remove('dragover');
    });

    dropZone.addEventListener('drop', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        checked = false;
        dropZone.classList.remove('dragover');

        if (!allowed || !e.dataTransfer) return;
        allowed = false;

        async function hashURL(url: string) {
            return crypto.subtle.digest('SHA-256', new TextEncoder().encode(url)).then(buf =>
                Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('')
            );
        }

        const items = e.dataTransfer.items;
        const promises: Promise<DroppedFile | DroppedFile[]>[] = [];

        for (const item of items) {
            const entry = item.webkitGetAsEntry?.();
            if (entry) {
                promises.push(readEntryRecursively(entry, ''));
            } else if (item.kind === 'file') {
                const file = item.getAsFile();
                if (file) promises.push(Promise.resolve({ path: '', file }));
            } else if (item.kind === 'string' && item.type === 'text/uri-list') {
                // URL
                promises.push(new Promise<DroppedFile>((resolve, reject) => {
                    item.getAsString(async url => {
                        try {
                            const res = await fetch(url);
                            // Try to get the file name from the header
                            const disposition = res.headers.get('Content-Disposition');
                            let filename = null;

                            if (disposition && disposition.includes('filename=')) {
                                const matches = disposition.match(/filename\*=UTF-8''(.+)$|filename="?([^"]+)"?/);
                                if (matches) {
                                    filename = decodeURIComponent(matches[1] || matches[2]);
                                }
                            }

                            // Get it from url
                            if (!filename) {
                                filename = await hashURL(url);
                            }

                            const blob = await res.blob();
                            return resolve({
                                path: '',
                                file: new File([blob], filename, {
                                    type: blob.type,
                                    lastModified: Date.now()
                                })
                            });
                        } catch (e) {
                            return reject(e);
                        }
                    })
                }));
            } else {
                // Not a file, directory, or URL
            }
        }

        const results = (await Promise.all(promises)).flat();
        const total = results.length;

        async function readEntryRecursively(entry: FileSystemEntry, path = ''): Promise<DroppedFile[]> {
            if (entry.isFile) {
                const file = await new Promise<File>((resolve, reject) => {
                    (entry as FileSystemFileEntry).file(resolve, reject);
                });
                return [{ path, file }];
            }
            if (!entry.isDirectory) return [];
            const reader = (entry as FileSystemDirectoryEntry).createReader();
            const files: DroppedFile[] = [];
            let entries: FileSystemEntry[];
            do {
                entries = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
                for (const child of entries) {
                    files.push(...await readEntryRecursively(child, path + entry.name + '/'));
                }
            } while (entries.length > 0);
            return files;
        }

        const WApplication = wrt.WApplication;
        const { BrowserWindow } = WApplication;
        const id = 'system://explorer-file-transfer/' + randomID(256);
        const channel = System.processAPIs.IPC.listen(id);
        const win = new BrowserWindow({
            x: 0,
            y: 0,
            width: 480,
            height: 250,
            fullscreenable: false,
            maximizable: false,
            snappable: false,
            resizable: false,
            mica: false,
            type: 'popup',
            title: i18n.t('desktop.transfer.title')
        }, {
            env: {
                pipe: id
            }
        });
        try {
            await win.load('C:/Winbows/SystemApps/Microhard.Winbows.FileExplorer/app/dist/FileTransfer.js');
        } catch (error) {
            channel.close();
            throw error;
        }

        let state = {
            title: i18n.t('desktop.transfer.upload'),
            current: i18n.t('desktop.transfer.unknown'),
            processed: 0,
            total: total,
            updateCurrent(current: string) {
                this.current = current;
                this.update();
            },
            updateProcessed(processed: number) {
                this.processed = processed;
                this.update();
            },
            update() {
                channel.send({
                    type: 'update',
                    data: {
                        title: this.title,
                        total: this.total,
                        current: this.current,
                        processed: this.processed
                    }
                })
            }
        };

        state.update();

        async function handleFiles(files: DroppedFile[]) {
            desktopState.fileTransfers++;
            try {
                for (const { file, path } of files) await handleFile(file, path);
            } finally {
                desktopState.fileTransfers--;
                try {
                    win.close();
                } finally {
                    channel.close();
                    if (desktopState.fileTransfers === 0) await desktopMethods.update();
                }
            }
        }

        async function writeFile(path: string, blob: Blob, exist = 0): Promise<void> {
            const ext = fsUtils.extname(path);
            const pathToCheck = exist === 0 ? path : `${path.slice(0, path.length - ext.length)} (${exist})${ext}`;
            if (await fs.exists(pathToCheck)) return writeFile(path, blob, exist + 1);
            const dir = fsUtils.dirname(pathToCheck);
            if (!await fs.exists(dir)) await fs.mkdir(dir, { recursive: true });
            await fs.writeFile(pathToCheck, blob);
        }

        async function handleFile(file: File, path: string) {
            state.updateCurrent(file.name);
            await writeFile(`${target}${path}${file.name}`, file);
            state.updateProcessed(state.processed + 1);
        }

        await handleFiles(results);
    });
}
