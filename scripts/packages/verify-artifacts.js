import fs from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { unzipSync } from "fflate";
import { verifyPackage } from "./package-signing.js";
import { hashBytes, verifySystemCatalog } from "./catalog-signing.js";
import { SYSTEM_PACKAGE_KEY_ID, SYSTEM_PACKAGE_PUBLIC_KEY } from "../../src/shared/packages/system-key.js";
import { SYSTEM_CATALOG_PUBLIC_KEY } from "../../src/shared/packages/catalog-key.js";
import { resolveCatalogResourceUrl, validateOfficialReleaseUrls } from "../../src/shared/packages/catalog-payload.js";
import { PACKAGE_INDEX_SCHEMA_VERSION, PACKAGE_NAME_RE, VERSION_RE, REQUIRED_SYSTEM_PACKAGE_NAMES, isSystemPackage } from "../../src/shared/packages/constants.js";

async function readJson(file) {
    return JSON.parse(await fs.readFile(file, "utf8"));
}

function packagePath(value) {
    if (typeof value !== "string" || !value || value.includes("\\") || value.includes("\0")) throw new Error(`Invalid package path: ${value}`);
    const normalized = value.replace(/^\.\//, "");
    if (/^(?:\/|[A-Za-z]:)/.test(normalized) || normalized.split("/").some(part => !part || part === "." || part === "..")) throw new Error(`Unsafe package path: ${value}`);
    return normalized;
}

/** Verify the actual package metadata, archive bytes and extracted signed content. */
export async function verifyPackageArtifacts(directory, { catalogEntries, catalogPublicKey = SYSTEM_CATALOG_PUBLIC_KEY, packagePublicKey = SYSTEM_PACKAGE_PUBLIC_KEY } = {}) {
    if (!catalogEntries) {
        const catalog = await readJson(path.join(directory, "system-packages.json"));
        verifySystemCatalog(catalog, catalogPublicKey);
        catalogEntries = catalog.packages;
    }
    const catalog = new Map();
    for (const entry of catalogEntries) {
        if (!isSystemPackage(entry.name) || catalog.has(entry.name)) throw new Error(`Invalid official package entry: ${entry.name}`);
        validateOfficialReleaseUrls(entry);
        catalog.set(entry.name, entry);
    }
    for (const name of REQUIRED_SYSTEM_PACKAGE_NAMES) {
        if (!catalog.has(name)) throw new Error(`Official catalog is missing essential package ${name}`);
    }
    const index = await readJson(path.join(directory, "packages.json"));
    if (index.schemaVersion !== PACKAGE_INDEX_SCHEMA_VERSION || !Array.isArray(index.packages)) throw new Error("Invalid package index");
    const seen = new Set();
    const verified = [];
    for (const entry of index.packages) {
        const name = entry.name;
        if (typeof name !== "string" || !PACKAGE_NAME_RE.test(name) || seen.has(name)) throw new Error(`Invalid or duplicate package: ${name}`);
        seen.add(name);
        const system = isSystemPackage(name);
        const type = system ? "system" : "application";
        const base = path.join(directory, name);
        const metadata = await readJson(path.join(base, "package.json"));
        if (metadata.name !== name || !VERSION_RE.test(metadata.version) || metadata.version !== entry.version || entry.packageType !== type ||
            entry.archiveSha256 !== metadata.archive?.sha256 || entry.displayName !== metadata.displayName) throw new Error(`Package index mismatch: ${name}`);
        // Network locators need not describe the local release directory layout.
        resolveCatalogResourceUrl(entry.url);
        resolveCatalogResourceUrl(entry.iconUrl);
        resolveCatalogResourceUrl(metadata.archive.file);
        const expected = catalog.get(name);
        if (system) {
            if (!expected || expected.version !== entry.version || expected.archiveSha256 !== entry.archiveSha256 ||
                metadata.signature?.keyId !== SYSTEM_PACKAGE_KEY_ID || !verifyPackage(metadata, packagePublicKey)) {
                throw new Error(`Official package authentication failed: ${name}`);
            }
        } else if (metadata.signature !== undefined) {
            throw new Error(`Unexpected application signing key: ${name}`);
        }
        const archive = await fs.readFile(path.join(base, `${name}.zip`));
        if (archive.length !== metadata.archive.size || hashBytes(archive) !== metadata.archive.sha256) throw new Error(`Package archive hash/size mismatch: ${name}`);
        const zipNames = new Set();
        const contents = unzipSync(archive, { filter(file) {
            const raw = file.name;
            if (raw.endsWith("/")) { packagePath(raw.slice(0, -1)); return false; }
            if (packagePath(raw) !== raw || zipNames.has(raw)) throw new Error(`Invalid archive entry: ${raw}`);
            zipNames.add(raw);
            return true;
        } });
        const files = metadata.content?.files;
        if (!files || Object.keys(files).length !== Object.keys(contents).length) throw new Error(`Package content table mismatch: ${name}`);
        for (const [relative, record] of Object.entries(files)) {
            if (packagePath(relative) !== relative || !Object.hasOwn(contents, relative) || contents[relative].length !== record.size || hashBytes(contents[relative]) !== record.sha256) {
                throw new Error(`Package file integrity failed: ${name}/${relative}`);
            }
        }
        const { archive: archiveMetadata, content, signature, ...manifest } = metadata;
        if (!Object.hasOwn(contents, "manifest.json") || !isDeepStrictEqual(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(contents["manifest.json"])), manifest)) {
            throw new Error(`Archive manifest mismatch: ${name}`);
        }
        const icon = packagePath(metadata.icon);
        const entryFile = packagePath(metadata.entry);
        if (!Object.hasOwn(contents, entryFile) || !Object.hasOwn(contents, icon) ||
            hashBytes(await fs.readFile(path.join(base, ...icon.split("/")))) !== hashBytes(contents[icon])) {
            throw new Error(`Package entry/icon mismatch: ${name}`);
        }
        verified.push({ name, version: metadata.version, archiveSha256: metadata.archive.sha256, archiveSize: archive.length, files: Object.keys(files).length });
    }
    for (const name of catalog.keys()) if (!seen.has(name)) throw new Error(`Catalog package is absent from package index: ${name}`);
    const directories = (await fs.readdir(directory, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name);
    if (directories.some(name => !seen.has(name))) throw new Error("Unindexed package directory found");
    return verified;
}
