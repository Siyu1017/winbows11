import { unzipSync } from "fflate";
import { parsePackageLocales } from "../../shared/packages/locales.js";
import { evaluatePackagePolicy, parsePackageMetadata, sha256Hex, verifyPackageSignature } from "./verification";
import { VERSION_RE, COMMAND_RE, PROTOCOL_RE, SHA256_RE, PACKAGE_TYPES, PACKAGE_NAME_RE } from "../../shared/packages/constants";
import type { AppType, LoadedPackage, PackageIntegrity, PackageManifest, PackageMetadata, PackageType, PackageInstallProgressHandler, PackageRelease } from "./types";
import type { PackageOperation } from "./packageDiagnostics";

const METADATA_FIELDS: (keyof PackageManifest)[] = ["schemaVersion", "name", "displayName", "version", "description", "author", "type", "entry", "icon"];
const DEFAULT_MAX_FILES = 4096;
const DEFAULT_MAX_FILE_SIZE = 64 * 1024 * 1024;
const DEFAULT_MAX_TOTAL_SIZE = 256 * 1024 * 1024;

const decoder = new TextDecoder("utf-8", { fatal: true });

interface ArchivePath {
    path: string;
    directory: boolean;
}

interface ExtractOptions {
    maxFiles?: number;
    maxFileSize?: number;
    maxTotalSize?: number;
}

interface PackagePolicy {
    type: PackageType;
    system: boolean;
}

function isObject(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function validateStringList(value: unknown, field: string, pattern: RegExp): void {
    if (value === undefined) return;
    if (!Array.isArray(value)) {
        throw new Error(`Package manifest ${field} must be an array`);
    }

    const seen = new Set<string>();
    for (const item of value) {
        if (typeof item !== "string" || !pattern.test(item)) {
            throw new Error(`Package manifest contains an invalid ${field} entry: ${String(item)}`);
        }
        if (seen.has(item)) {
            throw new Error(`Package manifest contains a duplicate ${field} entry: ${item}`);
        }

        seen.add(item);
    }
}

function stringListsEqual(a: string[] | undefined, b: string[] | undefined): boolean {
    const left = [...(a ?? [])].sort();
    const right = [...(b ?? [])].sort();

    return left.length === right.length && left.every((value, index) => value === right[index]);
}

async function verifyPackageArchive(metadata: PackageMetadata, archive: ArrayBuffer): Promise<PackageIntegrity> {
    const expected = metadata.archive.sha256;
    if (!SHA256_RE.test(expected)) {
        return {
            valid: false,
            expected,
            actual: null,
            reason: "invalid-expected-hash"
        };
    }

    const actual = await sha256Hex(archive);
    return {
        valid: actual === expected,
        expected,
        actual,
        reason: actual === expected ? null : "hash-mismatch"
    };
}

function normalizeArchivePath(name: string): ArchivePath {
    if (!name) {
        throw new Error("Package archive contains an invalid path");
    }

    if (name.includes("\0")) {
        throw new Error(`Package archive path contains a null character: ${JSON.stringify(name)}`);
    }

    if (name.includes("\\")) {
        throw new Error(`Package archive path must use forward slashes: ${name}`);
    }

    if (name.startsWith("/") || /^[A-Za-z]:/.test(name)) {
        throw new Error(`Package archive contains an absolute path: ${name}`);
    }

    const directory = name.endsWith("/");
    const path = directory ? name.slice(0, -1) : name;
    if (!path) {
        return { path: "", directory: true };
    }

    const parts = path.split("/");
    if (parts.some(part => !part || part === "." || part === "..")) {
        throw new Error(`Package archive contains an unsafe path: ${name}`);
    }

    return { path: parts.join("/"), directory };
}

function extractPackageArchive(archive: ArrayBuffer, options: ExtractOptions = {}): Map<string, Uint8Array> {
    const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
    const maxFileSize = options.maxFileSize ?? DEFAULT_MAX_FILE_SIZE;
    const maxTotalSize = options.maxTotalSize ?? DEFAULT_MAX_TOTAL_SIZE;
    const seen = new Set<string>();

    let fileCount = 0;
    let totalSize = 0;
    let rejection: Error | null = null;

    const entries = unzipSync(new Uint8Array(archive), {
        filter(file) {
            if (rejection) {
                return false;
            }

            let entry: ArchivePath;
            try {
                entry = normalizeArchivePath(file.name);
            } catch (error) {
                rejection = error instanceof Error ? error : new Error(String(error));
                return false;
            }

            if (!entry.path || entry.directory) {
                return false;
            }

            if (seen.has(entry.path)) {
                rejection = new Error(`Package archive contains a duplicate path: ${entry.path}`);
                return false;
            }

            seen.add(entry.path);
            fileCount++;

            const size = file.originalSize;
            if (fileCount > maxFiles) {
                rejection = new Error(`Package archive contains too many files: maximum ${maxFiles}`);
                return false;
            }

            if (!Number.isSafeInteger(size) || size < 0) {
                rejection = new Error(`Package archive contains an invalid file size: ${entry.path}`);
                return false;
            }

            if (size > maxFileSize) {
                rejection = new Error(`Package archive file exceeds size limit: ${entry.path}`);
                return false;
            }

            totalSize += size;
            if (totalSize > maxTotalSize) {
                rejection = new Error(`Package archive exceeds decompressed size limit: ${maxTotalSize} bytes`);
                return false;
            }

            return true;
        }
    });

    if (rejection) {
        throw rejection;
    }

    const files = new Map<string, Uint8Array>();
    for (const [name, data] of Object.entries(entries)) {
        const entry = normalizeArchivePath(name);
        if (!entry.path || entry.directory) {
            continue;
        }

        files.set(entry.path, data);
    }

    return files;
}

async function verifyPackageContent(metadata: PackageMetadata, files: Map<string, Uint8Array>): Promise<void> {
    const expectedFiles = metadata.content.files;
    const expectedNames = Object.keys(expectedFiles);

    for (const name of expectedNames) {
        const expected = expectedFiles[name];
        const data = files.get(name);
        if (!data) {
            throw new Error(`Package content file is missing: ${name}`);
        }

        if (data.byteLength !== expected.size) {
            throw new Error(`Package content size mismatch for ${name}: expected ${expected.size}, got ${data.byteLength}`);
        }

        const actualSha256 = await sha256Hex(data);
        if (actualSha256 !== expected.sha256) {
            throw new Error(`Package content SHA-256 mismatch for ${name}: expected ${expected.sha256}, got ${actualSha256}`);
        }
    }

    for (const name of files.keys()) {
        if (!Object.prototype.hasOwnProperty.call(expectedFiles, name)) {
            throw new Error(`Package content contains an unexpected file: ${name}`);
        }
    }
}

function normalizePackagePath(value: string, field: string): string {
    if (!value) {
        throw new Error(`Package manifest ${field} must be a non-empty string`);
    }

    if (value.includes("\\") || value.includes("\0")) {
        throw new Error(`Package manifest ${field} contains an invalid path`);
    }

    let normalized = value;
    while (normalized.startsWith("./")) {
        normalized = normalized.slice(2);
    }

    if (!normalized || normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) {
        throw new Error(`Package manifest ${field} must be a relative path`);
    }

    const parts = normalized.split("/");
    if (parts.some(part => !part || part === "." || part === "..")) {
        throw new Error(`Package manifest ${field} contains an unsafe path`);
    }

    return parts.join("/");
}

function validateManifest(value: unknown): asserts value is PackageManifest {
    if (!isObject(value)) {
        throw new Error("Package manifest must be an object");
    }

    if (value.schemaVersion !== 1) {
        throw new Error(`Unsupported package manifest schema version: ${String(value.schemaVersion)}`);
    }

    if (typeof value.name !== "string" || !PACKAGE_NAME_RE.test(value.name)) {
        throw new Error("Package manifest contains an invalid name");
    }

    if (typeof value.displayName !== "string" || !value.displayName.trim()) {
        throw new Error("Package manifest contains an invalid displayName");
    }

    if (typeof value.version !== "string" || !VERSION_RE.test(value.version)) {
        throw new Error("Package manifest contains an invalid version");
    }

    if (typeof value.description !== "string") {
        throw new Error("Package manifest description must be a string");
    }

    if (typeof value.author !== "string" || !value.author.trim()) {
        throw new Error("Package manifest contains an invalid author");
    }

    if (typeof value.type !== "string" || !PACKAGE_TYPES.has(value.type as AppType)) {
        throw new Error(`Unsupported package type: ${String(value.type)}`);
    }

    if (typeof value.entry !== "string" || typeof value.icon !== "string") {
        throw new Error("Package manifest contains invalid entry or icon paths");
    }

    normalizePackagePath(value.entry, "entry");
    normalizePackagePath(value.icon, "icon");
    validateStringList(value.commands, "commands", COMMAND_RE);
    validateStringList(value.protocols, "protocols", PROTOCOL_RE);
}

function validateMetadataMatch(manifest: PackageManifest, metadata: PackageMetadata): void {
    for (const field of METADATA_FIELDS) {
        if (manifest[field] !== metadata[field]) {
            throw new Error(`Package metadata does not match manifest field: ${field}`);
        }
    }

    if (!stringListsEqual(manifest.commands, metadata.commands)) {
        throw new Error("Package metadata does not match manifest field: commands");
    }

    if (!stringListsEqual(manifest.protocols, metadata.protocols)) {
        throw new Error("Package metadata does not match manifest field: protocols");
    }
    if (JSON.stringify(parsePackageLocales(manifest.locales)) !== JSON.stringify(parsePackageLocales(metadata.locales))) {
        throw new Error("Package metadata does not match manifest field: locales");
    }
}

async function readResponseWithProgress(response: Response, expectedSize: number, onProgress?: PackageInstallProgressHandler, packageName?: string): Promise<ArrayBuffer> {
    if (!response.body) {
        const buffer = await response.arrayBuffer();
        onProgress?.({
            stage: "download",
            progress: 1,
            packageName,
            detail: `${buffer.byteLength} bytes`
        });
        return buffer;
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;

    while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        chunks.push(value);
        received += value.byteLength;

        onProgress?.({
            stage: "download",
            progress: expectedSize > 0 ? Math.min(received / expectedSize, 1) : 0,
            packageName,
            detail: `${received}/${expectedSize} bytes`
        });
    }

    const result = new Uint8Array(received);
    let offset = 0;

    for (const chunk of chunks) {
        result.set(chunk, offset);
        offset += chunk.byteLength;
    }

    return result.buffer;
}

function readPackageManifest(files: Map<string, Uint8Array>, metadata: PackageMetadata): PackageManifest {
    const data = files.get("manifest.json");
    if (!data) {
        throw new Error("Package archive is missing manifest.json");
    }

    let text: string;
    try {
        text = decoder.decode(data);
    } catch {
        throw new Error("Package manifest.json is not valid UTF-8");
    }

    let manifest: unknown;
    try {
        manifest = JSON.parse(text);
    } catch {
        throw new Error("Package manifest.json contains invalid JSON");
    }

    validateManifest(manifest);
    validateMetadataMatch(manifest, metadata);

    const entry = normalizePackagePath(manifest.entry, "entry");
    if (!files.has(entry)) {
        throw new Error(`Package entry does not exist: ${manifest.entry}`);
    }

    const icon = normalizePackagePath(manifest.icon, "icon");
    if (!files.has(icon)) {
        throw new Error(`Package icon does not exist: ${manifest.icon}`);
    }

    return manifest;
}

export async function loadPackage(
    packageUrl: string,
    onProgress?: PackageInstallProgressHandler,
    expected?: PackageRelease,
    signal?: AbortSignal,
    diagnostic?: PackageOperation
): Promise<LoadedPackage> {
    onProgress?.({
        stage: "metadata",
        progress: 0
    });

    diagnostic?.step("fetch-metadata");
    if (diagnostic) {
        let endpoint = "unknown";
        try {
            endpoint = new URL(packageUrl, location.href).origin === location.origin ? "same-origin" : "cross-origin";
        } catch {
            // Fetch still handles and reports an invalid URL.
        }
        diagnostic.record("metadata-source", { endpoint });
    }
    const metadataResponse = await fetch(packageUrl, { cache: "no-store", signal });
    diagnostic?.record("response", { httpStatus: metadataResponse.status });
    if (!metadataResponse.ok) {
        throw new Error(`Failed to fetch package metadata: ${metadataResponse.status}`);
    }

    diagnostic?.step("parse-metadata");
    let document: unknown;
    try {
        document = await metadataResponse.json();
    } catch (error) {
        // Browser JSON errors can embed a snippet of the response.
        if (error instanceof SyntaxError) throw new Error("Package metadata response contains invalid JSON");
        throw error;
    }
    const metadata = parsePackageMetadata(document);
    diagnostic?.identify(metadata.name, metadata.version);
    diagnostic?.record("resolved", { archiveBytes: metadata.archive.size, archiveSha256: metadata.archive.sha256 });
    diagnostic?.step("match-catalog");
    if (expected && (metadata.name !== expected.name || metadata.version !== expected.version ||
        metadata.archive.sha256 !== expected.archiveSha256)) {
        diagnostic?.record("mismatch", {
            nameMatches: metadata.name === expected.name, versionMatches: metadata.version === expected.version,
            archiveHashMatches: metadata.archive.sha256 === expected.archiveSha256
        });
        throw new Error(`The catalog entry for ${expected.name} changed. Check for updates and try again.`);
    }
    diagnostic?.step("verify-signature");
    const signature = await verifyPackageSignature(metadata);
    diagnostic?.signatureResult(signature);
    if (metadata.signature && !signature.valid) {
        throw new Error(`Package signature verification failed: ${signature.status}`);
    }

    onProgress?.({
        stage: "metadata",
        progress: 1,
        packageName: metadata.name
    });

    diagnostic?.step("evaluate-package-policy");
    const policy = evaluatePackagePolicy(metadata, signature);
    if (expected && policy.type !== expected.packageType) {
        throw new Error(`Unexpected package type for ${expected.name}`);
    }
    diagnostic?.step("download-archive", { packageType: policy.type });
    const archiveUrl = new URL(metadata.archive.file, new URL(packageUrl, location.href));
    const archiveResponse = await fetch(archiveUrl, { cache: "no-store", signal });
    diagnostic?.record("response", { httpStatus: archiveResponse.status });
    if (!archiveResponse.ok) {
        throw new Error(`Failed to fetch package archive: ${archiveResponse.status}`);
    }

    const archive = await readResponseWithProgress(archiveResponse, metadata.archive.size, onProgress, metadata.name);
    diagnostic?.record("downloaded", { actualBytes: archive.byteLength, expectedBytes: metadata.archive.size });
    diagnostic?.step("verify-archive-size");
    if (archive.byteLength !== metadata.archive.size) {
        throw new Error(`Package archive size mismatch: expected ${metadata.archive.size}, got ${archive.byteLength}`);
    }

    onProgress?.({
        stage: "verify",
        progress: 0,
        packageName: metadata.name
    });

    diagnostic?.step("verify-archive-hash");
    const integrity = await verifyPackageArchive(metadata, archive);
    diagnostic?.record("verified", { ...integrity });
    if (!integrity.valid) {
        throw new Error(`Package archive verification failed: ${integrity.reason}`);
    }

    onProgress?.({
        stage: "verify",
        progress: 0.5,
        packageName: metadata.name
    });

    diagnostic?.step("extract-archive");
    const files = extractPackageArchive(archive);
    diagnostic?.record("extracted", { files: files.size });
    onProgress?.({
        stage: "extract",
        progress: 1,
        packageName: metadata.name
    });

    diagnostic?.step("verify-content");
    await verifyPackageContent(metadata, files);
    diagnostic?.record("verified", { valid: true, files: files.size });
    onProgress?.({
        stage: "verify",
        progress: 1,
        packageName: metadata.name
    });

    diagnostic?.step("validate-manifest");
    const manifest = readPackageManifest(files, metadata);

    return {
        metadata,
        manifest,
        files,
        archive,
        packageType: policy.type,
        trust: {
            signed: Boolean(metadata.signature),
            trusted: signature.trusted,
            role: signature.role,
            keyId: signature.keyId
        },
        integrity
    };
}
