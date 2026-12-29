import { IndexedDBDriver } from '../../../src/os/fs/drivers/IndexedDBDriver.ts';
import { MemoryDriver } from '../../../src/os/fs/drivers/memoryDriver.ts';
import { FS, VFS } from '../../../src/os/fs/core/vfs.ts';
import { NodeFS } from '../../../src/os/fs/nodeFs.ts';
import { PackageManager } from '../../../src/os/packages/packageManager.ts';
import { getPackageInstallRoot, getPackageReceiptPath, INSTALLATION_JOURNAL, treeHash, PackageInstallationRecoveryError } from '../../../src/os/packages/installer.ts';
import { PACKAGE_REGISTRY_PATH } from '../../../src/os/packages/packageRegistry.ts';
import { OptionalPackageMigrationError, detectSystemPackageMigration, migrateSystemPackages, finalizeSystemPackageMigration } from '../../../src/os/packages/systemPackageMigration.ts';
import { showSystemPackageMigration } from '../../../src/os/startup/packageMigrationUI.ts';
import i18n from '../../../src/os/i18n/i18n.ts';
import { showMigrationUI } from '../../../src/os/fs/legacyMigration.ts';
import { provisionSystemPackages } from '../../../src/os/startup/systemPackageProvisioning.ts';
import { sha256Hex } from '../../../src/os/packages/verification.ts';
import { fetchSystemPackageIndex, verifySystemPackageCatalog } from '../../../src/os/packages/systemPackageCatalog.ts';
import { inspectOfficialPackageRelease, loadPackage } from '../../../src/os/packages/loader.ts';
import { fetchStoreCatalog } from '../../../src/os/packages/storeCatalog.ts';
import { ApplicationCatalog } from '../../../src/os/packages/applicationCatalog.ts';
import { createPackageStoreAPI } from '../../../src/os/packages/packageStore.ts';

import { REQUIRED_SYSTEM_PACKAGE_NAMES } from '../../../src/shared/packages/constants.js';

async function installRequiredFixtures(manager, releases) {
    const catalog = await fetchSystemPackageIndex();
    for (const release of catalog) {
        if (REQUIRED_SYSTEM_PACKAGE_NAMES.includes(release.name) && !releases.some(item => item.name === release.name)) {
            await manager.install(release.url, undefined, release);
        }
    }
}

const commandName = 'Microhard.Winbows.CommandPrompt';
const edgeName = 'Microhard.Winbows.Edge';
const infoName = 'Microhard.Winbows.Info';
const vscodeName = 'Microhard.VisualStudioCode';
const protectedPaths = [
    'C:/User/AppData/Local/VisualStudioCode/User/settings.json',
    'C:/User/AppData/Local/VisualStudioCode/extensions/example/extension.js',
    'C:/User/AppData/Local/VisualStudioCode/User/workspaceStorage/workspace/state.json',
    'C:/User/AppData/Local/VisualStudioCode/vs-state.json',
    'C:/ProgramData/Unrelated/keep.txt'
];

async function withStorage(storeName, run) {
    const driver = new IndexedDBDriver({ id: 'C', storeName });
    await driver.init();
    try {
        const vfs = new VFS(driver);
        await vfs.init();
        const fs = new NodeFS(new FS(vfs, 'C:/', 'C'));
        const result = await run(fs, driver);
        return result;
    } finally {
        await driver.dispose();
    }
}

async function snapshotPackage(fs, name, type = 'system') {
    const root = getPackageInstallRoot(name, type);
    const receipt = getPackageReceiptPath(name);
    const files = {};
    if (await fs.exists(root)) {
        for (const relative of await fs.readdir(root, { recursive: true })) {
            const target = `${root}/${relative}`;
            if ((await fs.stat(target)).isFile()) files[relative] = await sha256Hex(await fs.readFile(target));
        }
    }
    return { files, receipt: await fs.exists(receipt) ? await fs.readFile(receipt, 'utf8') : null };
}

async function snapshot(fs) {
    const installed = {};
    for (const name of [commandName, edgeName, infoName, vscodeName]) installed[name] = await snapshotPackage(fs, name, name === vscodeName ? 'application' : 'system');
    const protectedFiles = {};
    for (const file of protectedPaths) protectedFiles[file] = await fs.exists(file) ? await fs.readFile(file, 'utf8') : null;
    const migration = await detectSystemPackageMigration(fs);
    return { installed, protectedFiles, pending: migration?.packages ?? [], resumed: Boolean(migration?.plan) };
}

window.prepareMigrationFixture = (storeName, releases, oldReceipts, applicationRelease) => withStorage(storeName, async fs => {
    const manager = new PackageManager(fs);
    await manager.initialize();
    if (oldReceipts.length) await installRequiredFixtures(manager, releases);
    for (const release of releases) await manager.install(release.url, undefined, { ...release, packageType: 'system' });
    if (applicationRelease) {
        await manager.install(applicationRelease.url, undefined, applicationRelease);
        for (const file of protectedPaths) {
            await fs.mkdir(file.slice(0, file.lastIndexOf('/')), { recursive: true });
            await fs.writeFile(file, `Preserve ${file}`, 'utf8');
        }
    }
    for (const metadata of oldReceipts) {
        if (metadata.name === 'Microhard.Winbows.Run' || metadata.name === 'Microhard.Winbows.Test') {
            await fs.mkdir(getPackageInstallRoot(metadata.name, 'system'), { recursive: true });
        }
        await fs.writeFile(getPackageReceiptPath(metadata.name), JSON.stringify({ schemaVersion: 1, package: metadata }), 'utf8');
    }
    if (oldReceipts.some(metadata => metadata.name === commandName)) {
        await fs.writeFile(`${getPackageInstallRoot(commandName, 'system')}/legacy-note.txt`, 'Preserve original extra package file', 'utf8');
    }
    if (oldReceipts.some(metadata => metadata.name === edgeName)) {
        await fs.writeFile(`${getPackageInstallRoot(edgeName, 'system')}/manifest.json`, '{damaged', 'utf8');
    }
    return snapshot(fs);
});

window.runMigrationFixture = (storeName, fault = null) => withStorage(storeName, async fs => {
    const migration = await detectSystemPackageMigration(fs);
    if (!migration) return { error: null, progress: [], snapshot: await snapshot(fs) };
    let fired = false;
    const originalWrite = fs.writeFile.bind(fs);
    const estimate = navigator.storage?.estimate;
    if (fault === 'low-capacity' && navigator.storage) Object.defineProperty(navigator.storage, 'estimate', { configurable: true, value: async () => ({ usage: 1000, quota: 1001 }) });
    fs.writeFile = async (target, data, encoding) => {
        if (fault === 'journal' && target.endsWith(`/${edgeName}/archive.zip`)) throw new Error('Simulated journal failure');
        const interruptedFile = fault === 'install' && target.startsWith(`${getPackageInstallRoot(edgeName, 'system')}/`);
        const interruptedReceipt = fault === 'receipt' && target === getPackageReceiptPath(edgeName);
        const quota = fault === 'quota-stage' && target.endsWith('/archive.zip') ||
            fault === 'quota-backup' && target.endsWith('/previous-receipt.json') ||
            fault === 'quota-install' && target.startsWith(`${getPackageInstallRoot(edgeName, 'system')}/`) ||
            fault === 'quota-receipt' && target === getPackageReceiptPath(edgeName);
        if (!fired && quota) { fired = true; throw new DOMException('Test storage exhaustion', 'QuotaExceededError'); }
        if (!fired && (interruptedFile || interruptedReceipt)) {
            fired = true;
            if (interruptedFile) await originalWrite(target, data, encoding);
            throw new Error(`Simulated interrupted ${fault}`);
        }
        return originalWrite(target, data, encoding);
    };
    const progress = [];
    let error = null;
    let deferred = false;
    const originalFetch = window.fetch;
    if (fault === 'retry-network') {
        const directory = `C:/Winbows/System/Packages/signing-v2-migration/${migration.plan.id}/${edgeName}`;
        await fs.rm(`${directory}/archive.zip`);
        window.fetch = (url, options) => String(url).includes(edgeName)
            ? Promise.resolve(new Response(null, { status: 503 })) : originalFetch(url, options);
    }
    try {
        await migrateSystemPackages(fs, migration, event => progress.push(event));
    } catch (failure) {
        error = failure.message;
        deferred = failure instanceof OptionalPackageMigrationError;
    } finally {
        window.fetch = originalFetch;
        fs.writeFile = originalWrite;
        if (fault === 'low-capacity' && navigator.storage) {
            delete navigator.storage.estimate;
            if (navigator.storage.estimate !== estimate) Object.defineProperty(navigator.storage, 'estimate', { configurable: true, value: estimate });
        }
    }
    return { error, deferred, fired, progress, snapshot: await snapshot(fs) };
});

window.verifyMigrationFixture = (storeName, provision = true) => withStorage(storeName, async fs => {
    const manager = new PackageManager(fs);
    await manager.initialize();
    const verified = {};
    for (const name of [commandName, edgeName, infoName]) {
        const reader = await manager.openSystemPackage(name);
        verified[name] = (await manager.verify(name)).valid && reader.metadata.signature.payloadVersion === 2;
    }
    const base = 'C:/Winbows/System/Packages/signing-v2-migration';
    const plan = JSON.parse(await fs.readFile(`${base}/active.json`, 'utf8'));
    const backup = {};
    for (const name of [commandName, edgeName]) {
        const directory = `${base}/${plan.id}/${name}`;
        const previous = await fs.readFile(`${directory}/previous-receipt.json`, 'utf8');
        const files = {};
        for (const relative of await fs.readdir(`${directory}/previous-package`, { recursive: true })) {
            const file = `${directory}/previous-package/${relative}`;
            if ((await fs.stat(file)).isFile()) files[relative] = await sha256Hex(await fs.readFile(file));
        }
        backup[name] = { receipt: previous, files };
    }
    const before = await snapshot(fs);
    if (provision) await provisionSystemPackages(manager);
    const after = await snapshot(fs);
    return { verified, backup, before, after, completed: await fs.readFile(`${base}/${plan.id}/awaiting-boot`, 'utf8') === '2\n' };
});

window.addStaleBackupFixture = storeName => withStorage(storeName, async fs => {
    const base = 'C:/Winbows/System/Packages/signing-v2-migration';
    const plan = JSON.parse(await fs.readFile(`${base}/active.json`, 'utf8'));
    const backup = `${base}/${plan.id}/${commandName}/previous-package`;
    await fs.mkdir(backup, { recursive: true });
    await fs.writeFile(`${backup}/stale.txt`, 'left over from failed copy', 'utf8');
});

window.finalizeMigrationFixture = (storeName, interrupt) => withStorage(storeName, async fs => {
    const base = 'C:/Winbows/System/Packages/signing-v2-migration';
    const plan = JSON.parse(await fs.readFile(`${base}/active.json`, 'utf8'));
    const original = fs.rm.bind(fs);
    if (interrupt) fs.rm = async (target, options) => {
        if (target === `${base}/active.json`) throw new Error('Interrupted cleanup after deleting batch');
        return original(target, options);
    };
    await finalizeSystemPackageMigration(fs);
    fs.rm = original;
    return { batch: await fs.exists(`${base}/${plan.id}`), active: await fs.exists(`${base}/active.json`),
        finalized: await fs.exists(`${base}/finalized.json`), pending: Boolean(await detectSystemPackageMigration(fs)) };
});

// Stop immediately after a real filesystem operation has committed. The page
// is then replaced by the runner, so no catch/finally rollback can execute.
function pauseAfter(fs, method, matches, phase) {
    const original = fs[method].bind(fs);
    fs[method] = async (...args) => {
        const result = await original(...args);
        if (!window.interruptionReached && matches(...args)) {
            window.interruptionReached = phase;
            await new Promise(() => {});
        }
        return result;
    };
}

function startInterrupted(run) {
    window.interruptionReached = null;
    window.interruptionError = null;
    window.duplicateOperationJoined = null;
    run().catch(error => { window.interruptionError = error.message; });
}

window.startInterruptedMigrationFixture = (storeName, phase) => startInterrupted(() => withStorage(storeName, async fs => {
    const base = 'C:/Winbows/System/Packages/signing-v2-migration';
    const edgeRoot = getPackageInstallRoot(edgeName, 'system');
    const targets = {
        migration: target => target === `${base}/active.json`,
        staging: target => target.endsWith('/archive.zip'),
        backup: target => target.endsWith('/previous-receipt.json'),
        replacement: target => target.startsWith(`${edgeRoot}/`),
        receipt: target => target === getPackageReceiptPath(edgeName),
        finalization: target => target === `${base}/finalized.json`
    };
    pauseAfter(fs, 'writeFile', targets[phase], phase);
    if (phase === 'finalization') return finalizeSystemPackageMigration(fs);
    const migration = await detectSystemPackageMigration(fs);
    if (!migration) throw new Error('Expected pending migration');
    const first = migrateSystemPackages(fs, migration, () => {});
    window.duplicateOperationJoined = first === migrateSystemPackages(fs, migration, () => {});
    return first;
}));

window.startInterruptedProvisionFixture = (storeName, phase) => startInterrupted(() => withStorage(storeName, async fs => {
    const planPath = `${INSTALLATION_JOURNAL}/plan.json`;
    const plan = await fs.exists(planPath) ? JSON.parse(await fs.readFile(planPath, 'utf8')) : null;
    const committed = await fs.exists(`${INSTALLATION_JOURNAL}/finished`);
    const manager = new PackageManager(fs);
    await manager.initialize();
    if (plan && !committed) {
        const targets = [
            [getPackageInstallRoot(plan.name, plan.packageType), plan.packageHash, true],
            [getPackageReceiptPath(plan.name), plan.receiptHash, false],
            [PACKAGE_REGISTRY_PATH, plan.registryHash, false]
        ];
        for (const [target, expected, directory] of targets) {
            const actual = await fs.exists(target) ? directory ? await treeHash(fs, target) : await sha256Hex(await fs.readFile(target)) : null;
            if (actual !== expected) throw new Error(`Interrupted installation did not restore ${target}`);
        }
    }
    if (plan && committed && !(await manager.verify(plan.name)).valid) throw new Error('Completed installation was not preserved');
    if (await fs.exists(INSTALLATION_JOURNAL)) throw new Error('Recovered installation journal was not cleaned up');
    if (phase === 'staging') {
        pauseAfter(fs, 'writeFile', target => target.startsWith(`${INSTALLATION_JOURNAL}/staged-package/`), phase);
    } else if (phase === 'backup') {
        await fs.writeFile(`${getPackageInstallRoot(commandName, 'system')}/repair-fixture.txt`, 'repair required', 'utf8');
        pauseAfter(fs, 'cp', (_source, destination) => destination === `${INSTALLATION_JOURNAL}/previous-package`, phase);
    } else if (phase === 'replacement') {
        pauseAfter(fs, 'cp', source => source === `${INSTALLATION_JOURNAL}/staged-package`, phase);
    } else if (phase === 'receipt') {
        pauseAfter(fs, 'copyFile', source => source === `${INSTALLATION_JOURNAL}/staged-receipt.json`, phase);
    } else if (phase === 'registry') {
        pauseAfter(fs, 'writeFile', target => target.endsWith('/registry.json'), phase);
    } else if (phase === 'finalization') {
        pauseAfter(fs, 'writeFile', target => target === `${INSTALLATION_JOURNAL}/finished`, phase);
    }
    const first = provisionSystemPackages(manager);
    window.duplicateOperationJoined = first === provisionSystemPackages(manager);
    return first;
}));

window.recoverProvisionFixture = (storeName, names, failFirst = false) => withStorage(storeName, async fs => {
    const manager = new PackageManager(fs);
    let failure = null;
    if (failFirst) {
        const original = fs.rm.bind(fs);
        fs.rm = async (target, options) => {
            if (target.startsWith('C:/Winbows/SystemApps/')) throw new Error('Injected rollback failure');
            return original(target, options);
        };
        try { await manager.initialize(); }
        catch (error) { failure = error.message; }
        finally { fs.rm = original; }
        if (!await fs.exists(INSTALLATION_JOURNAL)) throw new Error('Rollback failure lost its journal');
    }
    const initializing = manager.initialize();
    const duplicateInitialization = initializing === manager.initialize();
    await initializing;
    const pending = provisionSystemPackages(manager);
    const duplicateProvisioning = pending === provisionSystemPackages(manager);
    await pending;
    const verified = await Promise.all(names.map(async name => (await manager.verify(name)).valid));
    return { failure, duplicateInitialization, duplicateProvisioning, verified: verified.every(Boolean), journal: await fs.exists(INSTALLATION_JOURNAL) };
});

window.seedObsoleteStartupRecord = async storeName => {
    // A previous Winbows version may have left its coordination record intact.
    const driver = new IndexedDBDriver({ id: 'C', storeName });
    await driver.init();
    await driver.dispose();
    const db = await new Promise((resolve, reject) => {
        const open = indexedDB.open('winbows_fs');
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
    });
    try {
        await new Promise((resolve, reject) => {
            const tx = db.transaction(storeName, 'readwrite');
            tx.objectStore(storeName).put({ k: 'coordination:startup', lease: { owner: 'previous-page', expires: Date.now() + 3600000 } });
            tx.oncomplete = resolve;
            tx.onabort = tx.onerror = () => reject(tx.error);
        });
    } finally { db.close(); }
};

window.catalogFixture = async document => {
    try { await verifySystemPackageCatalog(document); return 'valid'; }
    catch (error) { return error.message; }
};

window.provisionPolicyFixture = (storeName, name, options = {}) => withStorage(storeName, async fs => {
    const manager = new PackageManager(fs);
    await manager.initialize();
    if (options.remove) await manager.uninstall(options.remove);
    const root = getPackageInstallRoot(name, 'system');
    if (options.corrupt) await fs.writeFile(`${root}/unexpected.txt`, 'damaged package', 'utf8');
    const before = await snapshotPackage(fs, name);
    const warnings = [];
    let error = null, recoveryRequired = false, injected = false;
    const originalCopy = fs.copyFile.bind(fs);
    const originalRemove = fs.rm.bind(fs);
    if (options.fault) {
        fs.copyFile = async (source, target, ...args) => {
            if (!injected && source === `${INSTALLATION_JOURNAL}/staged-receipt.json` && target === getPackageReceiptPath(name)) {
                await originalCopy(source, target, ...args);
                injected = true;
                throw new Error('Injected update failure after receipt replacement');
            }
            return originalCopy(source, target, ...args);
        };
        if (options.fault === 'recovery') fs.rm = async (target, ...args) => {
            if (injected && target === root) throw new Error('Injected installation rollback failure');
            return originalRemove(target, ...args);
        };
    }
    try { await provisionSystemPackages(manager, undefined, message => warnings.push(message)); }
    catch (failure) { error = failure.message; recoveryRequired = failure instanceof PackageInstallationRecoveryError; }
    finally { fs.copyFile = originalCopy; fs.rm = originalRemove; }
    const after = await snapshotPackage(fs, name);
    const verification = await manager.verify(name);
    return { error, recoveryRequired, injected, warnings, before, after, version: verification.version, archiveSha256: verification.archiveSha256,
        valid: verification.valid, trusted: verification.trusted, removed: await manager.registry.listRemovedSystemPackages(),
        journal: await fs.exists(INSTALLATION_JOURNAL) };
});

window.applicationUpdateFixture = (storeName, applicationRelease, install = false) => withStorage(storeName, async fs => {
    const manager = new PackageManager(fs);
    await manager.initialize();
    if (install) await manager.install(applicationRelease.url, undefined, applicationRelease);
    const before = await snapshotPackage(fs, applicationRelease.name, 'application');
    const catalog = new ApplicationCatalog(manager);
    const store = createPackageStoreAPI(fs, manager, catalog, async () => {});
    const result = await store.list();
    const app = result.apps.find(entry => entry.name === applicationRelease.name);
    return { error: result.catalogError, installedVersion: app.installedVersion, availableVersion: app.availableVersion,
        updateAvailable: app.updateAvailable, unchanged: JSON.stringify(before) === JSON.stringify(await snapshotPackage(fs, applicationRelease.name, 'application')) };
});

window.namespacePackageFixture = async (catalog, name, unsigned = false) => {
    const originalFetch = window.fetch;
    const metadataPath = `/packages/${name}/package.json`;
    let archiveRequested = false;
    window.fetch = async (input, options) => {
        const url = new URL(input, location.origin);
        if (url.pathname === '/packages/system-packages.json') return new Response(JSON.stringify(catalog));
        if (url.pathname === `/packages/${name}/${name}.zip`) archiveRequested = true;
        const response = await originalFetch(input, options);
        if (unsigned && url.pathname === metadataPath) {
            const metadata = await response.json();
            delete metadata.signature;
            return new Response(JSON.stringify(metadata));
        }
        return response;
    };
    try {
        const pkg = await loadPackage(metadataPath);
        return { error: null, archiveRequested, packageType: pkg.packageType, trusted: pkg.trust.trusted };
    } catch (error) {
        return { error: error.message, archiveRequested };
    } finally {
        window.fetch = originalFetch;
    }
};

window.archiveDeliveryFixture = async (document, name, mode) => {
    const catalog = await verifySystemPackageCatalog(document);
    const release = catalog.packages.find(pkg => pkg.name === name);
    const originalFetch = window.fetch;
    let requested;
    window.fetch = async (input, options) => {
        const url = new URL(input, location.origin);
        if (url.href === new URL(release.archiveUrl, location.origin).href) {
            requested = { url: url.href, redirect: options.redirect ?? 'follow' };
            const response = await originalFetch(`/packages/${name}/${name}.zip`);
            const result = new Response(await response.arrayBuffer());
            Object.defineProperty(result, 'url', { value: mode === 'redirect' ? 'https://cdn-delivery.example.test/archive.zip' : url.href });
            return result;
        }
        if (mode === 'alternate-metadata-locator' && url.href === release.url) {
            const response = await originalFetch(input, options);
            const metadata = await response.json();
            metadata.archive.file = 'https://other.example.test/different/archive.zip';
            return new Response(JSON.stringify(metadata));
        }
        return originalFetch(input, options);
    };
    try { await loadPackage(release.url, undefined, release); return { error: null, requested }; }
    catch (error) { return { error: error.message, requested }; }
    finally { window.fetch = originalFetch; }
};

window.packageRedirectFixture = async (url, expectedName, abortAt) => {
    const controller = new AbortController();
    try {
        const expected = expectedName ? (await fetchSystemPackageIndex()).find(entry => entry.name === expectedName) : undefined;
        if (abortAt === 'metadata') controller.abort();
        const pkg = await loadPackage(url, event => {
            if (abortAt === 'archive' && event.stage === 'metadata' && event.progress === 1) controller.abort();
        }, expected, controller.signal);
        return { error: null, name: pkg.metadata.name, packageType: pkg.packageType, trusted: pkg.trust.trusted, integrity: pkg.integrity.valid };
    } catch (error) {
        return { error: error.message, errorName: error.name };
    }
};

window.redirectedCatalogFixture = async (name, applicationName) => {
    const releases = await fetchStoreCatalog();
    const official = (await fetchSystemPackageIndex()).find(entry => entry.name === name);
    const metadata = await inspectOfficialPackageRelease(official);
    const application = releases.get(applicationName);
    const loaded = await loadPackage(application.url, undefined, application);
    const system = releases.get(name);
    return { official, preflight: metadata.name, system, application, applicationVerified: loaded.integrity.valid };
};

window.persistedCatalogFixture = storeName => withStorage(storeName, async fs => {
    const base = 'C:/Winbows/System/Packages/signing-v2-migration';
    const plan = JSON.parse(await fs.readFile(`${base}/active.json`, 'utf8'));
    const saved = JSON.parse(await fs.readFile(`${base}/${plan.id}/catalog.json`, 'utf8'));
    const catalog = await verifySystemPackageCatalog(saved.document ?? saved, saved.sourceUrl);
    const raw = catalog.document.packages.find(entry => entry.name === commandName);
    const resolved = catalog.packages.find(entry => entry.name === commandName);
    return { sourceUrl: catalog.sourceUrl, raw: raw.url, resolved: resolved.url };
});

window.repairInvalidReceiptFixture = (storeName, mode) => withStorage(storeName, async fs => {
    const manager = new PackageManager(fs);
    await manager.initialize();
    const receipt = getPackageReceiptPath(infoName);
    if (mode === 'missing') await fs.rm(receipt);
    else if (mode === 'corrupt-json') await fs.writeFile(receipt, '{', 'utf8');
    else {
        const value = JSON.parse(await fs.readFile(receipt, 'utf8'));
        delete value.package.signature.payloadVersion;
        value.package.signature.value = '!!!!';
        await fs.writeFile(receipt, JSON.stringify(value), 'utf8');
    }
    const before = await detectSystemPackageMigration(fs);
    const invalid = !(await manager.verify(infoName)).valid;
    await provisionSystemPackages(manager);
    return { migrationDetected: Boolean(before), invalid, repaired: (await manager.verify(infoName)).valid };
});

window.startMigrationUIFixture = storeName => {
    window.migrationUIResult = null;
    withStorage(storeName, fs => showSystemPackageMigration(fs, true)).then(
        () => { window.migrationUIResult = 'complete'; },
        error => { window.migrationUIResult = error.message; }
    );
};

window.startTemporaryMigrationUIFixture = (release, legacyMetadata) => {
    window.migrationUIResult = null;
    (async () => {
        const driver = new MemoryDriver({ id: 'C' });
        await driver.init();
        try {
            const vfs = new VFS(driver);
            await vfs.init();
            const fs = new NodeFS(new FS(vfs, 'C:/', 'C'));
            const manager = new PackageManager(fs);
            await manager.initialize();
            await installRequiredFixtures(manager, [release]);
            await manager.install(release.url, undefined, { ...release, packageType: 'system' });
            await fs.writeFile(getPackageReceiptPath(release.name), JSON.stringify({ schemaVersion: 1, package: legacyMetadata }), 'utf8');
            await fs.mkdir('C:/User', { recursive: true });
            await fs.writeFile('C:/User/temporary-session.txt', 'Preserved in memory', 'utf8');
            await showSystemPackageMigration(fs, false);
            return (await manager.verify(release.name)).valid && await fs.readFile('C:/User/temporary-session.txt', 'utf8') === 'Preserved in memory';
        } finally {
            await driver.dispose();
        }
    })().then(preserved => { window.migrationUIResult = preserved ? 'complete' : 'invalid'; }, error => { window.migrationUIResult = error.message; });
};

window.startLegacyUIFixture = () => {
    window.legacyUIResult = null;
    showMigrationUI(i18n, async update => {
        update('open');
        update('read');
        update('migrate', { completed: 1, total: 2 });
        throw new Error('Legacy migration failure fixture');
    }).then(() => { window.legacyUIResult = 'deferred'; });
};
