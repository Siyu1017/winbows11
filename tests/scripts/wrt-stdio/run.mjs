// Uses the published signed CMD package and builds temporary boot assets.
// Pass a Chromium browser executable as the first argument, or put chrome on PATH.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { generateKeyPairSync, sign } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import webpack from 'webpack';
import webpackConfig from '../../../webpack.config.js';
import { createSystemCatalogPayloadBytes } from '../../../src/shared/packages/catalog-payload.js';
import { packageDirectory, testPublicKeys, useTestPublicKeys } from '../packages/test-baseline.mjs';

const browserPath = process.argv[2] ?? 'chrome';
const testDirectory = path.resolve(fileURLToPath(new URL('.', import.meta.url)));
const scratch = await mkdtemp(path.join(testDirectory, '.wrt-stdio-'));
let browser;
let server;
let socket;

async function waitFor(description, operation) {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
        const result = await operation();
        if (result) return result;
        await delay(100);
    }
    throw new Error('Timed out waiting for ' + description);
}

try {
    // Use a disposable catalog key so a signed target release can differ from
    // the published package without accessing the official signing keys.
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const published = JSON.parse(await readFile(path.join(packageDirectory, 'system-packages.json'), 'utf8'));
    const command = published.packages.find(entry => entry.name === 'Microhard.Winbows.CommandPrompt');
    const signedCatalog = (packages, releaseSequence) => {
        const document = { ...published, packages, releaseSequence };
        return { ...document, signature: sign(null, createSystemCatalogPayloadBytes(document), privateKey).toString('base64') };
    };
    const catalog = signedCatalog(published.packages, published.releaseSequence);
    const newerCatalog = signedCatalog(published.packages.map(entry => entry.name === command.name ? {
        ...entry, version: '99.0.0', archiveSha256: 'a'.repeat(64)
    } : entry), published.releaseSequence + 1);
    const generatedPublic = path.join(scratch, 'public');
    const configs = webpackConfig({ BUILD_ID: 'wrt-stdio-test', PUBLIC_DIR: generatedPublic }, { mode: 'development' });
    useTestPublicKeys(configs[0], scratch, { ...testPublicKeys, catalogPublicKey: publicKey.export({ type: 'spki', format: 'pem' }) });
    for (const config of configs) config.mode = 'development';
    const [kernel] = configs;
    kernel.entry = fileURLToPath(new URL('suite.js', import.meta.url));
    kernel.optimization.minimize = false;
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

    const app = express();
    let bootPolicy = 'missing';
    app.get('/package-test-seed', (_req, res) => res.send('<!doctype html><title>Package policy fixture</title>'));
    app.get('/packages/system-packages.json', (_req, res) => res.json(bootPolicy === 'update-failure' ? newerCatalog : catalog));
    app.use(`/packages/${command.name}`, (_req, res, next) => bootPolicy === 'normal' ? next() : res.sendStatus(503));
    app.use('/packages', express.static(packageDirectory, { fallthrough: false }));
    app.use(express.static(generatedPublic));
    app.use(express.static(path.resolve('public')));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const profile = path.join(scratch, 'profile');
    browser = spawn(browserPath, [
        '--headless', '--disable-gpu', '--no-first-run', '--window-size=1700,1100',
        '--remote-debugging-port=0', '--user-data-dir=' + profile,
        'about:blank'
    ], { stdio: 'ignore', windowsHide: true });
    let launchError;
    browser.once('error', error => { launchError = error; });
    const browserReady = await waitFor('Chromium to start', async () => {
        if (launchError) throw launchError;
        if (browser.exitCode !== null) throw new Error('Chromium exited with code ' + browser.exitCode);
        const portFile = await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '');
        return portFile.split('\n')[0];
    });
    const targets = await (await fetch('http://127.0.0.1:' + browserReady + '/json/list')).json();
    socket = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
    await once(socket, 'open');
    let id = 0;
    function cdp(method, params = {}) {
        const request = ++id;
        return new Promise((resolve, reject) => {
            const receive = ({ data }) => {
                const message = JSON.parse(data);
                if (message.id !== request) return;
                socket.removeEventListener('message', receive);
                if (message.error) reject(new Error(`${method}: ${message.error.message}`));
                else resolve(message.result);
            };
            socket.addEventListener('message', receive);
            socket.send(JSON.stringify({ id: request, method, params }));
        });
    }
    const origin = 'http://127.0.0.1:' + server.address().port;
    const bootUrl = `${origin}/?skip-installation&no-devtool`;
    async function evaluate(expression) {
        const result = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
        return result.result?.value;
    }
    await cdp('Page.navigate', { url: `${origin}/package-test-seed` });
    await waitFor('package policy seed page', () => evaluate('location.pathname === "/package-test-seed"').catch(() => false));
    await evaluate(`(async () => {
        const db = await new Promise((resolve, reject) => {
            const open = indexedDB.open('winbows_package_catalog', 1);
            open.onupgradeneeded = () => open.result.createObjectStore('trust');
            open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error);
        });
        try {
            await new Promise((resolve, reject) => {
                const tx = db.transaction('trust', 'readwrite');
                tx.objectStore('trust').put({ sequence: 99999999, fingerprint: 'a'.repeat(64), versions: { '${command.name}': '999.0.0' } }, 'accepted');
                tx.oncomplete = resolve; tx.onabort = tx.onerror = () => reject(tx.error);
            });
        } finally { db.close(); }
        return true;
    })()`);
    await cdp('Page.navigate', { url: bootUrl });
    await waitFor('missing required package recovery screen', () => evaluate(`[...document.querySelectorAll('button')].some(button => button.textContent === 'Retry startup')`).catch(() => false));
    const failedPage = await evaluate('performance.timeOrigin');
    bootPolicy = 'normal';
    await evaluate(`[...document.querySelectorAll('button')].find(button => button.textContent === 'Retry startup').click()`);
    await waitFor('retry startup page', () => evaluate(`performance.timeOrigin !== ${failedPage}`).catch(() => false));
    for (let index = 0; index < 3; index++) {
        await waitFor('active page to reload', async () => {
            try { await cdp('Page.reload'); return true; }
            catch (error) {
                if (!/Not attached to an active page/.test(error.message)) throw error;
                return false;
            }
        });
    }
    const result = await waitFor('the browser stdio suite', () => new Promise(resolve => {
        const request = ++id;
        const receive = ({ data }) => {
            const message = JSON.parse(data);
            if (message.id !== request) return;
            socket.removeEventListener('message', receive);
            resolve(message.result?.result?.value);
        };
        socket.addEventListener('message', receive);
        socket.send(JSON.stringify({
            id: request, method: 'Runtime.evaluate',
            params: { expression: 'window.wrtStdioResult', returnByValue: true }
        }));
    }));
    if (!result.passed) throw new Error(result.error);
    console.log('Missing boot-critical package enters recovery, obsolete catalog trust is ignored, and WRT stdio browser suite passed');
    if (!await evaluate('window.removeOptionalPackageForTest()')) throw new Error('Optional package removal failed');
    bootPolicy = 'update-failure';
    await cdp('Page.navigate', { url: `${bootUrl}&policy-smoke` });
    const fallback = await waitFor('verified installed version after failed update', () => evaluate(
        `location.search.includes('policy-smoke') && window.wrtStdioResult`
    ).catch(() => false));
    if (!fallback.passed || fallback.version !== command.version || fallback.archiveSha256 !== command.archiveSha256 || !fallback.optionalRemoved) {
        throw new Error(`Boot did not retain the verified package or optional removal: ${JSON.stringify(fallback)}`);
    }
    console.log('Full boot continued with verified previous required package after failed replacement and preserved optional removal');
} finally {
    socket?.close();
    server?.close();
    if (browser?.pid && browser.exitCode === null && browser.signalCode === null) {
        const exited = once(browser, 'exit');
        browser.kill();
        await exited;
    }
    if (path.dirname(scratch) === testDirectory && path.basename(scratch).startsWith('.wrt-stdio-')) {
        await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
}
