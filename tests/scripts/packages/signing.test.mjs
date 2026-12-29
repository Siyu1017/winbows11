import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign, verify } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { unzipSync } from 'fflate';
import { sha256 } from '@noble/hashes/sha2.js';
import { createPackageSigningPayloadBytes, decodePackageSignature } from '../../../src/shared/packages/signing-payload.js';
import { verifyEd25519 } from '../../../src/shared/crypto/ed25519.ts';
import { signPackage, verifyPackage } from '../../../scripts/packages/package-signing.js';
import { createSystemCatalogPayloadBytes, resolveCatalogResourceUrl } from '../../../src/shared/packages/catalog-payload.js';
import { isSystemPackage, REQUIRED_SYSTEM_PACKAGE_NAMES, SYSTEM_PACKAGE_PREFIX } from '../../../src/shared/packages/constants.js';
import { verifyPackageArtifacts } from '../../../scripts/packages/verify-artifacts.js';
import { packageDirectory, testPublicKeys, isolatedSigningEnvironment, writeTestPublicKeys } from './test-baseline.mjs';
import { officialPublicKeys } from '../../../scripts/packages/signing-keys.js';
import { verifySystemCatalog } from '../../../scripts/packages/catalog-signing.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const locales = ['en-US', 'zh-TW', 'ja-JP', 'th-TH', 'de-DE'];
const { packagePublicKey: trustedKey, catalogPublicKey: SYSTEM_CATALOG_PUBLIC_KEY } = testPublicKeys;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const nobleHash = bytes => Buffer.from(sha256(bytes)).toString('hex');
const legacy = ['v1.1.0', 'v1.1.1'].map(version => JSON.parse(fs.readFileSync(
    new URL(`fixtures/${version}-command-prompt.json`, import.meta.url), 'utf8'
)));
const publishedV2 = JSON.parse(fs.readFileSync(path.join(packageDirectory, 'Microhard.Winbows.CommandPrompt/package.json'), 'utf8'));
const publishedCatalog = JSON.parse(fs.readFileSync(path.join(packageDirectory, 'system-packages.json'), 'utf8'));

test('published official v2 signatures remain valid under the pinned keys and reject another trust root', () => {
    const metadata = JSON.parse(fs.readFileSync(new URL('fixtures/official-v2-command-prompt.json', import.meta.url), 'utf8'));
    const catalog = JSON.parse(fs.readFileSync(new URL('fixtures/official-v2-catalog.json', import.meta.url), 'utf8'));
    const other = generateKeyPairSync('ed25519');
    assert.ok(verifyPackage(metadata, officialPublicKeys.packagePublicKey));
    assert.doesNotThrow(() => verifySystemCatalog(catalog, officialPublicKeys.catalogPublicKey));
    assert.equal(verifyPackage(metadata, other.publicKey), false);
    assert.throws(() => verifySystemCatalog(catalog, other.publicKey), /signature/);
    const signed = {...metadata, signature: signPackage(metadata, other.privateKey, 'winbows-system-1')};
    assert.equal(verifyPackage(signed, officialPublicKeys.packagePublicKey), false);
    const foreignCatalog = {...catalog, signature: sign(null, createSystemCatalogPayloadBytes(catalog), other.privateKey).toString('base64')};
    assert.throws(() => verifySystemCatalog(foreignCatalog, officialPublicKeys.catalogPublicKey), /signature/);
});

test('system package namespace uses the exact case-sensitive trailing-dot boundary', () => {
    assert.equal(SYSTEM_PACKAGE_PREFIX, 'Microhard.Winbows.');
    for (const name of ['Microhard.Winbows.CommandPrompt', 'Microhard.Winbows.FutureApp', 'Microhard.Winbows.App_2-beta']) {
        assert.equal(isSystemPackage(name), true, name);
    }
    for (const name of ['Microhard.WinbowsApp', 'Microhard.WinbowsExtra.App', 'Microhard.Winbows',
        'Microhard.Winbows.', 'Microhard.Winbows..App', 'Microhard.Winbows.App.More', 'Microhard.Winbows.2App',
        'Microhard.Winbows.App/Other', 'Microhard.Winbows. App', 'microhard.Winbows.App', 'Microhard.winbows.App',
        '', null, undefined, 1, {}]) {
        assert.equal(isSystemPackage(name), false, String(name));
    }

    const entry = name => ({ name, version: '1.0.0', url: `/packages/${name}/package.json`,
        archiveUrl: `/packages/${name}/${name}.zip`, archiveSha256: 'a'.repeat(64) });
    const withEntry = name => ({ ...publishedCatalog, packages: [...publishedCatalog.packages, entry(name)] });
    assert.doesNotThrow(() => createSystemCatalogPayloadBytes(withEntry('Microhard.Winbows.FutureApp')));
    for (const name of ['Microhard.WinbowsApp', 'Microhard.WinbowsExtra.App', 'Microhard.Winbows']) {
        assert.throws(() => createSystemCatalogPayloadBytes(withEntry(name)), /Invalid official system catalog package/);
    }
});

test('release artifact verification requires boot-critical entries and catalog membership', async () => {
    const packages = packageDirectory;
    const essential = REQUIRED_SYSTEM_PACKAGE_NAMES[0];
    await assert.rejects(verifyPackageArtifacts(packages, { ...testPublicKeys, catalogEntries: publishedCatalog.packages.filter(pkg => pkg.name !== essential) }),
        /missing essential package/);
    const optional = publishedCatalog.packages.find(pkg => !REQUIRED_SYSTEM_PACKAGE_NAMES.includes(pkg.name));
    assert.ok(optional);
    await assert.rejects(verifyPackageArtifacts(packages, { ...testPublicKeys, catalogEntries: publishedCatalog.packages.filter(pkg => pkg.name !== optional.name) }),
        /Official package authentication failed/);
});
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const testPublicKey = publicKey.export({ type: 'spki', format: 'pem' });

test('catalog URL locators allow different paths without changing signed bytes or identity validation', async () => {
    const catalog = structuredClone(publishedCatalog);
    const entry = catalog.packages[0];
    entry.url = '../metadata/app.json?channel=stable';
    entry.archiveUrl = 'http://cdn.example.test/v3/download?file=package';
    const payload = createSystemCatalogPayloadBytes(catalog);
    const signature = sign(null, payload, privateKey);
    const signedEntry = JSON.parse(new TextDecoder().decode(payload)).at(-1).find(item => item[0] === entry.name);
    assert.equal(signedEntry[2], entry.url);
    assert.equal(signedEntry[4], entry.archiveUrl);
    assert.equal(resolveCatalogResourceUrl(entry.url, 'https://cdn.example.test/catalogs/official.json'), 'https://cdn.example.test/metadata/app.json?channel=stable');
    assert.ok(verify(null, createSystemCatalogPayloadBytes(JSON.parse(JSON.stringify(catalog))), publicKey, signature));
    await verifyPackageArtifacts(packageDirectory, { ...testPublicKeys, catalogEntries: catalog.packages });
    for (const field of ['url', 'archiveUrl']) {
        const tampered = structuredClone(catalog);
        tampered.packages[0][field] = 'https://mirror.example.test/another/location';
        assert.equal(verify(null, createSystemCatalogPayloadBytes(tampered), publicKey, signature), false);
        tampered.packages[0][field] = 'http://';
        assert.throws(() => createSystemCatalogPayloadBytes(tampered), /Invalid official .* URL/);
    }
    assert.ok(verify(null, createSystemCatalogPayloadBytes(publishedCatalog), SYSTEM_CATALOG_PUBLIC_KEY, Buffer.from(publishedCatalog.signature, 'base64')));
});

const orderedPaths = ['10', '2', 'A.txt', 'a.txt', 'app.wrt', 'app/dist/container.js', 'e\u0301.txt', '\u00e9.txt', '\u6587.txt', '\u{1f600}.txt', '\ue000.txt'];
const unsigned = structuredClone(legacy[0]);
delete unsigned.signature;
unsigned.commands = ['z-command', 'a-command'];
unsigned.protocols = ['z-scheme', 'a-scheme'];
unsigned.content.files = Object.fromEntries([...orderedPaths].reverse().map((name, index) => [name, { size: index, sha256: 'a'.repeat(64) }]));

// Supply real locale collation to any accidental localeCompare call, including
// on Windows where process environment variables do not set Node's default ICU locale.
function withLocale(locale, operation) {
    const original = String.prototype.localeCompare;
    const collator = new Intl.Collator(locale);
    String.prototype.localeCompare = function (other) { return collator.compare(String(this), other); };
    try { return operation(); }
    finally { String.prototype.localeCompare = original; }
}

test('v2 payload uses fixed UTF-16 order, byte encoding and hashes across locales', () => {
    const expected = [
        'winbows-package-v2', 'commands:["a-command","z-command"]', 'protocols:["a-scheme","z-scheme"]',
        unsigned.name, unsigned.version, unsigned.archive.sha256,
        ...orderedPaths.map(name => `${name}:${unsigned.content.files[name].size}:${'a'.repeat(64)}`)
    ].join('\n');
    const expectedBytes = Buffer.from(expected, 'utf8');
    const signature = signPackage(unsigned, privateKey, 'test-key');
    assert.equal(signature.payloadVersion, 2);
    const signed = { ...unsigned, signature };
    for (const locale of locales) withLocale(locale, () => {
        const reordered = JSON.parse(JSON.stringify(signed));
        reordered.content.files = Object.fromEntries(Object.entries(reordered.content.files).reverse());
        reordered.commands.reverse();
        reordered.protocols.reverse();
        const bytes = createPackageSigningPayloadBytes(reordered);
        assert.deepEqual(Buffer.from(bytes), expectedBytes, locale);
        assert.equal(nobleHash(bytes), hash(expectedBytes), locale);
        assert.deepEqual(signPackage(reordered, privateKey, 'test-key'), signature, locale);
        assert.ok(verifyPackage(reordered, publicKey), locale);
    });
});

test('localized v2 metadata signs the locale mapping deterministically', () => {
    const metadata = { ...unsigned, locales: { 'zh-TW': 'locales/zh-TW.json', 'en-US': 'locales/en-US.json' } };
    const signed = { ...metadata, signature: signPackage(metadata, privateKey, 'test-key') };
    assert.ok(verifyPackage(signed, publicKey));
    const reordered = { ...signed, locales: { 'en-US': 'locales/en-US.json', 'zh-TW': 'locales/zh-TW.json' } };
    assert.deepEqual(createPackageSigningPayloadBytes(reordered), createPackageSigningPayloadBytes(signed));
    assert.ok(verifyPackage(reordered, publicKey));
    assert.equal(verifyPackage({ ...signed, locales: { ...signed.locales, 'zh-TW': 'other.json' } }, publicKey), false);
    assert.equal(verifyPackage({ ...signed, locales: undefined }, publicKey), false);
});

test('published v1 signatures and legacy receipt JSON are rejected', () => {
    for (const metadata of legacy) {
        const receipt = JSON.parse(JSON.stringify({ schemaVersion: 1, package: metadata }));
        assert.equal(verifyPackage(receipt.package, trustedKey), false);
        assert.throws(() => createPackageSigningPayloadBytes(receipt.package), /Missing package signature payload version/);
        receipt.package.signature.payloadVersion = 1;
        assert.equal(verifyPackage(receipt.package, trustedKey), false);
        assert.throws(() => createPackageSigningPayloadBytes(receipt.package), /Unsupported package signature payload version/);
    }
});

test('payload versions cannot be substituted and malformed signatures are rejected', () => {
    const signed = { ...unsigned, signature: signPackage(unsigned, privateKey, 'test-key') };
    for (const payloadVersion of [undefined, 1, 3, null, '2']) {
        const invalid = { ...signed, signature: { ...signed.signature, payloadVersion } };
        assert.equal(verifyPackage(invalid, publicKey), false);
        assert.throws(() => createPackageSigningPayloadBytes(invalid), /package signature payload version/);
    }
    const inherited = Object.assign(Object.create({ payloadVersion: 2 }), {
        algorithm: signed.signature.algorithm, keyId: signed.signature.keyId, value: signed.signature.value
    });
    assert.equal(verifyPackage({ ...signed, signature: inherited }, publicKey), false);
    for (const value of [signed.signature.value + '!', 'AA==', Buffer.alloc(63).toString('base64'), Buffer.alloc(65).toString('base64')]) {
        assert.equal(verifyPackage({ ...signed, signature: { ...signed.signature, value } }, publicKey), false);
    }
    const changed = structuredClone(signed);
    changed.content.files['app.wrt'].size++;
    assert.equal(verifyPackage(changed, publicKey), false);
});

test('actual Ed25519 wrapper verifies v2 with native and noble backends', async () => {
    const signed = { ...unsigned, signature: signPackage(unsigned, privateKey, 'test-key') };
    const cases = [[publishedV2, trustedKey], [signed, testPublicKey]];
    async function verify(implementation, backend) {
        for (const [metadata, key] of cases) {
            const bytes = createPackageSigningPayloadBytes(metadata);
            const signature = decodePackageSignature(metadata.signature.value);
            const trace = {};
            assert.equal(await implementation(key, signature, bytes, trace), true);
            assert.equal(trace.backend, backend);
            bytes[bytes.length - 1] ^= 1;
            assert.equal(await implementation(key, signature, bytes), false);
        }
        const payload = createSystemCatalogPayloadBytes(publishedCatalog);
        for (const locale of locales) withLocale(locale, () => assert.deepEqual(createSystemCatalogPayloadBytes({ ...publishedCatalog, packages: [...publishedCatalog.packages].reverse() }), payload));
        const signature = decodePackageSignature(publishedCatalog.signature);
        const trace = {};
        assert.equal(await implementation(SYSTEM_CATALOG_PUBLIC_KEY, signature, payload, trace), true);
        assert.equal(trace.backend, backend);
        payload[payload.length - 1] ^= 1;
        assert.equal(await implementation(SYSTEM_CATALOG_PUBLIC_KEY, signature, payload), false);
    }
    await verify(verifyEd25519, 'webcrypto');
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    try {
        Object.defineProperty(globalThis, 'crypto', { configurable: true, value: {} });
        const fallback = await import('../../../src/shared/crypto/ed25519.ts?noble-test');
        await verify(fallback.verifyEd25519, 'noble');
    } finally {
        Object.defineProperty(globalThis, 'crypto', descriptor);
    }
});

test('baseline system packages match their signatures, catalog, archives and extracted file hashes', () => {
    const packages = packageDirectory;
    const index = JSON.parse(fs.readFileSync(path.join(packages, 'system-packages.json'), 'utf8'));
    const generalIndex = JSON.parse(fs.readFileSync(path.join(packages, 'packages.json'), 'utf8'));
    assert.deepEqual(index.packages.map(pkg => pkg.name).sort(), generalIndex.packages.filter(pkg => isSystemPackage(pkg.name)).map(pkg => pkg.name).sort());
    assert.ok(REQUIRED_SYSTEM_PACKAGE_NAMES.every(name => index.packages.some(pkg => pkg.name === name)));
    assert.ok(verify(null, createSystemCatalogPayloadBytes(index), SYSTEM_CATALOG_PUBLIC_KEY, Buffer.from(index.signature, 'base64')));
    assert.ok(index.packages.length > 0);
    for (const entry of index.packages) {
        const directory = path.join(packages, entry.name);
        const metadata = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
        assert.equal(metadata.signature.payloadVersion, 2);
        for (const locale of locales) withLocale(locale, () => assert.ok(verifyPackage(metadata, trustedKey), `${entry.name}: ${locale}`));
        const zip = fs.readFileSync(path.join(directory, metadata.archive.file));
        assert.equal(metadata.name, entry.name);
        assert.equal(metadata.version, entry.version);
        assert.equal(zip.length, metadata.archive.size);
        assert.equal(hash(zip), entry.archiveSha256);
        assert.equal(hash(zip), metadata.archive.sha256);
        const files = Object.entries(unzipSync(zip)).filter(([name]) => !name.endsWith('/'));
        assert.equal(files.length, Object.keys(metadata.content.files).length);
        for (const [name, contents] of files) {
            assert.equal(contents.length, metadata.content.files[name].size);
            assert.equal(hash(contents), metadata.content.files[name].sha256);
            assert.equal(nobleHash(contents), metadata.content.files[name].sha256);
        }
    }
});

test('development package builder is deterministic across locales and preserves the official catalog', () => {
    const logs = path.join(root, 'logs');
    fs.mkdirSync(logs, { recursive: true });
    const scratch = fs.mkdtempSync(path.join(logs, 'package-signing-'));
    try {
        for (const relative of ['scripts/build-packages.js', 'scripts/project-config.js', 'scripts/packages/signing-keys.js', 'scripts/packages/package-signing.js', 'scripts/packages/signing.js', 'src/shared/packages/signing-payload.js', 'src/shared/packages/constants.js', 'src/shared/packages/catalog-payload.js', 'src/shared/packages/system-key.js', 'src/shared/packages/catalog-key.js', 'src/shared/packages/locales.js', 'src/shared/i18n.js']) {
            const target = path.join(scratch, relative);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.copyFileSync(path.join(root, relative), target);
        }
        const name = 'Microhard.Winbows.CommandPrompt';
        const source = path.join(scratch, 'src/packages/system-apps', name);
        fs.mkdirSync(path.join(source, 'app/dist'), { recursive: true });
        fs.mkdirSync(path.join(scratch, 'keys'));
        fs.writeFileSync(path.join(scratch, 'keys/winbows-system-private.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }));
        writeTestPublicKeys(path.join(scratch, 'src/shared/packages'), {
            packagePublicKey: testPublicKey,
            catalogPublicKey: generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' })
        });
        const officialPath = path.join(scratch, 'public/packages/system-packages.json');
        fs.mkdirSync(path.dirname(officialPath), { recursive: true });
        const originalCatalog = fs.readFileSync(path.join(packageDirectory, 'system-packages.json'));
        fs.writeFileSync(officialPath, originalCatalog);
        const { archive, content, signature, ...manifest } = legacy[0];
        fs.writeFileSync(path.join(source, 'manifest.json'), JSON.stringify({ ...manifest, name, entry: 'app.wrt', icon: 'icon.svg' }));
        for (const file of ['app.wrt', 'app/dist/container.js', 'icon.svg', '10', '2', 'a.txt', 'z.txt', '\u00e9.txt', '\u6587.txt', '\u{1f600}.txt']) {
            fs.writeFileSync(path.join(source, file), file);
        }
        let expected;
        for (const [index, locale] of locales.entries()) {
            const file = path.join(source, 'app.wrt');
            fs.chmodSync(file, index % 2 === 0 ? 0o600 : 0o755);
            fs.utimesSync(file, new Date(2020, 0, index + 1), new Date(2020, 0, index + 1));
            const preload = `const collator = new Intl.Collator(${JSON.stringify(locale)}); String.prototype.localeCompare = function (other) { return collator.compare(String(this), other); };`;
            execFileSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(preload)}`, path.join(scratch, 'scripts/build-packages.js')], { cwd: scratch, env: isolatedSigningEnvironment() });
            const directory = path.join(scratch, 'dev/packages', name);
            const metadata = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
            const zip = fs.readFileSync(path.join(directory, metadata.archive.file));
            assert.equal(metadata.signature.payloadVersion, 2);
            assert.ok(verifyPackage(metadata, publicKey), locale);
            assert.equal(hash(zip), metadata.archive.sha256);
            const candidate = JSON.parse(fs.readFileSync(path.join(scratch, 'dev/packages/system-packages.candidate.json'), 'utf8'));
            assert.equal(Object.hasOwn(candidate, 'releaseSequence'), false);
            assert.equal(fs.existsSync(path.join(scratch, 'dev/packages/system-packages.json')), false);
            assert.deepEqual(fs.readFileSync(officialPath), originalCatalog);
            const built = { metadata, zip, candidate };
            if (expected) assert.deepEqual(built, expected, locale);
            else expected = built;
        }
        execFileSync(process.execPath, [path.join(scratch, 'scripts/build-packages.js')], {
            cwd: scratch, env: { ...isolatedSigningEnvironment(), WINBOWS_CATALOG_ARCHIVE_ORIGIN: 'https://cdn.example.test/releases/v2/' }
        });
        const relocated = JSON.parse(fs.readFileSync(path.join(scratch, 'dev/packages/system-packages.candidate.json'), 'utf8'));
        assert.equal(relocated.packages[0].archiveUrl, `https://cdn.example.test/releases/v2/packages/${name}/${name}.zip`);
        assert.deepEqual(fs.readFileSync(officialPath), originalCatalog);
    } finally {
        if (path.dirname(path.resolve(scratch)) === path.resolve(logs)) fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
});
