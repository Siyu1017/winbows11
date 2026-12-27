import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { execFileSync, spawnSync, spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import ts from "typescript";
import { stripVTControlCharacters } from 'node:util';
import { bundleVSCodeWrtTypes, renderVSCodeWrtTypes } from "../../../scripts/generate-vscode-types.js";
import { signSystemCatalog, verifySystemCatalog, hashBytes, readCatalogIdentity } from "../../../scripts/packages/catalog-signing.js";
import { readReleaseHistory, atomicWriteJson, withReleaseLock, recoverReleaseLock } from "../../../scripts/release-state.js";
import { createSystemCatalogPayloadBytes, SYSTEM_CATALOG_KEY_ID } from "../../../src/shared/packages/catalog-payload.js";
import { COMMAND_PROMPT_PACKAGE_NAME, isSystemPackage } from "../../../src/shared/packages/constants.js";
import { hashTree } from "../../../scripts/release-artifacts.js";
import { verifyPackageArtifacts } from "../../../scripts/packages/verify-artifacts.js";
import { verifyDeployment } from "../../../scripts/verify-release.js";
import { prepareVercel, verifyPreparedVercel, readLocalVercelProject } from "../../../scripts/prepare-vercel.js";
import { packageDirectory, testPublicKeys, isolatedSigningEnvironment } from "../packages/test-baseline.mjs";
import { trustFingerprints } from "../../../scripts/packages/signing-keys.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const logs = path.join(root, "logs");

async function scratch(t) {
    await fs.mkdir(logs, { recursive: true });
    const directory = await fs.mkdtemp(path.join(logs, "release-regression-"));
    t.after(async () => {
        if (path.dirname(directory) !== logs || !path.basename(directory).startsWith("release-regression-")) throw new Error("Invalid test cleanup path");
        await fs.rm(directory, { recursive: true, force: true });
    });
    return directory;
}

// Release orchestration uses a temporary project whose pins match the test baseline.
async function fixtureRelease(directory) {
    const repo = path.join(directory, "release-fixture");
    for (const subtree of ["scripts", "src/shared/packages"]) {
        await fs.cp(path.join(root, subtree), path.join(repo, subtree), { recursive: true });
    }
    await fs.copyFile(path.join(root, "src/shared/i18n.js"), path.join(repo, "src/shared/i18n.js"));
    await fs.writeFile(path.join(repo, "package.json"), '{"type":"module"}');
    await fs.copyFile(path.join(root, "vercel.json"), path.join(repo, "vercel.json"));
    for (const [name, constant, key] of [
        ["system", "SYSTEM_PACKAGE_PUBLIC_KEY", testPublicKeys.packagePublicKey],
        ["catalog", "SYSTEM_CATALOG_PUBLIC_KEY", testPublicKeys.catalogPublicKey]
    ]) {
        const file = path.join(repo, "src/shared/packages", name + "-key.js");
        const source = await fs.readFile(file, "utf8");
        const updated = source.replace(new RegExp("export const OFFICIAL_" + constant + " = [^;]+;"), "export const OFFICIAL_" + constant + " = " + JSON.stringify(key) + ";")
            .replace(new RegExp("export const " + constant + " = .*;"), "export const " + constant + " = OFFICIAL_" + constant + ";");
        await fs.writeFile(file, updated);
    }
    return (await import(pathToFileURL(path.join(repo, "scripts/release.js")).href)).runRelease;
}

function signedCatalog(packages, key, releaseSequence = 8) {
    const document = { schemaVersion: 2, keyId: SYSTEM_CATALOG_KEY_ID, releaseSequence, generatedAt: "2026-12-20T00:00:00.000Z", packages };
    return { ...document, signature: crypto.sign(null, createSystemCatalogPayloadBytes(document), key).toString("base64") };
}

test("declaration collection preserves nested content and globals with deterministic UTF-16 order", async t => {
    const fixture = await scratch(t);
    const types = path.join(fixture, "types");
    await fs.mkdir(path.join(types, "nested"), { recursive: true });
    await fs.writeFile(path.join(types, "index.d.ts"), '/// <reference path="./nested/index.d.ts" />\r\nexport {};\r\ndeclare global {\r\nconst globalValue: string;\r\n}\r\n');
    await fs.writeFile(path.join(types, "nested/index.d.ts"), "declare const EXCLUDED: never;");
    await fs.writeFile(path.join(types, "ignore.ts"), "declare const ALSO_EXCLUDED: never;");
    const files = [["10.d.ts", "Ten"], ["2.d.ts", "Two"], ["A.d.ts", "Upper"], ["nested/a.d.ts", "Nested"], ["é.d.ts", "Accent"], ["中.d.ts", "Chinese"], ["😀.d.ts", "Emoji"]];
    for (const [name, declaration] of files) {
        await fs.writeFile(path.join(types, name), `/// <reference path="x" />\r\ndeclare const ${declaration}: string;\r\n`);
    }
    const originalCompare = String.prototype.localeCompare;
    let expected;
    try {
        for (const locale of ["en-US", "zh-TW", "ja-JP", "th-TH", "de-DE"]) {
            const collator = new Intl.Collator(locale);
            String.prototype.localeCompare = function (other) { return collator.compare(String(this), other); };
            const output = path.join(fixture, "wrt.d.ts");
            await bundleVSCodeWrtTypes(types, output);
            const text = await fs.readFile(output, "utf8");
            if (expected === undefined) expected = text;
            else assert.equal(text, expected, locale);
        }
    } finally { String.prototype.localeCompare = originalCompare; }
    assert.deepEqual([...expected.matchAll(/declare const (\w+)/g)].map(match => match[1]), files.map(file => file[1]));
    assert.match(expected, /const globalValue: string;/);
    assert.doesNotMatch(expected, /reference|EXCLUDED|declare global|export \{\}|\r/);
    assert.deepEqual(ts.createSourceFile("wrt.d.ts", expected, ts.ScriptTarget.Latest, true).parseDiagnostics, []);
    const actual = await renderVSCodeWrtTypes();
    assert.equal(actual, await fs.readFile(path.join(root, "src/packages/apps/Microhard.VisualStudioCode/wrt.d.ts"), "utf8"));
    assert.deepEqual(ts.createSourceFile("wrt.d.ts", actual, ts.ScriptTarget.Latest, true).parseDiagnostics, []);
});

test("catalog signer requires verified history, increments exactly once for changed entries and reuses identical signatures", async t => {
    const fixture = await scratch(t);
    const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
    const published = JSON.parse(await fs.readFile(path.join(packageDirectory, "system-packages.json"), "utf8"));
    const initial = signedCatalog(published.packages, privateKey);
    const history = path.join(fixture, "history.json");
    await assert.rejects(readReleaseHistory(history, publicKey), /history is missing/);
    assert.throws(() => signSystemCatalog(published.packages, privateKey, undefined, publicKey), /history is required/);
    assert.equal(signSystemCatalog([...initial.packages].reverse(), undefined, initial, publicKey), initial);
    const changed = initial.packages.map((entry, index) => index ? entry : { ...entry, archiveSha256: "a".repeat(64) });
    const next = signSystemCatalog(changed, privateKey, initial, publicKey);
    assert.equal(next.releaseSequence, 9);
    verifySystemCatalog(next, publicKey);
    assert.equal(signSystemCatalog(changed, undefined, next, publicKey), next);
    assert.throws(() => signSystemCatalog(changed, privateKey, { ...initial, signature: "AAAA" }, publicKey), /signature is invalid/);
    const downgrade = signSystemCatalog(changed.map((entry, index) => index ? entry : { ...entry, version: "0.0.1" }), privateKey, next, publicKey);
    assert.equal(downgrade.releaseSequence, 10);
    assert.equal(downgrade.packages.find(entry => entry.name === changed[0].name).version, "0.0.1");
    verifySystemCatalog(downgrade, publicKey);
    await atomicWriteJson(history, { schemaVersion: 1, catalogs: [initial, next, downgrade], latestPackageArtifact: null });
    assert.equal((await readReleaseHistory(history, publicKey)).catalogs.at(-1).releaseSequence, 10);
    await atomicWriteJson(history, { schemaVersion: 1, catalogs: [initial, initial], latestPackageArtifact: null });
    await assert.rejects(readReleaseHistory(history, publicKey), /not consecutive/);
});

test("local release lock excludes another process and recovers after interruption", async t => {
    const fixture = await scratch(t);
    const lock = path.join(fixture, "release.lock");
    const stateUrl = pathToFileURL(path.join(root, "scripts/release-state.js")).href;
    await withReleaseLock(async () => {
        const child = spawnSync(process.execPath, ["--input-type=module", "-e", `import {withReleaseLock} from ${JSON.stringify(stateUrl)}; try { await withReleaseLock(()=>{},process.argv[1]); } catch(e){console.error(e.message);process.exitCode=7}`, lock], { encoding: "utf8" });
        assert.equal(child.status, 7);
        assert.match(child.stderr, /official release owns/);
        await assert.rejects(recoverReleaseLock(lock), /still running/);
    }, lock);
    await assert.rejects(withReleaseLock(async () => { throw new Error("injected failure"); }, lock), /injected failure/);
    await withReleaseLock(async () => { }, lock);

    const child = spawn(process.execPath, [ "-e","process.exit(0)" ], { windowsHide: true});
    const exitedPid = child.pid;
    const [exitCode, signal] = await once(child, "exit");
    assert.equal(exitCode, 0);
    assert.equal(signal, null);
    assert.ok(Number.isSafeInteger(exitedPid) && exitedPid > 0);
    await fs.writeFile(lock, JSON.stringify({ pid: exitedPid, host: os.hostname() }), "utf8");
    await recoverReleaseLock(lock);
    await withReleaseLock(async () => { }, lock);
});

test("actual package release workflow preserves history on failure, increments on change and reuses on retry", async t => {
    const fixture = await scratch(t);
    for (const subtree of ["scripts/packages", "src/shared/packages"]) await fs.cp(path.join(root, subtree), path.join(fixture, subtree), { recursive: true });
    await fs.copyFile(path.join(root, "src/shared/i18n.js"), path.join(fixture, "src/shared/i18n.js"));
    for (const file of ["build-packages.js", "release-packages.js", "release-state.js", "release-artifacts.js", "generate-vscode-types.js", "project-config.js"]) {
        await fs.copyFile(path.join(root, "scripts", file), path.join(fixture, "scripts", file));
    }
    await fs.writeFile(path.join(fixture, "package.json"), '{"type":"module"}');
    const systemKey = crypto.generateKeyPairSync("ed25519");
    const catalogKey = crypto.generateKeyPairSync("ed25519");
    const keys = path.join(fixture, "keys");
    await fs.mkdir(keys);
    for (const [name, key] of [["system", systemKey], ["catalog", catalogKey]]) {
        await fs.writeFile(path.join(keys, `winbows-${name}-private.pem`), key.privateKey.export({ type: "pkcs8", format: "pem" }));
    }
    await fs.writeFile(path.join(fixture, "src/shared/packages/catalog-key.js"), `export const OFFICIAL_SYSTEM_CATALOG_PUBLIC_KEY=${JSON.stringify(catalogKey.publicKey.export({ type: "spki", format: "pem" }))}; export const SYSTEM_CATALOG_PUBLIC_KEY=OFFICIAL_SYSTEM_CATALOG_PUBLIC_KEY;`);
    await fs.writeFile(path.join(fixture, "src/shared/packages/system-key.js"), `export const SYSTEM_PACKAGE_KEY_ID="winbows-system-1";export const OFFICIAL_SYSTEM_PACKAGE_PUBLIC_KEY=${JSON.stringify(systemKey.publicKey.export({ type: "spki", format: "pem" }))}; export const SYSTEM_PACKAGE_PUBLIC_KEY=OFFICIAL_SYSTEM_PACKAGE_PUBLIC_KEY;`);
    const vscode = "Microhard.VisualStudioCode";
    const future = "Microhard.Winbows.FutureApp";
    const boundary = "Microhard.WinbowsExtra.App";
    const published = JSON.parse(await fs.readFile(path.join(packageDirectory, "system-packages.json"), "utf8"));
    const fixtureNames = [...published.packages.map(pkg => pkg.name), future, boundary, vscode];
    for (const name of fixtureNames) {
        const dir = path.join(fixture, "src/packages", isSystemPackage(name) ? "system-apps" : "apps", name);
        await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(path.join(dir, "manifest.json"), JSON.stringify({ schemaVersion: 1, name, version: "1.0.0", displayName: name, description: "", author: "Test", type: "gui-app", entry: "app.wrt", icon: "icon.svg" }));
        await fs.writeFile(path.join(dir, "app.wrt"), "initial code");
        await fs.writeFile(path.join(dir, "icon.svg"), "<svg/>");
    }
    await fs.mkdir(path.join(fixture, "types/wrt"), { recursive: true });
    await fs.writeFile(path.join(fixture, "types/wrt/index.d.ts"), "export {};\ndeclare global { const sample: string; }");
    await bundleVSCodeWrtTypes(path.join(fixture, "types/wrt"), path.join(fixture, "src/packages/apps", vscode, "wrt.d.ts"));
    const run = (file, ...args) => spawnSync(process.execPath, [path.join(fixture, "scripts", file), ...args], { cwd: fixture, encoding: "utf8", env: isolatedSigningEnvironment() });
    const success = result => assert.equal(result.status, 0, result.stdout + result.stderr);
    const official = () => run("release-packages.js");
    const history = path.join(keys, "catalog-release-history.json");
    const readHistory = () => readReleaseHistory(history, catalogKey.publicKey);
    assert.match(official().stderr, /history is missing/);
    const ordinarySource = path.join(fixture, "src/packages/apps", boundary);
    const wrongSource = path.join(fixture, "src/packages/system-apps", boundary);
    await fs.rename(ordinarySource, wrongSource);
    try {
        assert.match(run("build-packages.js").stderr, /Package namespace does not match source directory/);
    } finally {
        await fs.rename(wrongSource, ordinarySource);
    }
    success(run("build-packages.js"));
    const candidateRoot = path.join(fixture, "dev/packages");
    const publicRoot = path.join(fixture, "public/packages");
    await fs.cp(candidateRoot, publicRoot, { recursive: true });
    const candidate = JSON.parse(await fs.readFile(path.join(candidateRoot, "system-packages.candidate.json"), "utf8"));
    assert.ok(candidate.packages.some(pkg => pkg.name === future));
    assert.ok(!candidate.packages.some(pkg => pkg.name === boundary));
    const ordinary = JSON.parse(await fs.readFile(path.join(candidateRoot, boundary, "package.json"), "utf8"));
    assert.equal(ordinary.signature, undefined);
    const existing = signedCatalog(candidate.packages, catalogKey.privateKey);
    await fs.writeFile(path.join(publicRoot, "system-packages.json"), JSON.stringify(existing));
    await fs.unlink(path.join(publicRoot, "system-packages.candidate.json"));
    success(run("release-packages.js", "--initialize-history"));
    success(official());
    let current = await readHistory();
    assert.equal(current.catalogs.length, 1);
    assert.equal(current.catalogs[0].releaseSequence, 8);

    const app = path.join(fixture, "src/packages/system-apps", COMMAND_PROMPT_PACKAGE_NAME, "app.wrt");
    await fs.writeFile(app, "changed code");
    const beforeDev = await fs.readFile(history);
    success(run("build-packages.js", COMMAND_PROMPT_PACKAGE_NAME));
    assert.deepEqual(await fs.readFile(history), beforeDev);
    assert.equal(JSON.parse(await fs.readFile(path.join(publicRoot, "system-packages.json"), "utf8")).signature, existing.signature);

    const local = name => run("build-packages.js", name, "--local");
    const catalog = async () => JSON.parse(await fs.readFile(path.join(publicRoot, "system-packages.json"), "utf8"));
    const keyHashes = () => Promise.all(["catalog", "system"].map(async name =>
        hashBytes(await fs.readFile(path.join(keys, `winbows-${name}-private.pem`)))));
    const keysBefore = await keyHashes();
    const releasesBefore = await hashTree(path.join(fixture, "dev/releases"));
    const candidatesBefore = await hashTree(candidateRoot);
    const packageFiles = name => hashTree(path.join(publicRoot, name));
    const untouched = await packageFiles(vscode);
    assert.match(run("build-packages.js", "--local", "--watch").stderr, /requires a package name/);
    assert.match(run("build-packages.js", COMMAND_PROMPT_PACKAGE_NAME, "--local", "--catalog-only").stderr, /--local/);
    assert.match(run("build-packages.js", boundary, vscode, "--local").stderr, /Unexpected argument/);
    const unrelatedManifest = path.join(ordinarySource, "manifest.json");
    const unrelatedBytes = await fs.readFile(unrelatedManifest);
    await fs.writeFile(unrelatedManifest, "unfinished");
    success(local(COMMAND_PROMPT_PACKAGE_NAME));
    await fs.writeFile(unrelatedManifest, unrelatedBytes);
    const first = await catalog();
    assert.equal(first.releaseSequence, existing.releaseSequence);
    assert.notEqual(first.signature, existing.signature);
    verifySystemCatalog(first, catalogKey.publicKey);
    assert.deepEqual(first.packages.filter(p => p.name !== COMMAND_PROMPT_PACKAGE_NAME),
        existing.packages.filter(p => p.name !== COMMAND_PROMPT_PACKAGE_NAME));
    const saved = await packageFiles(COMMAND_PROMPT_PACKAGE_NAME);
    await fs.writeFile(path.join(fixture, "src/packages/system-apps", future, "app.wrt"), "another local update");
    success(local(future));
    const second = await catalog();
    assert.equal(second.releaseSequence, first.releaseSequence);
    assert.notEqual(second.signature, first.signature);
    assert.deepEqual(second.packages.filter(p => p.name !== future), first.packages.filter(p => p.name !== future));
    assert.deepEqual(await packageFiles(COMMAND_PROMPT_PACKAGE_NAME), saved);
    assert.deepEqual(await packageFiles(vscode), untouched);
    assert.deepEqual(await hashTree(candidateRoot), candidatesBefore);
    await fs.writeFile(path.join(ordinarySource, "app.wrt"), "ordinary local update");
    success(local(boundary));
    assert.deepEqual(await catalog(), second);
    assert.deepEqual(await packageFiles(boundary), await hashTree(path.join(candidateRoot, boundary)));
    const appIndex = async dir => JSON.parse(await fs.readFile(path.join(dir, "packages.json"), "utf8")).packages.find(p => p.name === boundary);
    assert.deepEqual(await appIndex(publicRoot), await appIndex(candidateRoot));
    const verifyLocal = () => verifyPackageArtifacts(publicRoot, { packagePublicKey: systemKey.publicKey, catalogPublicKey: catalogKey.publicKey });
    await verifyLocal();
    const beforeFailure = await hashTree(publicRoot);
    const keyPath = path.join(keys, "winbows-catalog-private.pem");
    const keyBytes = await fs.readFile(keyPath);
    await fs.copyFile(path.join(keys, "winbows-system-private.pem"), keyPath);
    assert.match(local(COMMAND_PROMPT_PACKAGE_NAME).stderr, /does not match/);
    await fs.writeFile(keyPath, keyBytes);
    assert.deepEqual(await hashTree(publicRoot), beforeFailure);
    const manifestFile = path.join(path.dirname(app), "manifest.json");
    const manifestBytes = await fs.readFile(manifestFile);
    await fs.writeFile(manifestFile, "invalid");
    assert.match(local(COMMAND_PROMPT_PACKAGE_NAME).stderr, /Invalid JSON/);
    await fs.writeFile(manifestFile, manifestBytes);
    assert.deepEqual(await hashTree(publicRoot), beforeFailure);
    const catalogFile = path.join(publicRoot, "system-packages.json");
    const signedBytes = await fs.readFile(catalogFile);
    await fs.writeFile(catalogFile, JSON.stringify({ ...second, signature: "invalid" }));
    assert.match(local(future).stderr, /signature is invalid/);
    await fs.writeFile(catalogFile, signedBytes);
    assert.deepEqual(await hashTree(publicRoot), beforeFailure);
    const archiveFile = path.join(publicRoot, future, `${future}.zip`);
    const archiveBytes = await fs.readFile(archiveFile);
    await fs.appendFile(archiveFile, "tamper");
    assert.match(local(future).stderr, /hash\/size mismatch/);
    await fs.writeFile(archiveFile, archiveBytes);
    assert.deepEqual(await hashTree(publicRoot), beforeFailure);

    const beforeBatch = await verifyLocal();
    for (const name of fixtureNames) {
        const dir = path.join(fixture, "src/packages", isSystemPackage(name) ? "system-apps" : "apps", name);
        await fs.appendFile(path.join(dir, "app.wrt"), "\n// batch");
    }
    const ignore = path.join(ordinarySource, ".winbowsignore");
    await fs.writeFile(ignore, "app.wrt\n");
    const failed = run("build-packages.js", "--local");
    assert.match(failed.stdout, /Built Microhard\.Winbows\./);
    assert.match(failed.stderr, /Required package file cannot be ignored/);
    await fs.unlink(ignore);
    assert.deepEqual(await hashTree(publicRoot), beforeFailure);
    await fs.copyFile(path.join(keys, "winbows-system-private.pem"), keyPath);
    assert.match(run("build-packages.js", "--local").stderr, /does not match/);
    await fs.writeFile(keyPath, keyBytes);
    assert.deepEqual(await hashTree(publicRoot), beforeFailure);

    // Count actual operations inside the isolated builder process.
    const measure = `
        import crypto from "node:crypto";
        import fs from "node:fs/promises";
        import path from "node:path";
        const active = path.resolve("public/packages");
        let signatures = 0, promotions = 0, copies = 0;
        const sign = crypto.sign;
        crypto.sign = (algorithm, data, ...args) => {
            if (Buffer.from(data).toString().startsWith('["winbows-system-catalog-v2"')) signatures++;
            return sign(algorithm, data, ...args);
        };
        const rename = fs.rename;
        fs.rename = (from, to) => {
            if (to === active) promotions++;
            return rename(from, to);
        };
        const cp = fs.cp;
        fs.cp = (from, ...args) => {
            if (from === active) copies++;
            return cp(from, ...args);
        };
        process.on("exit", () => console.log("Batch operations", signatures, promotions, copies));
    `;
    const batch = spawnSync(process.execPath, [
        "--import", "data:text/javascript," + encodeURIComponent(measure),
        path.join(fixture, "scripts/build-packages.js"), "--local"
    ], { cwd: fixture, encoding: "utf8", env: isolatedSigningEnvironment() });
    success(batch);
    assert.match(stripVTControlCharacters(batch.stdout), /Batch operations 1 1 0/);
    const afterBatch = await verifyLocal();
    assert.deepEqual(afterBatch.map(pkg => pkg.name).sort(), [...fixtureNames].sort());
    for (const pkg of afterBatch) {
        assert.notEqual(pkg.archiveSha256, beforeBatch.find(old => old.name === pkg.name).archiveSha256);
        if (!isSystemPackage(pkg.name)) {
            assert.deepEqual(await packageFiles(pkg.name), await hashTree(path.join(candidateRoot, pkg.name)));
        }
    }
    assert.deepEqual(await appIndex(publicRoot), await appIndex(candidateRoot));
    assert.equal((await catalog()).releaseSequence, existing.releaseSequence);
    assert.deepEqual(await fs.readFile(history), beforeDev);
    assert.deepEqual(await keyHashes(), keysBefore);
    assert.deepEqual(await hashTree(path.join(fixture, "dev/releases")), releasesBefore);

    async function watchAndEdit(args, contents, output) {
        const watcher = spawn(process.execPath, [path.join(fixture, "scripts/build-packages.js"), COMMAND_PROMPT_PACKAGE_NAME, ...args, "--watch"], { cwd: fixture, windowsHide: true, env: isolatedSigningEnvironment() });
        let watchOutput = "";
        watcher.stdout.setEncoding("utf8").on("data", chunk => { watchOutput += chunk; });
        watcher.stderr.setEncoding("utf8").on("data", chunk => { watchOutput += chunk; });
        async function waitForWatch(text) {
            const until = Date.now() + 10_000;
            while (!watchOutput.includes(text) && Date.now() < until && watcher.exitCode === null) await delay(100);
            assert.match(watchOutput, new RegExp(text));
        }
        const previous = await hashTree(output);
        try {
            await waitForWatch("Watching");
            await delay(350);
            await fs.writeFile(app, contents);
            await waitForWatch("Rebuilt");
            assert.notDeepEqual(await hashTree(output), previous);
            assert.equal((await catalog()).releaseSequence, 8);
            await verifyLocal();
            assert.deepEqual(await fs.readFile(history), beforeDev);
            assert.deepEqual(await keyHashes(), keysBefore);
            assert.deepEqual(await hashTree(path.join(fixture, "dev/releases")), releasesBefore);
        } finally {
            if (watcher.exitCode === null && watcher.signalCode === null) {
                const exited = once(watcher, "exit");
                watcher.kill();
                await exited;
            }
        }
    }
    const publicBeforeWatch = await hashTree(publicRoot);
    await watchAndEdit([], "candidate watch", path.join(candidateRoot, COMMAND_PROMPT_PACKAGE_NAME));
    assert.deepEqual(await hashTree(publicRoot), publicBeforeWatch);
    await watchAndEdit(["--local"], "changed through development watch", publicRoot);

    // Release uses the source tree even when the working catalog has the same
    // sequence as history but a different payload and different package bytes.
    const publicBeforeRelease = await hashTree(publicRoot);
    await fs.writeFile(app, "official source after local watch");
    success(official());
    assert.deepEqual(await hashTree(publicRoot), publicBeforeRelease);
    current = await readHistory();
    assert.notEqual(current.catalogs.at(-1).packages.find(p => p.name === COMMAND_PROMPT_PACKAGE_NAME).archiveSha256,
        (await catalog()).packages.find(p => p.name === COMMAND_PROMPT_PACKAGE_NAME).archiveSha256);
    assert.equal(current.catalogs.at(-1).releaseSequence, 9);
    const beforeRetry = await fs.readFile(history);
    const snapshot = path.join(fixture, "dev/releases/packages", current.latestPackageArtifact);
    await fs.access(path.join(snapshot, "system-packages.json"));
    const retainedArchive = path.join(snapshot, future, `${future}.zip`);
    const retainedBytes = await fs.readFile(retainedArchive);
    await fs.appendFile(retainedArchive, "corrupt");
    assert.match(official().stderr, /Archive hash\/size mismatch/i);
    assert.deepEqual(await fs.readFile(history), beforeRetry);
    await fs.writeFile(retainedArchive, retainedBytes);
    success(official());
    assert.deepEqual(await fs.readFile(history), beforeRetry);
    await fs.writeFile(app, "another change");
    const privateFile = path.join(keys, "winbows-catalog-private.pem");
    await fs.rename(privateFile, path.join(keys, "test-key-backup.pem"));
    assert.match(official().stderr, /Catalog signing key is required/);
    assert.deepEqual(await fs.readFile(history), beforeRetry);
    await fs.access(path.join(snapshot, "system-packages.json"));
    await fs.rename(path.join(keys, "test-key-backup.pem"), privateFile);
    // Simulate interruption after reserving a signed candidate in the authoritative
    // history but before atomically promoting its artifact directory.
    success(run("build-packages.js"));
    const interrupted = path.join(fixture, "dev/releases/packages/pending-crash");
    await fs.cp(candidateRoot, interrupted, { recursive: true });
    const pendingEntries = JSON.parse(await fs.readFile(path.join(interrupted, "system-packages.candidate.json"), "utf8")).packages;
    const pendingCatalog = signSystemCatalog(pendingEntries, catalogKey.privateKey, current.catalogs.at(-1), catalogKey.publicKey);
    await fs.writeFile(path.join(interrupted, "system-packages.json"), `${JSON.stringify(pendingCatalog)}\n`);
    await fs.unlink(path.join(interrupted, "system-packages.candidate.json"));
    const pendingArtifact = `${pendingCatalog.releaseSequence}-${hashBytes(Buffer.from(JSON.stringify(await hashTree(interrupted))))}`;
    await atomicWriteJson(history, { ...current, pending: { candidate: "pending-crash", artifact: pendingArtifact, catalog: pendingCatalog } });
    success(official());
    const recovered = await readHistory();
    assert.equal(recovered.catalogs.at(-1).releaseSequence, 10);
    assert.equal(recovered.catalogs.at(-1).signature, pendingCatalog.signature);
    assert.equal(recovered.latestPackageArtifact, pendingArtifact);
    assert.equal(recovered.pending, undefined);
    // Even a valid older history backup cannot resurrect a sequence reserved by
    // an already retained official package release.
    await atomicWriteJson(history, current);
    assert.match(official().stderr, /Retained package release conflicts with release history/);
    await atomicWriteJson(history, recovered);
    success(official());
    assert.equal((await readHistory()).catalogs.at(-1).releaseSequence, 10);
    const manifestPath = path.join(path.dirname(app), "manifest.json");
    const downgradedManifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
    downgradedManifest.version = "0.9.0";
    await fs.writeFile(manifestPath, JSON.stringify(downgradedManifest));
    success(official());
    const downgraded = await readHistory();
    assert.equal(downgraded.catalogs.at(-1).releaseSequence, 11);
    assert.equal(downgraded.catalogs.at(-1).packages.find(entry => entry.name === COMMAND_PROMPT_PACKAGE_NAME).version, "0.9.0");
    success(official());
    assert.equal((await readHistory()).catalogs.at(-1).releaseSequence, 11);
});

test("orchestrator stops at failing phases and retains package artifacts after Kernel failure", async t => {
    const fixture = await scratch(t);
    const runRelease = await fixtureRelease(fixture);
    const source = path.join(fixture, "public");
    const packageSnapshot = path.join(fixture, "packages");
    await fs.mkdir(source);
    await fs.mkdir(packageSnapshot);
    await fs.writeFile(path.join(packageSnapshot, "package.json"), '{"verified":true}');
    const artifact = "5-" + hashBytes(Buffer.from(JSON.stringify(await hashTree(packageSnapshot))));
    for (const failPhase of ["declarations", "packages", "kernel", "verification"]) {
        const outputRoot = path.join(fixture, failPhase);
        const calls = [];
        await assert.rejects(runRelease({
            outputRoot, publicSource: source,
            async generateDeclarations() { calls.push("declarations"); if (failPhase === "declarations") throw new Error("declarations failed"); },
            async buildPackages() { calls.push("packages"); if (failPhase === "packages") throw new Error("packages failed"); return { catalog: { releaseSequence: 5 }, artifact, directory: packageSnapshot }; },
            async buildKernel() { calls.push("kernel"); if (failPhase === "kernel") throw new Error("kernel failed"); }
        }));
        assert.deepEqual(calls, ["declarations", "packages", "kernel"].slice(0, failPhase === "declarations" ? 1 : failPhase === "packages" ? 2 : 3));
        const [working] = await fs.readdir(outputRoot);
        const status = JSON.parse(await fs.readFile(path.join(outputRoot, working, "status.json"), "utf8"));
        assert.equal(status.state, "incomplete");
        assert.equal(status.phase, failPhase);
        if (failPhase === "kernel" || failPhase === "verification") {
            assert.equal(status.packageArtifact, artifact);
            assert.equal(await fs.readFile(path.join(packageSnapshot, "package.json"), "utf8"), '{"verified":true}');
        }
        await assert.rejects(fs.access(path.join(outputRoot, working, "public/release-manifest.json")));
    }
});

test("deployment verification compares bytes from an actual HTTP server", async t => {
    const fixture = await scratch(t);
    await fs.writeFile(path.join(fixture, "index.html"), "verified");
    await fs.writeFile(path.join(fixture, "release-manifest.json"), "{}");
    let corrupt = false, corruptHome = false;
    const server = createServer(async (req, res) => {
        const name = req.url === "/" ? "index.html" : req.url.slice(1);
        if (!["index.html", "release-manifest.json"].includes(name)) return res.writeHead(404).end();
        res.end((corrupt && name === "index.html") || (corruptHome && req.url === "/") ? "different" : await fs.readFile(path.join(fixture, name)));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    const url = `http://127.0.0.1:${server.address().port}`;
    assert.equal(await verifyDeployment(fixture, url), 2);
    const verifiedFiles = await hashTree(fixture);
    await fs.writeFile(path.join(fixture, "index.html"), "changed after verification");
    await assert.rejects(verifyDeployment(fixture, url, verifiedFiles), /hash mismatch/);
    await fs.writeFile(path.join(fixture, "index.html"), "verified");
    corruptHome = true;
    await assert.rejects(verifyDeployment(fixture, url), /hash mismatch: \/ \(index.html\)/);
    corruptHome = false;
    corrupt = true;
    await assert.rejects(verifyDeployment(fixture, url), /hash mismatch/);
});

test("Vercel association handles directory and repository links and refuses ambiguous or conflicting selection", async t => {
    const repo = await scratch(t);
    const dir = path.join(repo, ".vercel");
    await fs.mkdir(dir);
    await assert.rejects(readLocalVercelProject(repo, {}), /No unambiguous local Vercel project link/);
    const repositoryLink = { projects: [{ id: "prj_beta", name: "winbows11-beta", directory: ".", orgId: "team_test" }] };
    await atomicWriteJson(path.join(dir, "repo.json"), repositoryLink);
    await atomicWriteJson(path.join(dir, "project.json"), { settings: { framework: null } });
    const linked = await readLocalVercelProject(repo, {});
    assert.deepEqual(linked, { project: { projectId: "prj_beta", orgId: "team_test", projectName: "winbows11-beta" }, source: "repo.json" });
    await assert.rejects(readLocalVercelProject(repo, { VERCEL_PROJECT_ID: "prj_other", VERCEL_ORG_ID: "team_test" }), /overrides conflict/);
    await atomicWriteJson(path.join(dir, "repo.json"), { projects: [...repositoryLink.projects, { id: "prj_other", directory: ".", orgId: "team_test" }] });
    await assert.rejects(readLocalVercelProject(repo, {}), /No unambiguous local Vercel project link/);
    const direct = { projectId: "prj_production", orgId: "team_test", projectName: "winbows11" };
    await atomicWriteJson(path.join(dir, "project.json"), direct);
    assert.deepEqual(await readLocalVercelProject(repo, {}), { project: direct, source: "project.json" });
});

test("Vercel prebuilt preparation preserves verified files, routing and project linkage and rejects stale or altered workspaces", async t => {
    const fixture = await scratch(t);
    const repo = path.join(fixture, "repo");
    const releaseRoot = path.join(fixture, "releases");
    const buildId = "0123456789abcdef";
    const options = { repo, root: releaseRoot, env: {}, publicKeys: testPublicKeys };
    await fs.mkdir(path.join(repo, ".vercel", "output"), { recursive: true });
    await fs.writeFile(path.join(repo, ".vercel", "output", "stale.txt"), "preserve root output");
    const { routes } = JSON.parse(await fs.readFile(path.join(root, "vercel.json"), "utf8"));
    await atomicWriteJson(path.join(repo, "vercel.json"), { routes });
    await atomicWriteJson(path.join(repo, ".vercel", "repo.json"), { projects: [{ id: "prj_test", name: "winbows-test", directory: ".", orgId: "team_test" }] });
    const packageSnapshot = path.join(fixture, "package-snapshot");
    const publicSource = path.join(fixture, "static-source");
    await fs.cp(packageDirectory, packageSnapshot, { recursive: true });
    const identity = await readCatalogIdentity(path.join(packageSnapshot, "system-packages.json"), testPublicKeys.catalogPublicKey);
    const packageFingerprint = hashBytes(Buffer.from(JSON.stringify(await hashTree(packageSnapshot))));
    const packageArtifact = `${identity.catalog_release_sequence}-${packageFingerprint}`;
    const table = ["C:/Winbows/resource.txt", "C:/User/resource.txt"];
    for (const dir of ["Winbows", "User"]) await fs.mkdir(path.join(publicSource, dir), { recursive: true });
    await fs.writeFile(path.join(publicSource, "Winbows/resource.txt"), "winbows");
    await fs.writeFile(path.join(publicSource, "User/resource.txt"), "user");
    await fs.writeFile(path.join(publicSource, "404.html"), "Not found");
    await fs.writeFile(path.join(publicSource, "install.html"), "Stale installer");
    const fingerprints = trustFingerprints(testPublicKeys);
    const build = { build_id: buildId, build_time: 1, size: 11, table, ...identity, system_key_fingerprint: fingerprints.systemKeyFingerprint, catalog_key_fingerprint: fingerprints.catalogKeyFingerprint };
    const runRelease = await fixtureRelease(fixture);
    const ready = await runRelease({
        outputRoot: releaseRoot, publicSource,
        async generateDeclarations() { },
        async buildPackages() { return { catalog: { releaseSequence: identity.catalog_release_sequence }, artifact: packageArtifact, directory: packageSnapshot }; },
        async buildKernel(publicDir) {
            await fs.mkdir(path.join(publicDir, "assets/scripts"), { recursive: true });
            await atomicWriteJson(path.join(publicDir, "build.json"), build);
            await atomicWriteJson(path.join(publicDir, "build-fetch.json"), build);
            const keyBytes = Object.values(testPublicKeys).map(pem => crypto.createPublicKey(pem).export({type:"spki",format:"der"}).toString("base64"));
            await fs.writeFile(path.join(publicDir, "assets/scripts/kernel.js"), `${buildId};${identity.catalog_fingerprint};${identity.catalog_sha256};catalogReleaseSequence:${identity.catalog_release_sequence};${Object.values(fingerprints).join(";")};${keyBytes.join(";")}`);
            await fs.writeFile(path.join(publicDir, "assets/scripts/index.js"), buildId);
            await fs.writeFile(path.join(publicDir, "index.html"), '<script src="/assets/scripts/index.js"></script>');
        }
    });
    assert.equal(ready, path.join(releaseRoot, "ready", buildId));
    const publicDir = path.join(ready, "public");
    const configPath = path.join(ready, "vercel-config.json");
    const config = await fs.readFile(configPath);
    const statusPath = path.join(ready, "status.json");
    const status = JSON.parse(await fs.readFile(statusPath, "utf8"));
    assert.equal(status.vercelConfigSha256, hashBytes(config));
    assert.equal(status.packageArtifact, packageArtifact);
    const latest = path.join(releaseRoot, "latest.json");
    assert.deepEqual(JSON.parse(await fs.readFile(latest, "utf8")), { buildId });

    const workspace = await prepareVercel(undefined, options);
    const output = path.join(workspace, ".vercel", "output");
    assert.deepEqual(await hashTree(path.join(output, "static")), await hashTree(publicDir));
    await assert.rejects(fs.access(path.join(output, "static/install.html")), { code: "ENOENT" });
    assert.deepEqual(await fs.readFile(path.join(output, "config.json")), config);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(workspace, ".vercel/project.json"), "utf8")),
        { projectId: "prj_test", orgId: "team_test", projectName: "winbows-test" });
    assert.equal(await fs.readFile(path.join(repo, ".vercel/output/stale.txt"), "utf8"), "preserve root output");
    assert.equal(await verifyPreparedVercel(workspace, undefined, options), workspace);
    await assert.rejects(verifyPreparedVercel(path.join(releaseRoot, "vercel/missing"), undefined, options), /Invalid prepared Vercel workspace path/);
    await atomicWriteJson(latest, { buildId: "fedcba9876543210" });
    await assert.rejects(verifyPreparedVercel(workspace, undefined, options), /Stale Vercel workspace/);
    await atomicWriteJson(latest, { buildId });

    const staticFile = path.join(output, "static/index.html");
    const original = await fs.readFile(staticFile);
    await fs.writeFile(staticFile, "different");
    await assert.rejects(verifyPreparedVercel(workspace, undefined, options), /static artifacts differ/);
    await fs.writeFile(staticFile, original);
    await fs.writeFile(path.join(output, "config.json"), "{}\n");
    await assert.rejects(verifyPreparedVercel(workspace, undefined, options), /routing configuration differs/);
    await fs.writeFile(path.join(output, "config.json"), config);
    await fs.mkdir(path.join(output, "functions"));
    await assert.rejects(verifyPreparedVercel(workspace, undefined, options), /Expected only config.json and the static directory/);
    await fs.rmdir(path.join(output, "functions"));
    await atomicWriteJson(path.join(workspace, ".vercel/project.json"), { projectId: "prj_other", orgId: "team_test" });
    await assert.rejects(verifyPreparedVercel(workspace, undefined, options), /project link differs/);
    await atomicWriteJson(path.join(workspace, ".vercel/project.json"), { projectId: "prj_test", orgId: "team_test" });

    await fs.writeFile(configPath, JSON.stringify({ version: 3, routes: [] }));
    await assert.rejects(prepareVercel(undefined, options), /routing configuration hash mismatch/);
    await fs.writeFile(configPath, config);
    // A legacy ready release without the routing hash must agree with the current local routes.
    const { vercelConfigSha256, ...legacyStatus } = status;
    await atomicWriteJson(statusPath, legacyStatus);
    await fs.writeFile(configPath, JSON.stringify({ version: 3, routes: [] }));
    await assert.rejects(prepareVercel(undefined, options), /Legacy release routing configuration differs/);
    await fs.writeFile(configPath, config);
    await atomicWriteJson(statusPath, status);
    await fs.writeFile(path.join(publicDir, "404.html"), "modified");
    await assert.rejects(prepareVercel(undefined, options), /artifact hashes differ/);
    await fs.writeFile(path.join(publicDir, "404.html"), "Not found");
    assert.equal(await verifyPreparedVercel(workspace, undefined, options), workspace);
});
