// Build the signed CMD package before running this suite. Pass the path to a
// Chromium browser executable as the first argument, or put chrome on PATH.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import webpack from 'webpack';
import webpackConfig from '../../webpack.config.js';

const browserPath = process.argv[2] ?? 'chrome';
const testDirectory = path.resolve('scripts/wrt-stdio');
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
    const [kernel] = webpackConfig({ BUILD_ID: 'wrt-stdio-test' }, { mode: 'development' });
    kernel.mode = 'development';
    kernel.entry = './scripts/wrt-stdio/suite.js';
    kernel.output.path = path.join(scratch, 'scripts');
    kernel.optimization.minimize = false;
    await new Promise((resolve, reject) => webpack(kernel, (error, stats) => {
        if (error) reject(error);
        else if (stats.hasErrors()) reject(new Error(stats.toString({ all: false, errors: true })));
        else resolve();
    }));

    const app = express();
    app.use('/assets/scripts', express.static(kernel.output.path));
    app.use(express.static(path.resolve('public')));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const profile = path.join(scratch, 'profile');
    browser = spawn(browserPath, [
        '--headless', '--disable-gpu', '--no-first-run', '--window-size=1700,1100',
        '--remote-debugging-port=0', '--user-data-dir=' + profile,
        'http://127.0.0.1:' + server.address().port + '/?skip-installation&no-devtool'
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
    console.log('WRT stdio browser suite passed');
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
