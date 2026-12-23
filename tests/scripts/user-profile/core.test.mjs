import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import ts from 'typescript';

// Project TypeScript imports use bundler resolution and some implicit type-only imports.
// Transpile them in the test process using the same TypeScript compiler as the build.
registerHooks({
    resolve(specifier, context, nextResolve) {
        try {
            return nextResolve(specifier, context);
        } catch (error) {
            if (error.code !== 'ERR_MODULE_NOT_FOUND' || !specifier.startsWith('.') || /\.[a-z]+$/i.test(specifier)) throw error;
            return nextResolve(`${specifier}.ts`, context);
        }
    },
    load(url, context, nextLoad) {
        if (!url.endsWith('.ts')) return nextLoad(url, context);
        const source = readFileSync(new URL(url), 'utf8');
        return { format: 'module', shortCircuit: true, source: ts.transpileModule(source, {
            compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext }
        }).outputText };
    }
});

const { getCurrentUser, getKnownFolders, initializeUserProfile, resolveBundledProfilePath } = await import('../../../src/os/users/userProfile.ts');
const { generateEnv } = await import('../../../src/os/users/environment.ts');
const { FS, VFS } = await import('../../../src/os/fs/core/vfs.ts');
const { NodeFS } = await import('../../../src/os/fs/nodeFs.ts');
const { MemoryDriver } = await import('../../../src/os/fs/drivers/memoryDriver.ts');
const { runProfileMigrations } = await import('../../../src/os/users/profileMigration.ts');
const { getProfileMigrationDirectory } = await import('../../../src/os/users/profileMigrationStorage.ts');
const { importLegacyProfileRecords } = await import('../../../src/os/users/legacyProfileImport.ts');

const account = { id: 'account-2', username: 'Alice', displayName: 'Alice Example', profilePath: 'C:/Profiles/Stable Title' };

async function filesystem(driver = new MemoryDriver({ id: 'C' })) {
    await driver.init();
    const vfs = new VFS(driver);
    await vfs.init();
    return new NodeFS(new FS(vfs, 'C:/', 'C'));
}

test('default and alternate account paths and environment are independent of login and display names', () => {
    assert.equal(getCurrentUser().username, 'Admin');
    assert.equal(getCurrentUser().displayName, 'Admin');
    assert.equal(getKnownFolders().UserProfile, 'C:/Users/Admin');
    const profile = account.profilePath;
    const folders = getKnownFolders(account);
    assert.deepEqual(folders, {
        UserProfile: profile, Desktop: `${profile}/Desktop`, Documents: `${profile}/Documents`,
        Downloads: `${profile}/Downloads`, Music: `${profile}/Music`, Pictures: `${profile}/Pictures`,
        Videos: `${profile}/Videos`, AppData: `${profile}/AppData/Roaming`,
        LocalAppData: `${profile}/AppData/Local`, Temp: `${profile}/AppData/Local/Temp`
    });
    const renamed = { ...account, username: 'New Login', displayName: 'New Display Name' };
    assert.deepEqual(getKnownFolders(renamed), folders);
    assert.notEqual(renamed.id, getCurrentUser().id);
    const env = generateEnv(renamed);
    assert.equal(env.USERNAME, renamed.username);
    assert.equal(env.USERPROFILE, profile);
    assert.equal(env.HOMEDRIVE, 'C:');
    assert.equal(env.HOMEPATH, '/Profiles/Stable Title');
    assert.equal(env.APPDATA, folders.AppData);
    assert.equal(env.LOCALAPPDATA, folders.LocalAppData);
    assert.equal(env.TEMP, folders.Temp);
    assert.equal(env.TMP, folders.Temp);
    assert.equal(env.SystemRoot, 'C:/Winbows');
    assert.equal(env.ProgramData, 'C:/ProgramData');
    const otherDrive = generateEnv({ ...renamed, profilePath: 'D:/Homes/Stable Title' });
    assert.equal(otherDrive.HOMEDRIVE, 'D:');
    assert.equal(otherDrive.HOMEPATH, '/Homes/Stable Title');
    assert.equal(otherDrive.SystemDrive, 'C:');
    assert.throws(() => getKnownFolders({ ...account, profilePath: 'relative' }), TypeError);
});

test('initialization on the VFS preserves existing data in both profile locations', async () => {
    const fs = await filesystem();
    await fs.mkdir('C:/User/Documents', { recursive: true });
    await fs.writeFile('C:/User/Documents/legacy.txt', 'legacy');
    const folders = getKnownFolders(account);
    await fs.mkdir(folders.Documents, { recursive: true });
    const existing = `${folders.Documents}/existing.txt`;
    await fs.writeFile(existing, 'existing');
    await initializeUserProfile(fs);
    await initializeUserProfile(fs, account);
    await initializeUserProfile(fs, account);
    for (const folder of [...Object.values(getKnownFolders()), ...Object.values(folders)]) {
        assert.ok((await fs.stat(folder)).isDirectory(), folder);
    }
    assert.equal(await fs.readFile(existing, 'utf8'), 'existing');
    assert.equal(await fs.readFile('C:/User/Documents/legacy.txt', 'utf8'), 'legacy');
    assert.equal(await fs.exists(`${getKnownFolders().Documents}/legacy.txt`), false);
});

test('partial initialization preserves a conflicting file and can retry safely after resolution', async () => {
    const fs = await filesystem();
    await fs.mkdir(account.profilePath, { recursive: true });
    const collision = `${account.profilePath}/Downloads`;
    await fs.writeFile(collision, 'conflict');
    await assert.rejects(initializeUserProfile(fs, account));
    assert.equal(await fs.readFile(collision, 'utf8'), 'conflict');
    await fs.rm(collision);
    await initializeUserProfile(fs, account);
    assert.ok((await fs.stat(collision)).isDirectory());
});

test('bundled user resources resolve to the configured profile and system paths retain their destination', () => {
    assert.equal(resolveBundledProfilePath('C:/User/Documents/example.wrt'), 'C:/Users/Admin/Documents/example.wrt');
    assert.equal(resolveBundledProfilePath('C:/User/Documents/example.wrt', account), `${account.profilePath}/Documents/example.wrt`);
    assert.equal(resolveBundledProfilePath('C:/Winbows/System32/file.wrt', account), null);
    assert.throws(() => resolveBundledProfilePath('C:/User/../invalid.txt', account), TypeError);
    assert.throws(() => resolveBundledProfilePath('C:/User/..\\invalid.txt', account), TypeError);
});

const legacy = 'C:/User';
const canonical = getKnownFolders().UserProfile;
const migrationDirectory = getProfileMigrationDirectory(getCurrentUser(), 1, 'legacy-profile');
const migrationRecord = `${migrationDirectory}/record.json`;
const timeMetadata = { atime: 12345, mtime: 23456, ctime: 34567, btime: 4567 };
const encoder = new TextEncoder();

async function contents(fs, filename) {
    return fs.readFile(filename, { encoding: 'utf8', noatime: true });
}

async function record(fs) {
    return JSON.parse(await contents(fs, migrationRecord));
}

async function writeLegacy(fs, file, text) {
    await fs.mkdir(`${legacy}/${file.slice(0, Math.max(0, file.lastIndexOf('/')))}`, { recursive: true });
    await fs.writeFile(`${legacy}/${file}`, text);
}

async function assertTimes(fs, filename, expected) {
    const stat = await fs.stat(filename);
    assert.deepEqual({ atime: stat.atimeMs, mtime: stat.mtimeMs, ctime: stat.ctimeMs, btime: stat.birthtimeMs }, expected, filename);
}

test('migration copies the entire legacy profile, including hidden, binary and empty entries, preserving timestamps', async () => {
    const fs = await filesystem();
    await fs.mkdir(`${legacy}/custom/nested/empty`, { recursive: true });
    await fs.createFile(`${legacy}/custom/nested/.hidden`, Uint8Array.of(0, 255, 7, 0), timeMetadata);
    await fs.createFile(`${legacy}/empty.txt`, new Uint8Array(), timeMetadata);
    await fs.createFile(`${legacy}/custom/root.txt`, encoder.encode('content'), timeMetadata);
    for (const directory of [legacy, `${legacy}/custom`, `${legacy}/custom/nested`, `${legacy}/custom/nested/empty`]) {
        await fs.setTimestamps(directory, timeMetadata, (await fs.stat(directory)).ino);
    }
    await fs.mkdir('C:/Unrelated', { recursive: true });
    await fs.writeFile('C:/Unrelated/system.txt', 'unrelated');
    const statuses = [];
    await runProfileMigrations(fs, getCurrentUser(), status => statuses.push(status.status));
    assert.ok(statuses.includes('verifying'));
    assert.equal(statuses.at(-1), 'completed');
    assert.equal((await fs.stat(`${canonical}/custom/nested/empty`)).isDirectory(), true);
    for (const root of [legacy, canonical]) {
        assert.deepEqual(await fs.readFile(`${root}/custom/nested/.hidden`, { noatime: true }), Uint8Array.of(0, 255, 7, 0));
        assert.deepEqual(await fs.readFile(`${root}/empty.txt`, { noatime: true }), new Uint8Array());
        assert.equal(await contents(fs, `${root}/custom/root.txt`), 'content');
        for (const relative of ['', '/custom', '/custom/nested', '/custom/nested/empty', '/custom/nested/.hidden', '/empty.txt', '/custom/root.txt']) {
            await assertTimes(fs, root + relative, timeMetadata);
        }
    }
    assert.equal(await contents(fs, 'C:/Unrelated/system.txt'), 'unrelated');
    assert.equal(await fs.exists(`${canonical}/Unrelated`), false);
    const completed = await record(fs);
    assert.equal(completed.status, 'completed');
    assert.equal(completed.version, 1);
    assert.equal(completed.accountId, getCurrentUser().id);
    assert.equal(completed.entryCount, 7);
    assert.ok(completed.entries.every(entry => entry.verified && entry.metadataPreserved));
});

test('migration records missing legacy root only once and applies only to the legacy account', async () => {
    const fs = await filesystem();
    const statuses = [];
    await runProfileMigrations(fs, account, status => statuses.push(status.status));
    assert.deepEqual(statuses, ['not-applicable']);
    assert.equal(await fs.exists(migrationRecord), false);
    await runProfileMigrations(fs);
    const first = await record(fs);
    assert.equal(first.outcome, 'source-absent');
    await writeLegacy(fs, 'late.txt', 'created after migration');
    await runProfileMigrations(fs, getCurrentUser(), status => statuses.push(status.status));
    assert.equal(statuses.at(-1), 'already-completed');
    assert.deepEqual(await record(fs), first);
    assert.equal(await fs.exists(`${canonical}/late.txt`), false);
});

test('migration resolves identical files, numbered and nested conflicts, file/directory conflicts and reserved Known Folders', async () => {
    const fs = await filesystem();
    await writeLegacy(fs, 'same.txt', 'same contents');
    await writeLegacy(fs, 'different.txt', 'original');
    await writeLegacy(fs, 'different (legacy).txt', 'real sibling');
    await writeLegacy(fs, 'tree/child.txt', 'original child');
    await writeLegacy(fs, 'dir-conflict/nested/file.txt', 'nested');
    await writeLegacy(fs, 'file-conflict', 'file content');
    await writeLegacy(fs, 'Downloads', 'legacy file with a known folder name');
    await fs.mkdir(`${canonical}/tree`, { recursive: true });
    await fs.mkdir(`${canonical}/file-conflict`, { recursive: true });
    await fs.writeFile(`${canonical}/same.txt`, 'same contents');
    await fs.writeFile(`${canonical}/different.txt`, 'new version');
    await fs.writeFile(`${canonical}/different (legacy 2).txt`, 'unrelated conflict');
    await fs.writeFile(`${canonical}/tree/child.txt`, 'new child');
    await fs.writeFile(`${canonical}/dir-conflict`, 'destination file');
    await fs.writeFile(`${canonical}/file-conflict/keep.txt`, 'destination directory');
    const originalIno = (await fs.stat(`${canonical}/same.txt`)).ino;
    await runProfileMigrations(fs);
    await initializeUserProfile(fs);
    assert.equal((await fs.stat(`${canonical}/same.txt`)).ino, originalIno);
    for (const [relative, expected] of Object.entries({
        'different.txt': 'new version', 'different (legacy).txt': 'real sibling', 'different (legacy 2).txt': 'unrelated conflict',
        'different (legacy 3).txt': 'original', 'tree/child.txt': 'new child', 'tree/child (legacy).txt': 'original child',
        'dir-conflict': 'destination file', 'dir-conflict (legacy)/nested/file.txt': 'nested',
        'file-conflict/keep.txt': 'destination directory', 'file-conflict (legacy)': 'file content',
        'Downloads (legacy)': 'legacy file with a known folder name'
    })) assert.equal(await contents(fs, `${canonical}/${relative}`), expected);
    assert.equal((await fs.stat(`${canonical}/Downloads`)).isDirectory(), true);
    const completed = await record(fs);
    const conflict = completed.entries.find(entry => entry.source === `${legacy}/different.txt`);
    assert.equal(conflict.destination, `${canonical}/different (legacy 3).txt`);
    assert.equal(conflict.conflict, true);
    assert.ok(completed.entries.every(entry => entry.verified));
    assert.equal(await contents(fs, `${legacy}/different.txt`), 'original');
    assert.equal(await contents(fs, `${legacy}/dir-conflict/nested/file.txt`), 'nested');
});

test('interruption after creating a conflict copy resumes without duplicating verified data and restores directory metadata', async () => {
    const fs = await filesystem();
    await writeLegacy(fs, 'tree/a.txt', 'first');
    await writeLegacy(fs, 'tree/b.txt', 'second');
    const tree = `${legacy}/tree`;
    await fs.setTimestamps(tree, timeMetadata, (await fs.stat(tree)).ino);
    await fs.mkdir(canonical, { recursive: true });
    await fs.writeFile(`${canonical}/tree`, 'existing file');
    const create = fs.createFile.bind(fs);
    fs.createFile = async (...args) => {
        await create(...args);
        if (args[0].endsWith('/a.txt')) throw new Error('simulated interrupted copy after commit');
    };
    await assert.rejects(runProfileMigrations(fs), /interrupted copy/);
    assert.equal((await record(fs)).status, 'failed');
    const conflictTree = `${canonical}/tree (legacy)`;
    assert.equal(await contents(fs, `${conflictTree}/a.txt`), 'first');
    const firstInode = (await fs.stat(`${conflictTree}/a.txt`)).ino;
    fs.createFile = create;
    await runProfileMigrations(fs);
    assert.equal((await fs.stat(`${conflictTree}/a.txt`)).ino, firstInode);
    assert.equal(await contents(fs, `${conflictTree}/b.txt`), 'second');
    assert.deepEqual((await fs.readdir(conflictTree)).sort(), ['a.txt', 'b.txt']);
    await assertTimes(fs, conflictTree, timeMetadata);
    await assertTimes(fs, tree, timeMetadata);
    assert.equal(await contents(fs, `${canonical}/tree`), 'existing file');
    assert.equal((await record(fs)).status, 'completed');
});

test('failure before file creation and a failed verification leave the migration retryable', async () => {
    const fs = await filesystem();
    await writeLegacy(fs, 'document.txt', 'source bytes');
    const create = fs.createFile.bind(fs);
    fs.createFile = async () => { throw new Error('copy failed'); };
    await assert.rejects(runProfileMigrations(fs), /copy failed/);
    assert.equal((await record(fs)).status, 'failed');
    assert.equal(await fs.exists(`${canonical}/document.txt`), false);
    fs.createFile = create;
    const read = fs.readFile.bind(fs);
    let verifying = false;
    fs.readFile = async (...args) => verifying && args[0] === `${canonical}/document.txt` ? encoder.encode('wrong bytes') : read(...args);
    await assert.rejects(runProfileMigrations(fs, getCurrentUser(), status => { if (status.status === 'verifying') verifying = true; }), /verification failed/);
    assert.equal((await record(fs)).status, 'failed');
    assert.equal(await contents(fs, `${legacy}/document.txt`), 'source bytes');
    fs.readFile = read;
    const before = (await fs.stat(`${canonical}/document.txt`)).ino;
    await runProfileMigrations(fs);
    assert.equal((await fs.stat(`${canonical}/document.txt`)).ino, before);
    assert.equal(await contents(fs, `${canonical}/document.txt`), 'source bytes');
    assert.equal((await record(fs)).status, 'completed');
});

test('missing and malformed completion metadata can be reconstructed without adding duplicate conflict copies', async () => {
    const fs = await filesystem();
    await writeLegacy(fs, 'conflict.txt', 'legacy');
    await fs.mkdir(canonical, { recursive: true });
    await fs.writeFile(`${canonical}/conflict.txt`, 'destination');
    await runProfileMigrations(fs);
    const conflict = `${canonical}/conflict (legacy).txt`;
    const ino = (await fs.stat(conflict)).ino;
    await fs.rm(migrationDirectory, { recursive: true });
    await runProfileMigrations(fs);
    await fs.writeFile(migrationRecord, '{"status":"completed"');
    await runProfileMigrations(fs);
    await fs.writeFile(migrationRecord, JSON.stringify({ status: 'completed', version: 1 }));
    await runProfileMigrations(fs);
    assert.equal((await fs.stat(conflict)).ino, ino);
    assert.deepEqual((await fs.readdir(canonical)).sort(), ['conflict (legacy).txt', 'conflict.txt']);
    assert.equal(await contents(fs, `${canonical}/conflict.txt`), 'destination');
    assert.equal(await contents(fs, conflict), 'legacy');
    const completed = await record(fs);
    await runProfileMigrations(fs);
    assert.deepEqual(await record(fs), completed);
});

test('a failed underlying VFS data write leaves no partial destination and a later attempt completes', async () => {
    class InterruptedDriver extends MemoryDriver {
        failDataWrite = false;
        async write(key, value) {
            if (this.failDataWrite && key.startsWith('data:') && new TextDecoder().decode(value) === 'personal file contents') {
                this.failDataWrite = false;
                throw new Error('simulated driver write failure');
            }
            return super.write(key, value);
        }
    }
    const driver = new InterruptedDriver({ id: 'C' });
    const fs = await filesystem(driver);
    await writeLegacy(fs, 'file.txt', 'personal file contents');
    driver.failDataWrite = true;
    await assert.rejects(runProfileMigrations(fs), /driver write failure/);
    assert.equal(await fs.exists(`${canonical}/file.txt`), false);
    assert.equal(await contents(fs, `${legacy}/file.txt`), 'personal file contents');
    assert.equal((await record(fs)).status, 'failed');
    await runProfileMigrations(fs);
    assert.equal(await contents(fs, `${canonical}/file.txt`), 'personal file contents');
    assert.equal((await record(fs)).status, 'completed');
});

test('concurrent migration calls serialize, and exclusive file creation preserves the first file', async () => {
    const fs = await filesystem();
    await writeLegacy(fs, 'file.txt', 'original');
    const statuses = [];
    await Promise.all([runProfileMigrations(fs, getCurrentUser(), status => statuses.push(status.status)),
        runProfileMigrations(fs, getCurrentUser(), status => statuses.push(status.status))]);
    assert.equal(statuses.filter(status => status === 'completed').length, 1);
    assert.equal(statuses.filter(status => status === 'already-completed').length, 1);
    const file = `${canonical}/exclusive.txt`;
    const results = await Promise.allSettled([fs.createFile(file, encoder.encode('one')), fs.createFile(file, encoder.encode('two'))]);
    assert.equal(results[0].status, 'fulfilled');
    assert.equal(results[1].status, 'rejected');
    assert.equal(results[1].reason.code, 'EEXIST');
    assert.equal(await contents(fs, file), 'one');
});

test('older storage-format import preserves conflicting profile entries before the profile migration and propagates failures', async () => {
    const fs = await filesystem();
    await writeLegacy(fs, 'Documents/conflict.txt', 'existing VFS file');
    await writeLegacy(fs, 'folder', 'existing VFS file obstructs a directory');
    const bytes = new Map([
        [`${legacy}/Documents/conflict.txt`, encoder.encode('previous storage version')],
        [`${legacy}/folder/nested.txt`, encoder.encode('previous nested file')]
    ]);
    const oldEntry = (filename, isDirectory) => ({
        source: filename + (isDirectory ? '/' : ''), path: filename, isDirectory, isFile: !isDirectory,
        entry: { createdTime: 10, changeTime: 20, lastModifiedTime: 30, length: bytes.get(filename)?.length }
    });
    const records = [oldEntry(legacy, true), oldEntry(`${legacy}/Documents`, true), oldEntry(`${legacy}/folder`, true),
        oldEntry(`${legacy}/Documents/conflict.txt`, false), oldEntry(`${legacy}/folder/nested.txt`, false)];
    await assert.rejects(importLegacyProfileRecords(fs, records, async source => {
        if (source.endsWith('nested.txt')) throw new Error('old storage read failed');
        return bytes.get(source);
    }, () => {}), /old storage read failed/);
    assert.equal(await contents(fs, `${legacy}/Documents/conflict.txt`), 'existing VFS file');
    assert.equal(await contents(fs, `${legacy}/Documents/conflict (legacy storage).txt`), 'previous storage version');
    await importLegacyProfileRecords(fs, records, async source => bytes.get(source), () => {});
    assert.equal(await contents(fs, `${legacy}/folder (legacy storage)/nested.txt`), 'previous nested file');
    assert.equal(await contents(fs, `${legacy}/folder`), 'existing VFS file obstructs a directory');
    await assertTimes(fs, `${legacy}/Documents/conflict (legacy storage).txt`, { atime: 30, mtime: 30, ctime: 20, btime: 10 });
    await runProfileMigrations(fs);
    assert.equal(await contents(fs, `${canonical}/Documents/conflict (legacy storage).txt`), 'previous storage version');
    assert.equal(await contents(fs, `${canonical}/Documents/conflict.txt`), 'existing VFS file');
    assert.equal(await contents(fs, `${canonical}/folder (legacy storage)/nested.txt`), 'previous nested file');
});
