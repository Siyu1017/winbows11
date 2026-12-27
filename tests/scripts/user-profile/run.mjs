import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import webpack from 'webpack';
import webpackConfig from '../../../webpack.config.js';
import { useTestPublicKeys } from "../packages/test-baseline.mjs";
import { buildCandidateFixture } from '../packages/candidate-fixture.mjs';

const directory = path.resolve('tests/scripts/user-profile');
const scratch = await mkdtemp(path.join(directory, '.browser-'));
const audit = process.argv.includes('--audit');
const executable = process.argv.slice(2).find(argument => argument !== '--audit') ?? 'chrome';
let browser, server, socket;

async function waitFor(operation, description) {
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
        const result = await operation();
        if (result) return result;
        await delay(100);
    }
    throw new Error(`Timed out waiting for ${description}`);
}

try {
    const candidate = audit ? null : await buildCandidateFixture(scratch);
    const generated = path.join(scratch, 'public');
    const buildId = 'af00000000000001';
    const configs = webpackConfig({ BUILD_ID: buildId, PUBLIC_DIR: generated, CATALOG_IDENTITY: candidate?.identity }, { mode: 'development' });
    const [kernel] = configs;
    if (candidate) useTestPublicKeys(kernel, scratch, candidate?.publicKeys);
    kernel.entry = audit ? './tests/scripts/user-profile/audit-browser.js' : './tests/scripts/user-profile/suite.js';
    for (const config of configs) config.mode = 'development';
    kernel.optimization.minimize = false;
    await new Promise((resolve, reject) => webpack(configs, (error, stats) => {
        if (error) reject(error);
        else if (stats.hasErrors()) reject(new Error(stats.toString({ all: false, errors: true })));
        else resolve();
    }));

    const app = express();
    const table = ['C:/User/Documents/sdk-v1/examples/zip-folder.wrt', 'C:/User/Documents/sdk-v1/examples/calculator.wrt'];
    const sizes = await Promise.all(table.map(file => stat(path.join('public', file.slice(3)))));
    const size = sizes.reduce((sum, info) => sum + info.size, 0);
    app.get('/build.json', (_request, response) => response.json({ build_id: buildId, table, size }));
    app.get('/build-fetch.json', (_request, response) => response.json({ build_id: buildId, size }));
    app.use(express.static(generated));
    if (candidate) app.use('/packages', express.static(candidate.packages, { fallthrough: false }));
    app.use(express.static(path.resolve('public')));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');

    const profile = path.join(scratch, 'profile');
    browser = spawn(executable, ['--headless', '--disable-gpu', '--no-first-run', '--window-size=1500,900',
        '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore', windowsHide: true });
    let launchError;
    browser.once('error', error => { launchError = error; });
    const port = await waitFor(async () => {
        if (launchError) throw launchError;
        if (browser.exitCode !== null) throw new Error(`Browser exited with code ${browser.exitCode}`);
        return (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '')).split('\n')[0];
    }, 'browser');
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    socket = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
    await once(socket, 'open');
    const browserMessages = [];
    socket.addEventListener('message', ({ data }) => {
        const message = JSON.parse(data);
        if (message.method === 'Runtime.exceptionThrown') {
            browserMessages.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
        }
        if (message.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(message.params.type)) {
            browserMessages.push(message.params.args.map(arg => arg.value ?? arg.description).join(' '));
        }
    });
    socket.send(JSON.stringify({ id: 0, method: 'Runtime.enable' }));
    let id = 0;
    const request = (method, params) => new Promise((resolve, reject) => {
        const request = ++id;
        const receive = ({ data }) => {
            const message = JSON.parse(data);
            if (message.id !== request) return;
            socket.removeEventListener('message', receive);
            clearTimeout(timeout);
            if (message.error) reject(new Error(message.error.message));
            else resolve(message.result);
        };
        const timeout = setTimeout(() => {
            socket.removeEventListener('message', receive);
            reject(new Error(`Timed out sending ${method}`));
        }, method === 'Page.navigate' ? 45000 : 20000);
        socket.addEventListener('message', receive);
        socket.send(JSON.stringify({ id: request, method, params }));
    });
    const evaluate = async expression => (await request('Runtime.evaluate', { expression, returnByValue: true })).result.value;
    const base = `http://127.0.0.1:${server.address().port}/`;
    const navigation = await request('Page.navigate', { url: base + '?skip-installation&no-devtool' });
    if (navigation.errorText) throw new Error(navigation.errorText);

    const checkMigration = `(() => {
        const install = document.querySelector('.confirm-button:not(.outline)');
        if (install) {
            window.installDocument = document;
            install.click();
        }
        const button = [...document.querySelectorAll('button')].find(item => item.textContent === 'Continue');
        if (button && (document.body.innerText.includes('filesystem') || document.querySelector('.migrate-progress'))) button.click();
        return window.userProfileTestResult;
    })()`;
    const result = await waitFor(() => evaluate(checkMigration), 'profile suite').catch(async error => {
        console.error(await evaluate('({ url: location.href, text: document.body.innerText.slice(0, 2000) })'));
        console.error(browserMessages.slice(-20).join('\n'));
        throw error;
    });
    if (result.error) throw new Error(result.error);
    for (const check of result.completed) console.log(`PASS ${check}`);

    if (audit) {
        for (const finding of result.findings) console.error(`FAIL ${finding.id} ${finding.evidence}`);
        if (result.findings.length) throw new Error(`${result.findings.length} browser safety regressions failed`);
    } else {
        await evaluate(`localStorage.setItem('WINBOWS_BUILD_ID', 'af00000000000000'); sessionStorage.setItem('user-profile-install-test', '1'); localStorage.setItem('WINBOWS_LANGUAGE', 'en-US');`);
        await request('Page.navigate', { url: base + '?no-devtool' });
        const installed = await waitFor(async () => {
            const result = await evaluate(checkMigration);
            return result?.error || result?.installed ? result : null;
        }, 'installation and second boot').catch(async error => {
            console.error(await evaluate('({ url: location.href, text: document.body.innerText.slice(0, 2000) })'));
            console.error(browserMessages.slice(-20).join('\n'));
            throw error;
        });
        if (installed.error) throw new Error(installed.error);
        for (const check of installed.completed) console.log(`PASS ${check}`);
    }
} finally {
    socket?.close();
    server?.close();
    if (browser?.pid && browser.exitCode === null && browser.signalCode === null) {
        const exited = once(browser, 'exit');
        browser.kill();
        await exited;
    }
    if (path.dirname(scratch) === directory && path.basename(scratch).startsWith('.browser-')) {
        await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
}
