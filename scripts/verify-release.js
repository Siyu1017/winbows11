import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { releaseRoot } from "./release-state.js";
import { hashTree, verifyReleaseManifest, verifyReleaseArchive } from "./release-artifacts.js";
import { hashBytes } from "./packages/catalog-signing.js";
import { loadProjectConfig } from "./project-config.js";
import { officialPublicKeys, requireOfficialPins } from "./packages/signing-keys.js";

export async function verifyDeployment(publicDir, url, verifiedFiles) {
    const base = new URL(url);
    if (!["https:", "http:"].includes(base.protocol) || base.username || base.password || base.search || base.hash) throw new Error("Invalid deployment URL");
    if (!base.pathname.endsWith("/")) base.pathname += "/";
    const files = verifiedFiles ?? await hashTree(publicDir);
    async function verifyFile(file, endpoint) {
        const response = await fetch(endpoint, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(60_000) });
        if (!response.ok) throw new Error(`Deployment file HTTP ${response.status}: ${file.path}`);
        const bytes = Buffer.from(await response.arrayBuffer());
        if (bytes.length !== file.size || hashBytes(bytes) !== file.sha256) throw new Error(`Deployment file hash mismatch: ${file.path}`);
    }
    for (const file of files) {
        await verifyFile(file, new URL(file.path.split("/").map(encodeURIComponent).join("/"), base));
    }
    const index = files.find(file => file.path === "index.html");
    if (index) await verifyFile({ ...index, path: "/ (index.html)" }, base);
    return files.length;
}

export async function getLatestReleaseId(root = releaseRoot) {
    let latest;
    try { latest = JSON.parse(await fs.readFile(path.join(root, "latest.json"), "utf8")); }
    catch (error) { throw new Error("No readable latest official release. Complete npm run release first.", { cause: error }); }
    if (typeof latest?.buildId !== "string" || !/^[a-f0-9]{16}$/.test(latest.buildId)) throw new Error("Invalid latest official release Build ID");
    return latest.buildId;
}

export async function loadVerifiedReadyRelease(buildId, root = releaseRoot, publicKeys = officialPublicKeys) {
    buildId ??= await getLatestReleaseId(root);
    if (typeof buildId !== "string" || !/^[a-f0-9]{16}$/.test(buildId)) throw new Error("Invalid official release Build ID");
    const directory = path.join(root, "ready", buildId);
    const status = JSON.parse(await fs.readFile(path.join(directory, "status.json"), "utf8"));
    if (status.state !== "ready" || status.buildId !== buildId) throw new Error("Release has not completed verification");
    const publicDir = path.join(directory, "public");
    const manifest = await verifyReleaseManifest(publicDir, publicKeys);
    if (!isDeepStrictEqual(status.trustRoot, manifest.trustRoot)) throw new Error("Release status signing trust root mismatch");
    if (manifest.buildId !== buildId) throw new Error("Release Build ID mismatch");
    const packageFingerprint = hashBytes(Buffer.from(JSON.stringify(await hashTree(path.join(publicDir, "packages")))));
    if (status.catalogReleaseSequence !== manifest.catalogReleaseSequence ||
        status.packageArtifact !== `${manifest.catalogReleaseSequence}-${packageFingerprint}`) throw new Error("Release status does not match the verified Package Release");
    const files = await verifyReleaseArchive(publicDir, path.join(directory, `winbows11-${buildId}.zip`));
    const manifestFile = files.find(file => file.path === "release-manifest.json");
    const manifestBytes = await fs.readFile(path.join(publicDir, "release-manifest.json"));
    if (!manifestFile || manifestFile.sha256 !== hashBytes(manifestBytes) || !isDeepStrictEqual(JSON.parse(manifestBytes.toString("utf8")), manifest) ||
        !isDeepStrictEqual(files.filter(file => file.path !== "release-manifest.json"), manifest.files)) {
        throw new Error("Ready release files changed during verification");
    }
    return { buildId, directory, publicDir, manifest, status, files };
}

export async function verifyReadyRelease(buildId, deploymentUrl, config = loadProjectConfig()) {
    const snapshot = await loadVerifiedReadyRelease(buildId, config.releaseRoot, requireOfficialPins());
    const { manifest, publicDir } = snapshot;
    console.log(`Verified release ${snapshot.buildId}, catalog sequence ${manifest.catalogReleaseSequence}, ${manifest.files.length} hashed artifacts`);
    if (deploymentUrl) console.log(`Verified ${await verifyDeployment(publicDir, deploymentUrl, snapshot.files)} deployed files, including the release manifest and homepage alias`);
    return manifest;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    try {
        const args = process.argv.slice(2);
        const config = loadProjectConfig();
        const urlIndex = args.indexOf("--url");
        const deploymentUrl = urlIndex === -1 ? undefined : args.splice(urlIndex, 2)[1];
        if (args.length > 1 || (urlIndex !== -1 && !deploymentUrl)) throw new Error("Usage: npm run release:verify [-- <Build ID> --url <deployment URL>]");
        await verifyReadyRelease(args[0], deploymentUrl, config);
    } catch (error) { console.error(error); process.exitCode = 1; }
}
