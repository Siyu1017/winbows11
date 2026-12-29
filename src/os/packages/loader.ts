import { unzipSync } from "fflate";
import { UnsupportedPackageSigningPayloadVersionError } from "../../shared/packages/signing-payload.js";
import { PackageReleaseError, evaluatePackagePolicy, parsePackageMetadata, sha256Hex, verifyPackageSignature } from "./verification";
import { SHA256_RE } from "../../shared/packages/constants";
import type { LoadedPackage, PackageIntegrity, PackageManifest, PackageMetadata, PackageType, PackageInstallProgressHandler, PackageRelease } from "./types";
import type { PackageOperation } from "./packageDiagnostics";
import { isSystemPackage } from "../../shared/packages/constants";
import { fetchSystemPackageIndex, isAuthenticatedSystemRelease } from "./systemPackageCatalog";
import { normalizePackagePath, parsePackageManifest } from "./packageManifest";

async function fetchReleaseResource(url: URL | string, signal?: AbortSignal): Promise<Response> {
    try {
        return await fetch(url, { cache: "no-store", signal });
    } catch (error) {
        if (!(error instanceof TypeError)) throw error;
        throw new PackageReleaseError(error.message, { cause: error });
    }
}

async function readReleaseMetadata(response: Response): Promise<PackageMetadata> {
    let document: unknown;
    try {
        document = await response.json();
    } catch (error) {
        if (error instanceof SyntaxError) throw new PackageReleaseError("Package metadata response contains invalid JSON");
        if (error instanceof TypeError) throw new PackageReleaseError(error.message, { cause: error });
        throw error;
    }
    try {
        return parsePackageMetadata(document);
    } catch (error) {
        // Installed receipts use this error to detect legacy packages. A network
        // response with the same format is an invalid replacement release.
        if (!(error instanceof UnsupportedPackageSigningPayloadVersionError)) throw error;
        throw new PackageReleaseError(error.message, { cause: error });
    }
}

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
            throw new PackageReleaseError(`Package content file is missing: ${name}`);
        }

        if (data.byteLength !== expected.size) {
            throw new PackageReleaseError(`Package content size mismatch for ${name}: expected ${expected.size}, got ${data.byteLength}`);
        }

        const actualSha256 = await sha256Hex(data);
        if (actualSha256 !== expected.sha256) {
            throw new PackageReleaseError(`Package content SHA-256 mismatch for ${name}: expected ${expected.sha256}, got ${actualSha256}`);
        }
    }

    for (const name of files.keys()) {
        if (!Object.prototype.hasOwnProperty.call(expectedFiles, name)) {
            throw new PackageReleaseError(`Package content contains an unexpected file: ${name}`);
        }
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
        const { done, value } = await reader.read().catch(error => {
            if (!(error instanceof TypeError)) throw error;
            throw new PackageReleaseError(error.message, { cause: error });
        });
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
        throw new PackageReleaseError("Package archive is missing manifest.json");
    }

    let text: string;
    try {
        text = decoder.decode(data);
    } catch {
        throw new PackageReleaseError("Package manifest.json is not valid UTF-8");
    }

    const manifest = parsePackageManifest(text, metadata);

    const entry = normalizePackagePath(manifest.entry, "entry");
    if (!files.has(entry)) {
        throw new PackageReleaseError(`Package entry does not exist: ${manifest.entry}`);
    }

    const icon = normalizePackagePath(manifest.icon, "icon");
    if (!files.has(icon)) {
        throw new PackageReleaseError(`Package icon does not exist: ${manifest.icon}`);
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
    const requestedUrl = new URL(packageUrl, location.href);
    const metadataResponse = await fetchReleaseResource(requestedUrl, signal);
    diagnostic?.record("response", { httpStatus: metadataResponse.status });
    if (!metadataResponse.ok) {
        throw new PackageReleaseError(`Failed to fetch package metadata: ${metadataResponse.status}`);
    }

    diagnostic?.step("parse-metadata");
    const metadata = await readReleaseMetadata(metadataResponse);
    if (isSystemPackage(metadata.name)) {
        if (expected && (expected.name !== metadata.name || expected.version !== metadata.version || expected.archiveSha256 !== metadata.archive.sha256)) {
            throw new PackageReleaseError(`The catalog entry for ${expected.name} changed. Check for updates and try again.`);
        }
        if (!isAuthenticatedSystemRelease(expected)) {
            expected = (await fetchSystemPackageIndex(diagnostic)).find(entry => entry.name === metadata.name);
        }
        if (!isAuthenticatedSystemRelease(expected)) {
            throw new Error(`Package is not authorized by the official system catalog: ${metadata.name}`);
        }
    }
    const { signature, policy } = await verifyPackageMetadata(metadata, expected, onProgress, diagnostic);
    diagnostic?.step("download-archive", { packageType: policy.type });
    let archiveUrl: URL;
    if (policy.system) {
        if (!isAuthenticatedSystemRelease(expected)) throw new Error("Official package release is not authenticated");
        archiveUrl = new URL(expected.archiveUrl);
    } else {
        archiveUrl = new URL(metadata.archive.file, metadataResponse.url || requestedUrl.href);
    }
    const archiveResponse = await fetchReleaseResource(archiveUrl, signal);
    diagnostic?.record("response", { httpStatus: archiveResponse.status });
    if (!archiveResponse.ok) {
        throw new PackageReleaseError(`Failed to fetch package archive: ${archiveResponse.status}`);
    }

    const archive = await readResponseWithProgress(archiveResponse, metadata.archive.size, onProgress, metadata.name);
    diagnostic?.record("downloaded", { actualBytes: archive.byteLength, expectedBytes: metadata.archive.size });
    return processPackageArchive(metadata, archive, signature, policy, onProgress, diagnostic);
}

async function verifyPackageMetadata(metadata: PackageMetadata, expected?: PackageRelease, onProgress?: PackageInstallProgressHandler, diagnostic?: PackageOperation) {
    diagnostic?.identify(metadata.name, metadata.version);
    diagnostic?.record("resolved", { archiveBytes: metadata.archive.size, archiveSha256: metadata.archive.sha256 });
    diagnostic?.step("match-catalog");
    if (expected && (metadata.name !== expected.name || metadata.version !== expected.version ||
        metadata.archive.sha256 !== expected.archiveSha256)) {
        diagnostic?.record("mismatch", {
            nameMatches: metadata.name === expected.name, versionMatches: metadata.version === expected.version,
            archiveHashMatches: metadata.archive.sha256 === expected.archiveSha256
        });
        throw new PackageReleaseError(`The catalog entry for ${expected.name} changed. Check for updates and try again.`);
    }
    diagnostic?.step("verify-signature");
    const signature = await verifyPackageSignature(metadata);
    diagnostic?.signatureResult(signature);
    if (metadata.signature && !signature.valid) {
        if (signature.diagnostics?.reason === "key-import-failed" || signature.diagnostics?.reason === "verifier-error") {
            throw new Error(`Package signature verification failed: ${signature.status}`, { cause: signature.diagnostics.error });
        }
        throw new PackageReleaseError(`Package signature verification failed: ${signature.status}`);
    }

    onProgress?.({
        stage: "metadata",
        progress: 1,
        packageName: metadata.name
    });

    diagnostic?.step("evaluate-package-policy");
    const policy = evaluatePackagePolicy(metadata, signature);
    if (expected && policy.type !== expected.packageType) {
        throw new PackageReleaseError(`Unexpected package type for ${expected.name}`);
    }
    return { signature, policy };
}

/** Read authenticated sizes before migration commits persistent archive or backup writes. */
export async function inspectOfficialPackageRelease(release: PackageRelease): Promise<PackageMetadata> {
    if (!isAuthenticatedSystemRelease(release)) throw new Error("Official package release is not authenticated");
    const response = await fetchReleaseResource(release.url);
    if (!response.ok) throw new PackageReleaseError(`Failed to fetch package metadata: ${response.status}`);
    const metadata = await readReleaseMetadata(response);
    await verifyPackageMetadata(metadata, release);
    return metadata;
}

/** Re-authenticate a staged archive after a migration interruption. */
export async function loadPackageFromArchive(document: unknown, archive: ArrayBuffer, expected: PackageRelease,
    onProgress?: PackageInstallProgressHandler, diagnostic?: PackageOperation): Promise<LoadedPackage> {
    diagnostic?.step("parse-metadata");
    const metadata = parsePackageMetadata(document);
    if (isSystemPackage(metadata.name) && !isAuthenticatedSystemRelease(expected)) {
        throw new Error("Staged official release is not authenticated by the catalog");
    }
    const { signature, policy } = await verifyPackageMetadata(metadata, expected, onProgress, diagnostic);
    return processPackageArchive(metadata, archive, signature, policy, onProgress, diagnostic);
}

async function processPackageArchive(metadata: PackageMetadata, archive: ArrayBuffer,
    signature: Awaited<ReturnType<typeof verifyPackageSignature>>, policy: PackagePolicy,
    onProgress?: PackageInstallProgressHandler, diagnostic?: PackageOperation): Promise<LoadedPackage> {
    diagnostic?.step("verify-archive-size");
    if (archive.byteLength !== metadata.archive.size) {
        throw new PackageReleaseError(`Package archive size mismatch: expected ${metadata.archive.size}, got ${archive.byteLength}`);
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
        throw new PackageReleaseError(`Package archive verification failed: ${integrity.reason}`);
    }

    onProgress?.({
        stage: "verify",
        progress: 0.5,
        packageName: metadata.name
    });

    diagnostic?.step("extract-archive");
    let files: Map<string, Uint8Array>;
    try {
        files = extractPackageArchive(archive);
    } catch (error) {
        // fflate reports malformed ZIP data with a numeric error code.
        if (!(error instanceof Error) || (typeof (error as { code?: number }).code !== "number" &&
            !error.message.startsWith("Package archive "))) throw error;
        throw new PackageReleaseError(error.message, { cause: error });
    }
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
