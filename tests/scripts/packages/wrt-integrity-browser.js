import ModuleManager from '../../../src/os/moduleManager.js';
import { initializeSystemFS } from '../../../src/os/fs/systemFs.ts';
import initializeWRT from '../../../src/os/kernel/wrt/wrt.ts';
import { WRTLauncher } from '../../../src/os/kernel/wrt/wrtLauncher.ts';
import { createDefaultWRTModuleLoader } from '../../../src/os/kernel/wrt/moduleLoader.ts';
import { createPackageModuleLoader } from '../../../src/os/kernel/wrt/packageModuleLoader.ts';
import { createSystemPackageModuleLoader } from '../../../src/os/kernel/wrt/systemPackageModuleLoader.ts';
import { readPackageWRTFileSource, readWRTWindowHTML } from '../../../src/os/kernel/wrt/wrtFileSource.ts';
import { getPackageInstallRoot, getPackageReceiptPath } from '../../../src/os/packages/installer.ts';
import { PackageManager } from '../../../src/os/packages/packageManager.ts';
import path from '../../../src/os/fs/path.ts';

function check(condition, message) {
    if (!condition) throw new Error(message);
}

async function rejects(operation, expected, label) {
    try {
        await operation();
    } catch (error) {
        check(expected.test(error.message), `${label}: unexpected verification error: ${error.message}`);
        return;
    }
    throw new Error(`${label}: unverified source was accepted`);
}

function childResult(child) {
    return new Promise(resolve => {
        let error, errorCode;
        child.once('error', cause => { error = cause.message; errorCode = cause.code; });
        child.once('close', code => resolve({ code, error, errorCode, stdout: child.stdout?.toString(), stderr: child.stderr?.toString() }));
    });
}

window.wrtIntegrityTest = async fixtures => {
    const fs = await initializeSystemFS();
    const manager = new PackageManager(fs);
    initializeWRT();
    const Runtime = ModuleManager.get('WRT');
    const launcher = new WRTLauncher(fs, manager);
    const results = [];
    const userRoot = 'C:/User/wrt-integrity';
    const devRoot = 'C:/Development/wrt-integrity';

    // An early synthetic process must not need the package registry or catalog.
    check((await launcher.executeSource({ code: 'return 42;', filename: 'C:/Winbows/System/kernel/generated.js' })).evaluation === 42,
        'System-generated source required Package Manager initialization');
    await fs.mkdir(userRoot, { recursive: true });
    await fs.mkdir(devRoot, { recursive: true });
    await fs.writeFile(`${userRoot}/external.js`, `module.exports = 'external';`);
    await fs.writeFile(`${userRoot}/user.wrt`, `return await requireAsync('./external.js');`);
    await fs.writeFile(`${devRoot}/dev.wrt`, `return await requireAsync('/User/wrt-integrity/external.js');`);
    check((await launcher.executeFile(`${userRoot}/user.wrt`)).evaluation === 'external', 'User script or local import failed');
    check((await launcher.executeFile(`${devRoot}/dev.wrt`)).evaluation === 'external', 'Development script or external module failed');
    results.push('unmanaged user, development and system-generated execution before Package Manager startup');

    await manager.initialize();
    ModuleManager.register('PackageManager', manager, 'original');
    for (const fixture of fixtures) {
        const { metadata, files } = fixture;
        const root = getPackageInstallRoot(metadata.name, metadata.signature ? 'system' : 'application');
        for (const [file, text] of Object.entries(files)) {
            const target = `${root}/${file}`;
            await fs.mkdir(path.dirname(target), { recursive: true });
            await fs.writeFile(target, text);
        }
        const receipt = getPackageReceiptPath(metadata.name);
        await fs.mkdir(path.dirname(receipt), { recursive: true });
        await fs.writeFile(receipt, JSON.stringify({ schemaVersion: 1, package: metadata }));
    }
    await manager.reconcile();

    const signed = fixtures[0];
    const name = signed.metadata.name;
    const root = getPackageInstallRoot(name, 'system');
    const entry = `${root}/entry.wrt`;
    const modulePath = `${root}/lib/module.js`;
    const nestedPath = `${root}/lib/nested.js`;
    const receiptPath = getPackageReceiptPath(name);
    const receipt = await fs.readFile(receiptPath, 'utf8');
    const parent = launcher.createSource({ code: '', cwd: userRoot });
    const childProcess = await parent.requireAsync('child_process');
    const spawn = file => childResult(childProcess.spawn(file, { stdio: 'ignore' }));
    const context = { dirname: userRoot, cwd: userRoot, parentURL: `${userRoot}/user.wrt` };
    const createDefaultLoader = () => createDefaultWRTModuleLoader(async () => fs);
    const loadDefault = file => createDefaultLoader().load({ id: file }, context);
    const importManaged = file => launcher.executeSource({ filename: `${userRoot}/import.wrt`, code: `return await requireAsync(${JSON.stringify(file)});` });

    try {
        check((await manager.verify(name)).valid, 'Signed fixture is not a valid installed package');
        const normal = await launcher.createPackage(name);
        check(normal.runtime.packageName === name && normal.runtime.packageReader === normal.reader, 'Normal launcher lost the package context');
        check((await normal.runtime.main()).evaluation === 'verified-module', 'Normal package execution or relative imports failed');
        for (const alias of [entry, entry.slice(2), entry.replaceAll('/', '\\'), `${root}/lib/../entry.wrt`]) {
            check((await launcher.executeFile(alias)).evaluation === 'verified-module', `Managed alias failed: ${alias}`);
        }
        check((await launcher.executeFile('entry.wrt', { cwd: root })).evaluation === 'verified-module', 'Relative package launch failed');
        const fileSource = await launcher.readFileSource(entry);
        check((await new Runtime({ code: fileSource.code, __filename: entry, fileSource }).main()).evaluation === 'verified-module', 'Verified direct constructor failed');
        await rejects(() => new Runtime({ code: 'return 0;', __filename: entry }), /requires verified file source/, 'Direct managed constructor');
        await rejects(() => launcher.createSource({ code: 'return 0;', filename: entry.slice(2) }), /requires verified file source/, 'Raw managed source API');
        await rejects(() => launcher.createSource({ code: 'return 0;', filename: 'entry.wrt', cwd: root }), /requires verified file source/, 'Relative raw managed source API');
        await rejects(() => new Runtime({ code: 'return 0;', __filename: entry, fileSource }), /does not match verified source/, 'Changed source text');
        await rejects(() => new Runtime({ code: fileSource.code, __filename: entry, fileSource: { ...fileSource } }), /does not match verified source/, 'Forged source descriptor');
        results.push('normal launcher, canonical path aliases and verified direct constructor');

        for (const [label, launch] of [
            ['spawn', () => childProcess.spawn(entry, { stdio: 'ignore' })],
            ['execFile', () => childProcess.execFile(entry)],
            ['fork', () => childProcess.fork(entry)],
            ['exec', () => childProcess.exec(entry)]
        ]) {
            const result = await childResult(launch());
            check(result.code === 0 && result.stdout === 'verified-module', `${label} did not inherit package-relative imports: ${JSON.stringify(result)}`);
        }
        const managedParentSource = await launcher.readFileSource(entry);
        const managedParent = new Runtime({ code: managedParentSource.code, __filename: entry, fileSource: managedParentSource });
        const managedChild = await childResult((await managedParent.requireAsync('child_process')).spawn('entry.wrt', { cwd: root, stdio: 'ignore' }));
        check(managedChild.code === 0 && managedChild.stdout === 'verified-module', 'Managed parent did not launch its child with package context');
        check((await childResult((await managedParent.requireAsync('child_process')).spawn(`${userRoot}/user.wrt`, { stdio: 'ignore' }))).code === 0,
            'A managed package could not intentionally launch an independent unmanaged child');
        await managedParent.process.exit();
        results.push('spawn, execFile, fork, exec and managed-to-managed or unmanaged child processes');

        const reader = await manager.openSystemPackage(name);
        await rejects(() => readPackageWRTFileSource(Object.create(reader), entry), /reader has not been verified/, 'Unverified package reader');
        const packageLoader = createPackageModuleLoader(reader);
        const systemLoader = createSystemPackageModuleLoader(manager, name);
        const managedContext = { dirname: `${root}/lib`, cwd: root, parentURL: modulePath };
        const resolved = await packageLoader.resolve('./nested.js', managedContext);
        check(resolved.id === nestedPath && (await packageLoader.load(resolved, managedContext)).source === signed.files['lib/nested.js'], 'Package loader resolution failed');
        check((await systemLoader.resolve('./nested.js', managedContext)).id === nestedPath && (await systemLoader.load(resolved, managedContext)).source === signed.files['lib/nested.js'], 'System loader resolution failed');
        const defaultLoader = createDefaultLoader();
        check((await defaultLoader.load({ id: nestedPath.slice(2) }, context)).source === signed.files['lib/nested.js'], 'Default loader did not read a verified managed module');
        check((await importManaged(modulePath)).evaluation === 'verified-module', 'Default runtime lost nested package imports');

        let customLoads = 0;
        const customLoader = {
            async resolve(specifier) { return { id: specifier }; },
            async load() { customLoads++; return { format: 'builtin', exports: 'authorized-external' }; }
        };
        const custom = launcher.createSource({ code: '', filename: `${userRoot}/custom.wrt`, moduleLoader: customLoader });
        check(await custom.requireAsync('custom:external') === 'authorized-external', 'Authorized custom external module failed');
        check(await custom.requireAsync(nestedPath.slice(2)) === 'verified' && customLoads === 1, 'Custom loader bypassed managed module verification');
        await custom.process.exit();
        results.push('default, package, system and custom module loaders with nested package imports');

        // A same-size mutation specifically exercises SHA-256, rather than size validation.
        await fs.writeFile(nestedPath, signed.files['lib/nested.js'].replace('verified', 'tampered'));
        const tamper = /integrity verification failed/;
        await rejects(() => loadDefault(nestedPath), tamper, 'Tampered default module');
        await rejects(() => packageLoader.load(resolved, managedContext), tamper, 'Tampered package module');
        await rejects(() => systemLoader.load(resolved, managedContext), tamper, 'Tampered system module');
        check(tamper.test((await launcher.executePackage(name)).error), 'Normal WRT package launch accepted a tampered import');
        check(tamper.test((await importManaged(modulePath)).error), 'Unmanaged WRT imported a tampered managed dependency');
        check(tamper.test((await spawn(entry)).stderr), 'Child WRT executed a tampered package dependency');
        const customTamper = launcher.createSource({ code: '', moduleLoader: customLoader });
        await rejects(() => customTamper.requireAsync(nestedPath), tamper, 'Custom loader tampered file');
        await customTamper.process.exit();
        await fs.writeFile(nestedPath, signed.files['lib/nested.js']);

        await fs.writeFile(entry, 'x'.repeat(signed.files['entry.wrt'].length));
        await rejects(() => launcher.createPackage(name), tamper, 'Tampered normal entry');
        await rejects(() => launcher.executeFile(entry.slice(2)), tamper, 'Tampered explicit entry');
        await rejects(() => launcher.readFile(entry), tamper, 'Tampered direct launcher read');
        const tamperedChild = await spawn(entry);
        check(tamper.test(tamperedChild.error) && tamperedChild.errorCode === 'ERR_PACKAGE_VERIFICATION', 'Child process accepted a tampered entry or reported the wrong failure');
        await fs.writeFile(entry, signed.files['entry.wrt']);

        await fs.rm(nestedPath);
        await rejects(() => loadDefault(nestedPath), /file is missing/i, 'Missing default module');
        await rejects(() => packageLoader.load(resolved, managedContext), /file is missing/i, 'Missing package module');
        check(/file is missing/i.test((await launcher.executePackage(name)).error), 'Missing dependency was accepted');
        await fs.writeFile(nestedPath, signed.files['lib/nested.js']);
        await fs.rm(entry);
        await rejects(() => launcher.createFile(entry), /file is missing/i, 'Missing entry');
        check(/file is missing/i.test((await spawn(entry)).error), 'Child process accepted a missing entry');
        await fs.writeFile(entry, signed.files['entry.wrt']);
        await fs.writeFile(`${root}/unlisted.wrt`, 'return 1;');
        await rejects(() => launcher.createFile(`${root}/unlisted.wrt`), /not part of the package/, 'Unlisted entry');
        await rejects(() => loadDefault(`${root}/unlisted.wrt`), /not part of the package/, 'Unlisted module');
        await fs.rm(`${root}/unlisted.wrt`);
        results.push('tampered, missing, and unlisted entries and dependencies rejected across loaders and child processes');

        const alteredReceipt = JSON.parse(receipt);
        alteredReceipt.package.signature.value = 'A'.repeat(86) + '==';
        const prepared = await launcher.createPackage(name);
        await fs.writeFile(receiptPath, JSON.stringify(alteredReceipt));
        await rejects(() => launcher.createPackage(name), /signature verification failed/i, 'Modified receipt');
        await rejects(() => loadDefault(nestedPath), /signature verification failed/i, 'Default loader modified receipt');
        check(/signature verification failed/i.test((await spawn(entry)).error), 'Child process accepted a modified receipt');
        await rejects(() => packageLoader.load(resolved, managedContext), /receipt changed or is missing/i, 'Existing package module context modified receipt');
        await rejects(() => systemLoader.load(resolved, managedContext), /receipt changed or is missing/i, 'Existing system module context modified receipt');
        await rejects(() => defaultLoader.load({ id: nestedPath }, context), /receipt changed or is missing/i, 'Existing default module context modified receipt');
        check(/receipt changed or is missing/i.test((await prepared.runtime.main()).error), 'Prepared runtime accepted a modified receipt');
        const redirected = JSON.parse(receipt);
        redirected.package.entry = 'escape.wrt';
        await fs.writeFile(receiptPath, JSON.stringify(redirected));
        await rejects(() => launcher.createPackage(name), /manifest field: entry/, 'Receipt entry redirected to another signed file');
        check(!(await manager.verify(name)).receiptValid, 'Provisioning would accept a mismatched receipt manifest');
        check((await manager.getInstalledLocation(name)).verifiedVersion === signed.metadata.version, 'Manifest damage lost the authenticated installed version for repair');
        await fs.writeFile(receiptPath, receipt);
        await fs.rm(receiptPath);
        await rejects(() => launcher.createPackage(name), /receipt does not exist/i, 'Missing receipt');
        check(/receipt does not exist/i.test((await spawn(entry)).error), 'Child process accepted a missing receipt');
        await fs.writeFile(receiptPath, receipt);
        await fs.writeFile(`${root}/manifest.json`, signed.files['manifest.json'].replace('WRT integrity fixture', 'WRT Integrity fixture'));
        await rejects(() => launcher.createPackage(name), /integrity verification failed/i, 'Tampered authenticated manifest');
        await fs.writeFile(`${root}/manifest.json`, signed.files['manifest.json']);
        check((await manager.verify(name)).valid, 'Restored receipt did not verify');
        results.push('receipt signature and authenticated manifest consistency, including provisioning repair eligibility');

        await rejects(() => packageLoader.resolve('../../../../User/wrt-integrity/external.js', managedContext), /outside package root/, 'Package relative traversal');
        await rejects(() => packageLoader.load({ id: `${userRoot}/external.js` }, managedContext), /outside package root/, 'Direct package loader escape');
        await rejects(() => createDefaultLoader().load({ id: `${userRoot}/external.js` }, managedContext), /outside package root/, 'Direct default loader escape');
        check(/outside package root/.test((await launcher.executePackage(name, { entry: 'escape.wrt' })).error), 'Managed runtime escaped its module root');
        check(/outside package root/.test((await importManaged(`${root}/lib/escape.js`)).error), 'Default runtime escaped an imported package module root');
        check(/outside package root/.test((await spawn(`${root}/escape.wrt`)).stderr), 'Child runtime escaped its package module root');
        results.push('package-relative import traversal and direct cross-root loads rejected');

        const html = await readWRTWindowHTML(fs, await launcher.readFileSource(`${root}/window.html`));
        const windowRuntime = new Runtime({ code: html.source.code, __filename: html.source.filename, fileSource: html.source });
        check((await windowRuntime.main()).exitCode === 0 && windowRuntime.process.stdout.toString() === 'inline-window', 'Verified HTML script execution failed');
        await fs.writeFile(`${root}/window.js`, 'tampered');
        await rejects(async () => readWRTWindowHTML(fs, await launcher.readFileSource(`${root}/window.html`)), /size mismatch/, 'Tampered HTML local script');
        await fs.writeFile(`${root}/window.js`, signed.files['window.js']);
        await rejects(async () => readWRTWindowHTML(fs, await launcher.readFileSource(`${root}/escape.html`)), /outside package root/, 'HTML local script escape');
        const unmanagedHTML = `${userRoot}/managed-script.html`;
        await fs.writeFile(unmanagedHTML, `<script src="${root}/window.js"></script>`);
        await rejects(async () => readWRTWindowHTML(fs, await launcher.readFileSource(unmanagedHTML)), /requires a managed window context/, 'Managed script in unmanaged HTML');
        results.push('HTML inline and local script verification, including cross-root rejection');

        const unsigned = fixtures[1];
        const unsignedRoot = getPackageInstallRoot(unsigned.metadata.name, 'application');
        const app = await launcher.createPackage(unsigned.metadata.name);
        check(!app.reader.trusted && app.reader.packageType === 'application' && (await app.runtime.main()).evaluation === 'verified-module', 'Unsigned managed application execution failed');
        await fs.writeFile(`${unsignedRoot}/entry.wrt`, 'tampered');
        await rejects(() => launcher.createPackage(unsigned.metadata.name), /size mismatch/, 'Unsigned application content mutation');
        check(/size mismatch/.test((await spawn(`${unsignedRoot}/entry.wrt`)).error), 'Child process accepted a tampered application entry');
        await fs.writeFile(`${unsignedRoot}/entry.wrt`, unsigned.files['entry.wrt']);
        const wrongRoot = getPackageInstallRoot(unsigned.metadata.name, 'system');
        await fs.mkdir(wrongRoot, { recursive: true });
        await fs.writeFile(`${wrongRoot}/entry.wrt`, unsigned.files['entry.wrt']);
        await rejects(() => launcher.createFile(`${wrongRoot}/entry.wrt`), /does not match managed package root/, 'Application identity in system directory');
        await fs.rm(wrongRoot, { recursive: true });
        check((await launcher.executeFile(`${userRoot}/user.wrt`)).evaluation === 'external', 'An unrelated unmanaged script was affected');
        results.push('unsigned application integrity, identity/root classification and unrelated execution');
        return results;
    } finally {
        await parent.process.exit();
        ModuleManager.deregister('PackageManager', 'original');
    }
};
