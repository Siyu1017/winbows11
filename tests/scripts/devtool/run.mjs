import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import webpack from "webpack";
import webpackConfig from "../../../webpack.config.js";

const browserExecutable = process.argv[2] ?? "chrome";
const testRoot = await realpath(path.resolve("tests/scripts/devtool"));
const scratch = await mkdtemp(path.join(testRoot, ".browser-"));
let browser;
let socket;

async function waitFor(label, run) {
    const deadline = Date.now() + 30_000;
    do {
        const result = await run();
        if (result) return result;
        await delay(100);
    } while (Date.now() < deadline);
    throw new Error(`Timed out waiting for ${label}`);
}

try {
    const [config] = webpackConfig({ BUILD_ID: "virtual-scroll-test" }, { mode: "development" });
    config.entry = "./tests/scripts/devtool/virtual-scroll-browser.js";
    config.output.path = path.join(scratch, "assets");
    config.optimization.minimize = false;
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
    const html = path.join(config.output.path, "index.html");
    await writeFile(html, `<!doctype html><meta charset="utf-8"><body><script>
        window.testErrors = [];
        window.addEventListener("error", event => window.testErrors.push(event.message));
        window.addEventListener("unhandledrejection", event => window.testErrors.push(String(event.reason)));
    </script><script src="kernel.js"></script></body>`);
    const url = pathToFileURL(html).href;
    const profile = path.join(scratch, "profile");
    browser = spawn(browserExecutable, [
        "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
        "--disable-background-timer-throttling", "--disable-renderer-backgrounding",
        "--remote-debugging-port=0", "--user-data-dir=" + profile,
        ...(process.platform === "win32" ? ["--disable-crashpad-for-testing"] : []),
        url,
    ], { stdio: "ignore", windowsHide: true });
    let launchError;
    browser.once("error", error => { launchError = error; });
    const port = await waitFor("browser debugger", async () => {
        if (launchError) throw launchError;
        if (browser.exitCode !== null) throw new Error(`Browser exited with ${browser.exitCode}`);
        const activePort = await readFile(path.join(profile, "DevToolsActivePort"), "utf8").catch(() => "");
        return activePort.split("\n")[0];
    });
    const target = await waitFor("fixture page", async () => {
        const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        return targets.find(target => target.type === "page" && target.url === url);
    });
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await once(socket, "open");
    let id = 0;
    function request(method, params = {}) {
        const requestId = ++id;
        return new Promise((resolve, reject) => {
            const timeout = setTimeout(() => finish(new Error(`Browser command timed out: ${method}`)), 15_000);
            function finish(error, result) {
                clearTimeout(timeout);
                socket.removeEventListener("message", receive);
                if (error) reject(error);
                else resolve(result);
            }
            function receive({ data }) {
                const message = JSON.parse(data);
                if (message.id !== requestId) return;
                if (message.error) finish(new Error(message.error.message));
                else finish(null, message.result);
            }
            socket.addEventListener("message", receive);
            socket.send(JSON.stringify({ id: requestId, method, params }));
        });
    }
    async function evaluate(expression) {
        const result = await request("Runtime.evaluate", { expression, returnByValue: true });
        if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
        return result.result.value;
    }
    let state;
    let redirected = false;
    const results = await waitFor("browser test results", async () => {
        state = await evaluate("({ results: window.virtualScrollResults, errors: window.testErrors, progress: window.virtualScrollProgress, url: location.href, ready: document.readyState })");
        if (state.url === "about:blank" && !redirected) {
            redirected = true;
            await evaluate(`setTimeout(() => location.replace(${JSON.stringify(url)}), 0)`);
        }
        assert.ok(!state.errors?.length, JSON.stringify(state.errors));
        return state.results;
    }).catch(error => { throw new Error(`${error.message}; progress: ${JSON.stringify(state)}`); });
    for (const result of results) console.log(`${result.passed ? "PASS" : "FAIL"} ${result.name}${result.error ? `: ${result.error}` : ""}`);
    assert.ok(results.every(result => result.passed), "Virtual scroll regression failed");
} finally {
    socket?.close();
    if (browser?.exitCode === null && browser.pid) {
        const closed = once(browser, "exit");
        browser.kill();
        await closed;
    }
    const resolvedScratch = await realpath(scratch);
    assert.equal(path.dirname(resolvedScratch), testRoot);
    await rm(resolvedScratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
}
