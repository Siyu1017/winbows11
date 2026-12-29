import fs from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { officialArchivePath } from "../../src/shared/packages/catalog-payload.js";
import { isSystemPackage, PACKAGE_NAME_RE, PACKAGE_INDEX_SCHEMA_VERSION } from "../../src/shared/packages/constants.js";
import { canonicalPath } from "../project-config.js";
import { hashTree } from "../release-artifacts.js";
import { renameReleaseArtifact } from "../release-state.js";
import { readCatalogIdentity, signLocalSystemCatalog } from "./catalog-signing.js";
import { readPrivateKey, readPublicKeys } from "./signing-keys.js";
import { verifyPackageArtifacts } from "./verify-artifacts.js";

async function readJson(file) {
    return JSON.parse(await fs.readFile(file, "utf8"));
}

async function writeJson(file, data) {
    await fs.writeFile(file, `${JSON.stringify(data)}\n`, "utf8");
}

function replaceEntry(entries, entry) {
    const index = entries.findIndex(item => item.name === entry.name);
    if (index < 0) entries.push(entry);
    else entries[index] = entry;
}

async function updateIndexes(active, next, entries, config, keys, full) {
    const indexFile = path.join(next, "packages.json");
    const index = full
        ? { schemaVersion: PACKAGE_INDEX_SCHEMA_VERSION, packages: entries }
        : await readJson(indexFile);
    if (!full) replaceEntry(index.packages, entries[0]);
    await writeJson(indexFile, index);

    const systems = entries.filter(entry => isSystemPackage(entry.name));
    if (!full && !systems.length) return;
    const catalogFile = path.join(next, "system-packages.json");
    const previous = await readJson(path.join(full ? active : next, "system-packages.json"));
    const packages = full ? [] : [...previous.packages];
    // The rebuilt archives are served locally even when the release uses a CDN.
    for (const { name, version, url, archiveSha256 } of systems) {
        replaceEntry(packages, { name, version, url, archiveSha256, archiveUrl: officialArchivePath(name) });
    }
    const key = readPrivateKey(config.catalogPrivateKey, keys.catalogPublicKey);
    const signed = signLocalSystemCatalog(packages, key, previous, keys.catalogPublicKey);
    if (full || signed !== previous) await writeJson(catalogFile, signed);
}

// Existing ordinary candidates take precedence on the dev server.
async function stageApplicationOverlays(config, stage, next, entries, changes) {
    const apps = entries.filter(entry => !isSystemPackage(entry.name));
    if (!apps.length) return;
    const indexFile = path.join(config.candidateRoot, "packages.json");
    let index;
    try { index = await readJson(indexFile); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    if (index && (index.schemaVersion !== PACKAGE_INDEX_SCHEMA_VERSION || !Array.isArray(index.packages))) {
        throw new Error("Invalid development package index");
    }

    let indexChanged = false;
    for (const entry of apps) {
        const target = path.join(config.candidateRoot, entry.name);
        let hasCandidate = true;
        try { await fs.access(path.join(target, "package.json")); }
        catch (error) { if (error.code !== "ENOENT") throw error; hasCandidate = false; }
        if (hasCandidate) {
            if (canonicalPath(target) !== target) throw new Error("Application candidate must not be redirected");
            const candidate = path.join(stage, "candidate", entry.name);
            await fs.cp(path.join(next, entry.name), candidate, { recursive: true });
            changes.push({ target, source: candidate });
        }
        if (index && (hasCandidate || index.packages.some(item => item.name === entry.name))) {
            replaceEntry(index.packages, entry);
            indexChanged = true;
        }
    }
    if (!indexChanged) return;
    if (canonicalPath(indexFile) !== indexFile) throw new Error("Application index must not be redirected");
    const stagedIndex = path.join(stage, "candidate-index.json");
    await writeJson(stagedIndex, index);
    changes.push({ target: indexFile, source: stagedIndex });
}

async function activate(stage, changes) {
    const backups = [];
    try {
        for (const { target, source } of changes) {
            const backup = path.join(stage, `previous-${backups.length}`);
            await renameReleaseArtifact(target, backup);
            backups.push({ target, source, backup });
            await renameReleaseArtifact(source, target);
        }
    } catch (error) {
        for (const { target, source, backup } of backups.reverse()) {
            try {
                // A failed promotion leaves the target absent.
                await fs.rename(target, source).catch(failure => {
                    if (failure.code !== "ENOENT") throw failure;
                });
                await renameReleaseArtifact(backup, target);
            } catch (restoreError) {
                throw new AggregateError([error, restoreError], `Could not restore local packages. Backups retained at ${stage}`);
            }
        }
        throw error;
    }
}

export async function updateLocalPackages(config, name, build) {
    if (name !== null && !PACKAGE_NAME_RE.test(name)) throw new Error("Invalid local package name");
    const active = path.join(config.root, "public/packages");
    const keys = readPublicKeys();
    let baseline;
    try {
        if (canonicalPath(active) !== active) throw new Error("Package directory must not be redirected");
        baseline = await hashTree(active);
        await readCatalogIdentity(path.join(active, "system-packages.json"), keys.catalogPublicKey);
        await verifyPackageArtifacts(active, keys);
    } catch (error) {
        throw new Error(`A verified local baseline in public/packages is required: ${error.message}`, { cause: error });
    }

    const dev = path.dirname(config.candidateRoot);
    await fs.mkdir(dev, { recursive: true });
    const stage = await fs.mkdtemp(path.join(dev, ".local-packages-"));
    let cleanup = true;
    try {
        const next = path.join(stage, "next");
        if (name) await fs.cp(active, next, { recursive: true });
        else await fs.mkdir(next);
        const results = await build(next);
        const entries = results.map(result => result.entry);
        if (name && (entries.length !== 1 || entries[0].name !== name)) {
            throw new Error("Local package identity changed during the build");
        }
        await updateIndexes(active, next, entries, config, keys, !name);
        await verifyPackageArtifacts(next, keys);
        const changes = [{ target: active, source: next }];
        await stageApplicationOverlays(config, stage, next, entries, changes);
        if (!isDeepStrictEqual(await hashTree(active), baseline)) throw new Error("public/packages changed during the build. Retry the local update.");
        try {
            await activate(stage, changes);
        } catch (error) {
            if (error instanceof AggregateError) cleanup = false;
            throw error;
        }
        console.log(`Updated public/packages${name ? "/" + name : ""}`);
        return results;
    } finally {
        if (cleanup) await fs.rm(stage, { recursive: true, force: true });
    }
}
