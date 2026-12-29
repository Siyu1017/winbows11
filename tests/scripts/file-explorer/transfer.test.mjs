import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import '../user-profile/audit-test-setup.mjs';

const { FS, VFS } = await import('../../../src/os/fs/core/vfs.ts');
const { NodeFS } = await import('../../../src/os/fs/nodeFs.ts');
const { MemoryDriver } = await import('../../../src/os/fs/drivers/memoryDriver.ts');
const { default: path } = await import('../../../src/os/fs/path.ts');

async function fixture(t, choice = 'replace') {
    const driver = new MemoryDriver({ id: 'C' });
    await driver.init();
    t.after(() => driver.dispose());
    const vfs = new VFS(driver);
    await vfs.init();
    const fs = new NodeFS(new FS(vfs, 'C:/', 'C'));
    const conflicts = [];
    const progress = [];
    let clipboard;
    const channel = new EventEmitter();
    channel.send = ({ type, data }) => {
        if (type === 'update') progress.push(data.processed);
        if (type === 'conflict') {
            conflicts.push(data);
            channel.emit('data', { data: { type: 'choice', choice } });
        }
    };
    channel.close = () => channel.emit('close');
    const apis = {
        path,
        Localization: { t: key => key },
        IPC: { listen: () => channel },
        WApplication: {
            BrowserWindow: class {
                wrt = { alive: true, process: new EventEmitter() };
                async load() { channel.emit('data', { data: { type: 'ready' } }); }
                close() { this.wrt.process.emit('exit'); }
            }
        },
        fs,
        Explorer: {
            notifyTransfer: () => {},
            fileClipboard: {
                get: () => clipboard,
                set: (operation, paths) => { clipboard = paths.length ? { operation, paths } : null; }
            }
        }
    };
    for (const [key, value] of Object.entries(apis)) {
        const original = Object.getOwnPropertyDescriptor(globalThis, key);
        Object.defineProperty(globalThis, key, { value, configurable: true });
        t.after(() => original ? Object.defineProperty(globalThis, key, original) : delete globalThis[key]);
    }
    const { transferFiles } = await import('../../../src/packages/system-apps/Microhard.Winbows.FileExplorer/app/src/packages/FileExplorer/transfer.js');
    return {
        fs, vfs, conflicts, progress,
        get clipboard() { return clipboard; },
        transfer(operation, paths, directory) {
            clipboard = { operation, paths };
            return transferFiles(clipboard, directory);
        }
    };
}

test('File Explorer rejects copying or moving a folder inside itself before any write', async t => {
    const { fs, transfer } = await fixture(t);
    const source = 'C:/Documents/Folder';
    await fs.mkdir(source, { recursive: true });
    const writes = ['cp', 'rename'].map(method => t.mock.method(fs, method));
    for (const operation of ['copy', 'cut']) {
        for (const destination of [source, source + '/Child']) {
            const error = await transfer(operation, [source], destination);
            assert.equal(error, 'transfer.invalid');
            assert.ok(writes.every(write => write.mock.callCount() === 0));
        }
    }
});

test('Replace merges once, continues past type conflicts and retains partial cuts', async t => {
    const env = await fixture(t);
    const { fs } = env;
    const source = 'C:/from/dir';
    const target = 'C:/to/dir';
    await fs.mkdir(source + '/nested', { recursive: true });
    await fs.mkdir(target + '/nested', { recursive: true });
    await fs.writeFile(source + '/blocked', 'source');
    await fs.mkdir(target + '/blocked');
    await fs.writeFile(source + '/nested/changed', 'new');
    await fs.writeFile(target + '/nested/changed', 'old');
    await fs.writeFile(target + '/extra', 'keep');
    await fs.writeFile('C:/from/next', 'next');
    const ino = (await fs.stat(source + '/nested/changed')).ino;
    assert.equal(await env.transfer('cut', [source, 'C:/from/next'], 'C:/to'), 'transfer.failed');
    assert.deepEqual(env.conflicts, [{
        name: 'dir', canReplace: true, source: 'from', destination: 'to',
        sourceIsFolder: true, destinationIsFolder: true
    }]);
    assert.deepEqual(env.progress, [0, 1, 1, 2]);
    assert.deepEqual(env.clipboard.paths, [source]);
    assert.deepEqual(await fs.readdir(source), ['blocked']);
    assert.equal(await fs.readFile(source + '/blocked', 'utf8'), 'source');
    assert.ok((await fs.stat(target + '/blocked')).isDirectory());
    assert.equal((await fs.stat(target + '/nested/changed')).ino, ino);
    assert.equal(await fs.readFile(target + '/extra', 'utf8'), 'keep');
    assert.equal(await fs.readFile('C:/to/next', 'utf8'), 'next');
});

test('Rename no-op preserves both names and the Cut clipboard', async t => {
    const env = await fixture(t);
    const { fs, vfs } = env;
    await fs.mkdir('/from');
    await fs.mkdir('/to');
    await fs.writeFile('/from/file', 'linked');
    const { ino } = await fs.stat('/from/file');
    await vfs.link((await fs.stat('/to')).ino, 'file', ino);
    await env.transfer('cut', ['C:/from/file'], 'C:/to');
    assert.deepEqual(env.clipboard.paths, ['C:/from/file']);
    assert.equal((await fs.stat('/from/file')).nlink, 2);
    assert.equal((await fs.stat('/to/file')).ino, ino);
});

test('Keep Both never overwrites a name created after the availability check', async t => {
    const env = await fixture(t, 'keepBoth');
    const { fs } = env;
    await fs.mkdir('/from');
    await fs.mkdir('/to');
    await fs.writeFile('/from/item.txt', 'source');
    await fs.writeFile('/to/item.txt', 'original');
    const rename = fs.rename.bind(fs);
    t.mock.method(console, 'error', () => {});
    t.mock.method(fs, 'rename', async (from, to, options) => {
        await fs.writeFile(to, 'concurrent');
        return rename(from, to, options);
    });
    assert.equal(await env.transfer('cut', ['C:/from/item.txt'], 'C:/to'), 'transfer.exists');
    assert.equal(await fs.readFile('/to/item - Copy.txt', 'utf8'), 'concurrent');
    assert.deepEqual(env.clipboard.paths, ['C:/from/item.txt']);
});

test('Move merge preserves an item added after the source was checked for emptiness', async t => {
    const env = await fixture(t);
    const { fs } = env;
    await fs.mkdir('/from/dir', { recursive: true });
    await fs.mkdir('/to/dir', { recursive: true });
    await fs.writeFile('/from/dir/moved', 'source');
    await fs.writeFile('/to/dir/extra', 'target');
    const rmdir = fs.rmdir.bind(fs);
    t.mock.method(fs, 'rmdir', async (folder, options) => {
        await fs.writeFile(folder + '/late', 'concurrent');
        return rmdir(folder, options);
    });
    t.mock.method(console, 'error', () => {});
    assert.equal(await env.transfer('cut', ['C:/from/dir'], 'C:/to'), 'transfer.failed');
    assert.equal(await fs.readFile('/from/dir/late', 'utf8'), 'concurrent');
    assert.equal(await fs.readFile('/to/dir/moved', 'utf8'), 'source');
    assert.deepEqual(env.clipboard.paths, ['C:/from/dir']);
});
