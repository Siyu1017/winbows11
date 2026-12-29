import { appPath } from '../shared/explorer/file-system.js';
import { randomUUID } from '../../../../../../../shared/crypto/random.ts';

async function copyName(directory, source, isFile) {
    const extension = isFile ? path.extname(source) : '';
    const stem = path.basename(source, extension);
    let index = 1;
    while (true) {
        const suffix = index === 1 ? ' - Copy' : ' - Copy (' + index + ')';
        const candidate = path.join(directory, stem + suffix + extension);
        if (!await fs.exists(candidate)) return candidate;
        index++;
    }
}

async function checkFolderTarget(source, stat, destination) {
    const ancestors = new Set();
    let hasAlias = false;
    let dir = destination;
    while (true) {
        const entry = await fs.stat(dir);
        if (entry.ino === stat.ino || ancestors.has(entry.ino)) return false;
        ancestors.add(entry.ino);
        hasAlias ||= entry.nlink > 1;
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
    }
    // A legacy directory alias may enter the source below its root.
    if (hasAlias) {
        for (const entry of (await fs.snapshotTree(source)).values()) {
            if (entry.isDirectory() && ancestors.has(entry.ino)) return false;
        }
    }
    return true;
}

async function replaceItem(source, destination, stat, existing, moving, cancelled) {
    if (stat.isDirectory() !== existing.isDirectory()) return false;
    if (stat.isFile()) {
        if (moving) {
            await fs.rename(source, destination, { overwrite: true });
            // Rename succeeds without removing either name when both refer to the same inode.
            return !await fs.exists(source);
        }
        await fs.copyFile(source, destination);
        return true;
    }

    if (stat.ino === existing.ino) return false;
    if (moving) {
        try {
            await fs.rename(source, destination, { overwrite: true });
            return !await fs.exists(source);
        } catch (error) {
            if (error.code !== 'ENOTEMPTY') throw error;
        }
    }
    // Merging into a shared directory could change the source through an alias.
    if (stat.nlink > 1 || existing.nlink > 1) return false;
    return mergeDirectory(source, destination, moving, cancelled);
}

async function mergeDirectory(source, destination, moving, cancelled) {
    let complete = true;
    for (const name of await fs.readdir(source)) {
        if (cancelled()) return false;
        const from = path.join(source, name);
        const to = path.join(destination, name);
        try {
            const stat = await fs.stat(from);
            const existing = await fs.exists(to) ? await fs.stat(to) : null;
            if (cancelled()) return false;
            if (existing) {
                if (!await replaceItem(from, to, stat, existing, moving, cancelled)) complete = false;
            } else if (moving) {
                await fs.rename(from, to, { overwrite: false });
            } else if (stat.isFile()) {
                await fs.copyFile(from, to, fs.constants.COPYFILE_EXCL);
            } else if (stat.nlink > 1) {
                complete = false;
            } else {
                await fs.mkdir(to);
                if (!await mergeDirectory(from, to, false, cancelled)) complete = false;
            }
        } catch (error) {
            console.error(error);
            complete = false;
        }
    }
    if (!complete || cancelled()) return false;
    if (moving) {
        if ((await fs.readdir(source)).length || cancelled()) return false;
        await fs.rmdir(source, { recursive: false });
    }
    return true;
}

export async function transferFiles(clipboard, directory) {
    const moving = clipboard.operation === 'cut';
    const paths = clipboard.paths;
    const changed = new Set();
    const pipe = 'system://explorer-file-transfer/' + randomUUID();
    const channel = IPC.listen(pipe);
    const win = new WApplication.BrowserWindow({
        x: 0, y: 0, width: 480, height: 250, type: 'popup', theme: 'system',
        fullscreenable: false, maximizable: false, snappable: false, resizable: false, mica: false,
        title: Localization.t('transfer.title')
    }, { env: { pipe, internal: 'true' } });

    let cancelled = false;
    let respond;
    const ready = new Promise(resolve => { respond = resolve; });
    function cancel() {
        cancelled = true;
        respond?.('cancel');
    }
    let closed = false;
    channel.on('close', () => {
        closed = true;
        cancel();
    });
    channel.on('disconnect', cancel);
    channel.on('data', ({ data }) => {
        if (data.type === 'ready' || data.type === 'choice') respond?.(data.choice);
    });

    let errorKey;
    let current = clipboard;
    let processed = 0;
    try {
        await win.load(appPath('./dist/FileTransfer.js'));
        if (!win.wrt?.alive) return 'transfer.failed';
        win.wrt.process.once('exit', cancel);
        await ready;
        if (cancelled) return;
        for (const source of paths) {
            if (cancelled) break;
            const name = path.basename(source);
            const data = { operation: clipboard.operation, current: name, total: paths.length, processed };
            channel.send({ type: 'update', data });
            let destination = path.join(directory, name);
            try {
                const stat = await fs.stat(source);
                const parent = path.dirname(source);
                if (!name || !path.isAbsolute(source) || path.normalize(source) !== source ||
                    source !== await fs.realpath(source) ||
                    destination.startsWith(source + '/') || path.dirname(destination) !== directory) {
                    errorKey = 'transfer.invalid';
                    continue;
                }
                let replace;
                if (source === destination) {
                    if (moving) continue;
                    destination = await copyName(directory, source, stat.isFile());
                } else if (await fs.exists(destination)) {
                    const existing = await fs.stat(destination);
                    const canReplace = stat.isDirectory() === existing.isDirectory();
                    if (cancelled) break;
                    const choice = await new Promise(resolve => {
                        respond = resolve;
                        channel.send({
                            type: 'conflict',
                            data: {
                                name, canReplace,
                                source: path.basename(parent) || parent,
                                destination: path.basename(directory) || directory,
                                sourceIsFolder: stat.isDirectory(),
                                destinationIsFolder: existing.isDirectory()
                            }
                        });
                    });
                    if (choice === 'keepBoth') {
                        destination = await copyName(directory, source, stat.isFile());
                    } else if (choice === 'replace' && canReplace) {
                        replace = existing;
                    } else {
                        continue;
                    }
                }
                if (cancelled) break;
                if (!replace && await fs.exists(destination)) {
                    errorKey = 'transfer.exists';
                    continue;
                }
                if (!(await fs.stat(directory)).isDirectory()) {
                    errorKey = 'transfer.invalid';
                    break;
                }
                if (stat.isDirectory() && (moving || replace) &&
                    !await checkFolderTarget(source, stat, replace ? destination : directory)) {
                    errorKey = 'transfer.invalid';
                    continue;
                }
                if (replace) {
                    const [from, to] = await Promise.all([fs.stat(source), fs.stat(destination)]);
                    if (from.ino !== stat.ino || to.ino !== replace.ino) {
                        errorKey = 'transfer.exists';
                        continue;
                    }
                }
                if (cancelled) break;
                changed.add(directory);
                if (moving) {
                    changed.add(parent);
                    if (stat.isDirectory()) changed.add(source);
                }
                if (replace) {
                    const complete = await replaceItem(source, destination, stat, replace, moving, () => cancelled);
                    if (!complete) {
                        if (!cancelled) errorKey = 'transfer.failed';
                        continue;
                    }
                } else if (moving) {
                    await fs.rename(source, destination, { overwrite: false });
                } else {
                    await fs.cp(source, destination, { recursive: true, force: false, errorOnExist: true });
                }
                if (moving) {
                    if (Explorer.fileClipboard.get() === current) {
                        Explorer.fileClipboard.set('cut', current.paths.filter(value => value !== source));
                        current = Explorer.fileClipboard.get();
                    }
                }
            } catch (error) {
                console.error(error);
                errorKey = error.code === 'ENOENT' ? 'transfer.missing' :
                    error.code === 'EEXIST' ? 'transfer.exists' :
                    error.code === 'EINVAL' ? 'transfer.invalid' : 'transfer.failed';
                changed.add(path.dirname(source));
            } finally {
                processed++;
                if (!cancelled) channel.send({ type: 'update', data: { ...data, processed } });
            }
        }
        return errorKey;
    } finally {
        if (!closed) channel.close();
        if (win.wrt?.alive) win.close();
        if (changed.size) Explorer.notifyTransfer([...changed]);
    }
}
