import { appPath } from '../shared/explorer/file-system.js';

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

export async function transferFiles(clipboard, directory) {
    const moving = clipboard.operation === 'cut';
    const paths = clipboard.paths;
    const changed = new Set();
    const pipe = 'system://explorer-file-transfer/' + crypto.randomUUID();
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
                let replace = false;
                if (source === destination) {
                    if (moving) continue;
                    destination = await copyName(directory, source, stat.isFile());
                } else if (await fs.exists(destination)) {
                    const existing = await fs.stat(destination);
                    // rename removes the target before copying. cp merges existing directories.
                    const canReplace = !moving && (stat.isFile() && existing.isFile() ||
                        stat.isDirectory() && existing.isDirectory() && !(await fs.readdir(destination)).length);
                    if (cancelled) break;
                    const choice = await new Promise(resolve => {
                        respond = resolve;
                        channel.send({ type: 'conflict', data: { name, canReplace } });
                    });
                    if (choice === 'keepBoth') {
                        destination = await copyName(directory, source, stat.isFile());
                    } else if (choice === 'replace' && canReplace) {
                        replace = true;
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
                if (cancelled) break;
                changed.add(directory);
                if (moving) {
                    changed.add(parent);
                    if (stat.isDirectory()) changed.add(source);
                    await fs.rename(source, destination);
                    if (Explorer.fileClipboard.get() === current) {
                        Explorer.fileClipboard.set('cut', current.paths.filter(value => value !== source));
                        current = Explorer.fileClipboard.get();
                    }
                } else {
                    await fs.cp(source, destination, { recursive: true, force: replace && stat.isFile(), errorOnExist: true });
                }
            } catch (error) {
                console.error(error);
                errorKey = error.code === 'ENOENT' ? 'transfer.missing' : 'transfer.failed';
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
