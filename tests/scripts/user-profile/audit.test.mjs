import './audit-test-setup.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { FS, VFS } = await import('../../../src/os/fs/core/vfs.ts');
const { NodeFS } = await import('../../../src/os/fs/nodeFs.ts');
const { MemoryDriver } = await import('../../../src/os/fs/drivers/memoryDriver.ts');
const { runProfileMigrations, upgradeProfileRecordSchema } = await import('../../../src/os/users/profileMigration.ts');
const { getCurrentUser, getKnownFolders, resolveBundledProfilePath } = await import('../../../src/os/users/userProfile.ts');
const { getProfileMigrationDirectory } = await import('../../../src/os/users/profileMigrationStorage.ts');
const { importLegacyProfileRecords, importLegacyStorageRecords } = await import('../../../src/os/users/legacyProfileImport.ts');

const user = getCurrentUser();
const source = 'C:/User';
const target = getKnownFolders(user).UserProfile;
const metadata = `${getProfileMigrationDirectory(user, 1, 'legacy-profile')}/record.json`;
const time = { atime: 10000, mtime: 20000, ctime: 30000, btime: 4000 };
const encode = value => new TextEncoder().encode(value);
const decode = value => new TextDecoder().decode(value);

async function mount(driver) {
    const vfs = new VFS(driver);
    await vfs.init();
    return new NodeFS(new FS(vfs, 'C:/', 'C'));
}

async function fixture(driver = new MemoryDriver({ id: 'C' })) {
    await driver.init();
    const fs = await mount(driver);
    return { fs, driver };
}

async function put(fs, filename, text) {
    await fs.mkdir(filename.slice(0, filename.lastIndexOf('/')), { recursive: true });
    await fs.writeFile(filename, text);
}

const read = (fs, filename) => fs.readFile(filename, { encoding: 'utf8', noatime: true });
const record = async fs => JSON.parse(await read(fs, metadata));

function interruptOnce(fs, method, matches, boundary) {
    const original = fs[method].bind(fs);
    let fired = false;
    fs[method] = async (...args) => {
        if (fired || !matches(args)) return original(...args);
        fired = true;
        if (boundary === 'after') await original(...args);
        throw new Error(`audit interruption at ${method} (${boundary})`);
    };
    return () => { fs[method] = original; assert.equal(fired, true); };
}

async function conflictFixture(fs) {
    await put(fs, `${source}/tree/nested/child.txt`, 'legacy document');
    await put(fs, `${target}/tree`, 'existing destination file');
    const tree = `${source}/tree`;
    await fs.setTimestamps(tree, time, (await fs.stat(tree)).ino);
}

const boundaries = [
    ['createDirectory', args => args[0] === `${target}/tree (legacy)`],
    ['createFile', args => args[0].endsWith('/child.txt')],
    ['writeFile', args => args[0].includes('/directories/')],
    ['setTimestamps', args => args[0] === `${target}/tree (legacy)`],
    ['writeFile', args => args[0] === metadata && JSON.parse(args[1]).status === 'completed']
];

for (const [method, matches] of boundaries) {
    for (const boundary of ['before', 'after']) {
        test(`recovery ${boundary} ${method} (${method === 'writeFile' ? matches.toString().includes('directories') ? 'checkpoint' : 'completion record' : 'operation'}) preserves data`, async () => {
            const { fs, driver } = await fixture();
            await conflictFixture(fs);
            const restore = interruptOnce(fs, method, matches, boundary);
            await assert.rejects(runProfileMigrations(fs), /audit interruption/);
            restore();
            // Remount the same backing store, like a browser reload.
            const resumed = await mount(driver);
            await runProfileMigrations(resumed);
            assert.equal((await record(resumed)).status, 'completed');
            assert.equal(await read(resumed, `${source}/tree/nested/child.txt`), 'legacy document');
            assert.equal(await read(resumed, `${target}/tree`), 'existing destination file');
            assert.equal(await read(resumed, `${target}/tree (legacy)/nested/child.txt`), 'legacy document');
            assert.deepEqual((await resumed.readdir(target)).sort(), ['tree', 'tree (legacy)']);
            const stat = await resumed.stat(`${target}/tree (legacy)`);
            assert.equal(stat.mtimeMs, time.mtime);
            assert.equal(stat.birthtimeMs, time.btime);
        });
    }
}

test('a verification read failure and a completion-record readback failure remain recoverable', async () => {
    const { fs, driver } = await fixture();
    await conflictFixture(fs);
    const file = `${target}/tree (legacy)/nested/child.txt`;
    const restore = interruptOnce(fs, 'readFile', args => args[0] === file, 'before');
    await assert.rejects(runProfileMigrations(fs), /audit interruption/);
    restore();

    const resumed = await mount(driver);
    const originalWrite = resumed.writeFile.bind(resumed);
    const originalRead = resumed.readFile.bind(resumed);
    let committed = false;
    resumed.writeFile = async (...args) => {
        await originalWrite(...args);
        if (args[0] === metadata && JSON.parse(args[1]).status === 'completed') committed = true;
    };
    resumed.readFile = async (...args) => {
        if (committed && args[0] === metadata) throw new Error('completion readback interrupted');
        return originalRead(...args);
    };
    await assert.rejects(runProfileMigrations(resumed), /completion readback interrupted/);
    const final = await mount(driver);
    await runProfileMigrations(final);
    assert.deepEqual(await final.readdir(`${target}/tree (legacy)/nested`), ['child.txt']);
    assert.equal(await read(final, file), 'legacy document');
    assert.equal((await record(final)).status, 'completed');
});

test('deep, numbered and source-sibling conflicts preserve all data within the case-sensitive VFS', async () => {
    const { fs } = await fixture();
    const deep = Array.from({ length: 18 }, (_, index) => `level-${index}`).join('/');
    await put(fs, `${source}/${deep}/Report.txt`, 'legacy uppercase');
    await put(fs, `${source}/${deep}/report.txt`, 'legacy lowercase');
    await put(fs, `${source}/${deep}/Report (legacy).txt`, 'actual sibling');
    await put(fs, `${target}/${deep}/Report.txt`, 'destination original');
    await put(fs, `${target}/${deep}/Report (legacy 2).txt`, 'occupied numbered name');
    await put(fs, `${target}/${deep}/report.txt`, 'destination lower');
    await runProfileMigrations(fs);
    assert.equal(await read(fs, `${target}/${deep}/Report.txt`), 'destination original');
    assert.equal(await read(fs, `${target}/${deep}/Report (legacy).txt`), 'actual sibling');
    assert.equal(await read(fs, `${target}/${deep}/Report (legacy 2).txt`), 'occupied numbered name');
    assert.equal(await read(fs, `${target}/${deep}/Report (legacy 3).txt`), 'legacy uppercase');
    assert.equal(await read(fs, `${target}/${deep}/report.txt`), 'destination lower');
    assert.equal(await read(fs, `${target}/${deep}/report (legacy).txt`), 'legacy lowercase');
    const before = (await fs.readdir(`${target}/${deep}`)).sort();
    await runProfileMigrations(fs);
    assert.deepEqual((await fs.readdir(`${target}/${deep}`)).sort(), before);
});

test('source modification before verification prevents a completion record', async () => {
    const { fs } = await fixture();
    const file = `${source}/file.txt`;
    await put(fs, file, 'old');
    const originalRead = fs.readFile.bind(fs);
    let changed = false;
    const originalCreate = fs.createFile.bind(fs);
    fs.createFile = async (...args) => {
        await originalCreate(...args);
        if (args[0] === `${target}/file.txt` && !changed) {
            changed = true;
            await fs.writeFile(file, 'longer new data');
        }
    };
    await assert.rejects(runProfileMigrations(fs), /entry changed|verification failed/);
    assert.equal((await record(fs)).status, 'failed');
    assert.equal(await originalRead(file, 'utf8'), 'longer new data');
});

// Original independent audit regressions. Every assertion must pass.
test('P1-A: refuse completion if source data changes during final verification', async () => {
    const { fs } = await fixture();
    const file = `${source}/file.txt`;
    await put(fs, file, 'old');
    const originalRead = fs.readFile.bind(fs);
    let changed = false;
    fs.readFile = async (...args) => {
        const data = await originalRead(...args);
        if (args[0] === `${target}/file.txt` && !changed) {
            changed = true;
            await fs.writeFile(file, 'new');
        }
        return data;
    };
    await runProfileMigrations(fs).catch(() => {});
    assert.equal(changed, true);
    assert.equal(await read(fs, file), 'new');
    assert.notEqual((await record(fs)).status, 'completed', 'stale destination must not be marked complete');
});

test('P1-A: a new source file during the completion-record write cannot be silently omitted', async () => {
    const { fs } = await fixture();
    await put(fs, `${source}/file.txt`, 'original');
    const write = fs.writeFile.bind(fs);
    let changed = false;
    fs.writeFile = async (...args) => {
        if (args[0] === metadata && JSON.parse(args[1]).status === 'completed' && !changed) {
            changed = true;
            await write(`${source}/late.txt`, 'late source data');
        }
        return write(...args);
    };
    await runProfileMigrations(fs).catch(() => {});
    assert.equal(changed, true);
    assert.equal(await read(fs, `${source}/late.txt`), 'late source data');
    assert.ok((await record(fs)).status !== 'completed' || await fs.exists(`${target}/late.txt`), 'completed record omitted a concurrent source file');
});

test('P1-B: a retry reuses an existing numbered copy even when the previous conflict slot becomes vacant', async () => {
    const { fs } = await fixture();
    await put(fs, `${source}/report.txt`, 'legacy');
    await put(fs, `${target}/report.txt`, 'current');
    await put(fs, `${target}/report (legacy).txt`, 'unrelated existing file');
    const restore = interruptOnce(fs, 'createFile', args => args[0] === `${target}/report (legacy 2).txt`, 'after');
    await assert.rejects(runProfileMigrations(fs), /audit interruption/);
    restore();
    await fs.rm(`${target}/report (legacy).txt`); // User removes an unrelated file between boots.
    await runProfileMigrations(fs);
    assert.equal(await read(fs, `${target}/report (legacy 2).txt`), 'legacy');
    assert.equal(await fs.exists(`${target}/report (legacy).txt`), false, 'source copy was duplicated into the now-vacant slot');
});

test('P1-B: a directory checkpoint keeps its original mapping when a lower conflict slot becomes vacant', async () => {
    const { fs } = await fixture();
    await conflictFixture(fs);
    await put(fs, `${target}/tree (legacy)`, 'independent file');
    const restore = interruptOnce(fs, 'createFile', args => args[0].endsWith('/child.txt'), 'after');
    await assert.rejects(runProfileMigrations(fs), /audit interruption/);
    restore();
    await fs.rm(`${target}/tree (legacy)`);
    await runProfileMigrations(fs);
    assert.equal(await read(fs, `${target}/tree (legacy 2)/nested/child.txt`), 'legacy document');
    assert.equal(await fs.exists(`${target}/tree (legacy)`), false, 'entire subtree duplicated into the lower slot');
});

test('P1-C: checkpoint recovery preserves timestamps of a destination directory edited by the user', async () => {
    const { fs } = await fixture();
    await conflictFixture(fs);
    const restore = interruptOnce(fs, 'createFile', args => args[0].endsWith('/child.txt'), 'after');
    await assert.rejects(runProfileMigrations(fs), /audit interruption/);
    restore();
    const directory = `${target}/tree (legacy)`;
    await put(fs, `${directory}/user-added.txt`, 'new user content');
    const modified = (await fs.stat(directory)).mtimeMs;
    await runProfileMigrations(fs);
    assert.equal(await read(fs, `${directory}/user-added.txt`), 'new user content');
    assert.equal((await fs.stat(directory)).mtimeMs, modified, 'recovery rewound destination metadata');
});

test('P1-D: unsupported future record schemas must be preserved rather than overwritten by an older implementation', async () => {
    const { fs } = await fixture();
    await put(fs, `${source}/file.txt`, 'old data');
    await runProfileMigrations(fs);
    const future = { ...await record(fs), schemaVersion: 2, futureField: 'must survive downgrade' };
    await fs.writeFile(metadata, JSON.stringify(future));
    await put(fs, `${source}/late.txt`, 'legacy source changed after migration');
    await runProfileMigrations(fs).catch(() => {});
    assert.deepEqual(await record(fs), future, 'older code overwrote future completion metadata');
    assert.equal(await fs.exists(`${target}/late.txt`), false);
});

test('P1-E: an old-storage profile imported after an absent-source record is not stranded', async () => {
    const { fs } = await fixture();
    await runProfileMigrations(fs);
    assert.equal((await record(fs)).outcome, 'source-absent');
    const oldRows = [{ source: `${source}/`, path: source, isDirectory: true, isFile: false, entry: {} },
        { source: `${source}/late.txt`, path: `${source}/late.txt`, isDirectory: false, isFile: true, entry: {} }];
    await importLegacyProfileRecords(fs, oldRows, async () => encode('late import'), () => {});
    await runProfileMigrations(fs);
    assert.equal(await read(fs, `${source}/late.txt`), 'late import');
    assert.equal(await fs.exists(`${target}/late.txt`), true, 'old data remained stranded after a previously absent source');
});

/** Pause one backing-store operation at a deterministic boundary, then let another VFS proceed. */
class PausingDriver extends MemoryDriver {
    arm(matches) {
        let entered, release;
        const reached = new Promise(resolve => { entered = resolve; });
        const resume = new Promise(resolve => { release = resolve; });
        this.pause = { matches, entered, resume };
        return { reached, release };
    }
    async write(key, bytes) {
        if (this.pause?.matches(key, bytes)) {
            const gate = this.pause;
            this.pause = null;
            gate.entered();
            await gate.resume;
        }
        return super.write(key, bytes);
    }
}

test('P0-F: exclusive migration creation cannot erase an ordinary write by another mounted VFS', async () => {
    const driver = new PausingDriver({ id: 'C' });
    const { fs: first } = await fixture(driver);
    await first.mkdir(target, { recursive: true });
    const second = await mount(driver);
    const parentInode = (await first.stat(target)).ino;
    const gate = driver.arm((key, bytes) => key === `dir:${parentInode}` && decode(bytes).includes('migrated.txt'));
    const writing = first.createFile(`${target}/migrated.txt`, encode('migrated bytes'));
    await gate.reached;
    const ordinary = second.writeFile(`${target}/user.txt`, 'other tab writes personal data');
    try {
        // A fixed implementation can serialize the second operation instead of completing it here.
        await Promise.race([ordinary, new Promise(resolve => setTimeout(resolve, 50))]);
    } finally {
        gate.release();
    }
    await Promise.all([writing, ordinary]);
    assert.equal(await read(first, `${target}/migrated.txt`), 'migrated bytes');
    assert.equal(await second.exists(`${target}/user.txt`), true, 'both operations reported success but the user file was unlinked');
});

test('P0-F: two mounted VFS instances cannot both exclusively create the same filename', async () => {
    const driver = new PausingDriver({ id: 'C' });
    const { fs: first } = await fixture(driver);
    await first.mkdir(target, { recursive: true });
    const second = await mount(driver);
    const parentInode = (await first.stat(target)).ino;
    const gate = driver.arm((key, bytes) => key === `dir:${parentInode}` && decode(bytes).includes('same.txt'));
    const filename = `${target}/same.txt`;
    const firstCreate = first.createFile(filename, encode('first'));
    await gate.reached;
    const secondCreate = second.createFile(filename, encode('second'));
    const both = Promise.allSettled([firstCreate, secondCreate]);
    try {
        await Promise.race([secondCreate.catch(() => {}), new Promise(resolve => setTimeout(resolve, 50))]);
    } finally {
        gate.release();
    }
    const result = await both;
    assert.equal(result.filter(item => item.status === 'fulfilled').length, 1, 'two exclusive creations succeeded');
    assert.equal(result.find(item => item.status === 'rejected')?.reason.code, 'EEXIST');
    assert.equal(await read(second, filename), result[0].status === 'fulfilled' ? 'first' : 'second');
});

test('P0-F: migration fallback without Web Locks excludes an independently loaded runtime', async () => {
    const driver = new PausingDriver({ id: 'C' });
    const { fs: first } = await fixture(driver);
    await put(first, `${source}/file.txt`, 'legacy document');
    await first.mkdir(target, { recursive: true });
    const second = await mount(driver);
    const parentInode = (await first.stat(target)).ino;
    const independent = await import('../../../src/os/users/profileMigration.ts?audit-runtime=second');
    const gate = driver.arm((key, bytes) => key === `dir:${parentInode}` && decode(bytes).includes('file.txt'));
    Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true });
    let secondEntered = false;
    const firstRun = runProfileMigrations(first);
    await gate.reached;
    const secondRun = independent.runProfileMigrations(second, user, status => {
        if (status.status === 'running') secondEntered = true;
    });
    try {
        await Promise.race([secondRun.catch(() => {}), new Promise(resolve => setTimeout(resolve, 50))]);
        assert.equal(secondEntered, false, 'second migration ran while the first was paused');
    } finally {
        gate.release();
        await Promise.allSettled([firstRun, secondRun]);
        delete navigator.locks;
    }
});

test('P0-F: concurrent first mounts cannot format a volume another mount already initialized', async () => {
    class PausingFormatDriver extends MemoryDriver {
        pauseFirst = true;
        async clear() {
            if (this.pauseFirst) {
                this.pauseFirst = false;
                this.entered();
                await this.resume;
            }
            return super.clear();
        }
    }
    const driver = new PausingFormatDriver({ id: 'C' });
    await driver.init();
    let release;
    const reached = new Promise(resolve => { driver.entered = resolve; });
    driver.resume = new Promise(resolve => { release = resolve; });
    const firstMount = mount(driver);
    await reached;
    const secondMount = mount(driver).then(async fs => {
        await fs.writeFile('C:/user-file.txt', 'created by the other tab');
        return fs;
    });
    try {
        await Promise.race([secondMount, new Promise(resolve => setTimeout(resolve, 50))]);
    } finally {
        release();
    }
    const [first] = await Promise.all([firstMount, secondMount]);
    assert.equal(await first.exists('C:/user-file.txt'), true, 'late format erased data acknowledged by the other mount');
});

test('P2-G: interrupted allocation rolls back unlinked file data and inode before remount', async () => {
    class InterruptedAllocationDriver extends MemoryDriver {
        async write(key, data) {
            if (key === this.failKey && decode(data).includes('large.bin')) {
                this.failKey = undefined;
                throw new Error('interrupted before linking');
            }
            return super.write(key, data);
        }
    }
    const driver = new InterruptedAllocationDriver({ id: 'C' });
    const { fs: first } = await fixture(driver);
    await put(first, `${source}/large.bin`, 'original contents');
    await first.mkdir(target, { recursive: true });
    const next = await driver.read('meta:nextInodeId');
    const orphan = Number(new DataView(next.buffer, next.byteOffset, next.byteLength).getBigUint64(0, true));
    driver.failKey = `dir:${(await first.stat(target)).ino}`;
    await assert.rejects(first.createFile(`${target}/large.bin`, encode('original contents')), /interrupted before linking/);
    assert.equal(await driver.exists(`data:${orphan}`), false);
    assert.equal(await driver.exists(`inode:${orphan}`), false);
    assert.deepEqual(await driver.read('meta:nextInodeId'), next);
    const second = await mount(driver);
    await runProfileMigrations(second);
    assert.equal(await read(second, `${target}/large.bin`), 'original contents');
});

test('P2-G: a directory-link write failure reclaims its unlinked inode and directory table', async () => {
    class FailingDirectoryDriver extends MemoryDriver {
        async write(key, data) {
            if (this.fail && key === 'dir:2' && decode(data).includes('failed')) {
                this.fail = false;
                throw new Error('directory link failed');
            }
            return super.write(key, data);
        }
    }
    const driver = new FailingDirectoryDriver({ id: 'C' });
    const { fs } = await fixture(driver);
    const next = await driver.read('meta:nextInodeId');
    const orphan = Number(new DataView(next.buffer, next.byteOffset, next.byteLength).getBigUint64(0, true));
    driver.fail = true;
    await assert.rejects(fs.createDirectory('C:/failed', time), /directory link failed/);
    assert.equal(await fs.exists('C:/failed'), false);
    assert.equal(await driver.exists(`inode:${orphan}`), false, 'unlinked directory inode leaked');
    assert.equal(await driver.exists(`dir:${orphan}`), false, 'unlinked directory table leaked');
});

test('P2-G: interrupted recursive directory removal rolls back already reclaimed records', async () => {
    const { fs, driver } = await fixture();
    await put(fs, 'C:/tree/nested/first.txt', 'first');
    await put(fs, 'C:/tree/second.txt', 'second');
    const before = [...driver._storage.keys()].sort();
    const remove = driver.delete.bind(driver);
    let deleted = 0;
    driver.delete = async key => {
        await remove(key);
        if (++deleted === 3) throw new Error('interrupted reclaim');
    };
    await assert.rejects(fs.rmdir('C:/tree', { recursive: true }), /interrupted reclaim/);
    driver.delete = remove;
    assert.deepEqual([...driver._storage.keys()].sort(), before);
    assert.equal(await read(fs, 'C:/tree/nested/first.txt'), 'first');
    assert.equal(await read(fs, 'C:/tree/second.txt'), 'second');
    await fs.rmdir('C:/tree', { recursive: true });
    assert.equal(await fs.exists('C:/tree'), false);
});

test('P0-H: ordinary reads do not restore stale inode size over a concurrent write', async () => {
    const driver = new PausingDriver({ id: 'C' });
    const { fs } = await fixture(driver);
    const file = 'C:/normal.txt';
    await fs.writeFile(file, 'a');
    const inode = (await fs.stat(file)).ino;
    const gate = driver.arm((key, bytes) => key === `inode:${inode}` && JSON.parse(decode(bytes)).size === 1);
    const reading = fs.readFile(file);
    await gate.reached;
    const writing = fs.writeFile(file, 'longer bytes');
    try {
        await Promise.race([writing, new Promise(resolve => setTimeout(resolve, 50))]);
    } finally {
        gate.release();
    }
    await Promise.all([reading, writing]);
    assert.equal(await read(fs, file), 'longer bytes');
    assert.equal((await fs.stat(file)).size, 'longer bytes'.length, 'read overwrote the committed file size');
});

test('P0-H: interrupted overwrite leaves consistent bytes and inode size on remount', async () => {
    class FailingInodeDriver extends MemoryDriver {
        async write(key, data) {
            if (key === this.failKey) {
                this.failKey = undefined;
                throw new Error('inode update interrupted');
            }
            return super.write(key, data);
        }
    }
    const driver = new FailingInodeDriver({ id: 'C' });
    const { fs } = await fixture(driver);
    const file = 'C:/existing.txt';
    await fs.writeFile(file, 'old');
    driver.failKey = `inode:${(await fs.stat(file)).ino}`;
    await assert.rejects(fs.writeFile(file, 'new longer contents'), /inode update interrupted/);
    const resumed = await mount(driver);
    const bytes = await resumed.readFile(file, { noatime: true });
    assert.equal((await resumed.stat(file)).size, bytes.length, 'failed overwrite left the persistent metadata inconsistent with its data');
});

test('P0-I: ordinary exclusive open prevents a second successful creator', async () => {
    const { fs } = await fixture();
    const results = await Promise.allSettled([fs.open('C:/exclusive.txt', 'wx'), fs.open('C:/exclusive.txt', 'wx')]);
    const handles = results.filter(result => result.status === 'fulfilled').map(result => result.value);
    await handles[0].writeFile('first creator saved data');
    if (handles[1]) await handles[1].writeFile('second creator replaced data');
    for (const handle of handles) await handle.close();
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(results.find(result => result.status === 'rejected')?.reason.code, 'EEXIST');
    assert.equal(await read(fs, 'C:/exclusive.txt'), 'first creator saved data');
});

test('P0-I: recursive-copy no-overwrite policy survives a concurrently created destination', async () => {
    const { fs } = await fixture();
    await fs.writeFile('C:/source.txt', 'copied data');
    const copyFile = fs.copyFile.bind(fs);
    fs.copyFile = async (...args) => {
        await fs.writeFile('C:/destination.txt', 'concurrent user data');
        return copyFile(...args);
    };
    await fs.cp('C:/source.txt', 'C:/destination.txt', { force: false, errorOnExist: true }).catch(() => {});
    assert.equal(await read(fs, 'C:/destination.txt'), 'concurrent user data', 'non-overwriting copy replaced a newly created file');
});

test('P1-B: a pre-existing alternate directory is not implicitly repurposed as a recovery directory', async () => {
    const { fs } = await fixture();
    await conflictFixture(fs);
    await put(fs, `${target}/tree (legacy)/unrelated.txt`, 'independent user directory');
    await runProfileMigrations(fs);
    assert.equal(await read(fs, `${target}/tree (legacy)/unrelated.txt`), 'independent user directory');
    assert.equal(await fs.exists(`${target}/tree (legacy)/nested/child.txt`), false, 'unrelated directory was merged with the incoming conflicting directory');
    assert.equal(await read(fs, `${target}/tree (legacy 2)/nested/child.txt`), 'legacy document');
});

test('P2-J: invalid disposition and negative source metadata must not count as a valid completion', async () => {
    const { fs } = await fixture();
    await put(fs, `${source}/file.txt`, 'legacy');
    await runProfileMigrations(fs);
    const corrupt = await record(fs);
    const entry = corrupt.entries.find(entry => entry.type === 'file');
    entry.disposition = 'merged';
    entry.sourceMetadata.size = -1;
    await fs.writeFile(metadata, JSON.stringify(corrupt));
    const statuses = [];
    await runProfileMigrations(fs, user, status => statuses.push(status.status)).catch(() => {});
    assert.ok(!statuses.includes('already-completed'), 'semantically invalid completion record was accepted');
});

test('P1-K: malformed legacy storage paths cannot escape the profile import root', async () => {
    const { fs } = await fixture();
    const filename = `${source}/../Unrelated/escaped.txt`;
    const entries = [{ source: filename, path: filename, isDirectory: false, isFile: true, entry: {} }];
    await importLegacyProfileRecords(fs, entries, async () => encode('unexpected file'), () => {}).catch(() => {});
    assert.equal(await fs.exists('C:/Unrelated/escaped.txt'), false, 'profile import wrote outside its root');
});

test('P3-O: a backward wall-clock adjustment does not invalidate already verified migration results', async () => {
    const { fs } = await fixture();
    await put(fs, `${source}/file.txt`, 'legacy document');
    const now = Date.now;
    try {
        await runProfileMigrations(fs, user, status => {
            if (status.status === 'verifying' && status.processed === status.total) Date.now = () => 1;
        }).catch(() => {});
    } finally {
        Date.now = now;
    }
    assert.equal(await read(fs, `${target}/file.txt`), 'legacy document');
    assert.equal((await record(fs)).status, 'completed');
    const completed = await record(fs);
    assert.ok(completed.completedAt < completed.startedAt);
    assert.ok(Number.isFinite(completed.elapsedMs) && completed.elapsedMs >= 0);
});

test('P1-A: source deletion and same-timestamp content replacement at the completion boundary are rejected', async () => {
    const { fs, driver } = await fixture();
    const other = await mount(driver);
    await put(fs, `${source}/delete.txt`, 'remove');
    await put(fs, `${source}/same.txt`, 'before');
    const write = fs.writeFile.bind(fs);
    const prior = await other.stat(`${source}/same.txt`);
    fs.writeFile = async (...args) => {
        if (args[0] === metadata && JSON.parse(args[1]).status === 'completed') {
            await other.unlink(`${source}/delete.txt`);
            await other.writeFile(`${source}/same.txt`, 'after!');
            await other.setTimestamps(`${source}/same.txt`, { atime: prior.atimeMs, mtime: prior.mtimeMs, ctime: prior.ctimeMs, btime: prior.birthtimeMs }, prior.ino);
        }
        return write(...args);
    };
    await assert.rejects(runProfileMigrations(fs), { code: 'EBUSY' });
    assert.equal((await record(other)).status, 'failed');
    fs.writeFile = write;
    await runProfileMigrations(other);
    assert.equal(await read(other, `${target}/same (legacy).txt`), 'after!');
    assert.equal(await read(other, `${target}/delete.txt`), 'remove'); // Prior copies remain recoverable.
});

test('P1-A: destination modifications after verification prevent completion', async () => {
    const { fs, driver } = await fixture();
    const other = await mount(driver);
    await put(fs, `${source}/file.txt`, 'legacy');
    const write = fs.writeFile.bind(fs);
    fs.writeFile = async (...args) => {
        if (args[0] === metadata && JSON.parse(args[1]).status === 'completed') await other.writeFile(`${target}/file.txt`, 'edited');
        return write(...args);
    };
    await assert.rejects(runProfileMigrations(fs), { code: 'EBUSY' });
    assert.equal((await record(other)).status, 'failed');
    await runProfileMigrations(other);
    assert.equal(await read(other, `${target}/file.txt`), 'edited');
    assert.equal(await read(other, `${target}/file (legacy).txt`), 'legacy');
});

test('P1-A: a transient source root during absent-source verification invalidates completion', async () => {
    const { fs, driver } = await fixture();
    const other = await mount(driver);
    const write = fs.writeFile.bind(fs);
    fs.writeFile = async (...args) => {
        if (args[0] === metadata && JSON.parse(args[1]).status === 'completed') {
            await put(other, `${source}/temporary.txt`, 'transient');
            await other.rmdir(source, { recursive: true });
        }
        return write(...args);
    };
    await assert.rejects(runProfileMigrations(fs), { code: 'EBUSY' });
    assert.equal((await record(other)).status, 'failed');
    await runProfileMigrations(other);
    assert.equal((await record(other)).outcome, 'source-absent');
});

test('P1-B/C: an unrelated directory created after the mapping intent is not adopted even with identical timestamps', async () => {
    const { fs } = await fixture();
    await conflictFixture(fs);
    const destination = `${target}/tree (legacy)`;
    const original = fs.createDirectory.bind(fs);
    fs.createDirectory = async (...args) => {
        if (args[0] === destination) {
            const folder = `${pathForRecord()}/directories`;
            const mapping = (await Promise.all((await fs.readdir(folder)).map(name => read(fs, `${folder}/${name}`).then(JSON.parse))))
                .find(item => item.destination === destination);
            assert.equal(mapping?.mode, 'create');
            await original(destination, time); // Independent writer, with matching times and no migration marker.
            throw new Error('interrupted before migration directory creation');
        }
        return original(...args);
    };
    await assert.rejects(runProfileMigrations(fs), /interrupted before migration/);
    fs.createDirectory = original;
    const inode = (await fs.stat(destination)).ino;
    await runProfileMigrations(fs);
    assert.equal((await fs.stat(destination)).ino, inode);
    assert.deepEqual(await fs.readdir(destination), []);
    assert.equal(await read(fs, `${target}/tree (legacy 2)/nested/child.txt`), 'legacy document');
});

function pathForRecord() { return getProfileMigrationDirectory(user, 1, 'legacy-profile'); }

test('P1-C: directory edits which restore the same children and timestamps still invalidate migration ownership of timestamps', async () => {
    const { fs } = await fixture();
    await conflictFixture(fs);
    const directory = `${target}/tree (legacy)`;
    const restore = interruptOnce(fs, 'createFile', args => args[0].endsWith('/child.txt'), 'after');
    await assert.rejects(runProfileMigrations(fs), /audit interruption/);
    restore();
    await put(fs, `${directory}/temporary.txt`, 'user data');
    await fs.unlink(`${directory}/temporary.txt`);
    const userTimes = { atime: 41, mtime: 42, ctime: 43, btime: 44 };
    await fs.setTimestamps(directory, userTimes, (await fs.stat(directory)).ino);
    await runProfileMigrations(fs);
    assert.equal((await fs.stat(directory)).mtimeMs, userTimes.mtime);
    assert.equal((await record(fs)).entries.find(entry => entry.destination === directory).metadataPreserved, false);
});

test('P1-D: explicit schema upgrades are independently versioned and unsupported versions fail closed', () => {
    const old = { schemaVersion: 1, version: 7, migration: 'example', entries: [] };
    const upgraded = upgradeProfileRecordSchema(old, 2, new Map([[1, value => ({ ...value, schemaVersion: 2, entryCount: value.entries.length })]]));
    assert.deepEqual(upgraded, { ...old, schemaVersion: 2, entryCount: 0 });
    assert.equal(old.schemaVersion, 1);
    assert.equal(upgraded.version, old.version);
    assert.throws(() => upgradeProfileRecordSchema({ ...old, schemaVersion: 3 }), /Unsupported/);
    assert.throws(() => upgradeProfileRecordSchema(old, 2, new Map()), /Unsupported/);
});

test('P1-D: historical schema-1 records remain compatible without changing their execution version', async () => {
    const { fs } = await fixture();
    await put(fs, `${source}/file.txt`, 'legacy');
    await runProfileMigrations(fs);
    const old = await record(fs);
    for (const key of ['legacyImportId', 'elapsedMs', 'fileCount', 'directoryCount']) delete old[key];
    await fs.writeFile(metadata, JSON.stringify(old));
    const statuses = [];
    await runProfileMigrations(fs, user, status => statuses.push(status.status));
    assert.deepEqual(statuses, ['already-completed']);
    assert.deepEqual(await record(fs), old);
});

test('P1-E: a pending import cannot finalize an absent-source migration, and a completed retry invalidates the old absence', async () => {
    const { fs } = await fixture();
    await runProfileMigrations(fs);
    const absent = await record(fs);
    const rows = [{ source: `${source}/late.txt`, path: `${source}/late.txt`, isDirectory: false, isFile: true, entry: {} }];
    await assert.rejects(importLegacyProfileRecords(fs, rows, async () => { throw new Error('source unavailable'); }, () => {}), /source unavailable/);
    await assert.rejects(runProfileMigrations(fs), /import is not complete/);
    assert.deepEqual(await record(fs), absent);
    await importLegacyProfileRecords(fs, rows, async () => encode('late'), () => {});
    await runProfileMigrations(fs);
    assert.equal(await read(fs, `${target}/late.txt`), 'late');
    assert.ok((await record(fs)).legacyImportId);
});

test('P1-K: malformed source or destination records reject the entire batch before any storage mutations', async () => {
    const entry = filename => ({ source: filename, path: filename, isDirectory: false, isFile: true, entry: {} });
    const invalid = [
        entry(`${source}/../outside.txt`), entry(`${source}/nested/../../outside.txt`), entry(`${source}/nested/./invalid.txt`),
        entry(`${source}/C:/outside.txt`), entry(`${source}//outside.txt`), entry(`${source}/nested\\..\\outside.txt`),
        entry('D:/User/outside.txt'), entry('C:/Users/AdminExtra/outside.txt'),
        { ...entry(`${source}/inside.txt`), source: 'C:/Outside/outside.txt' },
        { ...entry(`${source}/inside.txt`), lookupKey: 'C:/Outside/outside.txt' },
        { ...entry(`${source}/inside.txt`), isDirectory: true }
    ];
    for (const malformed of invalid) {
        const { fs } = await fixture();
        let reads = 0;
        await assert.rejects(importLegacyProfileRecords(fs, [entry(`${source}/valid.txt`), malformed], async () => { reads++; return encode('data'); }, () => {}), /Invalid|unsupported/i);
        assert.equal(reads, 0);
        assert.deepEqual(await fs.readdir('C:/'), []);
    }
    for (const resource of [`${source}/../escape.txt`, `${source}/folder/../../escape.txt`, `${source}/C:/escape.txt`, `${source}/folder\\..\\escape.txt`]) {
        assert.throws(() => resolveBundledProfilePath(resource), /Invalid bundled profile resource/);
    }
    const { fs } = await fixture();
    await assert.rejects(importLegacyStorageRecords(fs, [entry('C:/Workspace/valid.txt'), entry('C:/Workspace/../bad.txt')], async () => encode('data'), () => {}), /Invalid/);
    assert.deepEqual(await fs.readdir('C:/'), []);
});

test('P2-J: invalid identity, counts, verification, hierarchy and conflict names cannot prove completion', async () => {
    const { fs } = await fixture();
    await put(fs, `${source}/nested/data.txt`, 'legacy');
    await runProfileMigrations(fs);
    const mutations = [
        value => { value.accountId = 'different'; }, value => { value.migration = 'different'; }, value => { value.version = 3; },
        value => { value.fileCount++; }, value => { value.directoryCount++; }, value => { value.entryCount++; },
        value => { value.entries.at(-1).verified = false; }, value => { value.entries.at(-1).sourceMetadata.size = 1.5; },
        value => { value.entries.at(-1).destination = `${target}/nested/unrelated.txt`; value.entries.at(-1).conflict = true; },
        value => { value.entries.at(-1).destination = `${target}/../outside.txt`; },
        value => { value.entries.splice(1, 1); value.entryCount--; value.directoryCount--; },
        value => { value.entries.at(-1).conflict = true; }
    ];
    for (const mutate of mutations) {
        const invalid = await record(fs);
        mutate(invalid);
        await fs.writeFile(metadata, JSON.stringify(invalid));
        const statuses = [];
        await runProfileMigrations(fs, user, status => statuses.push(status.status));
        assert.ok(!statuses.includes('already-completed'));
        assert.equal((await record(fs)).status, 'completed');
    }
});
