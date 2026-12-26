import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { loadProjectConfig, canonicalPath } from "../project-config.js";
import { requireBootstrapKeys, readPrivateKey, officialPublicKeys, trustFingerprints } from "./signing-keys.js";
import { verifyPackageArtifacts } from "./verify-artifacts.js";
import { hashBytes } from "./catalog-signing.js";
import { hashTree } from "../release-artifacts.js";
import { atomicWriteJson, readReleaseHistory, requireOfficialReleaseLock, withReleaseLock, recoverReleaseLock, renameReleaseArtifact } from "../release-state.js";
import { releasePackages, verifySnapshot } from "../release-packages.js";
import { bundleVSCodeWrtTypes } from "../generate-vscode-types.js";
import { PACKAGE_NAME_RE } from "../../src/shared/packages/constants.js";

async function treeFingerprint(directory) {
    try {
        const stat = await fs.lstat(directory);
        if (!stat.isDirectory() || stat.isSymbolicLink() || path.relative(directory, canonicalPath(directory)) !== "") throw new Error("Package activation path must be a local directory");
        return hashBytes(Buffer.from(JSON.stringify(await hashTree(directory))));
    } catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

// The package release journal has already committed an immutable snapshot. This
// record only protects the working-tree directory exchange, which can be resumed.
async function recoverActivation(config, publicKeys) {
    const directory = path.join(config.releaseRoot, "activation");
    if (await treeFingerprint(directory) === null) return;
    const active = path.join(config.root, "public/packages");
    const stage = path.join(directory, "next");
    const previous = path.join(directory, "previous");
    const history = await readReleaseHistory(config.historyFile, publicKeys.catalogPublicKey, trustFingerprints(publicKeys));
    let plan;
    try { plan = JSON.parse(await fs.readFile(path.join(directory, "plan.json"), "utf8")); }
    catch (error) {
        if (error.code !== "ENOENT" || await treeFingerprint(previous) !== null) throw error;
        // No durable exchange plan was written, so the active directory was never moved.
        await fs.rm(directory, { recursive: true, force: true });
        return;
    }
    if (plan.schemaVersion !== 1 || !/^\d+-[a-f0-9]{64}$/.test(plan.artifact) ||
        (plan.previousHash !== null && !/^[a-f0-9]{64}$/.test(plan.previousHash))) throw new Error("Invalid package activation journal");
    if (history.latestPackageArtifact !== plan.artifact) throw new Error("Package activation does not match the committed history");
    const snapshot = path.join(config.releaseRoot, "packages", plan.artifact);
    const catalog = history.catalogs.at(-1);
    await verifySnapshot(snapshot, plan.artifact, catalog, publicKeys);
    const nextHash = plan.artifact.slice(plan.artifact.indexOf("-") + 1);
    const activeHash = await treeFingerprint(active);
    if (activeHash !== nextHash) {
        let backupHash = await treeFingerprint(previous);
        if (activeHash !== null) {
            if (activeHash !== plan.previousHash || backupHash !== null) throw new Error("Working packages changed during activation; recovery files retained");
            await renameReleaseArtifact(active, previous);
            backupHash = await treeFingerprint(previous);
        }
        if (backupHash !== plan.previousHash) throw new Error("Package activation backup is missing or damaged");
        if (await treeFingerprint(stage) === null) await fs.cp(snapshot, stage, { recursive: true });
        await verifySnapshot(stage, plan.artifact, catalog, publicKeys);
        await renameReleaseArtifact(stage, active);
    }
    await verifySnapshot(active, plan.artifact, catalog, publicKeys);
    await fs.rm(directory, { recursive: true, force: true });
}

export async function bootstrapPackages(ownership, { config = loadProjectConfig(), packageName, replacePublishedBaseline = false } = {}) {
    requireOfficialReleaseLock(ownership, config.lockFile);
    const publicKeys = requireBootstrapKeys();
    readPrivateKey(config.systemPrivateKey, publicKeys.packagePublicKey);
    readPrivateKey(config.catalogPrivateKey, publicKeys.catalogPublicKey);
    await recoverActivation(config, publicKeys);
    const active = path.join(config.root, "public/packages");
    if (path.relative(path.dirname(active), canonicalPath(path.dirname(active))) !== "") throw new Error("Public directory must not be redirected");
    const previousHash = await treeFingerprint(active);
    if (previousHash !== null && (await fs.readdir(active)).length) {
        try { await verifyPackageArtifacts(active, publicKeys); }
        catch (error) {
            if (!replacePublishedBaseline) throw new Error("Existing packages do not match the custom trust root. Use --replace-published-baseline for the checked-in official packages.", { cause: error });
            await verifyPackageArtifacts(active, officialPublicKeys);
        }
    }
    await bundleVSCodeWrtTypes();
    const result = await releasePackages(ownership, { config, packageName, allowInitial: true, replacePublishedBaseline });
    if (previousHash === result.artifact.slice(result.artifact.indexOf("-") + 1)) return result;
    const directory = path.join(config.releaseRoot, "activation");
    await fs.mkdir(directory);
    const stage = path.join(directory, "next");
    await fs.cp(result.directory, stage, { recursive: true });
    await verifySnapshot(stage, result.artifact, result.catalog, publicKeys);
    await atomicWriteJson(path.join(directory, "plan.json"), { schemaVersion: 1, artifact: result.artifact, previousHash });
    await recoverActivation(config, publicKeys);
    console.log("Verified package snapshot activated in public/packages");
    return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    try {
        const config = loadProjectConfig();
        requireBootstrapKeys();
        const args = process.argv.slice(2);
        if (args.length === 1 && args[0] === "--recover-lock") await recoverReleaseLock(config.lockFile);
        else {
            const replacePublishedBaseline = args.includes("--replace-published-baseline");
            const names = args.filter(arg => arg !== "--replace-published-baseline");
            if (names.length > 1 || (names[0] && !PACKAGE_NAME_RE.test(names[0]))) throw new Error("Usage: npm run packages:bootstrap [-- <package-name> | --replace-published-baseline | --recover-lock]");
            await withReleaseLock(owner => bootstrapPackages(owner, { config, packageName: names[0], replacePublishedBaseline }), config.lockFile);
        }
    } catch (error) { console.error(error); process.exitCode = 1; }
}
