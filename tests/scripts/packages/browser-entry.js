import { parsePackageMetadata, sha256Hex, verifyPackageSignature } from '../../../src/os/packages/verification.ts';
import { verifyEd25519 } from '../../../src/shared/crypto/ed25519.ts';
import { createPackageSigningPayloadBytes, decodePackageSignature } from '../../../src/shared/packages/signing-payload.js';
import { IndexedDBDriver } from '../../../src/os/fs/drivers/IndexedDBDriver.ts';
import { FS, VFS } from '../../../src/os/fs/core/vfs.ts';
import { NodeFS } from '../../../src/os/fs/nodeFs.ts';
import { PackageManager } from '../../../src/os/packages/packageManager.ts';
import { getPackageInstallRoot, getPackageReceiptPath } from '../../../src/os/packages/installer.ts';
import { provisionSystemPackages } from '../../../src/os/startup/systemPackageProvisioning.ts';
import './migration-browser.js';
import './wrt-integrity-browser.js';

window.packageSigningTest = async (metadata, publicKey) => {
    const parsed = parsePackageMetadata(metadata);
    const bytes = createPackageSigningPayloadBytes(parsed);
    const trace = {};
    const valid = await verifyEd25519(publicKey, decodePackageSignature(parsed.signature.value), bytes, trace);
    const trusted = parsed.signature.keyId === 'winbows-system-1' ? await verifyPackageSignature(parsed) : null;
    return {
        bytes: Array.from(bytes),
        fingerprint: await sha256Hex(bytes),
        valid,
        backend: trace.backend,
        trusted: trusted?.valid ?? null,
        payloadVersion: trusted?.diagnostics.payloadVersion ?? null
    };
};

async function rejectionMessage(operation) {
    try {
        await operation();
        return null;
    } catch (error) {
        return error.message;
    }
}

window.packageRejectionTest = async metadata => {
    const parseError = await rejectionMessage(() => parsePackageMetadata(metadata));
    const verification = await verifyPackageSignature(metadata);
    return { parseError, valid: verification.valid, reason: verification.diagnostics.reason };
};

window.packageReceiptTest = async (release, legacyMetadata, storeName) => {
    const name = release.name;
    const receiptPath = getPackageReceiptPath(name);
    const installRoot = getPackageInstallRoot(name, 'system');
    let driver;
    let fs;
    let manager;

    async function mount() {
        driver = new IndexedDBDriver({ id: 'C', storeName });
        await driver.init();
        const vfs = new VFS(driver);
        await vfs.init();
        fs = new NodeFS(new FS(vfs, 'C:/', 'C'));
        manager = new PackageManager(fs);
        await manager.initialize();
    }

    try {
        await mount();
        await manager.install(release.url, undefined, { ...release, packageType: 'system' });
        const receipt = await fs.readFile(receiptPath, 'utf8');
        const metadata = JSON.parse(receipt).package;
        const entry = metadata.entry;
        const original = await fs.readFile(`${installRoot}/${entry}`);
        await driver.dispose();

        // A fresh VFS instance must still verify and open the installed v2 receipt.
        await mount();
        const reader = await manager.openSystemPackage(name);
        const persisted = {
            receiptUnchanged: await fs.readFile(receiptPath, 'utf8') === receipt,
            verified: (await manager.verify(name)).valid,
            entryUnchanged: await sha256Hex(await reader.readFile(entry)) === await sha256Hex(original),
            payloadVersion: reader.metadata.signature.payloadVersion
        };

        const versions = [undefined, 1, 3];
        const rejected = [];
        for (const payloadVersion of versions) {
            const oldReceipt = JSON.stringify({ schemaVersion: 1, package: {
                ...legacyMetadata, signature: { ...legacyMetadata.signature, payloadVersion }
            } });
            // This fixture is written only into the disposable browser profile.
            await fs.writeFile(receiptPath, oldReceipt, 'utf8');
            const registered = await manager.get(name);
            const verifyError = await rejectionMessage(() => manager.verify(name));
            const openError = await rejectionMessage(() => manager.openSystemPackage(name));
            const provisionError = await rejectionMessage(() => provisionSystemPackages(manager));
            rejected.push({
                verifyError, openError, provisionError,
                receiptUnchanged: await fs.readFile(receiptPath, 'utf8') === oldReceipt,
                registryUnchanged: JSON.stringify(await manager.get(name)) === JSON.stringify(registered),
                filesUnchanged: (await Promise.all(Object.entries(metadata.content.files).map(async ([file, expected]) =>
                    await sha256Hex(await fs.readFile(`${installRoot}/${file}`)) === expected.sha256))).every(Boolean)
            });
        }

        // A missing registry entry must not allow provisioning to overwrite a receipt.
        await manager.registry.unregister(name);
        const unregisteredReceipt = await fs.readFile(receiptPath, 'utf8');
        const unregisteredError = await rejectionMessage(() => provisionSystemPackages(manager));
        return {
            persisted, rejected, unregisteredError,
            unregisteredReceiptUnchanged: await fs.readFile(receiptPath, 'utf8') === unregisteredReceipt,
            stillUnregistered: await manager.get(name) === null
        };
    } finally {
        await driver?.dispose();
    }
};
