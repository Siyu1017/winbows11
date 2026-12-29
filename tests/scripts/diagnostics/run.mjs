import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import webpack from 'webpack';
import webpackConfig from '../../../webpack.config.js';
import { createSystemCatalogPayloadBytes } from '../../../src/shared/packages/catalog-payload.js';
import { packageDirectory as baselineDirectory, testPublicKeys, useTestPublicKeys } from '../packages/test-baseline.mjs';

const [browserExecutable = 'chrome', output = 'logs/diagnostics-examples'] = process.argv.slice(2);
const BUILD_ID = 'd1a6000000000001';
const testRoot = path.resolve('tests/scripts/diagnostics');
const scratch = await mkdtemp(path.join(testRoot, '.browser-'));
const mapRoot = path.join(scratch, 'private-maps');
const publicRoot = path.resolve('public');
const packageName = 'Microhard.Winbows.CommandPrompt';
const packageDirectory = path.join(baselineDirectory, packageName);
let server;
let browser;
let socket;
let scenario = '';
const catalogKey = generateKeyPairSync('ed25519');
const publishedCatalog = JSON.parse(await readFile(path.join(baselineDirectory, 'system-packages.json'), 'utf8'));
function signedCatalog(archiveUrl) {
    const document = { ...publishedCatalog, packages: publishedCatalog.packages.map(entry =>
        archiveUrl && entry.name === packageName ? { ...entry, archiveUrl } : entry) };
    return { ...document, signature: sign(null, createSystemCatalogPayloadBytes(document), catalogKey.privateKey).toString('base64') };
}

function parseLog(log) {
    const [header, ...lines] = log.split('\n');
    assert.equal(header, '//VERSION=2,TYPE=NDJSON');
    return lines.map(line => {
        const row = JSON.parse(line);
        return { ...row, args: row.args.map(arg => JSON.parse(arg)), detail: JSON.parse(row.args[0]) };
    });
}

function find(rows, fields) {
    return rows.find(row => Object.entries(fields).every(([key, value]) => row.detail?.[key] === value));
}

async function save(name, log) {
    assert.doesNotMatch(log, /SECRET_MARKER|USER_CONTENT_MARKER|[?]credential=/);
    await writeFile(path.join(output, name + '.log'), log + '\n');
}

async function waitFor(label, run, timeout = 40_000) {
    const start = Date.now();
    do {
        const result = await run();
        if (result) return result;
        await delay(100);
    } while (Date.now() - start < timeout);
    throw new Error('Timed out waiting for ' + label);
}

async function buildKernel() {
    const generated = path.join(scratch, 'public');
    const configs = webpackConfig({
        BUILD_ID, PUBLIC_DIR: generated, PRIVATE_SOURCE_MAPS: path.join(mapRoot, BUILD_ID)
    }, { mode: 'production' });
    const [config] = configs;
    useTestPublicKeys(config, scratch, { ...testPublicKeys, catalogPublicKey: catalogKey.publicKey.export({type:'spki', format:'pem'}) });
    for (const item of configs) item.mode = 'production';
    config.entry = './tests/scripts/diagnostics/browser-entry.js';
    const compiler = webpack(configs);
    try {
        await new Promise((resolve, reject) => compiler.run((error, stats) => {
            if (error) reject(error);
            else if (stats.hasErrors()) reject(new Error(stats.toString({ all: false, errors: true })));
            else resolve();
        }));
    } finally {
        await new Promise(resolve => compiler.close(resolve));
    }
    const assets = await readdir(config.output.path);
    assert.ok(assets.includes('kernel.js') && assets.every(name => !name.endsWith('.map')));
    const scripts = await Promise.all(assets.filter(name => name.endsWith('.js')).map(name => readFile(path.join(config.output.path, name), 'utf8')));
    for (const source of scripts) assert.doesNotMatch(source, /\/\/[#@]\s*sourceMappingURL=/);
    const map = JSON.parse(await readFile(path.join(mapRoot, BUILD_ID, 'kernel.js.map'), 'utf8'));
    assert.ok(map.sources.some(file => file.endsWith('/packages/loader.ts')));
    assert.equal(map.sourcesContent, undefined);
    return generated;
}

async function startServer(generated) {
    const metadata = JSON.parse(await readFile(path.join(packageDirectory, 'package.json'), 'utf8'));
    const archive = await readFile(path.join(packageDirectory, metadata.archive.file));
    const corruptArchive = Buffer.from(archive);
    corruptArchive[0] ^= 1;
    const alteredPayload = structuredClone(metadata);
    alteredPayload.content.files['manifest.json'].size++;
    const app = express();
    const index = await readFile(path.join(generated, 'index.html'), 'utf8');
    const build = JSON.parse(await readFile(path.join(publicRoot, 'build.json'), 'utf8'));
    build.build_id = BUILD_ID;
    app.get('/build-fetch.json', (_req, res) => res.json({ build_id: BUILD_ID, size: build.size }));
    app.get('/build.json', (_req, res) => res.json(scenario === 'bad-build' ? { ...build, build_id: 'wrong' } : build));
    app.get('/assets/scripts/kernel.js', (_req, res, next) => scenario === 'kernel-offline' ? res.sendStatus(503) : next());
    app.get('/' + build.table[1].slice(3), (_req, res, next) => {
        if (scenario === 'interrupted') return;
        if (scenario !== 'download-failure') return next();
        scenario = '';
        res.sendStatus(503);
    });
    app.get('/', (_req, res, next) => {
        if (scenario !== 'storage-fallback') return next();
        return res.type('html').send(index.replace('<head>', `<head><script>
            const originalOpen = IDBFactory.prototype.open;
            IDBFactory.prototype.open = function(name, ...args) {
                if (name === 'winbows_fs') throw new DOMException('Injected IndexedDB failure', 'SecurityError');
                return originalOpen.call(this, name, ...args);
            };
            const importKey = SubtleCrypto.prototype.importKey;
            SubtleCrypto.prototype.importKey = function(...args) {
                if (args[2]?.name === 'Ed25519') return Promise.reject(new DOMException('Fixture: no native Ed25519', 'NotSupportedError'));
                return importKey.apply(this, args);
            };
        </script>`));
    });
    app.get('/packages/system-packages.json', (_req, res) => res.json(signedCatalog()));
    app.get('/packages/' + packageName + '/package.json', (_req, res, next) => {
        if (scenario === 'fatal-signature') res.json(alteredPayload);
        else next();
    });
    app.get('/diagnostics/:case/:file', async (req, res) => {
        const name = req.params.case;
        if (req.params.file === 'package.json') {
            await delay(name === 'download' ? 100 : 20);
            const fixture = structuredClone(metadata);
            if (name === 'bad-json') return res.type('json').send('{"SECRET_MARKER"');
            if (name === 'metadata') delete fixture.archive;
            if (name === 'sig-shape') delete fixture.signature.value;
            if (name === 'sig-missing') delete fixture.signature;
            if (name === 'sig-base64') fixture.signature.value = '!!!!';
            if (name === 'sig-length') fixture.signature.value = 'AA==';
            if (name === 'sig-key') fixture.signature.keyId = 'fixture-key';
            if (name === 'sig-mismatch') return res.json(alteredPayload);
            return res.json(fixture);
        }
        assert.equal(req.params.file, metadata.archive.file);
        if (name === 'download') return res.sendStatus(503);
        return res.send(name === 'integrity' ? corruptArchive : archive);
    });
    app.use(express.static(generated));
    app.use('/packages', express.static(baselineDirectory, {fallthrough:false}));
    app.use(express.static(publicRoot));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return 'http://127.0.0.1:' + server.address().port;
}

async function connectBrowser(origin) {
    const profile = path.join(scratch, 'profile');
    browser = spawn(browserExecutable, [
        '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--window-size=1700,1100',
        ...(process.platform === 'win32' ? ['--disable-crashpad-for-testing'] : []),
        '--remote-debugging-port=0', '--user-data-dir=' + profile, origin + '/favicon.ico'
    ], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let launchError;
    let browserErrors = '';
    browser.stderr.setEncoding('utf8').on('data', chunk => { browserErrors = (browserErrors + chunk).slice(-4000); });
    browser.once('error', error => { launchError = error; });
    const port = await waitFor('browser debugger', async () => {
        if (launchError) throw launchError;
        if (browser.exitCode !== null) throw new Error(`Browser exited with code ${browser.exitCode}\n${browserErrors}`);
        const portFile = await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '');
        return portFile.split('\n')[0];
    });
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    socket = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
    await once(socket, 'open');
}

let callId = 0;
async function cdp(method, params = {}) {
    const id = ++callId;
    return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => finish(new Error('Browser command timed out: ' + method)), 45_000);
        function finish(error, result) {
            clearTimeout(timeout);
            socket.removeEventListener('message', receive);
            if (error) reject(error);
            else resolve(result);
        }
        function receive({ data }) {
            const message = JSON.parse(data);
            if (message.id !== id) return;
            finish(message.error ? new Error(message.error.message) : null, message.result);
        }
        socket.addEventListener('message', receive);
        socket.send(JSON.stringify({ id, method, params }));
    });
}

async function evaluate(expression) {
    const result = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
}

async function boot(origin) {
    const nonce = String(callId);
    await cdp('Page.navigate', { url: origin + '/?skip-installation&no-devtool&diagnostics=' + nonce });
    return waitFor('Winbows boot result', async () => {
        const log = await evaluate(`window.diagnosticsTest?.navigation === '${nonce}' && window.diagnosticsTest.log()`)
            .catch(error => { if (!/context|navigat/i.test(error.message)) throw error; });
        return log || null;
    });
}

async function prompt(origin, choice = 'Install') {
    const url = origin + '/?no-devtool';
    await cdp('Page.navigate', { url });
    await waitFor('installation prompt', () => evaluate(`location.href === '${url}' &&
        document.querySelector('.confirm-button:not(.outline)')?.textContent === 'Install'`).catch(() => false));
    await waitFor('kernel download', () => evaluate('window.needsUpdate'));
    await evaluate(`(() => {
        window.initialDocument = document;
        const buttons = [...document.querySelectorAll('.confirm-button')];
        buttons.find(button => button.textContent === '${choice}').click();
        buttons.forEach(button => button.click());
    })()`);
}

async function startupLog() {
    const log = await waitFor('desktop startup', () => evaluate('window.diagnosticsTest?.log()').catch(() => false), 60000);
    assert.equal(await evaluate("window.initialDocument === document && !document.querySelector('.confirm, .install')"), true);
    assert.equal(parseLog(log)[0].detail.state.boot.status, 'completed');
    return log;
}

async function installerAction(action) {
    await waitFor('installer error', () => evaluate("document.querySelector('.install-window button')?.textContent === 'Retry'"));
    assert.equal(await evaluate("localStorage.getItem('WINBOWS_BUILD_ID')"), '0000000000000001');
    assert.equal(await evaluate("!!document.querySelector('.root, .winbows-loading')"), false);
    await evaluate(`[...document.querySelectorAll('.install-window button')].find(button => button.textContent === '${action}').click()`);
}

async function verifyInstallationRecovery(origin) {
    const oldId = '0000000000000001';
    const localId = "localStorage.getItem('WINBOWS_BUILD_ID')";
    const setOld = "localStorage.setItem('WINBOWS_BUILD_ID', '0000000000000001')";
    await evaluate(setOld);
    await prompt(origin, 'Refuse');
    assert.equal(find(parseLog(await startupLog()), {stage: 'install-system-resources'}), undefined);
    assert.equal(await evaluate(localId), oldId);

    scenario = 'interrupted';
    await prompt(origin);
    await waitFor('first file', () => evaluate("!!document.querySelector('.install-detail-installed')"));
    assert.equal(await evaluate("!!document.querySelector('.root, .winbows-loading, .confirm')"), false);
    assert.equal(await evaluate("getComputedStyle(document.querySelector('.install-progress-bar')).backgroundColor"), 'rgb(6, 176, 37)');
    assert.equal(await evaluate(localId), oldId);
    await cdp('Page.navigate', { url: 'about:blank' });
    await waitFor('interruption', () => evaluate("location.href === 'about:blank'").catch(() => false));

    scenario = 'bad-build';
    await prompt(origin);
    await installerAction('Continue');
    await startupLog();
    assert.equal(await evaluate(localId), oldId);
    console.log('Update refusal, interrupted installation, invalid metadata and Continue passed');

    scenario = 'download-failure';
    await prompt(origin);
    await waitFor('failed download', () => evaluate("!!document.querySelector('.install-window button')"));
    await evaluate(`(() => {
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function(...args) {
            if (this.name === 'volume_C') {
                IDBObjectStore.prototype.put = put;
                throw new DOMException('Injected write failure', 'QuotaExceededError');
            }
            return put.apply(this, args);
        };
    })()`);
    await installerAction('Retry');
    await installerAction('Retry');
    const rows = parseLog(await startupLog());
    assert.equal(rows[0].detail.system.localBuildId, BUILD_ID);
    assert.equal(rows.filter(row => row.detail.stage === 'mount-storage' && row.detail.status === 'completed').length, 1);
    assert.equal(rows.filter(row => row.detail === 'Full resource installation failed').length, 2);
    console.log('Full retry after download and IndexedDB write failures passed');

    await cdp('Page.navigate', { url: origin + '/?no-devtool' });
    await waitFor('matching build', () => evaluate("window.diagnosticsTest && !window.needsUpdate").catch(() => false));
    assert.equal(find(parseLog(await evaluate('diagnosticsTest.log()')), {stage: 'install-system-resources'}), undefined);
    await evaluate(setOld);
    await cdp('Page.navigate', { url: origin + '/?bypass-installation&no-devtool' });
    await waitFor('bypass reload', () => evaluate("window.diagnosticsTest && !window.needsUpdate").catch(() => false));
    assert.equal(await evaluate(localId), BUILD_ID);
    assert.equal(find(parseLog(await evaluate('diagnosticsTest.log()')), {stage: 'install-system-resources'}), undefined);
    console.log('Matching Build ID and bypass-installation passed');

    await cdp('Page.enable');
    const { identifier } = await cdp('Page.addScriptToEvaluateOnNewDocument', {
        source: "Object.defineProperty(navigator, 'onLine', { value: false })"
    });
    scenario = 'kernel-offline';
    await cdp('Page.navigate', { url: origin + '/?no-devtool&offline' });
    await waitFor('offline ROM boot', () => evaluate("window.diagnosticsTest && !navigator.onLine").catch(() => false));
    await cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier });
    assert.equal(parseLog(await evaluate('diagnosticsTest.log()'))[0].detail.state.boot.status, 'completed');
    console.log('Offline ROM kernel boot passed');
    await cdp('Page.navigate', { url: origin + '/?no-devtool&fallback' });
    await waitFor('online ROM fallback', () => evaluate("window.diagnosticsTest && navigator.onLine && location.search.includes('fallback')").catch(() => false));
    assert.equal(parseLog(await evaluate('diagnosticsTest.log()'))[0].detail.state.boot.status, 'completed');
    console.log('Failed kernel fetch used ROM once');
}

try {
    await mkdir(output, { recursive: true });
    const origin = await startServer(await buildKernel());
    await connectBrowser(origin);
    await prompt(origin, 'Refuse');
    const clean = await startupLog();
    assert.equal(await evaluate("localStorage.getItem('WINBOWS_BUILD_ID')"), null);
    assert.equal(find(parseLog(clean), { stage: 'install-system-resources' }), undefined);
    let rows = parseLog(clean);
    assert.equal(rows[0].detail.system.buildId, BUILD_ID);
    assert.equal(rows[0].detail.system.mode, 'production');
    assert.ok(rows[0].detail.environment.browser.version);
    assert.equal(rows[0].detail.state.boot.status, 'completed');
    assert.equal(rows[0].detail.state.storage.driver, 'IndexedDB');
    assert.equal(rows[0].detail.state.storage.formatted, true);
    assert.ok(find(rows, { operation: 'install', status: 'completed', packageName }));
    assert.ok(find(rows, { event: 'boot-stage', stage: 'start-kernel-and-desktop', status: 'completed' }).detail.durationMs >= 0);
    assert.equal(await evaluate('diagnosticsTest.checkData()'), false);
    await save('clean-install', clean);
    console.log('Clean provisioning on a fresh IndexedDB volume passed');

    const persistent = await boot(origin);
    rows = parseLog(persistent);
    assert.equal(rows[0].detail.state.storage.formatted, false);
    assert.ok(rows[0].detail.state.packageRegistry.previouslyRegistered > 0);
    assert.ok(find(rows, { operation: 'provision', packageName, status: 'local-availability', installed: true }));
    assert.ok(find(rows, { operation: 'verify', packageName, status: 'verification-result', valid: true }));
    assert.equal(find(rows, { operation: 'install', packageName }), undefined);
    assert.equal(await evaluate('diagnosticsTest.checkData()'), true);
    await save('persistent-startup', persistent);
    console.log('Startup with persistent data passed');

    const cases = ['download', 'integrity', 'bad-json', 'metadata', 'sig-shape', 'sig-missing', 'sig-base64', 'sig-length', 'sig-key', 'sig-mismatch'];
    const fixtures = cases.map(name => ({ url: '/diagnostics/' + name + '/package.json?credential=SECRET_MARKER',
        catalog: signedCatalog('/diagnostics/' + name + '/' + packageName + '.zip') }));
    const results = await evaluate(`Promise.all(${JSON.stringify(fixtures)}.map(fixture =>
        diagnosticsTest.install(fixture.url, fixture.catalog)))`);
    assert.ok(results.every(result => result.error));
    assert.equal(await evaluate('diagnosticsTest.failScript()'), 1);
    const failures = await evaluate('diagnosticsTest.log()');
    rows = parseLog(failures);
    const failed = rows.filter(row => row.detail?.operation === 'install' && row.detail?.status === 'failed');
    assert.equal(new Set(failed.map(row => row.detail.operationId)).size, cases.length);
    assert.equal(rows.filter(row => row.detail?.operation === 'install' && row.detail?.status === 'started'
        && row.sum <= failed[0].sum).length, cases.length);
    assert.ok(find(rows, { stage: 'download-archive', status: 'response', httpStatus: 503 }));
    assert.ok(find(rows, { stage: 'verify-archive-hash', status: 'verified', reason: 'hash-mismatch' }));
    assert.ok(failed.some(row => row.detail.stage === 'parse-metadata' && /archive metadata/.test(row.args[1].message)));
    assert.ok(failed.some(row => row.detail.stage === 'parse-metadata' && /invalid JSON/.test(row.args[1].message)));
    assert.ok(failed.some(row => row.detail.stage === 'parse-metadata' && /signature metadata/.test(row.args[1].message)));
    for (const reason of ['missing-signature', 'invalid-base64', 'invalid-signature-length', 'unknown-key', 'signature-mismatch']) {
        assert.ok(find(rows, { status: 'signature-result', reason }), reason);
    }
    const mismatch = find(rows, { status: 'signature-result', reason: 'signature-mismatch' }).detail;
    assert.match(mismatch.payloadSha256, /^[a-f0-9]{64}$/);
    assert.match(mismatch.keyFingerprint, /^[a-f0-9]{64}$/);
    assert.ok(find(rows, { event: 'runtime-failed', phase: 'evaluate-entry' }));
    await save('concurrent-package-failures', failures);
    const bounded = parseLog(await evaluate('diagnosticsTest.serializeAndFill()'));
    assert.ok(bounded[0].detail.retention.droppedEntries > 0);
    assert.equal(bounded[0].detail.retention.retainedEntries, 1500);
    assert.equal(bounded.at(-1).args[0].cause.name, 'TypeError');
    assert.equal(bounded.at(-1).args[0].context.error, '[circular]');
    assert.equal(bounded.at(-1).args[0].context.token, '[redacted]');
    const byteBound = await evaluate('diagnosticsTest.fillByBytes()');
    assert.ok(byteBound.retention.retainedEntries < 350);
    assert.ok(byteBound.bytes <= byteBound.retention.maxEventBytes + 4096);
    console.log('Concurrent package failures, WRT privacy and bounded error serialization passed');

    scenario = 'storage-fallback';
    await prompt(origin);
    await waitFor('session-only warning', () => evaluate("document.querySelector('.install-window button')?.textContent === 'Continue'"));
    await evaluate("document.querySelector('.install-window button').click()");
    const fallback = await startupLog();
    assert.equal(await evaluate("localStorage.getItem('WINBOWS_BUILD_ID')"), null);
    rows = parseLog(fallback);
    assert.equal(rows[0].detail.state.storage.driver, 'Memory');
    assert.equal(rows[0].detail.state.storage.persistent, false);
    assert.equal(find(rows, { event: 'storage-mount', driver: 'IndexedDB', status: 'failed' }).args[1].name, 'SecurityError');
    assert.ok(find(rows, { event: 'storage-fallback' }));
    assert.ok(find(rows, { status: 'signature-result', valid: true, backend: 'noble' }));
    await save('storage-fallback', fallback);
    console.log('IndexedDB initialization failure and non-native Ed25519 fallback passed');

    await cdp('Storage.clearDataForOrigin', { origin, storageTypes: 'indexeddb' });
    scenario = 'fatal-signature';
    const fatal = await boot(origin);
    rows = parseLog(fatal);
    const crash = find(rows, { event: 'system-crash', bootStage: 'provision-system-packages' });
    assert.ok(crash && crash.level === 'FATAL');
    assert.equal(crash.detail.operationContext.packageName, packageName);
    const signatureFailure = find(rows, { operationId: crash.detail.operationContext.operationId, status: 'signature-result' });
    assert.equal(signatureFailure.detail.reason, 'signature-mismatch');
    assert.match(crash.args[1].message, /Package signature verification failed/);
    assert.match(crash.args[1].stack, /kernel\.js:\d+:\d+/);
    assert.ok(find(rows, { event: 'boot-stage', stage: 'provision-system-packages', status: 'failed' }));
    const downloaded = await evaluate(`new Promise((resolve, reject) => {
        const originalClick = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function() {
            HTMLAnchorElement.prototype.click = originalClick;
            fetch(this.href).then(response => response.text()).then(resolve, reject);
        };
        document.querySelector('.bsod button').click();
    })`);
    assert.ok(find(parseLog(downloaded), { event: 'system-crash' }));
    await save('fatal-signature-boot', downloaded);

    const resolved = spawn(process.execPath, ['tests/scripts/diagnostics/resolve-stack.mjs', path.join(output, 'fatal-signature-boot.log'), mapRoot],
        { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
    let mapped = '';
    resolved.stdout.setEncoding('utf8').on('data', chunk => { mapped += chunk; });
    assert.equal((await once(resolved, 'close'))[0], 0);
    assert.match(mapped, /packages\/loader\.ts:\d+:\d+/);
    await writeFile(path.join(output, 'fatal-signature-boot-mapped.txt'), mapped);
    console.log('Fatal boot export and private source mapping passed');

    scenario = '';
    const fresh = origin.replace('127.0.0.1', 'localhost');
    await prompt(fresh);
    const postInstall = await startupLog();
    rows = parseLog(postInstall);
    assert.equal(rows[0].detail.state.boot.status, 'completed');
    assert.equal(rows[0].detail.state.storage.persistent, true);
    assert.equal(rows[0].detail.system.localBuildId, BUILD_ID);
    assert.equal(rows[0].detail.state.migration.status, 'not-detected');
    assert.equal(rows.filter(row => row.detail.stage === 'mount-storage' && row.detail.status === 'completed').length, 1);
    assert.ok(find(rows, { stage: 'install-system-resources', status: 'completed' }));
    assert.equal(await evaluate("indexedDB.databases().then(dbs => dbs.some(db => db.name === 'WINBOWS_STORAGE'))"), false);
    assert.equal(await evaluate("!!document.querySelector('.install, .confirm')"), false);
    assert.ok(find(rows, { operation: 'install', status: 'completed', packageName }));
    await save('wizard-install-startup', postInstall);
    console.log('Full runtime installation and first kernel startup passed');

    await verifyInstallationRecovery(fresh);
    console.log('Representative logs: ' + path.resolve(output));
} finally {
    socket?.close();
    server?.close();
    if (browser?.pid && browser.exitCode === null && browser.signalCode === null) {
        const exit = once(browser, 'exit');
        browser.kill();
        await exit;
    }
    if (path.dirname(scratch) === testRoot && path.basename(scratch).startsWith('.browser-')) {
        await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
}
