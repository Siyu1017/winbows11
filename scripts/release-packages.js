import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { buildAllPackages } from "./build-packages.js";
import { signInitialSystemCatalog, signSystemCatalog, verifySystemCatalog, hashBytes } from "./packages/catalog-signing.js";
import { verifyPackageArtifacts } from "./packages/verify-artifacts.js";
import { hashTree } from "./release-artifacts.js";
import { projectRoot, withReleaseLock, recoverReleaseLock, readReleaseHistory, atomicWriteJson, requireOfficialReleaseLock, renameReleaseArtifact } from "./release-state.js";
import { renderVSCodeWrtTypes } from "./generate-vscode-types.js";
import { canonicalPath, loadProjectConfig } from "./project-config.js";
import { officialPublicKeys, requireBootstrapKeys, requireOfficialPins, readPrivateKey, trustFingerprints } from "./packages/signing-keys.js";

async function readJson(file) {
    return JSON.parse(await fs.readFile(file, "utf8"));
}

async function verifyDeclaration(directory) {
    const metadata = await readJson(path.join(directory, "Microhard.VisualStudioCode", "package.json"));
    const declaration = await fs.readFile(path.join(projectRoot, "src/packages/apps/Microhard.VisualStudioCode/wrt.d.ts"));
    if (!declaration.equals(Buffer.from(await renderVSCodeWrtTypes()))) throw new Error("VSCode declarations are stale. Run npm run types:generate-vscode first.");
    if (metadata.content.files["wrt.d.ts"]?.sha256 !== hashBytes(declaration)) throw new Error("VSCode package does not contain the generated WRT declarations");
}

// Never start a new sequence over retained output or a previous checkout's history.
async function assertNoReleaseArtifacts({ root, releaseRoot }) {
    for (const directory of [releaseRoot, path.join(root, "dev/releases-local")]) {
        try {
            if ((await fs.readdir(directory)).length) throw new Error("Existing release artifacts were found. Restore the lost release history instead of initializing it again.");
        } catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    try {
        await fs.lstat(path.join(root, "keys/local/catalog-release-history.json"));
        throw new Error("Previous release history found. Restore the original history and snapshots before initializing.");
    } catch (error) { if (error.code !== "ENOENT") throw error; }
}

export async function initializeReleaseHistory(ownership, config = loadProjectConfig()) {
    requireOfficialReleaseLock(ownership, config.lockFile);
    const publicKeys = requireOfficialPins();
    const { historyFile } = config;
    try {
        await fs.access(historyFile);
        throw new Error("Release history already exists. Restore its backup instead of reinitializing it.");
    } catch (error) {
        if (error.code !== "ENOENT") throw error;
    }
    await assertNoReleaseArtifacts(config);
    const directory = path.join(projectRoot, "public", "packages");
    const catalog = await readJson(path.join(directory, "system-packages.json"));
    await verifyPackageArtifacts(directory, publicKeys);
    await atomicWriteJson(historyFile, { schemaVersion: 1, catalogs: [catalog], latestPackageArtifact: null });
    console.log(`Initialized authoritative local history at existing catalog sequence ${catalog.releaseSequence}`);
}

export async function verifySnapshot(directory, artifact, catalog, publicKeys) {
    if (path.relative(directory, canonicalPath(directory)) !== "") throw new Error("Package snapshot must not be redirected");
    await verifyPackageArtifacts(directory, publicKeys);
    const storedCatalog = await readJson(path.join(directory, "system-packages.json"));
    if (storedCatalog.signature !== catalog.signature || !Buffer.from(verifySystemCatalog(storedCatalog, publicKeys.catalogPublicKey)).equals(Buffer.from(verifySystemCatalog(catalog, publicKeys.catalogPublicKey))) ||
        `${catalog.releaseSequence}-${hashBytes(Buffer.from(JSON.stringify(await hashTree(directory))))}` !== artifact) {
        throw new Error("Package snapshot does not match its release journal");
    }
}

/** The journal is committed before promoting candidate artifacts. Either location is resumable. */
async function finishPendingPackageRelease(history, packageRoot, config, publicKeys) {
    const { candidate: candidateName, artifact, catalog } = history.pending;
    const candidate = path.join(packageRoot, candidateName);
    const directory = path.join(packageRoot, artifact);
    let retained = true;
    try { await fs.access(directory); } catch (error) { if (error.code !== "ENOENT") throw error; retained = false; }
    if (retained) {
        await verifySnapshot(directory, artifact, catalog, publicKeys);
        let candidateExists = true;
        try { await fs.access(candidate); } catch (error) { if (error.code !== "ENOENT") throw error; candidateExists = false; }
        if (candidateExists) {
            await verifySnapshot(candidate, artifact, catalog, publicKeys);
            if (path.dirname(candidate) !== packageRoot) throw new Error("Invalid candidate cleanup path");
            await fs.rm(candidate, { recursive: true, force: true });
        }
    } else {
        await verifySnapshot(candidate, artifact, catalog, publicKeys);
        await renameReleaseArtifact(candidate, directory);
    }
    const changed = catalog.releaseSequence !== history.catalogs.at(-1).releaseSequence;
    const committed = { schemaVersion: 1, ...(history.trustRoot && { trustRoot: history.trustRoot }), catalogs: changed ? [...history.catalogs, catalog] : history.catalogs, latestPackageArtifact: artifact };
    await atomicWriteJson(config.historyFile, committed);
    return { catalog, directory, artifact };
}

async function verifyRetainedReleases(releaseRoot, history, publicKeys) {
    const packageRoot = path.join(releaseRoot, "packages");
    if (path.relative(packageRoot, canonicalPath(packageRoot)) !== "") throw new Error("Package release output must not be redirected");
    const knownCatalogs = new Map((history?.catalogs ?? []).map(catalog => [catalog.releaseSequence, catalog]));
    if (history?.pending) knownCatalogs.set(history.pending.catalog.releaseSequence, history.pending.catalog);
    let snapshots = [];
    try { snapshots = await fs.readdir(packageRoot, { withFileTypes: true }); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    for (const snapshot of snapshots) {
        if (!snapshot.isDirectory() || !/^\d+-[a-f0-9]{64}$/.test(snapshot.name)) continue;
        const sequence = Number(snapshot.name.slice(0, snapshot.name.indexOf("-")));
        const known = knownCatalogs.get(sequence);
        if (!known) throw new Error("Retained package release conflicts with release history. Restore the latest history backup.");
        const catalog = await readJson(path.join(packageRoot, snapshot.name, "system-packages.json"));
        if (catalog.releaseSequence !== sequence || !Buffer.from(verifySystemCatalog(catalog, publicKeys.catalogPublicKey)).equals(Buffer.from(verifySystemCatalog(known, publicKeys.catalogPublicKey)))) {
            throw new Error("Retained package release conflicts with release history. Restore the latest history backup.");
        }
    }
    let latest;
    try { latest = await readJson(path.join(releaseRoot, "latest.json")); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    if (latest !== undefined) {
        if (!/^[a-f0-9]{16}$/.test(latest.buildId)) throw new Error("Invalid latest release record");
        const readyCatalog = await readJson(path.join(releaseRoot, "ready", latest.buildId, "public/packages/system-packages.json"));
        const known = history?.catalogs.find(item => item.releaseSequence === readyCatalog.releaseSequence);
        if (!known || !Buffer.from(verifySystemCatalog(readyCatalog, publicKeys.catalogPublicKey)).equals(Buffer.from(verifySystemCatalog(known, publicKeys.catalogPublicKey)))) throw new Error("Ready release conflicts with release history. Restore the latest history backup.");
    }
}

/** Called only while the selected release lock is held by the CLI or orchestrator. */
export async function releasePackages(ownership, { config = loadProjectConfig(),
    packageName, allowInitial = false, replacePublishedBaseline = false } = {}) {
    requireOfficialReleaseLock(ownership, config.lockFile);
    const publicKeys = allowInitial ? requireBootstrapKeys() : requireOfficialPins();
    if (config.catalogSequenceOverride !== undefined) throw new Error("Manual catalog sequence overrides are unsupported. Restore authoritative release history.");
    const { historyFile, releaseRoot } = config;
    const trustRoot = allowInitial ? trustFingerprints(publicKeys) : undefined;
    try { await fs.access(path.join(releaseRoot, "activation")); throw new Error("Package activation requires recovery. Run packages:bootstrap first."); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    const readHistory = () => readReleaseHistory(historyFile, publicKeys.catalogPublicKey, trustRoot);
    let history;
    try { history = await readHistory(); }
    catch (error) {
        if (!allowInitial || error.cause?.code !== "ENOENT") throw error;
        await assertNoReleaseArtifacts(config);
    }
    const packageRoot = path.join(releaseRoot, "packages");
    let previous = history?.catalogs.at(-1);
    await verifyRetainedReleases(releaseRoot, history, publicKeys);
    // Bootstrap still checks its active checkout. Official releases use only the
    // authoritative history and retained snapshots, even after a local rebuild.
    if (allowInitial) {
        try {
            const local = await readJson(path.join(projectRoot, "public/packages/system-packages.json"));
            let localPayload;
            try { localPayload = verifySystemCatalog(local, publicKeys.catalogPublicKey); }
            catch (error) {
                if (!replacePublishedBaseline) throw error;
                await verifyPackageArtifacts(path.join(projectRoot, "public/packages"), officialPublicKeys);
            }
            if (localPayload) {
                if (!previous) throw new Error("An existing signed catalog requires its original release history. Restore the history backup.");
                if (local.releaseSequence > previous.releaseSequence || (local.releaseSequence === previous.releaseSequence &&
                    !Buffer.from(localPayload).equals(Buffer.from(verifySystemCatalog(previous, publicKeys.catalogPublicKey))))) {
                    throw new Error("Local catalog conflicts with release history. Restore the latest history backup.");
                }
            }
        } catch (error) {
            if (error.code !== "ENOENT") throw error;
        }
    }
    if (history?.latestPackageArtifact) {
        await verifySnapshot(path.join(packageRoot, history.latestPackageArtifact), history.latestPackageArtifact, previous, publicKeys);
    }
    if (history?.pending) {
        const recovered = await finishPendingPackageRelease(history, packageRoot, config, publicKeys);
        console.log(`Recovered interrupted package release sequence ${recovered.catalog.releaseSequence}`);
        history = await readHistory();
        previous = history.catalogs.at(-1);
    }

    await fs.mkdir(packageRoot, { recursive: true });
    let base;
    if (packageName) {
        if (!history?.latestPackageArtifact) throw new Error("Bootstrap all packages before updating a specific package");
        base = path.join(packageRoot, history.latestPackageArtifact);
    }
    const candidate = await fs.mkdtemp(path.join(packageRoot, "pending-"));
    let journaled = false;
    try {
        if (base) await fs.cp(base, candidate, { recursive: true });
        const entries = await buildAllPackages(candidate, { config, packageName });
        await verifyPackageArtifacts(candidate, { ...publicKeys, catalogEntries: entries });
        await verifyDeclaration(candidate);
        const privateKey = readPrivateKey(config.catalogPrivateKey, publicKeys.catalogPublicKey, { optional: true });
        const catalog = previous ? signSystemCatalog(entries, privateKey, previous, publicKeys.catalogPublicKey)
            : signInitialSystemCatalog(entries, privateKey, publicKeys.catalogPublicKey);
        await fs.writeFile(path.join(candidate, "system-packages.json"), `${JSON.stringify(catalog)}\n`, "utf8");
        await fs.unlink(path.join(candidate, "system-packages.candidate.json"));
        await verifyPackageArtifacts(candidate, publicKeys);
        const artifact = `${catalog.releaseSequence}-${hashBytes(Buffer.from(JSON.stringify(await hashTree(candidate))))}`;
        // For genesis, reserve the first catalog and the pending artifact in the same durable record.
        history ??= { schemaVersion: 1, trustRoot, catalogs: [catalog], latestPackageArtifact: null };
        const pending = { ...history, pending: { candidate: path.basename(candidate), artifact, catalog } };
        await atomicWriteJson(historyFile, pending);
        journaled = true;
        const result = await finishPendingPackageRelease(pending, packageRoot, config, publicKeys);
        console.log(`Catalog sequence ${catalog.releaseSequence} (${catalog.releaseSequence !== previous?.releaseSequence ? "allocated" : "reused"})`);
        console.log(`Verified package snapshot: ${result.directory}`);
        return result;
    } finally {
        if (!journaled && path.dirname(candidate) === packageRoot) await fs.rm(candidate, { recursive: true, force: true });
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    const args = process.argv.slice(2);
    try {
        const config = loadProjectConfig();
        requireOfficialPins();
        if (args.length === 1 && args[0] === "--recover-lock") await recoverReleaseLock(config.lockFile);
        else if (args.length === 1 && args[0] === "--initialize-history") await withReleaseLock(owner => initializeReleaseHistory(owner, config), config.lockFile);
        else if (!args.length) await withReleaseLock(owner => releasePackages(owner, { config }), config.lockFile);
        else throw new Error("Usage: npm run packages:release [-- --initialize-history | --recover-lock]");
    } catch (error) {
        console.error(error);
        process.exitCode = 1;
    }
}
