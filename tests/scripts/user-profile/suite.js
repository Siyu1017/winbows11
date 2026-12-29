import ModuleManager from '../../../src/os/moduleManager.js';
import { initializeSystemFS } from '../../../src/os/fs/systemFs.ts';
import { getCurrentUser, getKnownFolders, initializeUserProfile, resolveBundledProfilePath } from '../../../src/os/users/userProfile.ts';
import { generateEnv } from '../../../src/os/users/environment.ts';
import { getProfileMigrationDirectory } from '../../../src/os/users/profileMigrationStorage.ts';

async function seedOldInstallation() {
    const fs = await initializeSystemFS();
    const profile = getKnownFolders();
    await fs.mkdir('C:/User/Documents/nested/empty', { recursive: true });
    await fs.mkdir(profile.Documents, { recursive: true });
    await fs.writeFile('C:/User/Documents/legacy.txt', 'Legacy contents');
    await fs.writeFile('C:/User/Documents/nested/.hidden', 'Hidden legacy contents');
    await fs.writeFile('C:/User/Documents/conflict.txt', 'Legacy version');
    await fs.writeFile(`${profile.Documents}/conflict.txt`, 'Current version');
    await fs.writeFile('C:/User/Downloads', 'Legacy file named Downloads');
    const { IDBFS } = await import('../../../src/shared/fs.js');
    const older = IDBFS('profile-migration-test');
    await older.writeFile('C:/User/Documents/conflict.txt', new Blob(['Older storage version']));
    older.quit?.();
}

function equal(actual, expected, label) {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
}

async function waitFor(predicate, label) {
    const deadline = performance.now() + 10000;
    while (performance.now() < deadline) {
        const result = predicate();
        if (result) return result;
        await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error(`Timed out waiting for ${label}`);
}

async function test() {
    const fs = ModuleManager.get('fs');
    const system = ModuleManager.get('System');
    const launcher = ModuleManager.get('WRTLauncher');
    const completed = [];
    const defaultUser = getCurrentUser();
    const defaults = getKnownFolders();
    equal(defaultUser.username, 'Admin', 'Default login name');
    equal(defaultUser.displayName, 'Admin', 'Default display name');
    equal(defaultUser.profilePath, 'C:/Users/Admin', 'Default profile root');
    equal(system.user.id, defaultUser.id, 'System account ID');
    equal(system.knownFolders, defaults, 'System Known Folders');
    for (const directory of Object.values(defaults)) {
        equal((await fs.stat(directory)).isDirectory(), true, `Boot directory ${directory}`);
    }
    equal(document.querySelector('.lock-screen-signin-username')?.textContent, defaultUser.displayName, 'Lock screen account display');
    completed.push('Default account and boot directory initialization');

    equal(window.installDocument === document, true, 'Installation and legacy migration stayed in the same page');
    equal(localStorage.getItem('WINBOWS_BUILD_ID'), __BUILD_ID__, 'Installed update Build ID');
    const migrationFile = `${getProfileMigrationDirectory(defaultUser, 1, 'legacy-profile')}/record.json`;
    const migration = JSON.parse(await fs.readFile(migrationFile, 'utf8'));
    equal(migration.status, 'completed', 'Persistent migration record');
    equal(await fs.readFile(`${defaults.Documents}/legacy.txt`, 'utf8'), 'Legacy contents', 'Boot migrated legacy file');
    equal(await fs.readFile(`${defaults.Documents}/nested/.hidden`, 'utf8'), 'Hidden legacy contents', 'Boot migrated hidden file');
    equal((await fs.stat(`${defaults.Documents}/nested/empty`)).isDirectory(), true, 'Boot migrated empty directory');
    equal(await fs.readFile(`${defaults.Documents}/conflict.txt`, 'utf8'), 'Current version', 'Boot preserves destination');
    equal(await fs.readFile(`${defaults.Documents}/conflict (legacy).txt`, 'utf8'), 'Legacy version', 'Boot conflict copy');
    equal(await fs.readFile(`${defaults.Documents}/conflict (legacy storage).txt`, 'utf8'), 'Older storage version', 'Previous storage conflict retained');
    equal(await fs.readFile('C:/User/Documents/conflict (legacy storage).txt', 'utf8'), 'Older storage version', 'Imported old storage source retained');
    equal(await fs.readFile(`${defaults.UserProfile}/Downloads (legacy)`, 'utf8'), 'Legacy file named Downloads', 'Known Folder conflict');
    equal(await fs.readFile('C:/User/Documents/conflict.txt', 'utf8'), 'Legacy version', 'Original source file');
    completed.push('Boot migrates existing IndexedDB profile data before Known Folders are initialized');

    const bundledExisting = `${defaults.Documents}/sdk-v1/examples/zip-folder.wrt`;
    const bundledNew = `${defaults.Documents}/sdk-v1/examples/calculator.wrt`;
    if (sessionStorage.getItem('user-profile-install-test')) {
        equal(await fs.readFile(bundledExisting, 'utf8'), 'Existing SDK example', 'Existing bundled profile file');
        const response = await fetch('/User/Documents/sdk-v1/examples/calculator.wrt');
        equal(await fs.readFile(bundledNew, 'utf8'), await response.text(), 'New bundled profile file');
        equal(await fs.exists('C:/User/Documents/sdk-v1/examples/calculator.wrt'), false, 'Legacy destination not created');
        equal(await fs.readFile('C:/User/Documents/legacy.txt', 'utf8'), 'Legacy contents', 'Legacy data after installation');
        equal(String(migration.completedAt), sessionStorage.getItem('profile-migration-completed-at'), 'Migration completion survives reload');
        equal(await fs.exists(`${defaults.Documents}/late-legacy.txt`), false, 'Completed migration is skipped');
        equal(await fs.readFile('C:/User/Documents/late-legacy.txt', 'utf8'), 'Late legacy contents', 'Late legacy remains intact');
        return ['Installer stores new resources in the canonical profile and preserves both existing files and legacy data',
            'Migration completion survives reinstall and the retained legacy profile is not migrated again'];
    }
    sessionStorage.setItem('profile-migration-completed-at', String(migration.completedAt));
    document.querySelector('.lock-screen-signin-button').click();
    await waitFor(() => document.querySelector('.start-menu-footer-profile-username')?.textContent === defaultUser.displayName, 'Start menu account display');

    const user = { id: 'profile-test-account', username: 'old-name', displayName: 'Old Name', profilePath: 'C:/Profiles/Stable Folder' };
    const folders = getKnownFolders(user);
    equal(folders, {
        UserProfile: user.profilePath,
        Desktop: `${user.profilePath}/Desktop`, Documents: `${user.profilePath}/Documents`,
        Downloads: `${user.profilePath}/Downloads`, Pictures: `${user.profilePath}/Pictures`,
        Music: `${user.profilePath}/Music`, Videos: `${user.profilePath}/Videos`,
        AppData: `${user.profilePath}/AppData/Roaming`, LocalAppData: `${user.profilePath}/AppData/Local`,
        Temp: `${user.profilePath}/AppData/Local/Temp`
    }, 'Alternate Known Folders');
    user.username = 'renamed';
    user.displayName = 'Renamed Account';
    equal(getKnownFolders(user), folders, 'Paths after username and display-name change');
    equal(generateEnv(user).USERNAME, 'renamed', 'Renamed login environment');
    equal(generateEnv(user).USERPROFILE, user.profilePath, 'Configured profile environment');
    equal(generateEnv(user).HOMEDRIVE, 'C:', 'Home drive');
    equal(generateEnv(user).HOMEPATH, '/Profiles/Stable Folder', 'Home path');
    equal(generateEnv(user).APPDATA, folders.AppData, 'Roaming application data');
    equal(generateEnv(user).LOCALAPPDATA, folders.LocalAppData, 'Local application data');
    equal(generateEnv(user).TEMP, folders.Temp, 'Temporary directory');
    equal(generateEnv(user).TMP, folders.Temp, 'Temporary directory alias');
    equal(generateEnv({ ...user, profilePath: 'D:/Profiles/Stable Folder' }).HOMEDRIVE, 'D:', 'Configured drive');
    equal(generateEnv(user).SystemRoot, 'C:/Winbows', 'System root');
    equal(generateEnv(user).ProgramData, 'C:/ProgramData', 'System program data');
    equal(resolveBundledProfilePath('C:/User/Documents/example.wrt', user), `${folders.Documents}/example.wrt`, 'Bundled resource destination');
    equal(resolveBundledProfilePath('C:/Winbows/System32/file.wrt', user), null, 'System resource destination');
    completed.push('Alternate profile, rename stability, environment and installation resource mapping');

    await initializeUserProfile(fs, user);
    const existing = `${folders.Documents}/existing.txt`;
    await fs.writeFile(existing, 'Preserve this file');
    await fs.writeFile('C:/User/Documents/late-legacy.txt', 'Late legacy contents');
    await initializeUserProfile(fs);
    await initializeUserProfile(fs, user);
    for (const directory of Object.values(folders)) {
        equal((await fs.stat(directory)).isDirectory(), true, `Alternate directory ${directory}`);
    }
    equal(await fs.readFile(existing, 'utf8'), 'Preserve this file', 'Existing profile data');
    equal(await fs.readFile('C:/User/Documents/legacy.txt', 'utf8'), 'Legacy contents', 'Legacy profile data');
    equal(await fs.readFile(`${defaults.Documents}/legacy.txt`, 'utf8'), 'Legacy contents', 'Previously migrated file preserved');

    const partial = { ...user, id: 'partial-profile', profilePath: 'C:/Profiles/Partial' };
    const collision = `${partial.profilePath}/Downloads`;
    await fs.mkdir(partial.profilePath, { recursive: true });
    await fs.writeFile(collision, 'Existing file');
    let failure;
    try { await initializeUserProfile(fs, partial); } catch (error) { failure = error; }
    equal(Boolean(failure), true, 'Directory/file conflict reported');
    equal(await fs.readFile(collision, 'utf8'), 'Existing file', 'Conflicting file preserved');
    await fs.rm(collision);
    await initializeUserProfile(fs, partial);
    equal((await fs.stat(collision)).isDirectory(), true, 'Partial initialization retry');
    completed.push('Idempotent directory creation, data preservation and partial failure recovery');

    const source = `return { id: process.user.id, username: process.user.username, profile: process.user.profilePath,
        alias: process.user.profile, known: process.knownFolders, env: { ...process.env } };`;
    const defaultRun = await launcher.executeSource({ code: source });
    equal(defaultRun.exitCode, 0, 'Default WRT execution');
    equal(defaultRun.evaluation.env.USERPROFILE, defaults.UserProfile, 'Default WRT profile');
    const alternate = await launcher.executeSource({ code: source, user, env: { USERPROFILE: 'explicit override', EXTRA: 'test' } });
    equal(alternate.exitCode, 0, 'Alternate WRT execution');
    equal(alternate.evaluation.id, user.id, 'WRT account ID');
    equal(alternate.evaluation.profile, user.profilePath, 'WRT configured profile');
    equal(alternate.evaluation.alias, user.profilePath, 'WRT legacy profile property');
    equal(alternate.evaluation.known, folders, 'WRT Known Folders');
    equal(alternate.evaluation.env.USERPROFILE, 'explicit override', 'WRT override');
    equal(alternate.evaluation.env.USERNAME, user.username, 'WRT login environment');
    equal(alternate.evaluation.env.EXTRA, 'test', 'WRT additional environment');

    const childPath = `${folders.Temp}/child.wrt`;
    await fs.writeFile(childPath, `process.stdout.write(JSON.stringify({ id: process.user.id,
        known: process.knownFolders, profile: process.env.USERPROFILE, name: process.env.USERNAME,
        extra: process.env.EXTRA, appData: process.env.APPDATA }));`);
    const parent = await launcher.executeSource({ user, env: { EXTRA: 'parent value' }, code: `
        const { execFile } = await requireAsync('child_process');
        function run(options) {
            return new Promise((resolve, reject) => execFile(${JSON.stringify(childPath)}, [], options,
                (error, stdout) => error ? reject(error) : resolve(JSON.parse(stdout))));
        }
        return [await run({}), await run({ env: { USERNAME: 'child override', EXTRA: 'child value' } })];`
    });
    equal(parent.exitCode, 0, 'Parent WRT execution');
    const inherited = { id: user.id, known: folders, profile: user.profilePath,
        name: user.username, extra: 'parent value', appData: folders.AppData };
    equal(parent.evaluation[0], inherited, 'Child account and inherited environment');
    equal(parent.evaluation[1], { ...inherited, name: 'child override', extra: 'child value' }, 'Child overrides');
    completed.push('WRT and child_process account, Known Folders and environment propagation');

    const owner = launcher.createSource({ code: '', user, env: { EXTRA: 'shell account' } });
    const shell = new system.ShellInstance(owner.process);
    try {
        await shell.execCommand(`"${childPath}"`, { waitForExit: true });
        equal(JSON.parse(shell.stdout.toString()), { ...inherited, extra: 'shell account' }, 'Shell-launched WRT identity and environment');
        completed.push('Shell launches WRT with its owning account and environment');
    } finally {
        await owner.process.exit(0);
    }

    const { runtime: explorer } = await launcher.createPackage('Microhard.Winbows.FileExplorer', { user });
    try {
        void explorer.main();
        const windows = ModuleManager.get('WindowManager');
        const window = await waitFor(() => windows.all().find(win => win.shadowRoot.querySelector('.quickaccess-item')), 'File Explorer Home');
        window.shadowRoot.querySelector('.quickaccess-item').click();
        await waitFor(() => window.shadowRoot.querySelector('.explorer-pathstrip-path-text')?.value === folders.Desktop, 'alternate Desktop navigation');
        completed.push('Signed File Explorer package and GUI window inherit alternate profile');
    } finally {
        await explorer.process.exit(0);
    }
    const { runtime: settings } = await launcher.createPackage('Microhard.Winbows.Settings', { user });
    try {
        void settings.main();
        const windows = ModuleManager.get('WindowManager');
        const window = await waitFor(() => windows.all().find(win => win.shadowRoot.querySelector('.account-name')), 'Settings account display');
        equal(window.shadowRoot.querySelector('.account-name').textContent, user.displayName, 'Settings display name');
        equal(window.shadowRoot.querySelector('.account-email').textContent, user.username, 'Settings account login');
        completed.push('Lock screen, Start menu and Settings display configured account names');
    } finally {
        await settings.process.exit(0);
    }
    await fs.mkdir(`${defaults.Documents}/sdk-v1/examples`, { recursive: true });
    await fs.writeFile(bundledExisting, 'Existing SDK example');
    return completed;
}

try {
    if (!sessionStorage.getItem('profile-migration-seeded')) {
        await seedOldInstallation();
        sessionStorage.setItem('profile-migration-seeded', '1');
        localStorage.setItem('WINBOWS_BUILD_ID', 'af00000000000000');
        localStorage.setItem('WINBOWS_LANGUAGE', 'en-US');
        location.replace('/?no-devtool');
    } else {
        await import('../../../src/os/startup/boot.js');
        const completed = await test();
        window.userProfileTestResult = { completed, installed: Boolean(sessionStorage.getItem('user-profile-install-test')) };
    }
} catch (error) {
    window.userProfileTestResult = { error: error.stack ?? String(error) };
}
