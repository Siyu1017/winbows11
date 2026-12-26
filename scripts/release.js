import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { bundleVSCodeWrtTypes } from "./generate-vscode-types.js";
import { releasePackages } from "./release-packages.js";
import { archiveRelease, createReleaseManifest, verifyReleaseManifest, hashTree } from "./release-artifacts.js";
import { hashBytes } from "./packages/catalog-signing.js";
import { projectRoot, withReleaseLock, atomicWriteJson, renameReleaseArtifact } from "./release-state.js";
import { loadProjectConfig } from "./project-config.js";
import { requireOfficialPins, readPrivateKey } from "./packages/signing-keys.js";

async function runKernelBuild(publicDir) {
    await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [path.join(projectRoot, "scripts/build.js"), "--mode", "production", "--types-generated", "--output-dir", publicDir], {
            cwd: projectRoot, stdio: "inherit"
        });
        child.once("error", reject);
        child.once("exit", (code, signal) => code === 0 ? resolve() : reject(new Error(`Final Kernel build failed (${code ?? signal})`)));
    });
}

async function stagePublicFiles(destination, source) {
    const generated = new Set(["packages", "assets/scripts", "assets/styles", "index.html", "install.html", "build.json", "build-fetch.json", "release-manifest.json"]);
    await fs.cp(source, destination, {
        recursive: true,
        filter(file) {
            const relative = path.relative(source, file).replaceAll(path.sep, "/");
            return !generated.has(relative);
        }
    });
}

/** Phase boundaries are persisted outside the deployable public tree. */
export async function runRelease({ config = loadProjectConfig(), outputRoot = config.releaseRoot, publicSource = path.join(projectRoot, "public"), ownership,
    generateDeclarations = bundleVSCodeWrtTypes, buildPackages = () => releasePackages(ownership, { config }), buildKernel = runKernelBuild } = {}) {
    const publicKeys = requireOfficialPins();
    await fs.mkdir(outputRoot, { recursive: true });
    const working = await fs.mkdtemp(path.join(outputRoot, "incomplete-"));
    let statusFile = path.join(working, "status.json");
    let status = { schemaVersion: 1, state: "incomplete", phase: "declarations", startedAt: new Date().toISOString() };
    async function phase(name, fields = {}) {
        status = { ...status, phase: name, ...fields };
        await atomicWriteJson(statusFile, status);
        console.log(`Release phase: ${name}`);
    }
    try {
        await phase("declarations");
        await generateDeclarations();
        await phase("packages");
        const packages = await buildPackages();
        await phase("kernel", { catalogReleaseSequence: packages.catalog.releaseSequence, packageArtifact: packages.artifact });
        const publicDir = path.join(working, "public");
        await stagePublicFiles(publicDir, publicSource);
        await fs.cp(packages.directory, path.join(publicDir, "packages"), { recursive: true });
        await buildKernel(publicDir);
        await phase("verification");
        const packageFingerprint = hashBytes(Buffer.from(JSON.stringify(await hashTree(path.join(publicDir, "packages")))));
        if (packages.artifact !== `${packages.catalog.releaseSequence}-${packageFingerprint}`) {
            throw new Error("Final build did not preserve the exact official Package Release");
        }
        const manifest = await createReleaseManifest(publicDir, publicKeys);
        await verifyReleaseManifest(publicDir, publicKeys);

        const routes = JSON.parse(await fs.readFile(path.join(projectRoot, "vercel.json"), "utf8")).routes;
        if (!Array.isArray(routes)) throw new Error("Invalid Vercel routing configuration");
        const configPath = path.join(working, "vercel-config.json");
        await atomicWriteJson(configPath, { version: 3, routes });
        const vercelConfigSha256 = hashBytes(await fs.readFile(configPath));
        await archiveRelease(publicDir, path.join(working, `winbows11-${manifest.buildId}.zip`));

        await phase("verified", { buildId: manifest.buildId, vercelConfigSha256, ...(manifest.trustRoot && { trustRoot: manifest.trustRoot }) });
        const ready = path.join(outputRoot, "ready", manifest.buildId);
        await fs.mkdir(path.dirname(ready), { recursive: true });
        await renameReleaseArtifact(working, ready);
        statusFile = path.join(ready, "status.json");
        await phase("ready", { state: "ready", buildId: manifest.buildId });
        await atomicWriteJson(path.join(outputRoot, "latest.json"), { buildId: manifest.buildId });
        console.log(`Official release ready: ${ready}`);
        return ready;
    } catch (error) {
        status = { ...status, state: "incomplete", error: error.message };
        await atomicWriteJson(statusFile, status).catch(() => {});
        console.error(`Release incomplete at ${status.phase}: ${working}`);
        throw error;
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    try {
        const args = process.argv.slice(2);
        if (args.length) throw new Error("Usage: npm run release");
        const config = loadProjectConfig();
        const publicKeys = requireOfficialPins();
        readPrivateKey(config.systemPrivateKey, publicKeys.packagePublicKey);
        readPrivateKey(config.catalogPrivateKey, publicKeys.catalogPublicKey);
        await withReleaseLock(ownership => runRelease({ ownership, config }), config.lockFile);
    }
    catch (error) { console.error(error); process.exitCode = 1; }
}
