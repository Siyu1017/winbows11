import { FS, VFS } from '../../../src/os/fs/core/vfs.ts';
import { NodeFS } from '../../../src/os/fs/nodeFs.ts';
import { IndexedDBDriver } from '../../../src/os/fs/drivers/IndexedDBDriver.ts';
import { MemoryDriver } from '../../../src/os/fs/drivers/memoryDriver.ts';
import { initializeSystemFS } from '../../../src/os/fs/systemFs.ts';
import { detectLegacyFilesystem, hasLegacyFilesystem, migrateLegacyFilesystem } from '../../../src/os/fs/legacyMigration.ts';
import { runProfileMigrations, withProfileMigrationLock } from '../../../src/os/users/profileMigration.ts';
import { getCurrentUser, getKnownFolders } from '../../../src/os/users/userProfile.ts';
import { getProfileMigrationDirectory } from '../../../src/os/users/profileMigrationStorage.ts';
import { importLegacyProfileRecords } from '../../../src/os/users/legacyProfileImport.ts';
import ModuleManager from '../../../src/os/moduleManager.js';
import { WinbowsDebugLog } from '../../../src/os/runtime/debugLog.js';

const completed = [];
const findings = [];
const encode = text => new TextEncoder().encode(text);
const decode = data => new TextDecoder().decode(data);
const read = (fs, filename) => fs.readFile(filename, { encoding: 'utf8', noatime: true });

function check(condition, message) {
    if (!condition) throw new Error(message);
}

function finding(id, safetyPropertyHolds, evidence) {
    if (safetyPropertyHolds) completed.push(`${id} safety regression now passes`);
    else findings.push({ id, evidence });
}

async function mount(driver) {
    await driver.init();
    const vfs = new VFS(driver);
    await vfs.init();
    return new NodeFS(new FS(vfs, 'C:/', 'C'));
}

function interceptWrites(driver, intercept) {
    const transact = driver.transact.bind(driver);
    driver.transact = (mode, operation) => transact(mode, storage => {
        // MemoryDriver exposes its transaction methods on the prototype.
        const view = Object.create(storage);
        view.write = (key, bytes) => intercept(key, bytes, () => storage.write(key, bytes));
        return operation(view);
    });
    return () => { driver.transact = transact; };
}

async function rejects(operation, message) {
    try { await operation; } catch (error) { return error; }
    throw new Error(message);
}

async function auditAtomicRename() {
    const volume = { id: 'C', storeName: 'audit_atomic_rename' };
    for (const driver of [new MemoryDriver(volume), new IndexedDBDriver(volume)]) {
        const peer = driver.capabilities.persistent ? new IndexedDBDriver(volume) : driver;
        try {
            await driver.init();
            const vfs = new VFS(driver);
            await vfs.init();
            const fs = new NodeFS(new FS(vfs, 'C:/', 'C'));
            const other = peer === driver ? fs.fork() : await mount(peer);
            await fs.mkdir('/to');
            await fs.writeFile('/source', 'source');
            await fs.writeFile('/to/target', 'target');
            const source = await fs.stat('/source');
            const target = await fs.stat('/to/target');
            const events = [];
            const watcher = fs.watch('/', (event, name) => events.push([event, name]));
            const restore = interceptWrites(driver, async (key, bytes, write) => {
                await write();
                if (key === `inode:${source.ino}`) throw new Error('interrupted rename');
            });
            try {
                const failure = await rejects(fs.rename('/source', '/to/target'), 'Interrupted rename succeeded');
                check(failure.message === 'interrupted rename', 'Rename did not reach the final inode write');
            } finally {
                restore();
            }
            check(!events.length && (await other.stat('/source')).ino === source.ino &&
                (await other.stat('/to/target')).ino === target.ino &&
                await read(other, '/source') === 'source' && await read(other, '/to/target') === 'target',
                'Rename rollback changed entries, bytes or notifications');
            watcher.close();

            const root = (await fs.stat('/')).ino;
            await vfs.link(root, 'alias', target.ino);
            await fs.rename('/source', '/to/target');
            check((await other.stat('/to/target')).ino === source.ino &&
                (await other.stat('/alias')).ino === target.ino && await read(other, '/alias') === 'target',
                'Rename changed source identity or destroyed another destination link');

            const [creation, move] = await Promise.allSettled([
                other.createFile('/to/race', encode('new')),
                fs.rename('/to/target', '/to/race', { overwrite: false })
            ]);
            check(creation.status !== move.status, 'Exclusive creation and rename must have exactly one winner');
            const created = creation.status === 'fulfilled';
            check((created ? move : creation).reason.code === 'EEXIST' &&
                await read(other, '/to/race') === (created ? 'new' : 'source') &&
                await other.exists('/to/target') === created, 'Exclusive rename lost a concurrent entry');
        } finally {
            if (peer !== driver) await peer.dispose();
            await driver.dispose();
        }
    }
    completed.push('Atomic rename rollback, hard links and exclusive creation races on Memory and IndexedDB');
}

async function auditVolumeUsage() {
    const volume = { id: 'C', storeName: 'audit_volume_usage' };
    for (const driver of [new MemoryDriver(volume), new IndexedDBDriver(volume)]) {
        await driver.init();
        try {
            const vfs = new VFS(driver);
            await vfs.init();
            const fs = new NodeFS(new FS(vfs, 'C:/', 'C'));
            await vfs.mkdir('/folder/sub', { recursive: true });
            await vfs.write('/folder/item', encode('hello'));
            const root = (await fs.stat('/')).ino;
            const folder = (await fs.stat('/folder')).ino;
            const file = await fs.stat('/folder/item');
            check(file.nlink === 1, 'New file has the wrong reference count');
            const legacy = JSON.parse(decode(await driver.read(`inode:${file.ino}`)));
            await driver.write(`inode:${file.ino}`, encode(JSON.stringify({ ...legacy, links: 0 })));
            check((await fs.stat('/folder/item')).nlink === 1, 'Legacy zero count did not represent one link');
            check((await rejects(vfs.link(root, 'directory', folder), 'Linked a directory')).code === 'EPERM',
                'Directory link returned the wrong error');
            await vfs.link(root, 'alias', file.ino);
            await vfs.link(folder, 'second', file.ino);
            await vfs.link((await fs.stat('/folder/sub')).ino, 'third', file.ino);
            check((await fs.stat('/alias')).nlink === 4, 'Hard links were not counted');
            for (const operation of [
                () => fs.copyFile('/folder/item', '/alias'),
                () => fs.cp('/folder', '/folder/sub/missing/copy', { recursive: true })
            ]) {
                check((await rejects(operation(), 'Copied an entry into itself')).code === 'EINVAL',
                    'Self-copy did not report an invalid destination');
            }
            check(!await fs.exists('/folder/sub/missing'), 'Invalid copy created parent directories');
            const before = await fs.stat('/alias');
            const stop = interceptWrites(driver, async (key, bytes, write) => {
                await write();
                if (key.startsWith('data:')) throw new Error('interrupted copy');
            });
            try {
                const failure = await rejects(fs.copyFile('/alias', '/copy'), 'Interrupted copy succeeded');
                check(failure.message === 'interrupted copy', 'Copy did not reach the data write');
            } finally {
                stop();
            }
            const after = await fs.stat('/alias');
            check(!await fs.exists('/copy') && before.revision === after.revision && before.atimeMs === after.atimeMs,
                'Copy rollback left a destination or changed source metadata');
            await driver.write('data:9999', encode('orphan'));
            const { used, total } = await vfs.getCapacity();
            check(used === 5, 'Capacity counted a hard link, metadata or unreachable data');
            if (!driver.capabilities.persistent) check(total === used, 'Memory volume capacity changed');
            await vfs.write('/folder/item', encode('updated'));
            check((await vfs.getCapacity()).used === 7, 'Capacity did not reflect an updated file');
            const restore = interceptWrites(driver, async (key, bytes, write) => {
                await write();
                if (key === `inode:${file.ino}`) throw new Error('interrupted unlink');
            });
            try {
                const failure = await rejects(fs.rm('/folder', { recursive: true }), 'Interrupted deletion succeeded');
                check(failure.message === 'interrupted unlink', 'Did not reach the reference update');
            } finally {
                restore();
            }
            check((await fs.stat('/alias')).nlink === 4 && await read(fs, '/folder/sub/third') === 'updated',
                'Recursive deletion did not roll back directory entries and references');
            await fs.rm('/folder', { recursive: true });
            check((await fs.stat('/alias')).nlink === 1 && await read(fs, '/alias') === 'updated',
                'Recursive deletion broke the external link or missed an entry');
            check((await vfs.getCapacity()).used === 7, 'External link lost its data');
            await vfs.unlink(root, 'alias');
            check(!await driver.exists(`inode:${file.ino}`) && !await driver.exists(`data:${file.ino}`),
                'Last unlink left an inode or data behind');
            check((await vfs.getCapacity()).used === 0, 'Capacity did not reflect deletion');

            // Simulate a directory alias created by the old link implementation.
            await fs.mkdir('/original');
            await fs.writeFile('/original/file', 'retained');
            const id = (await fs.stat('/original')).ino;
            const inode = JSON.parse(decode(await driver.read(`inode:${id}`)));
            await driver.write(`inode:${id}`, encode(JSON.stringify({ ...inode, links: 2 })));
            await driver.write(`dir:${root}`, encode(JSON.stringify({ original: id, alias: id })));
            check((await rejects(fs.cp('/original', '/alias/new/copy', { recursive: true }), 'Copied into an alias')).code === 'EINVAL' &&
                !await fs.exists('/alias/new'), 'Directory alias allowed a recursive copy into itself');
            await fs.rm('/original', { recursive: true });
            check((await fs.stat('/alias')).nlink === 1 && await read(fs, '/alias/file') === 'retained',
                'Removing a legacy directory alias destroyed the remaining subtree');
        } finally {
            await driver.dispose();
        }
    }
    completed.push('IndexedDB and Memory hard links, recursive deletion, rollback and logical usage');
}

async function auditMountRepair() {
    const volume = { id: 'C', storeName: 'audit_mount_repair' };
    for (const driver of [new MemoryDriver(volume), new IndexedDBDriver(volume)]) {
        await driver.init();
        check((await new VFS(driver).init()).formatted, 'Empty volume was not formatted');
        const put = (key, value) => driver.write(key, encode(JSON.stringify(value)));
        const root = { first: 3, orphan: 4, last: 5 };
        const parent = { id: 3, type: 'dir', revision: 7, migration: { owner: 'test', pristine: true } };
        await put('dir:2', root);
        await put('inode:3', parent);
        await put('dir:3', { missing: 6, orphan: 4, cycle: 2 });
        await put('inode:4', { id: 4, type: 'dir' });
        await put('inode:5', { id: 5, type: 'dir' });
        await put('dir:5', []);
        const init = () => new VFS(driver).init();
        const corrupt = await rejects(init(), 'Invalid directory table was accepted');
        check(corrupt.code === 'EVFSCORRUPT', 'Invalid table did not raise corruption');
        check(decode(await driver.read('inode:3')) === JSON.stringify(parent) &&
            await driver.exists('inode:4'), 'A failed scan committed an earlier subtree repair');
        await put('dir:5', { file: 7 });
        await put('inode:7', { id: 7, type: 'file' });
        if (driver instanceof IndexedDBDriver) {
            const get = IDBObjectStore.prototype.get;
            IDBObjectStore.prototype.get = function (key) {
                const request = get.call(this, key);
                if (key === 'inode:7') this.transaction.abort();
                return request;
            };
            try {
                await rejects(init(), 'Aborted inode read succeeded');
            } finally {
                IDBObjectStore.prototype.get = get;
            }
            check(await driver.exists('inode:4') && decode(await driver.read('dir:2')) === JSON.stringify(root),
                'Aborted read committed partial repairs');
        }
        const result = await init();
        const repaired = JSON.parse(decode(await driver.read('inode:3')));
        check(result.repairedEntries === 3 && !await driver.exists('inode:4') &&
            repaired.revision === 8 && !repaired.migration.pristine, 'Incorrect dangling repair or parent revision');
        const healthy = await init();
        check(!healthy.repairedEntries && healthy.profile.directories === 3 && healthy.profile.entries === 4,
            'Repeated mount did not preserve the repaired tree');
        const vfs = new VFS(driver);
        check((await rejects(vfs.rmdir('/first', { recursive: true }), 'Deleted a cyclic directory')).code === 'ELOOP' &&
            await vfs.exists('/first/cycle/last/file'), 'Cyclic deletion did not preserve the original tree');
        if (driver instanceof IndexedDBDriver) {
            const { requests, firstResponseMs, commitWaitMs } = healthy.profile.transaction;
            check(requests.exists.count === 2 && requests.read.count === 8 && !requests.write.count &&
                !requests.delete.count && firstResponseMs >= 0 && commitWaitMs >= 0, 'Incorrect mount statistics');
            const db = await new Promise((resolve, reject) => {
                const open = indexedDB.open('winbows_fs');
                open.onsuccess = () => resolve(open.result);
                open.onerror = () => reject(open.error);
            });
            const tx = db.transaction(volume.storeName, 'readwrite');
            tx.objectStore(volume.storeName).put({ k: 'dir:5' });
            await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error); });
            db.close();
            check((await rejects(init(), 'Malformed record was treated as a missing key')).code === 'EVFSCORRUPT' &&
                await driver.exists('inode:5'), 'Malformed record caused a destructive repair');
        }
        await driver.delete('dir:2');
        check((await rejects(init(), 'Missing root table was accepted')).code === 'EVFSCORRUPT', 'Missing root was repaired');
        await driver.dispose();
    }
    completed.push('IndexedDB and Memory mount repair, metadata corruption, cycle handling and rollback');
}

async function auditIndexedDBConcurrency() {
    const volume = { id: 'C', storeName: 'audit_shared_volume' };
    const firstDriver = new IndexedDBDriver(volume);
    const secondDriver = new IndexedDBDriver(volume);
    const [first, second] = await Promise.all([mount(firstDriver), mount(secondDriver)]);
    await Promise.all([first.mkdir('C:/initial/one', { recursive: true }), second.mkdir('C:/initial/two', { recursive: true })]);
    check(await first.exists('C:/initial/one') && await first.exists('C:/initial/two'), 'Concurrent first mounts lost initialized data');
    completed.push('P0-F concurrent volume initialization and directory creation');

    const distinctDrivers = ['audit_distinct_one', 'audit_distinct_two'].map(storeName => new IndexedDBDriver({ id: 'C', storeName }));
    const distinct = await Promise.all(distinctDrivers.map(mount));
    await Promise.all(distinct.map((fs, index) => fs.writeFile('C:/separate', String(index))));
    check(await read(distinct[0], 'C:/separate') === '0' && await read(distinct[1], 'C:/separate') === '1', 'Separate volume schema initialization failed');
    const preserved = (await distinct[0].stat('C:/separate')).ino;
    await distinctDrivers[0].delete('__WINBOWS_FS__');
    const corrupted = await rejects(new VFS(distinctDrivers[0]).init(), 'Mount formatted nonempty volume after losing identifier');
    check(corrupted.code === 'EVFSCORRUPT' && decode(await distinctDrivers[0].read(`data:${preserved}`)) === '0', 'Mount erased nonempty volume data');
    await Promise.all(distinctDrivers.map(driver => driver.dispose()));
    completed.push('P0-F concurrent schema upgrades preserve independent volume stores');
    completed.push('P0-F missing filesystem identifier cannot trigger formatting of a nonempty volume');
    await first.mkdir('C:/profile');
    const directory = (await first.stat('C:/profile')).ino;
    let ordinary;
    const restore = interceptWrites(firstDriver, async (key, bytes, write) => {
        if (key === `dir:${directory}` && decode(bytes).includes('migrated.txt')) {
            // Start the other connection at the original stale-directory boundary.
            ordinary = second.writeFile('C:/profile/user.txt', 'ordinary writer data');
        }
        await write();
    });
    check(Boolean(navigator.locks), 'Web Locks are unavailable in the browser audit');
    // The migration holds its actual Web Lock; the ordinary writer uses another VFS and does not acquire that lock.
    await withProfileMigrationLock(() => first.createFile('C:/profile/migrated.txt', encode('migrated bytes')));
    check(ordinary, 'Original directory write boundary was not reached');
    await ordinary;
    restore();
    check(await read(first, 'C:/profile/migrated.txt') === 'migrated bytes', 'migration copy missing');
    const ordinaryExists = await second.exists('C:/profile/user.txt');
    finding('P0-F', ordinaryExists && await read(second, 'C:/profile/user.txt') === 'ordinary writer data',
        'Both IndexedDB writes resolved successfully while a real migration Web Lock was held, then the ordinary file disappeared from the directory table.');

    const files = Array.from({ length: 24 }, (_, index) => `C:/profile/parallel-${index}`);
    await Promise.all(files.map((file, index) => (index % 2 ? first : second).writeFile(file, String(index))));
    const inodes = await Promise.all(files.map(file => first.stat(file)));
    check(new Set(inodes.map(stat => stat.ino)).size === files.length, 'Concurrent allocation returned duplicate inodes');
    for (const [index, file] of files.entries()) check(await read(second, file) === String(index), `Lost file ${file}`);
    completed.push('P0-F 24 concurrent writes allocate distinct inodes and retain every file');

    for (const operation of ['createFile', 'open']) {
        const filename = `C:/profile/exclusive-${operation}`;
        const call = fs => operation === 'open' ? fs.open(filename, 'wx') : fs.createFile(filename, encode('exclusive'));
        const results = await Promise.allSettled([call(first), call(second)]);
        check(results.filter(result => result.status === 'fulfilled').length === 1, `${operation} allowed two creators`);
        check(results.find(result => result.status === 'rejected').reason.code === 'EEXIST', `${operation} incorrect error`);
        if (operation === 'open') await results.find(result => result.status === 'fulfilled').value.close();
    }
    completed.push('P0-I cross-mount createFile and open(wx) are exclusive');

    await first.writeFile('C:/profile/copy-source', 'copy bytes');
    await second.writeFile('C:/profile/other-source', 'other bytes');
    const copy = first.copyFile.bind(first);
    first.copyFile = async (...args) => {
        await second.writeFile('C:/profile/copy-destination', 'concurrent user bytes');
        return copy(...args);
    };
    check((await rejects(first.cp('C:/profile/copy-source', 'C:/profile/copy-destination', { force: false, errorOnExist: true }), 'cp overwrote')).code === 'EEXIST', 'cp incorrect collision error');
    check(await read(second, 'C:/profile/copy-destination') === 'concurrent user bytes', 'cp overwrote concurrent destination');
    await second.unlink('C:/profile/copy-destination');
    await first.cp('C:/profile/copy-source', 'C:/profile/copy-destination', { force: false });
    check(await read(second, 'C:/profile/copy-destination') === 'concurrent user bytes', 'cp without errorOnExist overwrote concurrent destination');
    first.copyFile = copy;
    const copies = await Promise.allSettled([
        first.copyFile('C:/profile/copy-source', 'C:/profile/race-copy', first.constants.COPYFILE_EXCL),
        second.copyFile('C:/profile/other-source', 'C:/profile/race-copy', second.constants.COPYFILE_EXCL)
    ]);
    check(copies.filter(result => result.status === 'fulfilled').length === 1, 'Two exclusive copy operations succeeded');
    check(await read(first, 'C:/profile/race-copy') === (copies[0].status === 'fulfilled' ? 'copy bytes' : 'other bytes'), 'Wrong exclusive-copy contents');
    completed.push('P0-I concurrent copyFile and forced no-overwrite cp preserve existing destination');

    const existing = 'C:/profile/metadata';
    await first.writeFile(existing, 'old');
    const inode = (await first.stat(existing)).ino;
    let concurrentWrite;
    const stop = interceptWrites(firstDriver, async (key, bytes, write) => {
        if (key === `inode:${inode}`) concurrentWrite = second.writeFile(existing, 'new longer data');
        await write();
    });
    await first.readFile(existing); // Access-time mutation while another connection starts writing.
    await concurrentWrite;
    stop();
    check(await read(first, existing) === 'new longer data' && (await first.stat(existing)).size === 15, 'Stale access update corrupted size');
    completed.push('P0-H concurrent access-time and content updates retain consistent bytes and metadata');

    const before = await first.stat(existing);
    const undo = interceptWrites(firstDriver, async (key, bytes, write) => {
        await write();
        if (key === `inode:${inode}`) throw new Error('interrupted after inode update');
    });
    await rejects(first.writeFile(existing, 'replacement'), 'Interrupted overwrite succeeded');
    undo();
    const remountedDriver = new IndexedDBDriver(volume);
    const remounted = await mount(remountedDriver);
    const after = await remounted.stat(existing);
    check(await read(remounted, existing) === 'new longer data' && after.size === before.size && after.mtimeMs === before.mtimeMs && after.atimeMs === before.atimeMs, 'Interrupted overwrite did not roll back bytes and metadata');
    completed.push('P0-H native transaction abort rolls back data and inode after persistent writes');

    const rawNext = await firstDriver.read('meta:nextInodeId');
    const next = Number(new DataView(rawNext.buffer).getBigUint64(0, true));
    for (const [name, operation] of [
        ['aborted-file', () => first.createFile('C:/profile/aborted-file', encode('new contents'))],
        ['aborted-dir', () => first.mkdir('C:/profile/aborted-dir')]
    ]) {
        const abort = interceptWrites(firstDriver, async (key, bytes, write) => {
            await write();
            if (key === `dir:${directory}` && decode(bytes).includes(name)) throw new Error('interrupted after parent link write');
        });
        await rejects(operation(), `${name} unexpectedly succeeded`);
        abort();
        check(!await second.exists(`C:/profile/${name}`), `${name} remained reachable`);
        for (const prefix of ['inode', 'dir', 'data']) check(!await secondDriver.exists(`${prefix}:${next}`), `${name} left orphan ${prefix}`);
        check(decode(await secondDriver.read('meta:nextInodeId')) === decode(rawNext), 'Allocation counter was not rolled back');
    }
    await second.writeFile('C:/profile/retry', 'retried');
    check((await first.stat('C:/profile/retry')).ino === next, 'Retry did not reuse rolled-back allocation');
    completed.push('P2-G native transaction abort after allocation and directory link leaves no orphaned records');
    await firstDriver.dispose();
    await secondDriver.dispose();
    await remountedDriver.dispose();
}

function openOldDatabase() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open('WINBOWS_STORAGE');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

async function auditOldDatabase() {
    const fs = await initializeSystemFS();
    const { IDBFS } = await import('../../../src/shared/fs.js');
    const older = IDBFS('profile-audit');
    await older.writeFile('C:/User/Documents/record.txt', new Blob(['OLD!']));
    await older.writeFile('C:/Workspace/notes.txt', new Blob(['old workspace data']));
    await fs.mkdir('C:/Workspace');
    await fs.writeFile('C:/Workspace/notes.txt', 'current workspace data');
    await new Promise(resolve => setTimeout(resolve, 150)); // legacy index persistence is debounced
    const fileTable = JSON.parse(localStorage.getItem('WINBOWS_STORAGE_$_FILETABLE_C:'));
    const blobId = fileTable['/User/Documents/record.txt']?.id;
    check(Boolean(blobId), 'Could not locate the old profile blob');
    // Simulate another tab holding the previous database open and still able to write.
    const raw = await openOldDatabase();
    const persistedOnlyBlob = 'persisted-only-test-blob';
    await new Promise((resolve, reject) => {
        const tx = raw.transaction('MAIN', 'readwrite');
        const store = tx.objectStore('MAIN');
        const legacyIndex = store.get('$_FILETABLE_C:');
        legacyIndex.onsuccess = () => {
            const index = legacyIndex.result.v;
            index['/Workspace/persisted.txt'] = { ...fileTable['/Workspace/notes.txt'], id: persistedOnlyBlob, length: 9 };
            store.put({ k: persistedOnlyBlob, v: new Blob(['persisted']) });
            store.put({ k: '$_FILETABLE_C:', v: index });
        };
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error);
    });
    let error;
    try {
        await withProfileMigrationLock(() => migrateLegacyFilesystem(fs, () => {}));
    } catch (cause) {
        error = cause;
    }
    try {
        check(error?.message?.includes('Close other Winbows tabs'), `Expected a blocked legacy archival transaction: ${error}`);
        check(await read(fs, 'C:/User/Documents/record.txt') === 'OLD!', 'initial profile import was not verified');
        finding('P0-L', await read(fs, 'C:/Workspace/notes.txt') === 'current workspace data',
            'Existing non-profile VFS file was overwritten by the older format converter before database cleanup.');
        check(await read(fs, 'C:/Workspace/notes (legacy storage).txt') === 'old workspace data', 'Conflicting legacy version was not preserved');
        check(await read(fs, 'C:/Workspace/persisted.txt') === 'persisted', 'Persisted-only legacy index entry was omitted');
        check(localStorage.getItem('WINBOWS_STORAGE_$_FILETABLE_C:') !== null, 'Blocked cleanup cleared the source index');
        await new Promise((resolve, reject) => {
            const tx = raw.transaction('MAIN', 'readwrite');
            tx.oncomplete = resolve;
            tx.onabort = tx.onerror = () => reject(tx.error);
            tx.objectStore('MAIN').put({ k: blobId, v: new Blob(['NEW!']) });
        });
    } finally {
        raw.close();
        older.quit?.();
    }
    // Opening another connection queues behind the formerly blocked upgrade.
    const retrySource = await openOldDatabase();
    const get = (db, store, key) => new Promise((resolve, reject) => {
        const request = db.transaction(store).objectStore(store).get(key);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
    const latest = await get(retrySource, 'MAIN', blobId);
    const latestBytes = await latest?.v?.text();
    retrySource.close();
    finding('P0-M', latestBytes === 'NEW!' && await read(fs, 'C:/User/Documents/record.txt') === 'OLD!',
        'A formerly blocked cleanup destroyed or retired subsequently modified source data.');
    check(await hasLegacyFilesystem(true), 'Changed legacy source disappeared from detection');

    // An incomplete target copy must leave the active legacy database intact.
    const create = fs.createFile.bind(fs);
    fs.createFile = async (filename, ...args) => {
        if (filename.includes('record (legacy storage)')) throw new Error('simulated legacy copy failure');
        return create(filename, ...args);
    };
    await rejects(migrateLegacyFilesystem(fs, () => {}), 'Failed legacy copy unexpectedly completed');
    fs.createFile = create;
    check(await hasLegacyFilesystem(true) && localStorage.getItem('WINBOWS_STORAGE_$_FILETABLE_C:') !== null, 'Incomplete import retired its source');

    const changing = await openOldDatabase();
    changing.onversionchange = () => changing.close();
    const change = await rejects(migrateLegacyFilesystem(fs, phase => {
        if (phase === 'delete') {
            const tx = changing.transaction('MAIN', 'readwrite');
            tx.objectStore('MAIN').put({ k: blobId, v: new Blob(['NEW2']) });
        }
    }), 'Concurrent source edit was not detected before retirement');
    changing.close();
    check(change.message.includes('changed during migration'), `Incorrect source-validation failure: ${change}`);
    check(await hasLegacyFilesystem(true), 'Changed source was retired before verification');
    completed.push('P0-M source modification after target verification aborts exclusive retirement');

    await migrateLegacyFilesystem(fs, () => {});
    check(await read(fs, 'C:/User/Documents/record (legacy storage).txt') === 'NEW!', 'Retry failed to import changed legacy data');
    check(await read(fs, 'C:/User/Documents/record (legacy storage 2).txt') === 'NEW2', 'Retry did not preserve the newer source version');
    const archived = await openOldDatabase();
    const archiveName = Array.from(archived.objectStoreNames).find(name => name.startsWith('__WINBOWS_ARCHIVE_'));
    check(archiveName && (await get(archived, archiveName, blobId)).v instanceof Blob, 'Verified source was not retained in the archive');
    check(await (await get(archived, archiveName, blobId)).v.text() === 'NEW2', 'Archived bytes are stale');
    check(await get(archived, 'MAIN', blobId) === undefined, 'Retired source remains active');
    archived.close();
    finding('P2-N', localStorage.getItem('WINBOWS_STORAGE_$_FILETABLE_C:') === null && !await hasLegacyFilesystem(true),
        'Verified retirement left a stale active cache or caused completed import to be detected again.');
    localStorage.setItem('WINBOWS_STORAGE_$_FILETABLE_C:', JSON.stringify(fileTable));
    check(!await hasLegacyFilesystem(true) && localStorage.getItem('WINBOWS_STORAGE_$_FILETABLE_C:') === null, 'Retirement receipt did not recover interrupted cache invalidation');
    completed.push('P2-N persisted retirement receipt recovers interrupted cache invalidation');
    completed.push('P0-L/M incomplete import retained source, retry imported the latest version, and successful retirement preserved archive bytes');
    return fs;
}

async function auditBootFailure(fs) {
    await fs.mkdir('C:/Users', { recursive: true });
    await fs.writeFile('C:/Users/Admin', 'existing obstructing file');
    await import('../../../src/os/startup/boot.js');
    const record = `${getProfileMigrationDirectory(getCurrentUser(), 1, 'legacy-profile')}/record.json`;
    const status = JSON.parse(await read(fs, record));
    check(status.status === 'failed', 'failed migration should persist failed status');
    check(await read(fs, 'C:/Users/Admin') === 'existing obstructing file', 'obstruction was overwritten');
    check(await read(fs, 'C:/User/Documents/record.txt') === 'OLD!', 'legacy source changed during failure');
    check(ModuleManager.get('System') === null, 'unsafe profile initialized after a failed migration');
    check(document.querySelector('.bsod')?.textContent.includes('migrate-user-profile'), 'crash screen lacks migration stage');
    check(WinbowsDebugLog.toNDJSON().includes('migrate-user-profile'), 'diagnostics lack migration stage');
    completed.push('Actual boot stops before System initialization on profile migration failure, preserving both files and recording the failing stage.');
}

async function withProfileVolume(name, test) {
    const options = { id: 'C', storeName: `audit_profile_${name}` };
    const drivers = [new IndexedDBDriver(options), new IndexedDBDriver(options)];
    try {
        const [first, second] = await Promise.all(drivers.map(mount));
        await test(first, second, options, drivers);
    } finally {
        await Promise.all(drivers.map(driver => driver.dispose()));
    }
}

async function auditProfileRecovery() {
    const user = getCurrentUser();
    const source = 'C:/User';
    const destination = getKnownFolders(user).UserProfile;
    const recordPath = `${getProfileMigrationDirectory(user, 1, 'legacy-profile')}/record.json`;
    const state = async fs => JSON.parse(await read(fs, recordPath));
    check((await detectLegacyFilesystem()).status === 'absent', 'Initial legacy storage absence was not confirmed');
    Object.defineProperty(indexedDB, 'databases', { configurable: true, value: async () => { throw new Error('simulated legacy detection unavailable'); } });
    try {
        check((await detectLegacyFilesystem()).status === 'unavailable', 'Legacy detection error was treated as confirmed absence');
        await rejects(hasLegacyFilesystem(true), 'Strict legacy detection accepted an unavailable source');
    } finally { delete indexedDB.databases; }
    completed.push('P1-E legacy storage detection distinguishes confirmed absence from unavailable storage');
    async function put(fs, filename, contents) {
        await fs.mkdir(filename.slice(0, filename.lastIndexOf('/')), { recursive: true });
        await fs.writeFile(filename, contents);
    }

    await withProfileVolume('consistency', async (first, other) => {
        await put(first, `${source}/same.txt`, 'before');
        await put(first, `${source}/deleted.txt`, 'original');
        const write = first.writeFile.bind(first);
        const originalStat = await other.stat(`${source}/same.txt`);
        first.writeFile = async (...args) => {
            if (args[0] === recordPath && JSON.parse(args[1]).status === 'completed') {
                await other.writeFile(`${source}/same.txt`, 'after!');
                await other.setTimestamps(`${source}/same.txt`, { atime: originalStat.atimeMs, mtime: originalStat.mtimeMs,
                    ctime: originalStat.ctimeMs, btime: originalStat.birthtimeMs }, originalStat.ino);
                await other.unlink(`${source}/deleted.txt`);
                await put(other, `${source}/late.txt`, 'late');
            }
            return write(...args);
        };
        const sourceChange = await rejects(runProfileMigrations(first), 'Concurrent source modification was marked complete');
        check(sourceChange.code === 'EBUSY' && (await state(other)).status === 'failed', `Source guard did not reject completion: ${sourceChange}`);
        first.writeFile = async (...args) => {
            if (args[0] === recordPath && JSON.parse(args[1]).status === 'completed') await other.writeFile(`${destination}/late.txt`, 'user edit');
            return write(...args);
        };
        const destinationChange = await rejects(runProfileMigrations(first), 'Concurrent destination edit was marked complete');
        check(destinationChange.code === 'EBUSY' && (await state(other)).status === 'failed', `Destination guard did not reject completion: ${destinationChange}`);
        first.writeFile = write;
        await runProfileMigrations(other);
        check((await state(first)).status === 'completed', 'Retry could not complete');
        check(await read(first, `${destination}/same (legacy).txt`) === 'after!' && await read(first, `${destination}/late (legacy).txt`) === 'late', 'Retry omitted amended source data');
        check(await read(first, `${destination}/late.txt`) === 'user edit' && await read(first, `${destination}/deleted.txt`) === 'original', 'Retry overwrote retained data');
        completed.push('P1-A persistent cross-mount source creation, deletion, same-time replacement and destination edit reject the completion transaction');
    });

    await withProfileVolume('mapping', async (first, other, options, drivers) => {
        await put(first, `${source}/tree/nested/child.txt`, 'legacy document');
        await put(first, `${destination}/tree`, 'current data');
        await put(first, `${destination}/tree (legacy)/unrelated.txt`, 'unrelated directory');
        await put(first, `${destination}/tree (legacy 2)`, 'independent file');
        const sourceTimes = { atime: 100, mtime: 200, ctime: 300, btime: 50 };
        await first.setTimestamps(`${source}/tree`, sourceTimes, (await first.stat(`${source}/tree`)).ino);
        const create = first.createFile.bind(first);
        first.createFile = async (...args) => {
            await create(...args);
            if (args[0].endsWith('/child.txt')) throw new Error('interrupted after persistent creation');
        };
        const interruption = await rejects(runProfileMigrations(first), 'Interrupted directory migration completed');
        check(interruption.message.includes('interrupted after'), `Unexpected interruption error: ${interruption}`);
        const recovered = `${destination}/tree (legacy 3)`;
        const child = `${recovered}/nested/child.txt`;
        const inode = (await other.stat(child)).ino;
        await other.unlink(`${destination}/tree (legacy 2)`);
        await put(other, `${recovered}/user.txt`, 'user content');
        const userTimes = { atime: 701, mtime: 702, ctime: 703, btime: 704 };
        await other.setTimestamps(recovered, userTimes, (await other.stat(recovered)).ino);
        await drivers[0].dispose();
        const reloadedDriver = new IndexedDBDriver(options);
        try {
            const reloaded = await mount(reloadedDriver);
            await runProfileMigrations(reloaded);
            check((await state(reloaded)).status === 'completed' && (await reloaded.stat(child)).ino === inode, 'Persisted mapping did not recover original inode');
            check(!await reloaded.exists(`${destination}/tree (legacy 2)`) && !await reloaded.exists(`${destination}/tree (legacy)/nested`), 'Retry duplicated or merged unrelated conflict directories');
            check(await read(reloaded, `${recovered}/user.txt`) === 'user content' && (await reloaded.stat(recovered)).mtimeMs === userTimes.mtime, 'Retry restored stale metadata over independent modification');
        } finally { await reloadedDriver.dispose(); }
        completed.push('P1-B/C persisted conflict intents and ownership survive remount, vacant slots and independent directory edits');
    });

    await withProfileVolume('availability', async (first, other) => {
        await runProfileMigrations(first);
        const absent = await state(first);
        check(absent.outcome === 'source-absent', 'Expected confirmed absence');
        let entered, resume;
        const reached = new Promise(resolve => { entered = resolve; });
        const gate = new Promise(resolve => { resume = resolve; });
        const rows = [{ source: `${source}/later.txt`, path: `${source}/later.txt`, isDirectory: false, isFile: true, entry: {} }];
        const importing = importLegacyProfileRecords(other, rows, async () => { entered(); await gate; return encode('arrived later'); }, () => {});
        await reached;
        try {
            const pending = await rejects(runProfileMigrations(first), 'Profile completed while an import was pending');
            check(pending.message.includes('import is not complete') && (await state(first)).outcome === 'source-absent', 'Pending import overwrote old completion');
        } finally { resume(); await importing; }
        await runProfileMigrations(first);
        const migrated = await state(other);
        check(migrated.outcome === 'migrated' && migrated.legacyImportId && await read(other, `${destination}/later.txt`) === 'arrived later', 'Later import did not reopen the migration');
        const future = JSON.stringify({ ...migrated, schemaVersion: 2, futureField: 'preserve' });
        await other.writeFile(recordPath, future);
        await rejects(runProfileMigrations(first), 'Unsupported record schema was accepted');
        check(await read(other, recordPath) === future, 'Future record was overwritten');
        completed.push('P1-D/E persistent pending import, later source arrival and unsupported future record recovery');
    });

    await withProfileVolume('claim', async (first, other) => {
        await put(first, `${source}/file.txt`, 'legacy');
        const independent = await import('../../../src/os/users/profileMigration.ts?audit-runtime=peer');
        const create = first.createFile.bind(first);
        let entered, resume;
        const reached = new Promise(resolve => { entered = resolve; });
        const gate = new Promise(resolve => { resume = resolve; });
        first.createFile = async (...args) => {
            if (args[0] === `${destination}/file.txt`) { entered(); await gate; }
            return create(...args);
        };
        Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true });
        const oldRun = runProfileMigrations(first).then(() => null, error => error);
        try {
            await reached;
            await independent.runProfileMigrations(other);
        } finally { resume(); delete navigator.locks; }
        const superseded = await oldRun;
        check(superseded?.code === 'EBUSY' && (await state(other)).status === 'completed', 'Superseded execution corrupted the completion record');
        check((await other.readdir(destination)).join() === 'file.txt' && await read(other, `${destination}/file.txt`) === 'legacy', 'Superseded execution duplicated or replaced data');
        completed.push('P0-F/P1-A without Web Locks a superseded migration cannot mutate or overwrite the winning persistent execution');
    });
}

try {
    await auditAtomicRename();
    await auditVolumeUsage();
    await auditMountRepair();
    await auditIndexedDBConcurrency();
    await auditProfileRecovery();
    const fs = await auditOldDatabase();
    await auditBootFailure(fs);
    window.userProfileTestResult = { completed, findings };
} catch (error) {
    window.userProfileTestResult = { error: error.stack ?? String(error), completed, findings };
}
