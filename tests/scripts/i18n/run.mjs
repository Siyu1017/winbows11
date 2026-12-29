import { testWinbowsUpdate } from "./update.mjs";
import { testLocalPackages } from "./local-packages.mjs";
import { copyFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { generateFileTable } from "../../../scripts/resource-table.js";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { useTestPublicKeys } from "../packages/test-baseline.mjs";
import { buildCandidateFixture } from "../packages/candidate-fixture.mjs";
import { setTimeout as delay } from "node:timers/promises";
import express from "express";
import webpack from "webpack";
import webpackConfig from "../../../webpack.config.js";

const browserPath = process.argv[2] ?? "chrome";
const updateTest = process.argv.includes("--update");
const localTest = process.argv.includes("--local-package");
const production = localTest || updateTest || process.argv.includes("--production");
const testDirectory = path.resolve("tests/scripts/i18n");
const root = await mkdtemp(path.join(testDirectory, ".browser-"));
let server;
let browser;
let socket;

async function waitFor(operation, name) {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
        const value = await operation();
        if (value) return value;
        await delay(100);
    }
    throw new Error(`Timed out waiting for ${name}`);
}

try {
    const { fixture, packages, identity, publicKeys } = await buildCandidateFixture(root);
    const { fileTable, totalSize } = generateFileTable(path.resolve("public"));
    const build = { build_id: "ffffffffffffffff", table: fileTable, size: totalSize };
    const app = express();
    const mode = production ? "production" : "development";
    async function compile(metadata) {
        const generated = path.join(root, metadata.build_id);
        const configs = webpackConfig({
            BUILD_ID: metadata.build_id, PUBLIC_DIR: generated, CATALOG_IDENTITY: identity,
            RESOURCES: () => ({ fileTable: metadata.table, totalSize: metadata.size })
        }, { mode });
        const [kernel] = configs;
        useTestPublicKeys(kernel, root, publicKeys);
        for (const config of configs) config.mode = mode;
        if (!production) {
            kernel.entry = "./tests/scripts/i18n/suite.js";
            kernel.optimization.minimize = false;
        }
        if (updateTest || localTest) kernel.entry = "./tests/scripts/i18n/update-entry.js";
        await new Promise((resolve, reject) => webpack(configs, (error, stats) => {
            if (error) reject(error);
            else if (stats.hasErrors()) reject(new Error(stats.toString({ all: false, errors: true })));
            else resolve();
        }));
        return express.static(generated);
    }
    const remote = { id: build.build_id, requests: 0, downloads: [] };
    const original = await compile(build);
    const nextBuild = {
        ...build, build_id: '0000000000000001',
        table: [...build.table, 'C:/Winbows/new-resource.txt'], size: build.size + 1
    };
    const updated = updateTest ? await compile(nextBuild) : null;
    app.get("/build.json", (_req, res) => res.json({ ...(remote.id === nextBuild.build_id ? nextBuild : build), ...identity }));
    app.get("/build-fetch.json", (_req, res) => {
        remote.requests++;
        if (remote.id === null) return res.sendStatus(503);
        res.json({ ...identity, build_id: remote.id, size: remote.id === nextBuild.build_id ? nextBuild.size : build.size });
    });
    app.use((req, res, next) => {
        if (req.query.timestamp && /^\/(User|Winbows)\//.test(req.path)) remote.downloads.push('C:' + decodeURIComponent(req.path));
        if (remote.id === nextBuild.build_id && updated) {
            if (req.path === '/Winbows/new-resource.txt') return res.send('B');
            return updated(req, res, next);
        }
        return original(req, res, next);
    });
    if (localTest) {
        const file = path.join(fixture, "dev-server.js");
        await copyFile("dev-server.js", file);
        const { app: devServer } = await import(pathToFileURL(file).href);
        app.use((req, res, next) => req.path.startsWith('/packages/') ? devServer(req, res, next) : next());
    } else {
        app.use("/packages", express.static(packages, { fallthrough: false }));
    }
    app.use(express.static(path.resolve("public")));

    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const profile = path.join(root, "profile");
    browser = spawn(browserPath, [
        "--headless", "--disable-gpu", "--no-first-run", "--remote-debugging-port=0",
        "--user-data-dir=" + profile, "about:blank"
    ], { stdio: "ignore", windowsHide: true });
    let launchError;
    browser.once("error", error => { launchError = error; });
    const port = await waitFor(async () => {
        if (launchError) throw launchError;
        if (browser.exitCode !== null) throw new Error(`Browser exited with code ${browser.exitCode}`);
        const activePort = await readFile(path.join(profile, "DevToolsActivePort"), "utf8").catch(() => "");
        return activePort.split("\n")[0];
    }, "Chromium");
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(5000) })).json();
    socket = new WebSocket(targets.find(target => target.type === "page").webSocketDebuggerUrl);
    await once(socket, "open");
    let id = 0;
    function request(method, params) {
        const requestId = ++id;
        return new Promise((resolve, reject) => {
            const receive = ({ data }) => {
                const message = JSON.parse(data);
                if (message.id !== requestId) return;
                socket.removeEventListener("message", receive);
                if (message.error) reject(new Error(message.error.message));
                else resolve(message.result);
            };
            socket.addEventListener("message", receive);
            socket.send(JSON.stringify({ id: requestId, method, params }));
        });
    }
    await request("Page.enable");
    await request("Page.addScriptToEvaluateOnNewDocument", {
        source: localTest ? 'localStorage.setItem("WINBOWS_LANGUAGE", "en-US");' :
            'Object.defineProperty(navigator, "languages", { value: ["fr-FR", "zh-Hant-HK", "en-US"] });'
    });
    const url = `http://127.0.0.1:${server.address().port}/`;
    async function evaluate(expression) {
        const { result, exceptionDetails } = await request("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
        if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
        return result.value;
    }
    async function navigate(url) {
        const blank = await request("Page.navigate", { url: "about:blank" });
        if (blank.errorText) throw new Error(blank.errorText);
        await waitFor(async () => await evaluate("location.href") === "about:blank", "blank tab");
        const navigation = await request("Page.navigate", { url });
        if (navigation.errorText) throw new Error(navigation.errorText);
    }

    if (localTest) {
        await testLocalPackages({ fixture, publicKeys, url, navigate, waitFor, evaluate });
    } else if (updateTest) {
        await testWinbowsUpdate({ build, nextBuild, remote, url, navigate, waitFor, evaluate, request }).catch(async error => {
            console.error(await evaluate("document.body.innerText.slice(0, 500)").catch(() => 'Page unavailable'));
            throw error;
        });
    } else if (production) {
        await navigate(url + "?no-devtool");
        await waitFor(() => evaluate(`document.querySelector('.confirm-title')?.textContent === '要在瀏覽器中安裝 Winbows11 嗎？'`), "localized installation prompt");
        await evaluate(`document.querySelector('.confirm-button.outline').click()`);
        await waitFor(() => evaluate(`document.querySelector('.lock-screen-signin-button')?.textContent === '登入'`), "localized sign-in");
        await waitFor(() => evaluate(`!!document.querySelector('.winbows-loading:not(.active)')`), "desktop initialization");
        await evaluate(`document.querySelector('.lock-screen-signin-button').click()`);
        await waitFor(() => evaluate(`!!document.querySelector('.start-menu-search-input')`), "Start menu");
        await evaluate(`document.querySelector('.taskbar-icons-items .taskbar-icon').click()`);
        const settingsTile = `.start-menu-pinned-app[data-app-id="Microhard.Winbows.Settings"]`;
        await waitFor(() => evaluate(`!!document.querySelector(${JSON.stringify(settingsTile)})`), "Settings pin");
        await evaluate(`document.querySelector(${JSON.stringify(settingsTile)}).click()`);

        const settings = `Array.from(document.querySelectorAll('.browser-window-content'))
            .map(host => host.shadowRoot).find(root => root?.querySelector('.app-sidebar'))`;
        const languagePage = `(${settings})?.querySelector('[href="/time"]')`;
        await waitFor(() => evaluate(`!!(${languagePage})`), "Time & Language");
        await evaluate(`(${languagePage}).click()`);
        const picker = `(${settings})?.querySelector('#winbows-display-language')`;
        await waitFor(() => evaluate(`!!(${picker})`), "display language picker");
        await evaluate(`(() => {
            const select = ${picker};
            select.value = 'en-US';
            select.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await waitFor(() => evaluate(`document.documentElement.lang === 'en-US' &&
            document.querySelector('.start-menu-pinned-title')?.textContent === 'Pinned'`), "live production locale switch");
        await navigate(url + "?skip-installation&no-devtool");
        await waitFor(() => evaluate(`document.querySelector('.lock-screen-signin-button')?.textContent === 'Sign In'`), "saved locale on production reload");
        console.log("Production installation prompt, sign-in, Start menu, Settings and preference reload passed");
    } else {
        for (const run of ["first boot", "reload"]) {
            await navigate(url + "?skip-installation&no-devtool");
            const result = await waitFor(() => evaluate("window.i18nTestResult"), run);
            if (result.error) throw new Error(result.error);
            console.log(result.message);
        }
    }
} finally {
    socket?.close();
    server?.close();
    if (browser?.pid && browser.exitCode === null && browser.signalCode === null) {
        const exited = once(browser, "exit");
        browser.kill();
        await exited;
    }
    if (path.dirname(root) === testDirectory && path.basename(root).startsWith(".browser-")) {
        await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
}
