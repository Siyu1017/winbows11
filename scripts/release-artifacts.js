import fs from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { createWriteStream } from "node:fs";
import { ZipArchive } from "archiver";
import { unzipSync } from "fflate";
import { comparePackageStrings } from "../src/shared/packages/signing-payload.js";
import { hashBytes, readCatalogIdentity } from "./packages/catalog-signing.js";
import { verifyPackageArtifacts } from "./packages/verify-artifacts.js";
import { officialPublicKeys, readPublicKeys, trustFingerprints } from "./packages/signing-keys.js";
import { createPublicKey } from "node:crypto";

export async function hashTree(root, excluded = new Set()) {
    const files = [];
    async function walk(directory, relative = "") {
        const entries = await fs.readdir(directory, { withFileTypes: true });
        entries.sort((a, b) => comparePackageStrings(a.name, b.name));
        for (const entry of entries) {
            const name = relative ? `${relative}/${entry.name}` : entry.name;
            if (excluded.has(name)) continue;
            if (entry.isSymbolicLink() || entry.name === "keys" || entry.name === ".git" || entry.name.startsWith(".env") || /private.*\.pem$/i.test(entry.name)) {
                throw new Error(`Unsafe release artifact: ${name}`);
            }
            const file = path.join(directory, entry.name);
            if (entry.isDirectory()) await walk(file, name);
            else if (entry.isFile()) {
                const bytes = await fs.readFile(file);
                files.push({ path: name, size: bytes.length, sha256: hashBytes(bytes) });
            } else throw new Error(`Unsupported artifact: ${name}`);
        }
    }
    await walk(root);
    return files.sort((a, b) => comparePackageStrings(a.path, b.path));
}

async function readJson(file) {
    return JSON.parse(await fs.readFile(file, "utf8"));
}

export async function verifyBuildArtifacts(publicDir, publicKeys = readPublicKeys()) {
    if (!(await fs.stat(path.join(publicDir, "404.html"))).isFile()) throw new Error("Missing static 404 page");
    const identity = await readCatalogIdentity(path.join(publicDir, "packages", "system-packages.json"), publicKeys.catalogPublicKey);
    const packages = await verifyPackageArtifacts(path.join(publicDir, "packages"), publicKeys);
    const buildPath = path.join(publicDir, "build.json");
    const build = await readJson(buildPath);
    const fetch = await readJson(path.join(publicDir, "build-fetch.json"));
    if (!/^[a-f0-9]{16}$/.test(build.build_id ?? "") || !Number.isSafeInteger(build.build_time) ||
        fetch.build_id !== build.build_id || fetch.build_time !== build.build_time || fetch.size !== build.size) {
        throw new Error("Build metadata is inconsistent");
    }
    for (const [field, value] of Object.entries(identity)) {
        if (build[field] !== value || fetch[field] !== value) throw new Error(`Kernel/catalog metadata mismatch: ${field}`);
    }
    const resources = [];
    for (const directory of ["Winbows", "User"]) {
        for (const file of await hashTree(path.join(publicDir, directory))) resources.push({ path: `C:/${directory}/${file.path}`, size: file.size });
    }
    const expected = resources.map(file => file.path).sort(comparePackageStrings);
    if (!Array.isArray(build.table) || !isDeepStrictEqual([...build.table].sort(comparePackageStrings), expected) ||
        build.size !== resources.reduce((sum, file) => sum + file.size, 0)) throw new Error("Resource manifest is inconsistent");
    const kernel = await fs.readFile(path.join(publicDir, "assets/scripts/kernel.js"), "utf8");
    if (!kernel.includes(build.build_id) || !kernel.includes(identity.catalog_fingerprint) || !kernel.includes(identity.catalog_sha256) ||
        !kernel.includes(`catalogReleaseSequence:${identity.catalog_release_sequence}`)) throw new Error("Kernel does not expose the recorded Build ID and catalog identity");
    const fingerprints = trustFingerprints(publicKeys);
    const trustFields = { system_key_fingerprint: fingerprints.systemKeyFingerprint, catalog_key_fingerprint: fingerprints.catalogKeyFingerprint };
    const hasFingerprints = Object.keys(trustFields).some(field => field in build || field in fetch);
    if (hasFingerprints) {
        for (const [field, value] of Object.entries(trustFields)) {
            if (build[field] !== value || fetch[field] !== value || !kernel.includes(value)) throw new Error(`Kernel signing trust root mismatch: ${field}`);
        }
        for (const pem of Object.values(publicKeys)) {
            const key = pem?.type === "public" ? pem : createPublicKey(pem);
            if (!kernel.includes(key.export({ type: "spki", format: "der" }).toString("base64"))) throw new Error("Kernel does not expose its configured signing public keys");
        }
    } else if (!isDeepStrictEqual(fingerprints, trustFingerprints(officialPublicKeys))) {
        throw new Error("Legacy release metadata is supported only for the official trust root");
    }
    for (const page of ["index.html", "install.html"]) {
        const html = await fs.readFile(path.join(publicDir, page), "utf8");
        let scripts = 0;
        for (const match of html.matchAll(/(?:src|href)=["']\/?(assets\/(?:scripts|styles)\/[^"']+)["']/g)) {
            const relative = match[1];
            if (relative.includes("..") || relative.includes("\\")) throw new Error(`Unsafe HTML asset reference: ${relative}`);
            const bytes = await fs.readFile(path.join(publicDir, relative));
            if (relative.endsWith(".js")) {
                scripts++;
                if (page === "index.html" && !bytes.toString("utf8").includes(build.build_id)) throw new Error("Index script Build ID mismatch");
            }
        }
        if (!scripts) throw new Error(`No generated script reference in ${page}`);
    }
    return { buildId: build.build_id, catalogReleaseSequence: identity.catalog_release_sequence, catalogFingerprint: identity.catalog_fingerprint,
        catalogSha256: identity.catalog_sha256, resourceManifestSha256: hashBytes(await fs.readFile(buildPath)), packages,
        ...(hasFingerprints && { trustRoot: fingerprints }) };
}

export async function createReleaseManifest(publicDir, publicKeys = readPublicKeys()) {
    const details = await verifyBuildArtifacts(publicDir, publicKeys);
    const files = await hashTree(publicDir, new Set(["release-manifest.json"]));
    const manifest = { schemaVersion: 1, createdAt: new Date().toISOString(), ...details, files };
    await fs.writeFile(path.join(publicDir, "release-manifest.json"), `${JSON.stringify(manifest)}\n`, "utf8");
    return manifest;
}

export async function verifyReleaseManifest(publicDir, publicKeys = readPublicKeys()) {
    const manifest = await readJson(path.join(publicDir, "release-manifest.json"));
    if (manifest?.schemaVersion !== 1 || !Number.isFinite(Date.parse(manifest.createdAt)) || !Array.isArray(manifest.files)) throw new Error("Invalid release manifest");
    const details = await verifyBuildArtifacts(publicDir, publicKeys);
    for (const [key, value] of Object.entries(details)) {
        if (!isDeepStrictEqual(manifest[key], value)) throw new Error(`Release manifest mismatch: ${key}`);
    }
    if (!isDeepStrictEqual(await hashTree(publicDir, new Set(["release-manifest.json"])), manifest.files)) throw new Error("Release artifact hashes differ from the manifest");
    return manifest;
}

/** The archive and Vercel static directory contain the same verified public bytes. */
export async function archiveRelease(publicDir, archivePath) {
    const files = await hashTree(publicDir);
    await new Promise((resolve, reject) => {
        const output = createWriteStream(archivePath, { flags: "wx" });
        const archive = new ZipArchive({ zlib: { level: 9 }, forceUTC: true, statConcurrency: 1 });
        output.on("close", resolve);
        output.on("error", reject);
        archive.on("error", reject);
        archive.pipe(output);
        for (const file of files) archive.file(path.join(publicDir, file.path), { name: file.path, date: new Date("1980-01-01T00:00:00Z"), mode: 0o644 });
        archive.finalize().catch(reject);
    });
    await verifyReleaseArchive(publicDir, archivePath);
}

export async function verifyReleaseArchive(publicDir, archivePath) {
    const files = await hashTree(publicDir);
    const seen = new Set();
    const contents = unzipSync(await fs.readFile(archivePath), { filter(file) {
        if (seen.has(file.name)) throw new Error(`Duplicate release archive path: ${file.name}`);
        seen.add(file.name);
        return true;
    } });
    if (Object.keys(contents).length !== files.length || files.some(file => !Object.hasOwn(contents, file.path) || hashBytes(contents[file.path]) !== file.sha256)) {
        throw new Error("Release archive differs from the verified public artifacts");
    }
    return files;
}
