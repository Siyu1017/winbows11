import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { buildAllPackages } from "./build-packages.js";
import { signSystemCatalog, verifySystemCatalog, hashBytes } from "./packages/catalog-signing.js";
import { verifyPackageArtifacts } from "./packages/verify-artifacts.js";
import { hashTree } from "./release-artifacts.js";
import { projectRoot, releaseRoot, historyFile, withReleaseLock, recoverReleaseLock, readReleaseHistory, atomicWriteJson, requireOfficialReleaseLock } from "./release-state.js";
import { renderVSCodeWrtTypes } from "./generate-vscode-types.js";

async function readJson(file) {
    return JSON.parse(await fs.readFile(file, "utf8"));
}

async function verifyDeclaration(directory) {
    const metadata = await readJson(path.join(directory, "Microhard.VisualStudioCode", "package.json"));
    const declaration = await fs.readFile(path.join(projectRoot, "src/packages/apps/Microhard.VisualStudioCode/wrt.d.ts"));
    if (!declaration.equals(Buffer.from(await renderVSCodeWrtTypes()))) throw new Error("VSCode declarations are stale. Run npm run types:generate-vscode first.");
    if (metadata.content.files["wrt.d.ts"]?.sha256 !== hashBytes(declaration)) throw new Error("VSCode package does not contain the generated WRT declarations");
}

/** Establish local history once from the existing authenticated release. */
export async function initializeReleaseHistory(ownership) {
    requireOfficialReleaseLock(ownership);
    try {
        await fs.access(historyFile);
        throw new Error("Release history already exists. Restore its backup instead of reinitializing it.");
    } catch (error) {
        if (error.code !== "ENOENT") throw error;
    }
    for (const folder of ["packages", "ready"]) {
        try {
            if ((await fs.readdir(path.join(releaseRoot, folder))).length) throw new Error("Existing release artifacts were found. Restore the lost release history instead of initializing it again.");
        } catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    const directory = path.join(projectRoot, "public", "packages");
    const catalog = await readJson(path.join(directory, "system-packages.json"));
    await verifyPackageArtifacts(directory);
    await atomicWriteJson(historyFile, { schemaVersion: 1, catalogs: [catalog], latestPackageArtifact: null });
    console.log(`Initialized authoritative local history at existing catalog sequence ${catalog.releaseSequence}`);
}

async function verifySnapshot(directory, artifact, catalog) {
    await verifyPackageArtifacts(directory);
    const storedCatalog = await readJson(path.join(directory, "system-packages.json"));
    if (storedCatalog.signature !== catalog.signature || !Buffer.from(verifySystemCatalog(storedCatalog)).equals(Buffer.from(verifySystemCatalog(catalog))) ||
        `${catalog.releaseSequence}-${hashBytes(Buffer.from(JSON.stringify(await hashTree(directory))))}` !== artifact) {
        throw new Error("Package snapshot does not match its release journal");
    }
}

/** The journal is committed before promoting candidate artifacts. Either location is resumable. */
async function finishPendingPackageRelease(history, packageRoot) {
    const { candidate: candidateName, artifact, catalog } = history.pending;
    const candidate = path.join(packageRoot, candidateName);
    const directory = path.join(packageRoot, artifact);
    let retained = true;
    try { await fs.access(directory); } catch (error) { if (error.code !== "ENOENT") throw error; retained = false; }
    if (retained) {
        await verifySnapshot(directory, artifact, catalog);
        let candidateExists = true;
        try { await fs.access(candidate); } catch (error) { if (error.code !== "ENOENT") throw error; candidateExists = false; }
        if (candidateExists) {
            await verifySnapshot(candidate, artifact, catalog);
            if (path.dirname(candidate) !== packageRoot) throw new Error("Invalid candidate cleanup path");
            await fs.rm(candidate, { recursive: true, force: true });
        }
    } else {
        await verifySnapshot(candidate, artifact, catalog);
        await fs.rename(candidate, directory);
    }
    const changed = catalog.releaseSequence !== history.catalogs.at(-1).releaseSequence;
    const committed = { schemaVersion: 1, catalogs: changed ? [...history.catalogs, catalog] : history.catalogs, latestPackageArtifact: artifact };
    await atomicWriteJson(historyFile, committed);
    return { catalog, directory, artifact };
}

/** Called only while the official release lock is held by the CLI or orchestrator. */
export async function releasePackages(ownership) {
    requireOfficialReleaseLock(ownership);
    if (process.env.WINBOWS_CATALOG_SEQUENCE !== undefined) throw new Error("Manual catalog sequence overrides are unsupported. Restore authoritative release history.");
    let history = await readReleaseHistory();
    const packageRoot = path.join(releaseRoot, "packages");
    let previous = history.catalogs.at(-1);
    const knownCatalogs = new Map(history.catalogs.map(catalog => [catalog.releaseSequence, catalog]));
    if (history.pending) knownCatalogs.set(history.pending.catalog.releaseSequence, history.pending.catalog);
    let snapshots = [];
    try { snapshots = await fs.readdir(packageRoot, { withFileTypes: true }); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    for (const snapshot of snapshots) {
        if (!snapshot.isDirectory() || !/^\d+-[a-f0-9]{64}$/.test(snapshot.name)) continue;
        const sequence = Number(snapshot.name.slice(0, snapshot.name.indexOf("-")));
        const known = knownCatalogs.get(sequence);
        if (!known) throw new Error("Retained package release conflicts with release history. Restore the latest history backup.");
        const catalog = await readJson(path.join(packageRoot, snapshot.name, "system-packages.json"));
        if (catalog.releaseSequence !== sequence || !Buffer.from(verifySystemCatalog(catalog)).equals(Buffer.from(verifySystemCatalog(known)))) {
            throw new Error("Retained package release conflicts with release history. Restore the latest history backup.");
        }
    }
    // A retained ready release must agree with the authoritative history, even after
    // a user restores an older local history backup.
    let latest;
    try { latest = await readJson(path.join(releaseRoot, "latest.json")); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    if (latest !== undefined) {
        if (!/^[a-f0-9]{16}$/.test(latest.buildId)) throw new Error("Invalid latest release record");
        const readyCatalog = await readJson(path.join(releaseRoot, "ready", latest.buildId, "public/packages/system-packages.json"));
        const known = history.catalogs.find(item => item.releaseSequence === readyCatalog.releaseSequence);
        if (!known || !Buffer.from(verifySystemCatalog(readyCatalog)).equals(Buffer.from(verifySystemCatalog(known)))) throw new Error("Ready release conflicts with release history. Restore the latest history backup.");
    }
    // The working tree is not authoritative, but must never silently supersede history.
    try {
        const local = await readJson(path.join(projectRoot, "public/packages/system-packages.json"));
        if (local.schemaVersion === previous.schemaVersion) {
            const localPayload = verifySystemCatalog(local);
            if (local.releaseSequence > previous.releaseSequence || (local.releaseSequence === previous.releaseSequence &&
                !Buffer.from(localPayload).equals(Buffer.from(verifySystemCatalog(previous))))) {
                throw new Error("Local official catalog conflicts with release history. Restore the latest history backup.");
            }
        }
    } catch (error) {
        if (error.code !== "ENOENT") throw error;
    }
    if (history.pending) {
        const recovered = await finishPendingPackageRelease(history, packageRoot);
        console.log(`Recovered interrupted package release sequence ${recovered.catalog.releaseSequence}`);
        history = await readReleaseHistory();
        previous = history.catalogs.at(-1);
    }

    await fs.mkdir(packageRoot, { recursive: true });
    const candidate = await fs.mkdtemp(path.join(packageRoot, "pending-"));
    const entries = await buildAllPackages(candidate);
    await verifyPackageArtifacts(candidate, { catalogEntries: entries });
    await verifyDeclaration(candidate);

    let privateKey;
    try { privateKey = await fs.readFile(path.join(projectRoot, "keys/winbows-catalog-private.pem"), "utf8"); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    const catalog = signSystemCatalog(entries, privateKey, previous);
    await fs.writeFile(path.join(candidate, "system-packages.json"), `${JSON.stringify(catalog)}\n`, "utf8");
    await fs.unlink(path.join(candidate, "system-packages.candidate.json"));
    await verifyPackageArtifacts(candidate);
    const files = await hashTree(candidate);
    const artifact = `${catalog.releaseSequence}-${hashBytes(Buffer.from(JSON.stringify(files)))}`;
    const pending = { ...history, pending: { candidate: path.basename(candidate), artifact, catalog } };
    await atomicWriteJson(historyFile, pending);
    const result = await finishPendingPackageRelease(pending, packageRoot);
    console.log(`Official catalog sequence ${catalog.releaseSequence} (${catalog.releaseSequence !== previous.releaseSequence ? "allocated" : "reused"})`);
    console.log(`Verified package snapshot: ${result.directory}`);
    return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    const args = process.argv.slice(2);
    try {
        if (args.length === 1 && args[0] === "--recover-lock") await recoverReleaseLock();
        else if (args.length === 1 && args[0] === "--initialize-history") await withReleaseLock(initializeReleaseHistory);
        else if (!args.length) await withReleaseLock(releasePackages);
        else throw new Error("Usage: npm run packages:release [-- --initialize-history | --recover-lock]");
    } catch (error) {
        console.error(error);
        process.exitCode = 1;
    }
}
