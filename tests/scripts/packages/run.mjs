import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import webpack from 'webpack';
import webpackConfig from '../../../webpack.config.js';
import { zipSync } from 'fflate';
import { signPackage } from '../../../scripts/packages/package-signing.js';
import { createPackageSigningPayloadBytes } from '../../../src/shared/packages/signing-payload.js';
import { packageDirectory, testPublicKeys, useTestPublicKeys } from './test-baseline.mjs';
import { createSystemCatalogPayloadBytes, MIN_SYSTEM_CATALOG_SEQUENCE } from '../../../src/shared/packages/catalog-payload.js';
import { isSystemPackage } from '../../../src/shared/packages/constants.js';

const locales = ['en-US', 'zh-TW', 'ja-JP', 'th-TH', 'de-DE'];
const browserLocations = process.platform === 'win32' ? [
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe'),
    process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'Microsoft/Edge/Application/msedge.exe')
] : process.platform === 'darwin' ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'] : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
const [browserExecutable = browserLocations.find(file => file && existsSync(file)) ?? 'chrome'] = process.argv.slice(2);
const privateBrowsing = process.env.WINBOWS_TEST_PRIVATE === '1';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const logs = path.join(root, 'logs');
await fs.mkdir(logs, { recursive: true });
const scratch = await fs.mkdtemp(path.join(logs, 'package-signing-browser-'));
let browser, server, socket;
const packages = packageDirectory;
const publishedIndex = JSON.parse(await fs.readFile(path.join(packages, 'system-packages.json'), 'utf8'));
const release = publishedIndex.packages.find(pkg => pkg.name === 'Microhard.Winbows.CommandPrompt');
const missingRelease = publishedIndex.packages.find(pkg => pkg.name === 'Microhard.Winbows.Edge');
const infoRelease = publishedIndex.packages.find(pkg => pkg.name === 'Microhard.Winbows.Info');
const applicationIndex = JSON.parse(await fs.readFile(path.join(packages, 'packages.json'), 'utf8'));
const applicationRelease = applicationIndex.packages.find(pkg => pkg.name === 'Microhard.VisualStudioCode');
const publishedMetadata = JSON.parse(await fs.readFile(path.join(packages, release.name, 'package.json'), 'utf8'));
const fixturesByName = new Map();
for (const item of [...publishedIndex.packages, applicationRelease]) {
    const metadata = JSON.parse(await fs.readFile(path.join(packages, item.name, 'package.json'), 'utf8'));
    fixturesByName.set(item.name, { metadata, archive: await fs.readFile(path.join(packages, item.name, metadata.archive.file)) });
}
// Test-only trusted key: exercise a correctly signed but invalid ZIP without
// using the project's private signing key or changing production trust policy.
const extractionKey = generateKeyPairSync('ed25519');
const catalogKey = generateKeyPairSync('ed25519');

function wrtFixture(name, signed, version = '1.0.0', revision = '') {
    const manifest = { schemaVersion: 1, name, displayName: 'WRT integrity fixture', version,
        description: '', author: 'Tests', type: 'cli-app', entry: 'entry.wrt', icon: 'icon.txt' };
    const files = {
        'manifest.json': JSON.stringify(manifest),
        'entry.wrt': `const result = await requireAsync('./lib/module.js'); process.stdout.write(result); return result;\n// ${revision}`,
        'lib/module.js': `module.exports = (await requireAsync('./nested.js')) + '-module';`,
        'lib/nested.js': `module.exports = 'verified';`,
        'lib/escape.js': `module.exports = await requireAsync('C:/User/wrt-integrity/external.js');`,
        'escape.wrt': `return await requireAsync('./lib/escape.js');`,
        'window.html': `<script>process.stdout.write('inline-');</script><script src="./window.js"></script>`,
        'window.js': `process.stdout.write('window');`,
        'escape.html': `<script src="/User/wrt-integrity/external.js"></script>`,
        'icon.txt': 'icon'
    };
    const bytes = Object.fromEntries(Object.entries(files).map(([file, text]) => [file, Buffer.from(text)]));
    const sha256 = value => createHash('sha256').update(value).digest('hex');
    const archive = zipSync(bytes);
    const metadata = { ...manifest, archive: { file: `${name}.zip`, size: archive.length, sha256: sha256(archive) },
        content: { files: Object.fromEntries(Object.entries(bytes).map(([file, data]) => [file, { size: data.length, sha256: sha256(data) }])) } };
    if (signed) metadata.signature = signPackage(metadata, extractionKey.privateKey, 'migration-test-system');
    return { metadata, files, archive };
}

const wrtFixtures = [wrtFixture('Microhard.Winbows.Info', true), wrtFixture('Tests.WRTIntegrity', false)]
    .map(({ metadata, files }) => ({ metadata, files }));
const futureName = 'Microhard.Winbows.FutureApp';
const futureFixture = wrtFixture(futureName, true);
fixturesByName.set(futureName, futureFixture);
const futureRelease = { name: futureName, version: futureFixture.metadata.version,
    url: `/packages/${futureName}/package.json`, archiveUrl: `/packages/${futureName}/${futureName}.zip`,
    archiveSha256: futureFixture.metadata.archive.sha256 };
let catalogSequence = publishedIndex.releaseSequence;
let lastCatalogEntries;
let lastSignedCatalog;
function signedCatalog(entries, sequence) {
    const catalog = { schemaVersion: 2, keyId: publishedIndex.keyId, releaseSequence: sequence, generatedAt: publishedIndex.generatedAt, packages: entries };
    return { ...catalog, signature: sign(null, createSystemCatalogPayloadBytes(catalog), catalogKey.privateKey).toString('base64') };
}
function fixtureCatalog(entries) {
    const serialized = JSON.stringify(entries);
    if (serialized !== lastCatalogEntries) {
        lastCatalogEntries = serialized;
        lastSignedCatalog = signedCatalog(entries, ++catalogSequence);
    }
    return lastSignedCatalog;
}
const invalidArchive = Buffer.alloc(32, 7);
const invalidMetadata = structuredClone(fixturesByName.get(missingRelease.name).metadata);
invalidMetadata.archive.size = invalidArchive.length;
invalidMetadata.archive.sha256 = createHash('sha256').update(invalidArchive).digest('hex');
invalidMetadata.signature = signPackage(invalidMetadata, extractionKey.privateKey, 'migration-test-system');
let migrationScenario = '';
let migrationCatalog = false;
let packageRedirect = '';
let catalogRedirect = false;
const policyFixtures = new Map();
let policyFault = null;
const redirectApplicationAlias = 'Microhard.Winbows.RedirectApplication';
const alternateMetadata = '/delivery/meta/command.json?channel=stable';
const alternateArchive = '/delivery/archive/command?channel=stable';
const metadataAlias = '/mirrors/command.json';
let packageRequests = 0;

async function waitFor(label, work) {
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
        const result = await work();
        if (result) return result;
        await delay(100);
    }
    throw new Error(`Timed out waiting for ${label}`);
}

let nextId = 0;
async function cdp(method, params = {}) {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
        const finish = (error, result) => {
            clearTimeout(timer);
            socket.removeEventListener('message', receive);
            if (error) reject(error);
            else resolve(result);
        };
        const timer = setTimeout(() => finish(new Error(`Timed out: ${method}`)), 45_000);
        const receive = ({ data }) => {
            const message = JSON.parse(data);
            if (message.id === id) finish(message.error && new Error(`${method}: ${message.error.message}`), message.result);
        };
        socket.addEventListener('message', receive);
        socket.send(JSON.stringify({ id, method, params }));
    });
}

async function evaluate(expression) {
    const result = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
}

async function clickMigrationButton(text) {
    return evaluate(`(() => {
        const button = [...document.querySelectorAll('button')].find(item => item.textContent === ${JSON.stringify(text)});
        if (!button) return false;
        button.click();
        return true;
    })()`);
}

async function dialogStyle(title) {
    return evaluate(`(() => {
        const heading = [...document.querySelectorAll('div')].find(item => !item.children.length && item.textContent === ${JSON.stringify(title)});
        if (!heading) return false;
        const dialog = heading.parentElement;
        const overlay = getComputedStyle(dialog.parentElement);
        const card = getComputedStyle(dialog);
        const button = getComputedStyle(dialog.querySelector('button'));
        return { overlay: [overlay.position, overlay.backgroundColor, overlay.alignItems, overlay.justifyContent],
            dialog: [card.backgroundColor, card.borderRadius, card.padding, card.fontFamily, card.boxShadow],
            button: [button.backgroundColor, button.borderRadius, button.fontSize] };
    })()`);
}

async function captureMigrationUI(name) {
    const directory = process.env.WINBOWS_MIGRATION_UI_CAPTURE_DIR;
    if (!directory) return;
    await fs.mkdir(directory, { recursive: true });
    const screenshot = await cdp('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile(path.join(directory, name + '.png'), Buffer.from(screenshot.data, 'base64'));
}

try {
    const [config] = webpackConfig({ BUILD_ID: '5100000000000002' }, { mode: 'production' });
    useTestPublicKeys(config, scratch, { ...testPublicKeys, catalogPublicKey: catalogKey.publicKey.export({ type: 'spki', format: 'pem' }) });
    config.mode = 'production';
    config.entry = fileURLToPath(new URL('browser-entry.js', import.meta.url));
    config.output.path = path.join(scratch, 'assets');
    const fixtureKeys = path.join(scratch, 'migration-test-keys.js');
    await fs.writeFile(fixtureKeys, `import { TRUSTED_PACKAGE_KEYS as original } from '../../src/os/packages/trustedKeys.ts';\nexport const TRUSTED_PACKAGE_KEYS = { ...original, 'migration-test-system': { algorithm: 'Ed25519', role: 'system', publicKeyPem: ${JSON.stringify(extractionKey.publicKey.export({ type: 'spki', format: 'pem' }))} } };`);
    config.plugins.push(new webpack.NormalModuleReplacementPlugin(/^\.\/trustedKeys$/, fixtureKeys));
    const compiler = webpack(config);
    try {
        await new Promise((resolve, reject) => compiler.run((error, stats) => {
            if (error) reject(error);
            else if (stats.hasErrors()) reject(new Error(stats.toString({ all: false, errors: true })));
            else resolve();
        }));
    } finally {
        await new Promise(resolve => compiler.close(resolve));
    }
    const kernel = await fs.readFile(path.join(config.output.path, 'kernel.js'));
    const migrationStyles = await fs.readFile(path.join(root, 'src/pages/index.css'));
    server = createServer((req, res) => {
        if (req.url === '/kernel.js') {
            res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }).end(kernel);
        } else if (req.url === '/migration-style.css') {
            res.writeHead(200, { 'Content-Type': 'text/css' }).end(migrationStyles);
        } else if (req.url === '/packages/system-packages.json' || req.url === '/delivery/catalog/system.json') {
            if (policyFault?.name === 'catalog') return res.writeHead(503).end();
            if (catalogRedirect && req.url === '/packages/system-packages.json') {
                return res.writeHead(302, { Location: '/delivery/catalog/system.json' }).end();
            }
            const edge = migrationScenario === 'extraction' ? { ...missingRelease, archiveSha256: invalidMetadata.archive.sha256 } : missingRelease;
            const entries = publishedIndex.packages.map(item => {
                const policy = policyFixtures.get(item.name)?.metadata;
                if (policy) return { ...item, version: policy.version, archiveSha256: policy.archive.sha256 };
                return item.name === edge.name ? edge : catalogRedirect && item.name === release.name
                    ? { ...item, url: '../meta/command.json?channel=stable', archiveUrl: '../archive/command?channel=stable' } : item;
            });
            const catalog = fixtureCatalog(entries);
            res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(
                migrationScenario === 'catalog-signature' ? { ...catalog, signature: 'AAAA' } : catalog
            ));
        } else if (req.url === '/packages/packages.json' || req.url === '/delivery/catalog/store.json') {
            if (catalogRedirect && req.url === '/packages/packages.json') return res.writeHead(302, { Location: '/delivery/catalog/store.json' }).end();
            const entries = applicationIndex.packages.map(item => {
                const policy = policyFixtures.get(item.name)?.metadata;
                if (policy) return { ...item, version: policy.version, archiveSha256: policy.archive.sha256 };
                if (!catalogRedirect) return item;
                return item.name === applicationRelease.name ? { ...item, url: '../apps/ide.json', iconUrl: 'https://icons.example.test/ide.svg' }
                    : item.name === release.name ? { ...item, url: '../unused/command.json', iconUrl: '../icons/command.svg' } : item;
            });
            res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ...applicationIndex, packages: entries }));
        } else if (req.url === alternateMetadata || req.url === metadataAlias) {
            res.writeHead(302, { Location: `/redirected/packages/${release.name}/package.json` }).end();
        } else if (req.url === alternateArchive) {
            res.writeHead(302, { Location: `/redirected/packages/${release.name}/${release.name}.zip` }).end();
        } else if (req.url === '/delivery/apps/ide.json') {
            res.writeHead(302, { Location: `/redirected/packages/${applicationRelease.name}/package.json` }).end();
        } else if (req.url.startsWith('/packages/') || req.url.startsWith('/redirected/packages/')) {
            packageRequests++;
            const redirected = req.url.startsWith('/redirected/packages/');
            const [, , requestedName, file] = (redirected ? req.url.slice('/redirected'.length) : req.url).split('/');
            const name = requestedName === redirectApplicationAlias ? applicationRelease.name : requestedName;
            if (requestedName === redirectApplicationAlias && file !== 'package.json') return res.writeHead(404).end();
            if (packageRedirect && !redirected && (isSystemPackage(name) || requestedName === redirectApplicationAlias)) {
                return res.writeHead(302, { Location: `/redirected/packages/${name}/${file}` }).end();
            }
            const fixture = policyFixtures.get(name) ?? fixturesByName.get(name);
            const fault = policyFault?.name === name ? policyFault.kind : redirected ? packageRedirect : name === missingRelease.name ? migrationScenario : '';
            if (!fixture || (!migrationCatalog && name !== release.name)) return res.writeHead(404).end();
            if (file === 'package.json') {
                if (fault === 'network') return res.writeHead(503).end();
                let metadata = fixture.metadata;
                if (fault === 'legacy-signature') metadata = { ...metadata, signature: { ...metadata.signature, payloadVersion: 1 } };
                if (fault === 'signature') {
                    metadata = structuredClone(metadata);
                    const signature = Buffer.from(metadata.signature.value, 'base64');
                    signature[0] ^= 1;
                    metadata.signature.value = signature.toString('base64');
                }
                if (fault === 'extraction') metadata = invalidMetadata;
                if (fault === 'identity') metadata = fixturesByName.get(missingRelease.name).metadata;
                return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(metadata));
            }
            if (file !== fixture.metadata.archive.file) return res.writeHead(404).end();
            if (fault === 'archive-http') return res.writeHead(503).end();
            let archive = fixture.archive;
            if (fault === 'interruption') archive = archive.subarray(0, 20);
            if (fault === 'hash') { archive = Buffer.from(archive); archive[0] ^= 1; }
            if (fault === 'extraction') archive = invalidArchive;
            res.writeHead(200, { 'Content-Type': 'application/zip' }).end(archive);
        } else {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end('<!doctype html><html style="--winbows-screen-height:100vh"><meta charset="utf-8"><link rel="stylesheet" href="/migration-style.css"><script defer src="/kernel.js"></script><body></body></html>');
        }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;
    const profile = path.join(scratch, 'profile');
    async function launchBrowser() {
        await fs.rm(path.join(profile, 'DevToolsActivePort'), { force: true });
        browser = spawn(browserExecutable, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
            ...(process.platform === 'win32' ? ['--disable-crashpad-for-testing'] : []),
            ...(privateBrowsing ? [/msedge/i.test(browserExecutable) ? '--inprivate' : '--incognito'] : []),
            '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
        let launchError, browserErrors = '';
        browser.once('error', error => { launchError = error; });
        browser.stderr.setEncoding('utf8').on('data', chunk => { browserErrors = (browserErrors + chunk).slice(-4000); });
        const port = await waitFor('browser debugger', async () => {
            if (launchError) throw launchError;
            if (browser.exitCode !== null) throw new Error(`Browser exited: ${browserErrors}`);
            return (await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '')).split('\n')[0];
        });
        const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        socket = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
        await once(socket, 'open');
        socket.addEventListener('message', ({ data }) => {
            const message = JSON.parse(data);
            if (message.method === 'Runtime.exceptionThrown') console.error(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
        });
        await cdp('Runtime.enable');
        return port;
    }
    const port = await launchBrowser();

    const trustedKey = testPublicKeys.packagePublicKey;
    const legacy = await Promise.all(['v1.1.0', 'v1.1.1'].map(async release => JSON.parse(await fs.readFile(new URL(`fixtures/${release}-command-prompt.json`, import.meta.url), 'utf8'))));
    const legacyEdge = JSON.parse(await fs.readFile(new URL('fixtures/v1.1.1-edge.json', import.meta.url), 'utf8'));
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const modern = structuredClone(legacy[0]);
    delete modern.signature;
    modern.content.files['\u00e9.txt'] = { size: 0, sha256: 'a'.repeat(64) };
    modern.content.files['e\u0301.txt'] = { size: 0, sha256: 'b'.repeat(64) };
    modern.signature = signPackage(modern, privateKey, 'test-key');
    const fixtures = [[publishedMetadata, trustedKey], [modern, publicKey.export({ type: 'spki', format: 'pem' })]];
    const unsupported = [...legacy, ...[undefined, 1, 3, null, '2'].map(payloadVersion => ({
        ...publishedMetadata, signature: { ...publishedMetadata.signature, payloadVersion }
    }))];
    const malformed = [
        ['invalid-base64', { ...publishedMetadata, signature: { ...publishedMetadata.signature, value: '!!!!' } }],
        ...[1, 63, 65].map(length => ['invalid-signature-length', { ...publishedMetadata, signature: { ...publishedMetadata.signature, value: Buffer.alloc(length).toString('base64') } }])
    ];
    const modified = structuredClone(publishedMetadata);
    modified.content.files['manifest.json'].size++;
    malformed.push(['signature-mismatch', modified]);

    for (const backend of ['webcrypto', 'noble']) {
        for (const locale of locales) {
            await cdp('Emulation.setLocaleOverride', { locale });
            const url = `${origin}/?locale=${locale}&backend=${backend}`;
            await cdp('Page.navigate', { url });
            await waitFor('signing fixture', () => evaluate(`location.href === ${JSON.stringify(url)} && typeof window.packageSigningTest === 'function'`).catch(() => false));
            assert.equal(await evaluate('new Intl.Locale(Intl.Collator().resolvedOptions().locale).maximize().baseName'),
                await evaluate(`new Intl.Locale(${JSON.stringify(locale)}).maximize().baseName`));
            if (backend === 'noble') await evaluate(`(() => {
                const importKey = SubtleCrypto.prototype.importKey;
                SubtleCrypto.prototype.importKey = function (...args) {
                    if (args[2]?.name === 'Ed25519') return Promise.reject(new DOMException('Fixture: no native Ed25519', 'NotSupportedError'));
                    return importKey.apply(this, args);
                };
            })()`);
            for (const [metadata, key] of fixtures) {
                const result = await evaluate(`packageSigningTest(${JSON.stringify(metadata)}, ${JSON.stringify(key)})`);
                const bytes = createPackageSigningPayloadBytes(metadata);
                assert.deepEqual(result.bytes, Array.from(bytes));
                assert.equal(result.fingerprint, createHash('sha256').update(bytes).digest('hex'));
                assert.equal(result.valid, true);
                assert.equal(result.backend, backend);
                if (metadata.signature.keyId === 'winbows-system-1') {
                    assert.equal(result.trusted, true);
                    assert.equal(result.payloadVersion, 2);
                }
            }
            for (const metadata of unsupported) {
                const result = await evaluate(`packageRejectionTest(${JSON.stringify(metadata)})`);
                assert.match(result.parseError, /package signature payload version; expected version 2/);
                assert.equal(result.valid, false);
                assert.equal(result.reason, 'unsupported-payload-version');
            }
            for (const [reason, metadata] of malformed) {
                const result = await evaluate(`packageRejectionTest(${JSON.stringify(metadata)})`);
                assert.equal(result.parseError, null);
                assert.equal(result.valid, false);
                assert.equal(result.reason, reason);
            }
            console.log(`${locale}, ${backend}: v2 bytes, hashes, signatures and rejection cases passed`);
        }

        const before = packageRequests;
        const lifecycle = await evaluate(`packageReceiptTest(${JSON.stringify(release)}, ${JSON.stringify(legacy[1])}, ${JSON.stringify('package_signing_' + backend)})`);
        assert.deepEqual(lifecycle.persisted, { receiptUnchanged: true, verified: true, entryUnchanged: true, payloadVersion: 2 });
        for (const rejected of lifecycle.rejected) {
            for (const key of ['verifyError', 'openError', 'provisionError']) {
                assert.match(rejected[key], /requires migration to signing payload version 2/);
            }
            assert.equal(rejected.receiptUnchanged, true);
            assert.equal(rejected.registryUnchanged, true);
            assert.equal(rejected.filesUnchanged, true);
        }
        assert.match(lifecycle.unregisteredError, /requires migration to signing payload version 2/);
        assert.equal(lifecycle.unregisteredReceiptUnchanged, true);
        assert.equal(lifecycle.stillUnregistered, true);
        assert.equal(packageRequests - before, 2, 'only explicit v2 installation may download package data');
        console.log(`${backend}: persistent IndexedDB v2 installation and unsupported receipt preservation passed`);
    }

    migrationCatalog = true;
    const fixtureStore = 'official_package_migration';
    const oldReceipts = [legacy[1], legacyEdge];
    const original = await evaluate(`prepareMigrationFixture(${JSON.stringify(fixtureStore)}, ${JSON.stringify(publishedIndex.packages)}, ${JSON.stringify(oldReceipts)}, ${JSON.stringify(applicationRelease)})`);
    assert.deepEqual(original.pending, [release.name, missingRelease.name]);
    for (const [scenario, message] of [
        ['network', /503/], ['archive-http', /503/], ['interruption', /size mismatch/],
        ['signature', /signature verification failed/], ['legacy-signature', /payload version/i],
        ['hash', /archive verification failed/], ['extraction', /zip|archive|invalid/i]
    ]) {
        const store = `migration_isolation_${scenario}`;
        const before = await evaluate(`prepareMigrationFixture(${JSON.stringify(store)}, ${JSON.stringify([release, missingRelease])}, ${JSON.stringify(oldReceipts)}, ${JSON.stringify(applicationRelease)})`);
        migrationScenario = scenario;
        const result = await evaluate(`runMigrationFixture(${JSON.stringify(store)})`);
        assert.match(result.error, message, scenario);
        assert.equal(result.deferred, true, scenario);
        assert.equal(JSON.parse(result.snapshot.installed[release.name].receipt).package.signature.payloadVersion, 2);
        assert.deepEqual(result.snapshot.installed[missingRelease.name], before.installed[missingRelease.name], scenario);
        assert.deepEqual(result.snapshot.protectedFiles, before.protectedFiles, scenario);
        assert.equal(result.snapshot.resumed, true);
        migrationScenario = '';
    }
    console.log('Optional metadata, archive, signature, hash and extraction failures isolated from required migration');
    migrationScenario = 'catalog-signature';
    const badCatalog = await evaluate(`runMigrationFixture(${JSON.stringify(fixtureStore)})`);
    assert.match(badCatalog.error, /catalog signature verification failed/);
    assert.equal(badCatalog.deferred, false);
    migrationScenario = '';
    policyFault = { name: release.name, kind: 'network' };
    const requiredFailure = await evaluate(`runMigrationFixture(${JSON.stringify(fixtureStore)})`);
    assert.match(requiredFailure.error, /503/);
    assert.equal(requiredFailure.deferred, false);
    policyFault = null;
    const journalFailure = await evaluate(`runMigrationFixture(${JSON.stringify(fixtureStore)}, 'journal')`);
    assert.match(journalFailure.error, /Simulated journal failure/);
    assert.equal(journalFailure.deferred, false);
    assert.deepEqual(journalFailure.snapshot.installed, original.installed);
    const interrupted = await evaluate(`runMigrationFixture(${JSON.stringify(fixtureStore)}, 'install')`);
    assert.match(interrupted.error, /Simulated interrupted install/);
    assert.equal(interrupted.fired, true);
    assert.equal(interrupted.deferred, false);
    const unsafe = await evaluate(`runMigrationFixture(${JSON.stringify(fixtureStore)}, 'retry-network')`);
    assert.equal(unsafe.deferred, false);
    assert.match(unsafe.error, /cannot safely be deferred/);
    assert.deepEqual(unsafe.snapshot.installed, interrupted.snapshot.installed);
    assert.equal(JSON.parse(interrupted.snapshot.installed[release.name].receipt).package.signature.payloadVersion, 2);
    assert.deepEqual(interrupted.snapshot.protectedFiles, original.protectedFiles);
    const receiptFailure = await evaluate(`runMigrationFixture(${JSON.stringify(fixtureStore)}, 'receipt')`);
    assert.match(receiptFailure.error, /Simulated interrupted receipt/);
    assert.equal(receiptFailure.fired, true);
    assert.equal(receiptFailure.snapshot.installed[missingRelease.name].receipt, original.installed[missingRelease.name].receipt);
    const beforeRecovery = packageRequests;
    const recovered = await evaluate(`runMigrationFixture(${JSON.stringify(fixtureStore)})`);
    assert.equal(recovered.error, null);
    assert.deepEqual(recovered.snapshot.pending, []);
    assert.equal(packageRequests, beforeRecovery, 'recovery uses durable verified staging');
    const verifiedMigration = await evaluate(`verifyMigrationFixture(${JSON.stringify(fixtureStore)})`);
    assert.equal(verifiedMigration.completed, true);
    assert.ok(Object.values(verifiedMigration.verified).every(Boolean));
    for (const name of [release.name, missingRelease.name]) assert.deepEqual(verifiedMigration.backup[name], original.installed[name]);
    assert.deepEqual(verifiedMigration.before, verifiedMigration.after);
    assert.deepEqual(verifiedMigration.after.installed[infoRelease.name], original.installed[infoRelease.name]);
    assert.deepEqual(verifiedMigration.after.installed[applicationRelease.name], original.installed[applicationRelease.name]);
    assert.deepEqual(verifiedMigration.after.protectedFiles, original.protectedFiles);
    assert.equal(packageRequests, beforeRecovery, 'repeated provisioning must not download migrated packages');
    console.log('Interrupted install, receipt failure, persistent forward recovery, backup preservation, VSCode and ProgramData preservation, and repeat provisioning passed');
    for (const mode of ['missing', 'corrupt-json', 'corrupt-signature']) {
        const result = await evaluate(`repairInvalidReceiptFixture(${JSON.stringify(fixtureStore)}, ${JSON.stringify(mode)})`);
        assert.deepEqual(result, { migrationDetected: false, invalid: true, repaired: true }, mode);
    }
    console.log('Missing and corrupted receipts use the existing verified repair path');

    const quotaStore = 'migration_quota_and_cleanup';
    const quotaOriginal = await evaluate(`prepareMigrationFixture(${JSON.stringify(quotaStore)}, ${JSON.stringify(publishedIndex.packages)}, ${JSON.stringify(oldReceipts)}, null)`);
    for (const fault of ['low-capacity', 'quota-stage', 'quota-backup', 'quota-install', 'quota-receipt']) {
        const result = await evaluate(`runMigrationFixture(${JSON.stringify(quotaStore)}, ${JSON.stringify(fault)})`);
        assert.match(result.error, /insufficient storage|storage is full/i, fault);
        if (fault !== 'low-capacity') assert.equal(result.fired, true, fault);
        if (['low-capacity', 'quota-stage', 'quota-backup'].includes(fault)) assert.deepEqual(result.snapshot.installed, quotaOriginal.installed, fault);
        else assert.equal(result.snapshot.installed[missingRelease.name].receipt, quotaOriginal.installed[missingRelease.name].receipt);
        if (fault === 'quota-backup') await evaluate(`addStaleBackupFixture(${JSON.stringify(quotaStore)})`);
    }
    assert.equal((await evaluate(`runMigrationFixture(${JSON.stringify(quotaStore)})`)).error, null);
    const quotaRecovery = await evaluate(`verifyMigrationFixture(${JSON.stringify(quotaStore)})`);
    for (const name of [release.name, missingRelease.name]) assert.deepEqual(quotaRecovery.backup[name], quotaOriginal.installed[name]);
    assert.equal(quotaRecovery.completed, true);
    assert.deepEqual(await evaluate(`finalizeMigrationFixture(${JSON.stringify(quotaStore)}, true)`), { batch: false, active: true, finalized: true, pending: false });
    assert.deepEqual(await evaluate(`finalizeMigrationFixture(${JSON.stringify(quotaStore)}, false)`), { batch: false, active: false, finalized: false, pending: false });
    console.log('Storage estimate rejection, injected quota failures at four write stages, exact backup retry, boot-pending retention and interrupted cleanup passed');

    // Compare the existing filesystem dialog with the actual package dialog in the same page and CSS.
    await evaluate('startLegacyUIFixture(); true');
    const legacyStyle = await waitFor('filesystem migration confirmation', () => dialogStyle('Data migration required'));
    await captureMigrationUI('filesystem-confirmation');
    assert.equal(await clickMigrationButton('Continue'), true);
    await waitFor('filesystem failure state', () => evaluate('!!document.querySelector(".migrate-task-item.rejected")'));
    assert.equal(await evaluate('document.querySelectorAll(".migrate-task-item").length'), 4);
    assert.equal(await clickMigrationButton('Migrate later'), true);
    assert.equal(await waitFor('filesystem defer', () => evaluate('window.legacyUIResult')), 'deferred');

    const uiStore = 'official_package_migration_ui';
    await evaluate(`prepareMigrationFixture(${JSON.stringify(uiStore)}, ${JSON.stringify([release, missingRelease])}, ${JSON.stringify(oldReceipts)}, null)`);
    await evaluate(`startMigrationUIFixture(${JSON.stringify(uiStore)}); true`);
    const packageStyle = await waitFor('package migration confirmation', () => dialogStyle('Package migration required'));
    assert.deepEqual(packageStyle, legacyStyle);
    assert.match(await evaluate('document.body.innerText'), /user data will be preserved/i);
    await captureMigrationUI('package-confirmation');

    migrationScenario = 'network';
    assert.equal(await clickMigrationButton('Continue'), true);
    await waitFor('package failure state', () => evaluate('!!document.querySelector(".migrate-buttons")'));
    const errorText = await evaluate('document.querySelector(".migrate-task-item.rejected").textContent');
    assert.match(errorText, /503/);
    assert.equal(await evaluate('[...document.querySelectorAll("button")].some(button => button.textContent === "Migrate optional packages later")'), true);
    assert.equal(await evaluate('document.querySelectorAll(".migrate-progress-bar").length'), 2);
    assert.match(await evaluate('document.querySelector(".migrate-task-item:not(.rejected)").textContent'), /Completed/);
    await captureMigrationUI('package-failure');
    await evaluate(`(() => {
        const originalClick = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function () {
            if (this.download.startsWith('winbows-debug-')) window.exportedMigrationLog = fetch(this.href).then(response => response.text());
            else originalClick.call(this);
        };
    })()`);
    assert.equal(await clickMigrationButton('Download debug log'), true);
    const debugLog = await evaluate('window.exportedMigrationLog');
    assert.match(debugLog, /^\/\/VERSION=2,TYPE=NDJSON/);
    assert.match(debugLog, /package-signing-migration/);

    migrationScenario = '';
    const previousPage = await evaluate('performance.timeOrigin');
    await clickMigrationButton('Retry').catch(() => false);
    await waitFor('retry page reload', () => evaluate(`performance.timeOrigin !== ${previousPage} && typeof window.startMigrationUIFixture === 'function'`).catch(() => false));
    await evaluate(`startMigrationUIFixture(${JSON.stringify(uiStore)}); true`);
    await waitFor('resumed package migration completion', () => evaluate('document.querySelectorAll(".migrate-task-item.fulfilled").length === 2 && [...document.querySelectorAll("button")].some(button => button.textContent === "Continue")'));
    await captureMigrationUI('package-complete');
    assert.equal(await clickMigrationButton('Continue'), true);
    assert.equal(await waitFor('package migration UI completion', () => evaluate('window.migrationUIResult')), 'complete');
    const finalUI = await evaluate(`runMigrationFixture(${JSON.stringify(uiStore)})`);
    assert.deepEqual(finalUI.snapshot.pending, []);
    console.log('Shared migration dialog visual styles, progress, failure, debug export, retry/reload, resume, completion and filesystem defer passed');

    // A memory-only volume must retry in place because a reload would discard its data.
    await evaluate(`startTemporaryMigrationUIFixture(${JSON.stringify(missingRelease)}, ${JSON.stringify(legacyEdge)}); true`);
    await waitFor('temporary storage warning', () => evaluate('document.body.innerText.includes("temporary storage")'));
    migrationScenario = 'network';
    assert.equal(await clickMigrationButton('Continue'), true);
    await waitFor('temporary migration failure', () => evaluate('!!document.querySelector(".migrate-buttons")'));
    const temporaryPage = await evaluate('performance.timeOrigin');
    migrationScenario = '';
    assert.equal(await clickMigrationButton('Retry'), true);
    await waitFor('temporary migration completion', () => evaluate('!!document.querySelector(".migrate-task-item.fulfilled") && [...document.querySelectorAll("button")].some(button => button.textContent === "Continue")'));
    assert.equal(await evaluate('performance.timeOrigin'), temporaryPage);
    assert.equal(await clickMigrationButton('Continue'), true);
    assert.equal(await waitFor('temporary migration data preservation', () => evaluate('window.migrationUIResult')), 'complete');
    console.log('Temporary storage warning and in-place retry preserved session data without reloading');

    const optionalStore = 'migration_optional_later';
    await evaluate(`prepareMigrationFixture(${JSON.stringify(optionalStore)}, ${JSON.stringify([missingRelease])}, ${JSON.stringify([legacyEdge])}, null)`);
    migrationScenario = 'network';
    await evaluate(`startMigrationUIFixture(${JSON.stringify(optionalStore)}); true`);
    await waitFor('optional migration prompt', () => dialogStyle('Package migration required'));
    assert.equal(await clickMigrationButton('Continue'), true);
    await waitFor('optional package deferral', () => evaluate('[...document.querySelectorAll("button")].some(button => button.textContent === "Migrate optional packages later")'));
    assert.equal(await clickMigrationButton('Migrate optional packages later'), true);
    assert.equal(await waitFor('optional migration safely deferred', () => evaluate('window.migrationUIResult')), 'complete');
    migrationScenario = '';
    assert.equal((await evaluate(`runMigrationFixture(${JSON.stringify(optionalStore)})`)).error, null);
    console.log('Optional legacy package deferral and subsequent verified migration passed');

    const mixedStore = 'migration_required_and_optional';
    const info = publishedIndex.packages.find(pkg => pkg.name === 'Microhard.Winbows.Info');
    const extra = ['Run', 'Test'].map(name => ({ ...legacyEdge, name: 'Microhard.Winbows.' + name }));
    const mixedOriginal = await evaluate(`prepareMigrationFixture(${JSON.stringify(mixedStore)}, ${JSON.stringify([release, missingRelease, info])}, ${JSON.stringify([...oldReceipts, { ...legacyEdge, name: info.name }, ...extra])}, null)`);
    migrationScenario = 'network';
    await evaluate(`startMigrationUIFixture(${JSON.stringify(mixedStore)}); true`);
    await waitFor('mixed migration prompt', () => dialogStyle('Package migration required'));
    assert.equal(await clickMigrationButton('Continue'), true);
    await waitFor('mixed optional deferral', () => evaluate('[...document.querySelectorAll("button")].some(button => button.textContent === "Migrate optional packages later")'));
    const rejected = await evaluate('[...document.querySelectorAll(".migrate-task-item.rejected")].map(row => row.textContent)');
    assert.equal(rejected.length, 3);
    assert.match(rejected[0], /Edge.*503/);
    assert.match(rejected[1], /Run.*No official v2 release/);
    assert.match(rejected[2], /Test.*No official v2 release/);
    assert.equal(await evaluate('document.querySelectorAll(".migrate-task-item.fulfilled").length'), 2);
    await captureMigrationUI('package-partial');
    assert.equal(await clickMigrationButton('Migrate optional packages later'), true);
    assert.equal(await waitFor('required package migration before deferral', () => evaluate('window.migrationUIResult')), 'complete');
    assert.deepEqual(await evaluate(`finalizeMigrationFixture(${JSON.stringify(mixedStore)}, false)`), { batch: true, active: true, finalized: false, pending: true });
    const stillPending = await evaluate(`runMigrationFixture(${JSON.stringify(mixedStore)})`);
    assert.match(stillPending.error, /503/);
    assert.equal(JSON.parse(stillPending.snapshot.installed[release.name].receipt).package.signature.payloadVersion, 2);
    assert.deepEqual(stillPending.snapshot.installed[missingRelease.name], mixedOriginal.installed[missingRelease.name]);
    migrationScenario = '';
    const retried = await evaluate(`runMigrationFixture(${JSON.stringify(mixedStore)})`);
    assert.equal(retried.deferred, true);
    assert.equal(JSON.parse(retried.snapshot.installed[missingRelease.name].receipt).package.signature.payloadVersion, 2);
    assert.equal(JSON.parse(retried.snapshot.installed[info.name].receipt).package.signature.payloadVersion, 2);
    assert.ok(!retried.progress.some(event => event.phase === 'install' && [release.name, info.name].includes(event.packageName)));
    console.log('Mixed migration completed required packages, deferred the failed optional package and retained recovery data until retry');

    const valid = signedCatalog(publishedIndex.packages, ++catalogSequence);
    assert.equal(await evaluate(`catalogFixture(${JSON.stringify(valid)})`), 'valid');
    await cdp('Page.navigate', { url: `${origin}/?catalog=reload` });
    await waitFor('catalog trust after reload', () => evaluate(`location.search === '?catalog=reload' && typeof window.catalogFixture === 'function'`).catch(() => false));
    const badSignature = { ...valid, signature: Buffer.alloc(64).toString('base64') };
    assert.match(await evaluate(`catalogFixture(${JSON.stringify(badSignature)})`), /signature verification failed/);
    const tampered = structuredClone(valid);
    tampered.packages[0].archiveSha256 = 'f'.repeat(64);
    assert.match(await evaluate(`catalogFixture(${JSON.stringify(tampered)})`), /signature verification failed/);
    const minimum = signedCatalog(publishedIndex.packages, MIN_SYSTEM_CATALOG_SEQUENCE);
    assert.equal(await evaluate(`catalogFixture(${JSON.stringify(minimum)})`), 'valid');
    const belowMinimum = { ...minimum, releaseSequence: MIN_SYSTEM_CATALOG_SEQUENCE - 1 };
    const belowPayload = JSON.parse(new TextDecoder().decode(createSystemCatalogPayloadBytes(minimum)));
    belowPayload[3] = belowMinimum.releaseSequence;
    belowMinimum.signature = sign(null, new TextEncoder().encode(JSON.stringify(belowPayload)), catalogKey.privateKey).toString('base64');
    assert.match(await evaluate(`catalogFixture(${JSON.stringify(belowMinimum)})`), /older than the client release floor|invalid official system catalog header/i);
    assert.equal(await evaluate(`catalogFixture(${JSON.stringify(valid)})`), 'valid');
    assert.equal(await evaluate(`catalogFixture(${JSON.stringify(minimum)})`), 'valid');
    const downgrade = publishedIndex.packages.map(pkg => pkg.name === release.name ? { ...pkg, version: '0.0.1' } : pkg);
    assert.equal(await evaluate(`catalogFixture(${JSON.stringify(signedCatalog(downgrade, valid.releaseSequence))})`), 'valid');
    assert.equal(await evaluate(`catalogFixture(${JSON.stringify(signedCatalog(downgrade, ++catalogSequence))})`), 'valid');
    const unexpected = structuredClone(valid);
    const outsideNamespace = 'Microhard.WinbowsExtra.App';
    Object.assign(unexpected.packages[0], { name: outsideNamespace, url: `/packages/${outsideNamespace}/package.json`,
        archiveUrl: `/packages/${outsideNamespace}/${outsideNamespace}.zip` });
    assert.match(await evaluate(`catalogFixture(${JSON.stringify(unexpected)})`), /invalid official system catalog package/i);
    const invalidUrl = structuredClone(valid);
    invalidUrl.packages[0].archiveUrl = 'http://';
    assert.match(await evaluate(`catalogFixture(${JSON.stringify(invalidUrl)})`), /invalid official archive URL/i);
    const tamperedUrl = structuredClone(valid);
    tamperedUrl.packages[0].archiveUrl = 'http://cdn.example.test/custom/archive.zip?channel=stable';
    assert.match(await evaluate(`catalogFixture(${JSON.stringify(tamperedUrl)})`), /signature verification failed/);
    const futureEntries = [...valid.packages, futureRelease];
    assert.match(await evaluate(`catalogFixture(${JSON.stringify({ ...valid, packages: futureEntries })})`), /signature verification failed/);
    const absent = await evaluate(`namespacePackageFixture(${JSON.stringify(valid)}, ${JSON.stringify(futureName)})`);
    assert.match(absent.error, /not authorized by the official system catalog/);
    assert.equal(absent.archiveRequested, false);
    const missingRequired = signedCatalog(valid.packages.filter(pkg => pkg.name !== release.name), ++catalogSequence);
    assert.match(await evaluate(`catalogFixture(${JSON.stringify(missingRequired)})`), /missing essential package/);
    const futureCatalog = signedCatalog(futureEntries, ++catalogSequence);
    assert.deepEqual(await evaluate(`namespacePackageFixture(${JSON.stringify(futureCatalog)}, ${JSON.stringify(futureName)})`),
        { error: null, archiveRequested: true, packageType: 'system', trusted: true });
    const unsignedFuture = await evaluate(`namespacePackageFixture(${JSON.stringify(futureCatalog)}, ${JSON.stringify(futureName)}, true)`);
    assert.match(unsignedFuture.error, /requires a trusted system signature/);
    assert.equal(unsignedFuture.archiveRequested, false);
    console.log('New system namespace identity requires authenticated catalog membership and its own official signature; essential identities remain required');
    const cdnUrl = 'https://cdn.example.test/custom/releases/command.zip?channel=stable';
    const cdnEntries = publishedIndex.packages.map(item => item.name === release.name ? { ...item, archiveUrl: cdnUrl } : item);
    const cdn = signedCatalog(cdnEntries, ++catalogSequence);
    const delivery = await evaluate(`archiveDeliveryFixture(${JSON.stringify(cdn)}, ${JSON.stringify(release.name)}, 'cdn')`);
    assert.deepEqual(delivery, { error: null, requested: { url: cdnUrl, redirect: 'follow' } });
    assert.deepEqual(await evaluate(`archiveDeliveryFixture(${JSON.stringify(cdn)}, ${JSON.stringify(release.name)}, 'redirect')`), delivery);
    assert.deepEqual(await evaluate(`archiveDeliveryFixture(${JSON.stringify(cdn)}, ${JSON.stringify(release.name)}, 'alternate-metadata-locator')`), delivery);
    console.log('Catalog minimum sequence, lower and same-sequence authenticated releases, signature, membership and CDN delivery passed');

    // Exercise real HTTP redirects, including catalog-relative resource URLs.
    lastCatalogEntries = undefined;
    const redirectLoad = (url, expectedName, abortAt) => evaluate(`packageRedirectFixture(${JSON.stringify(url)}, ${JSON.stringify(expectedName)}, ${JSON.stringify(abortAt)})`);
    try {
        packageRedirect = 'valid';
        catalogRedirect = true;
        assert.deepEqual(await redirectLoad(metadataAlias, release.name),
            { error: null, name: release.name, packageType: 'system', trusted: true, integrity: true });
        assert.deepEqual(await redirectLoad(metadataAlias),
            { error: null, name: release.name, packageType: 'system', trusted: true, integrity: true });
        assert.deepEqual(await redirectLoad(`/packages/${redirectApplicationAlias}/package.json`),
            { error: null, name: applicationRelease.name, packageType: 'application', trusted: false, integrity: true });
        const relocated = await evaluate(`redirectedCatalogFixture(${JSON.stringify(release.name)}, ${JSON.stringify(applicationRelease.name)})`);
        assert.equal(relocated.official.url, `${origin}${alternateMetadata}`);
        assert.equal(relocated.official.archiveUrl, `${origin}${alternateArchive}`);
        assert.equal(relocated.preflight, release.name);
        assert.equal(relocated.system.url, `${origin}${alternateMetadata}`);
        assert.equal(relocated.system.iconUrl, `${origin}/delivery/icons/command.svg`);
        assert.equal(relocated.application.url, `${origin}/delivery/apps/ide.json`);
        assert.equal(relocated.application.iconUrl, 'https://icons.example.test/ide.svg');
        assert.equal(relocated.applicationVerified, true);
        for (const [fault, expectedError] of [['signature', /signature verification failed/], ['hash', /archive verification failed/],
            ['network', /Failed to fetch package metadata: 503/], ['archive-http', /Failed to fetch package archive: 503/], ['identity', /catalog entry.*changed/]]) {
            packageRedirect = fault;
            assert.match((await redirectLoad(release.url, release.name)).error, expectedError);
        }
        packageRedirect = 'valid';
        for (const phase of ['metadata', 'archive']) assert.equal((await redirectLoad(release.url, release.name, phase)).errorName, 'AbortError');
        const redirectedStore = 'migration_redirected_catalog';
        await evaluate(`prepareMigrationFixture(${JSON.stringify(redirectedStore)}, ${JSON.stringify([release, missingRelease, infoRelease])}, ${JSON.stringify(oldReceipts)}, null)`);
        assert.equal((await evaluate(`runMigrationFixture(${JSON.stringify(redirectedStore)})`)).error, null);
        assert.equal((await evaluate(`verifyMigrationFixture(${JSON.stringify(redirectedStore)}, false)`)).completed, true);
        assert.deepEqual(await evaluate(`persistedCatalogFixture(${JSON.stringify(redirectedStore)})`), {
            sourceUrl: `${origin}/delivery/catalog/system.json`, raw: '../meta/command.json?channel=stable', resolved: `${origin}${alternateMetadata}`
        });
    } finally { packageRedirect = ''; catalogRedirect = false; }
    console.log('Real HTTP redirects, independent metadata locators, catalog and Store relative resources, migration preflight, persisted signed catalog, identity, signatures, archive integrity, HTTP status validation and cancellation passed');

    const policyStore = 'system_catalog_update_policy';
    const runPolicy = (name = release.name, options = {}) => evaluate(`provisionPolicyFixture(${JSON.stringify(policyStore)}, ${JSON.stringify(name)}, ${JSON.stringify(options)})`);
    const checkTarget = (result, metadata) => {
        assert.equal(result.error, null);
        assert.equal(result.valid && result.trusted, true);
        assert.equal(result.version, metadata.version);
        assert.equal(result.archiveSha256, metadata.archive.sha256);
        assert.equal(result.journal, false);
    };
    const beforeTarget = fixturesByName.get(release.name).metadata;
    const newer = wrtFixture(release.name, true, '2.0.0', 'upgrade');
    const rebuilt = wrtFixture(release.name, true, '2.0.0', 'same version rebuild');
    try {
        checkTarget(await runPolicy(), beforeTarget);
        const unchangedRequests = packageRequests;
        checkTarget(await runPolicy(), beforeTarget);
        assert.equal(packageRequests, unchangedRequests, 'matching and verified system releases should not download');
        policyFixtures.set(release.name, newer);
        checkTarget(await runPolicy(), newer.metadata);
        policyFixtures.set(release.name, rebuilt);
        checkTarget(await runPolicy(), rebuilt.metadata);
        policyFixtures.delete(release.name);
        checkTarget(await runPolicy(), beforeTarget);
        checkTarget(await runPolicy(release.name, { corrupt: true }), beforeTarget);

        policyFixtures.set(release.name, newer);
        for (const kind of ['network', 'signature', 'hash']) {
            policyFault = { name: release.name, kind };
            const retained = await runPolicy();
            checkTarget(retained, beforeTarget);
            assert.deepEqual(retained.after, retained.before);
            assert.match(retained.warnings.join(' '), /retained its verified installation/);
        }
        policyFault = null;
        const rolledBack = await runPolicy(release.name, { fault: 'rollback' });
        checkTarget(rolledBack, beforeTarget);
        assert.equal(rolledBack.injected, true);
        assert.deepEqual(rolledBack.after, rolledBack.before);
        assert.match(rolledBack.warnings.join(' '), /retained its verified installation/);
        const interrupted = await runPolicy(release.name, { fault: 'recovery' });
        assert.equal(interrupted.recoveryRequired && interrupted.journal && interrupted.injected, true);
        assert.match(interrupted.error, /recovery|rollback/i);
        checkTarget(await runPolicy(), newer.metadata);

        policyFault = { name: release.name, kind: 'network' };
        const damaged = await runPolicy(release.name, { corrupt: true });
        assert.match(damaged.error, /Failed to fetch package metadata/);
        assert.equal(damaged.valid, false);
        policyFault = null;
        checkTarget(await runPolicy(), newer.metadata);

        policyFault = { name: 'catalog', kind: 'network' };
        const offlineCatalog = await runPolicy();
        checkTarget(offlineCatalog, newer.metadata);
        assert.match(offlineCatalog.warnings.join(' '), /retained the verified required packages/);
        policyFault = null;

        policyFixtures.set(infoRelease.name, wrtFixture(infoRelease.name, true, '2.0.0'));
        policyFault = { name: infoRelease.name, kind: 'network' };
        const optional = await runPolicy(infoRelease.name);
        checkTarget(optional, fixturesByName.get(infoRelease.name).metadata);
        assert.match(optional.warnings.join(' '), /retained its verified installation/);
        policyFault = null;
        policyFixtures.delete(infoRelease.name);
        const removed = await runPolicy(missingRelease.name, { remove: missingRelease.name });
        assert.equal(removed.error, null);
        assert.equal(removed.after.receipt, null);
        assert.ok(removed.removed.includes(missingRelease.name));
        const removalRequests = packageRequests;
        assert.equal((await runPolicy(missingRelease.name)).after.receipt, null);
        assert.equal(packageRequests, removalRequests);

        const appCheck = (install = false) => evaluate(`applicationUpdateFixture(${JSON.stringify(policyStore)}, ${JSON.stringify(applicationRelease)}, ${install})`);
        assert.equal((await appCheck(true)).updateAvailable, false);
        for (const [version, expected] of [['2.0.0', true], [applicationRelease.version, true], ['0.9.0', false]]) {
            policyFixtures.set(applicationRelease.name, wrtFixture(applicationRelease.name, false, version, 'update check'));
            const checkRequests = packageRequests;
            const app = await appCheck();
            assert.deepEqual(app, { error: null, installedVersion: applicationRelease.version, availableVersion: version,
                updateAvailable: expected, unchanged: true });
            assert.equal(packageRequests, checkRequests, 'Store update checks must not download application updates');
        }
    } finally { policyFixtures.clear(); policyFault = null; }
    console.log('System catalog target installation, upgrade, downgrade, same-version replacement, no-op, repair, verified fallback, rollback recovery, optional removal and manual application update checks passed');

    // The test owns exactly one tab. Replace its document while a durable write
    // is paused, then recover using a new runtime and the same IndexedDB volume.
    lastCatalogEntries = undefined;
    async function awaitInterruption(phase) {
        await waitFor(`interruption at ${phase}`, async () => {
            const state = await evaluate('({ reached: window.interruptionReached, error: window.interruptionError, joined: window.duplicateOperationJoined })');
            if (state.error) throw new Error(state.error);
            if (state.reached !== phase) return false;
            if (state.joined !== null) assert.equal(state.joined, true);
            return true;
        });
    }
    async function refreshFixture(rapid = false) {
        for (let attempt = 0; attempt < (rapid ? 3 : 1); attempt++) {
            await waitFor('active page to reload', async () => {
                try { await cdp('Page.reload'); return true; }
                catch (error) {
                    if (!/Not attached to an active page/.test(error.message)) throw error;
                    return false;
                }
            });
        }
        await waitFor('new page runtime', () => evaluate('typeof window.startInterruptedMigrationFixture === "function" && window.interruptionReached === undefined').catch(() => false));
    }

    let finalizationStore;
    for (const phase of ['migration', 'staging', 'backup', 'replacement', 'receipt']) {
        const store = `migration_refresh_${phase}`;
        const original = await evaluate(`prepareMigrationFixture(${JSON.stringify(store)}, ${JSON.stringify([release, missingRelease, infoRelease])}, ${JSON.stringify(oldReceipts)}, null)`);
        // An obsolete future-dated coordination record must not delay new startup.
        if (phase === 'migration') await evaluate(`seedObsoleteStartupRecord(${JSON.stringify(store)})`);
        await evaluate(`startInterruptedMigrationFixture(${JSON.stringify(store)}, ${JSON.stringify(phase)}); true`);
        await awaitInterruption(phase);
        await refreshFixture(phase === 'migration');
        if (phase === 'migration') {
            await evaluate(`startInterruptedMigrationFixture(${JSON.stringify(store)}, 'staging'); true`);
            await awaitInterruption('staging');
            await refreshFixture(true);
        }
        const recovered = await evaluate(`runMigrationFixture(${JSON.stringify(store)})`);
        assert.equal(recovered.error, null, phase);
        const verified = await evaluate(`verifyMigrationFixture(${JSON.stringify(store)}, false)`);
        assert.equal(verified.completed, true, phase);
        assert.ok(Object.values(verified.verified).every(Boolean), phase);
        for (const name of [release.name, missingRelease.name]) assert.deepEqual(verified.backup[name], original.installed[name], phase);
        finalizationStore = store;
        console.log(`Migration refresh during ${phase} resumed immediately with exact original backups`);
    }
    await evaluate(`startInterruptedMigrationFixture(${JSON.stringify(finalizationStore)}, 'finalization'); true`);
    await awaitInterruption('finalization');
    await refreshFixture();
    assert.deepEqual(await evaluate(`finalizeMigrationFixture(${JSON.stringify(finalizationStore)})`),
        { batch: false, active: false, finalized: false, pending: false });
    console.log('Refresh during finalization resumed cleanup only after verified migration');

    const provisioningStore = 'provisioning_refresh';
    await evaluate(`prepareMigrationFixture(${JSON.stringify(provisioningStore)}, ${JSON.stringify([release])}, [], null)`);
    for (const phase of ['staging', 'backup', 'replacement', 'receipt', 'finalization', 'registry']) {
        await evaluate(`startInterruptedProvisionFixture(${JSON.stringify(provisioningStore)}, ${JSON.stringify(phase)}); true`);
        await awaitInterruption(phase);
        await refreshFixture();
    }
    const provisioningRecovery = await evaluate(`recoverProvisionFixture(${JSON.stringify(provisioningStore)}, ${JSON.stringify(publishedIndex.packages.map(pkg => pkg.name))}, true)`);
    assert.deepEqual(provisioningRecovery, { failure: 'Injected rollback failure', duplicateInitialization: true, duplicateProvisioning: true, verified: true, journal: false });
    console.log('Provisioning refreshes during staging, backup, replacement, receipt, finalization and registry persistence recovered; previous package, receipt and registry bytes restored; failed recovery retried, duplicate calls joined');

    if (!privateBrowsing) {
        const restartStore = 'migration_browser_restart';
        const original = await evaluate(`prepareMigrationFixture(${JSON.stringify(restartStore)}, ${JSON.stringify([release, missingRelease, infoRelease])}, ${JSON.stringify(oldReceipts)}, null)`);
        await evaluate(`startInterruptedMigrationFixture(${JSON.stringify(restartStore)}, 'replacement'); true`);
        await awaitInterruption('replacement');
        socket.close();
        const exit = once(browser, 'exit');
        browser.kill();
        await exit;
        await launchBrowser();
        await cdp('Page.navigate', { url: origin });
        await waitFor('restarted migration fixture', () => evaluate('typeof window.runMigrationFixture === "function"').catch(() => false));
        assert.equal((await evaluate(`runMigrationFixture(${JSON.stringify(restartStore)})`)).error, null);
        const restarted = await evaluate(`verifyMigrationFixture(${JSON.stringify(restartStore)}, false)`);
        for (const name of [release.name, missingRelease.name]) assert.deepEqual(restarted.backup[name], original.installed[name]);
        console.log('Browser process termination during replacement resumed persistent migration using its original backups');
    }
    const wrtResults = await evaluate(`wrtIntegrityTest(${JSON.stringify(wrtFixtures)})`);
    for (const result of wrtResults) console.log(`WRT integrity: ${result}`);
} finally {
    socket?.close();
    server?.close();
    if (browser?.pid && browser.exitCode === null && browser.signalCode === null) {
        const exit = once(browser, 'exit');
        browser.kill();
        await exit;
    }
    if (path.dirname(path.resolve(scratch)) === path.resolve(logs)) await fs.rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
