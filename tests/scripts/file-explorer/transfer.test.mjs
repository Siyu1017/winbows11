import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import test from 'node:test';

test('File Explorer rejects copying or moving a folder inside itself before any write', async t => {
    const source = 'C:/Documents/Folder';
    const writes = [];
    const channel = new EventEmitter();
    channel.send = () => {};
    channel.close = () => channel.emit('close');
    const apis = {
        path: path.posix,
        Localization: { t: key => key },
        IPC: { listen: () => channel },
        WApplication: {
            BrowserWindow: class {
                wrt = { alive: true, process: new EventEmitter() };
                async load() { channel.emit('data', { data: { type: 'ready' } }); }
                close() { this.wrt.process.emit('exit'); }
            }
        },
        fs: {
            stat: async () => ({ isDirectory: () => true }),
            realpath: async value => value,
            exists: async () => false,
            cp: async () => writes.push('cp'),
            rename: async () => writes.push('rename')
        },
        Explorer: { notifyTransfer: () => {} }
    };
    for (const [key, value] of Object.entries(apis)) {
        const original = Object.getOwnPropertyDescriptor(globalThis, key);
        Object.defineProperty(globalThis, key, { value, configurable: true });
        t.after(() => original ? Object.defineProperty(globalThis, key, original) : delete globalThis[key]);
    }
    const { transferFiles } = await import('../../../src/packages/system-apps/Microhard.Winbows.FileExplorer/app/src/packages/FileExplorer/transfer.js');
    for (const operation of ['copy', 'cut']) {
        for (const destination of [source, source + '/Child']) {
            const error = await transferFiles({ operation, paths: [source] }, destination);
            assert.equal(error, 'transfer.invalid');
            assert.deepEqual(writes, []);
        }
    }
})
