import type { NodeFS, Stats } from "../fs/nodeFs";
import path from "../fs/path";
import { getPackageInstallRoot, getPackageReceiptPath } from "./installer";
import { evaluatePackagePolicy, parsePackageMetadata, sha256Hex, verifyPackageSignature } from "./verification";
import type { InstalledPackageVerification, PackageMetadata, PackageReceipt, PackageTrustRole, PackageType } from "./types";
import { PackageOperation } from "./packageDiagnostics";
import { decodePackageSignature, UnsupportedPackageSigningPayloadVersionError } from "../../shared/packages/signing-payload.js";
import { TRUSTED_PACKAGE_KEYS } from "./trustedKeys";
import { isSystemPackage } from "../../shared/packages/constants";
import { parsePackageManifest } from "./packageManifest";

export class InstalledPackageSigningVersionError extends Error {
    constructor(name: string, cause: UnsupportedPackageSigningPayloadVersionError) {
        super(`Installed package ${name} requires migration to signing payload version 2. ${cause.message}. Existing package data has been preserved.`, { cause });
        this.name = "InstalledPackageSigningVersionError";
    }
}

function isObject(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Metadata shape checks only. Legacy signatures are never authenticated. */
function inspectSignedMetadata(value: unknown) {
    if (!isObject(value) || !isObject(value.signature)) return null;
    const { signature, ...unsigned } = value;
    if (signature.algorithm !== "Ed25519" || typeof signature.keyId !== "string" || typeof signature.value !== "string") return null;
    try {
        if (decodePackageSignature(signature.value).byteLength !== 64) return null;
        return { metadata: parsePackageMetadata(unsigned), signature };
    } catch {
        return null;
    }
}

export async function isLegacyOfficialSystemPackage(fs: NodeFS, name: string): Promise<boolean> {
    if (!isSystemPackage(name)) return false;
    const receiptPath = getPackageReceiptPath(name);
    const root = getPackageInstallRoot(name, "system");
    if (!await fs.exists(receiptPath) || !await fs.exists(root) || !(await fs.stat(root) as Stats).isDirectory()) return false;

    const rawReceipt = await fs.readFile(receiptPath, "utf8");
    try {
        const receipt = JSON.parse(rawReceipt);
        if (!isObject(receipt) || receipt.schemaVersion !== 1) return false;
        const signed = inspectSignedMetadata(receipt.package);
        if (!signed || signed.metadata.name !== name) return false;
        const { signature } = signed;
        const version = Object.hasOwn(signature, "payloadVersion") ? signature.payloadVersion : undefined;
        if (version !== undefined && version !== 1) return false;
        const key = Object.hasOwn(TRUSTED_PACKAGE_KEYS, signature.keyId as string)
            ? TRUSTED_PACKAGE_KEYS[signature.keyId as keyof typeof TRUSTED_PACKAGE_KEYS] : undefined;
        // The old package files (including its manifest) may themselves be damaged.
        // Only the replacement from the official catalog will be authenticated.
        return key?.role === "system";
    } catch {
        return false;
    }
}

function parseReceipt(value: unknown): PackageReceipt {
    if (!isObject(value)) {
        throw new Error("Package receipt must be an object");
    }

    if (value.schemaVersion !== 1) {
        throw new Error(`Unsupported package receipt schema version: ${String(value.schemaVersion)}`);
    }

    return {
        schemaVersion: 1,
        package: parsePackageMetadata(value.package)
    };
}

async function readReceipt(fs: NodeFS, receiptPath: string, name: string): Promise<{ receipt: PackageReceipt; raw: string }> {
    const raw = await fs.readFile(receiptPath, "utf8");
    let value: unknown;
    try {
        value = JSON.parse(raw);
    } catch {
        throw new Error("Package receipt contains invalid JSON");
    }
    try {
        return { receipt: parseReceipt(value), raw };
    } catch (error) {
        if (error instanceof UnsupportedPackageSigningPayloadVersionError) {
            if (!isObject(value) || !inspectSignedMetadata(value.package)) {
                throw new Error("Invalid package receipt metadata or signature encoding", { cause: error });
            }
            throw new InstalledPackageSigningVersionError(name, error);
        }
        throw error;
    }
}

export async function assertInstalledPackageSigningVersion(fs: NodeFS, name: string): Promise<void> {
    const receiptPath = getPackageReceiptPath(name);
    if (!await fs.exists(receiptPath)) return;

    try {
        await readReceipt(fs, receiptPath, name);
    } catch (error) {
        // Other invalid receipts continue through the existing repair path.
        // An unsupported signing format requires a separate, explicit migration.
        if (error instanceof InstalledPackageSigningVersionError) throw error;
    }
}

export interface VerifiedPackageIdentity {
    metadata: PackageMetadata;
    receiptSource: string;
    packageType: PackageType;
    trusted: boolean;
    role: PackageTrustRole | null;
    keyId: string | null;
}

export async function getVerifiedPackageIdentity(fs: NodeFS, name: string): Promise<VerifiedPackageIdentity> {
    const receiptPath = getPackageReceiptPath(name);
    if (!await fs.exists(receiptPath)) {
        throw new Error(`Package receipt does not exist: ${name}`);
    }

    let installed: Awaited<ReturnType<typeof readReceipt>>;

    try {
        installed = await readReceipt(fs, receiptPath, name);
    } catch (error) {
        if (error instanceof InstalledPackageSigningVersionError) throw error;
        throw new Error(`Invalid package receipt: ${name}`, { cause: error });
    }

    const metadata = installed.receipt.package;
    if (metadata.name !== name) {
        throw new Error(`Package receipt name mismatch: expected ${name}, got ${metadata.name}`);
    }

    const signature = await verifyPackageSignature(metadata);
    if (metadata.signature && !signature.valid) {
        const diagnostic = new PackageOperation("open-installed", "installed", metadata.name, metadata.version);
        return diagnostic.run(async () => {
            diagnostic.step("verify-receipt-signature");
            diagnostic.signatureResult(signature);
            throw new Error(`Package signature verification failed: ${name}`);
        });
    }

    let policy;

    try {
        policy = evaluatePackagePolicy(metadata, signature);
    } catch (error) {
        throw new Error(`Package policy verification failed: ${name}`, { cause: error });
    }

    return {
        metadata,
        receiptSource: installed.raw,
        packageType: policy.type,
        trusted: signature.trusted,
        role: signature.role,
        keyId: signature.keyId
    };
}

async function collectInstalledFiles(fs: NodeFS, root: string, relative = ""): Promise<string[]> {
    const directory = relative ? path.join(root, ...relative.split("/")) : root;
    const entries = await fs.readdir(directory) as string[];
    const files: string[] = [];

    for (const name of entries) {
        const relativePath = relative ? `${relative}/${name}` : name;
        const absolutePath = path.join(root, ...relativePath.split("/"));
        const stat = await fs.stat(absolutePath) as Stats;

        if (stat.isDirectory()) {
            files.push(...await collectInstalledFiles(fs, root, relativePath));
            continue;
        }

        if (stat.isFile()) {
            files.push(relativePath);
        }
    }

    return files;
}

function invalidResult(name: string, keyId: string | null = null): InstalledPackageVerification {
    return {
        name,
        version: null,
        archiveSha256: null,
        packageType: null,
        valid: false,
        trusted: false,
        role: null,
        keyId,
        receiptValid: false,
        modifiedFiles: [],
        missingFiles: [],
        unexpectedFiles: []
    };
}

export async function verifyInstalledPackage(fs: NodeFS, name: string, diagnostic?: PackageOperation): Promise<InstalledPackageVerification> {
    diagnostic?.step("resolve-installed-receipt");
    const receiptPath = getPackageReceiptPath(name);

    if (!await fs.exists(receiptPath)) {
        diagnostic?.record("receipt-missing");
        return invalidResult(name);
    }

    let receipt: PackageReceipt;

    try {
        ({ receipt } = await readReceipt(fs, receiptPath, name));
    } catch (error) {
        diagnostic?.record("receipt-invalid", { error });
        if (error instanceof InstalledPackageSigningVersionError) throw error;
        return invalidResult(name);
    }

    const metadata = receipt.package;
    diagnostic?.identify(name, metadata.version);

    if (metadata.name !== name) {
        diagnostic?.record("receipt-name-mismatch");
        return invalidResult(name, metadata.signature?.keyId ?? null);
    }

    diagnostic?.step("verify-receipt-signature");
    const signature = await verifyPackageSignature(metadata);
    diagnostic?.signatureResult(signature);

    if (metadata.signature && !signature.valid) {
        return invalidResult(name, signature.keyId);
    }

    let policy: ReturnType<typeof evaluatePackagePolicy>;

    try {
        policy = evaluatePackagePolicy(metadata, signature);
    } catch (error) {
        diagnostic?.record("policy-rejected", { error });
        return invalidResult(name, signature.keyId);
    }

    diagnostic?.step("verify-installed-content");
    const installRoot = getPackageInstallRoot(name, policy.type);
    let receiptValid = Object.hasOwn(metadata.content.files, "manifest.json");

    if (!await fs.exists(installRoot)) {
        return {
            name,
            version: metadata.version,
            archiveSha256: metadata.archive.sha256,
            packageType: policy.type,
            valid: false,
            trusted: signature.trusted,
            role: signature.role,
            keyId: signature.keyId,
            receiptValid,
            modifiedFiles: [],
            missingFiles: Object.keys(metadata.content.files).sort(),
            unexpectedFiles: []
        };
    }

    const modifiedFiles: string[] = [];
    const missingFiles: string[] = [];
    const unexpectedFiles: string[] = [];
    const expectedFiles = metadata.content.files;

    for (const [relativePath, expected] of Object.entries(expectedFiles)) {
        const absolutePath = path.join(installRoot, ...relativePath.split("/"));

        if (!await fs.exists(absolutePath)) {
            missingFiles.push(relativePath);
            continue;
        }

        const stat = await fs.stat(absolutePath) as Stats;

        if (!stat.isFile() || stat.size !== expected.size) {
            modifiedFiles.push(relativePath);
            continue;
        }

        const data = await fs.readFile(absolutePath);
        const actualSha256 = await sha256Hex(data);

        if (actualSha256 !== expected.sha256) {
            modifiedFiles.push(relativePath);
        } else if (relativePath === "manifest.json") {
            try {
                const text = new TextDecoder("utf-8", { fatal: true }).decode(data);
                parsePackageManifest(text, metadata);
            } catch (error) {
                receiptValid = false;
                diagnostic?.record("manifest-receipt-mismatch", { error });
            }
        }
    }

    const actualFiles = await collectInstalledFiles(fs, installRoot);

    for (const relativePath of actualFiles) {
        if (!Object.prototype.hasOwnProperty.call(expectedFiles, relativePath)) {
            unexpectedFiles.push(relativePath);
        }
    }

    modifiedFiles.sort();
    missingFiles.sort();
    unexpectedFiles.sort();

    return {
        name,
        version: metadata.version,
        archiveSha256: metadata.archive.sha256,
        packageType: policy.type,
        valid: receiptValid && modifiedFiles.length === 0 && missingFiles.length === 0 && unexpectedFiles.length === 0,
        trusted: signature.trusted,
        role: signature.role,
        keyId: signature.keyId,
        receiptValid,
        modifiedFiles,
        missingFiles,
        unexpectedFiles
    };
}

const textDecoder = new TextDecoder("utf-8", { fatal: true });

function normalizePackageRelativePath(value: string): string {
    if (!value || value.includes("\\") || value.includes("\0") || value.startsWith("/") || /^[A-Za-z]:/.test(value)) {
        throw new Error(`Invalid package file path: ${value}`);
    }

    let normalized = value;
    while (normalized.startsWith("./")) {
        normalized = normalized.slice(2);
    }

    const parts = normalized.split("/");
    if (!normalized || parts.some(part => !part || part === "." || part === "..")) {
        throw new Error(`Unsafe package file path: ${value}`);
    }

    return parts.join("/");
}

async function getVerifiedSystemPackageMetadata(fs: NodeFS, name: string): Promise<PackageMetadata> {
    const receiptPath = getPackageReceiptPath(name);
    if (!await fs.exists(receiptPath)) {
        throw new Error(`Package receipt does not exist: ${name}`);
    }

    let receipt: PackageReceipt;
    try {
        ({ receipt } = await readReceipt(fs, receiptPath, name));
    } catch (error) {
        if (error instanceof InstalledPackageSigningVersionError) throw error;
        throw new Error(`Invalid package receipt: ${name}`, { cause: error });
    }

    const metadata = receipt.package;
    if (metadata.name !== name) {
        throw new Error(`Package receipt name mismatch: expected ${name}, got ${metadata.name}`);
    }

    const signature = await verifyPackageSignature(metadata);
    const policy = evaluatePackagePolicy(metadata, signature);

    if (!policy.system || !signature.valid || !signature.trusted || signature.role !== "system") {
        throw new Error(`Package is not a trusted system package: ${name}`);
    }

    return metadata;
}

export async function readVerifiedSystemPackageFile(fs: NodeFS, name: string, file: string): Promise<Uint8Array> {
    const metadata = await getVerifiedSystemPackageMetadata(fs, name);
    const relativePath = normalizePackageRelativePath(file);
    const expected = metadata.content.files[relativePath];

    if (!expected) {
        throw new Error(`File is not part of the package: ${relativePath}`);
    }

    const installRoot = getPackageInstallRoot(name, "system");
    const absolutePath = path.join(installRoot, ...relativePath.split("/"));

    if (!await fs.exists(absolutePath)) {
        throw new Error(`Package file is missing: ${relativePath}`);
    }

    const data = await fs.readFile(absolutePath);

    if (data.byteLength !== expected.size) {
        throw new Error(`Package file size mismatch: ${relativePath}`);
    }

    const actualSha256 = await sha256Hex(data);
    if (actualSha256 !== expected.sha256) {
        throw new Error(`Package file integrity verification failed: ${relativePath}`);
    }

    return data;
}

export async function readVerifiedSystemPackageText(fs: NodeFS, name: string, file: string): Promise<string> {
    const data = await readVerifiedSystemPackageFile(fs, name, file);

    try {
        return textDecoder.decode(data);
    } catch {
        throw new Error(`Package file is not valid UTF-8: ${file}`);
    }
}
