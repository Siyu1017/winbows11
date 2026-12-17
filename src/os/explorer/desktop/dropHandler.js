import i18n from "../../i18n/i18n.ts";
import { randomID } from "../../../shared/utils.ts";
import fsUtils from "../../fs/path.ts";

export default function DropHandler(ctx, parameters) {
    const target = 'C:/User/Desktop/';
    const dropZone = parameters.dropZone;
    const { wrt, fs, System, dekstopState, desktopMethods } = ctx;

    let checked = false;
    let allowed = false;

    function checkType(event) {
        const items = event.dataTransfer.items;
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

        if (allowed == false) return;
        allowed == false;

        async function hashURL(url) {
            return crypto.subtle.digest('SHA-256', new TextEncoder().encode(url)).then(buf =>
                Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('')
            );
        }

        const items = e.dataTransfer.items;
        const promises = [];

        for (const item of items) {
            const entry = item.webkitGetAsEntry?.();
            if (entry) {
                promises.push(readEntryRecursively(entry, ''));
            } else if (item.kind === 'string' && item.type === 'text/uri-list') {
                // URL
                promises.push(new Promise((resolve, reject) => {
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

        async function readEntryRecursively(entry, path = '') {
            return new Promise(async (resolve, reject) => {
                if (entry.isFile) {
                    entry.file(file => {
                        resolve({ path: path, file });
                    });
                } else if (entry.isDirectory) {
                    const reader = entry.createReader();
                    reader.readEntries(async entries => {
                        const promises = entries.map(e => readEntryRecursively(e, path + entry.name + '/'));
                        const results = await Promise.all(promises);
                        resolve(results.flat());
                    });
                }
            })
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
        await win.load('C:/Winbows/SystemApps/Microhard.Winbows.FileExplorer/app/dist/FileTransfer.js');

        let state = {
            title: i18n.t('desktop.transfer.upload'),
            current: i18n.t('desktop.transfer.unknown'),
            processed: 0,
            total: total,
            updateCurrent(current) {
                this.current = current;
                this.update();
            },
            updateProcessed(processed) {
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

        async function handleFiles(files) {
            dekstopState.fileTransfers++;
            for (const file of files) {
                await handleFile(file instanceof File ? file : file.file, file.path);
            }
            dekstopState.fileTransfers--;
            win.close();
            if (dekstopState.fileTransfers === 0) {
                desktopMethods.update();
            }
        }

        async function writeFile(path, blob, exist = 0) {
            return new Promise(async function (resolve, reject) {
                let pathToCheck = path;
                const ext = fsUtils.extname(path);
                if (exist != 0) {
                    pathToCheck = `${path.substring(0, path.length - (ext.length + 1))} (${exist})${ext ? '.' + ext : ''}`;
                }
                if (await fs.exists(pathToCheck) == false) {
                    const dir = fsUtils.dirname(pathToCheck);
                    if (await fs.exists(dir) == false) {
                        await fs.mkdir(dir, { recursive: true })
                    }
                    await fs.writeFile(pathToCheck, blob).then(() => {
                        resolve();
                    })
                } else {
                    resolve(await writeFile(path, blob, exist + 1));
                }
            });
        }

        function handleFile(file, path) {
            return new Promise(function (resolve, reject) {
                state.updateCurrent(file.name);

                const filePath = (path || '') + file.name;
                const reader = new FileReader();
                reader.onload = async function (event) {
                    const arrayBuffer = event.target.result;
                    const blob = new Blob([arrayBuffer], { type: file.type });
                    const fullPath = `${target}${filePath}`;
                    writeFile(fullPath, blob).then(() => {
                        state.updateProcessed(state.processed + 1);
                        resolve();
                    });
                };
                reader.readAsArrayBuffer(file);
            });
        }

        handleFiles(results);
    });
}
