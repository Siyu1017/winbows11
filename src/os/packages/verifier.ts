import type { NodeFS, Stats } from "../fs/nodeFs";
import path from "../fs/path";
import { getPackageInstallRoot, getPackageReceiptPath } from "./installer";
import { evaluatePackagePolicy, parsePackageMetadata, sha256Hex, verifyPackageSignature } from "./verification";
import type { InstalledPackageVerification, PackageMetadata, PackageReceipt, PackageTrustRole, PackageType } from "./types";
import { PackageOperation } from "./packageDiagnostics";

function isObject(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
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

async function readReceipt(fs: NodeFS, receiptPath: string): Promise<PackageReceipt> {
    const raw = await fs.readFile(receiptPath, "utf8");
    let value: unknown;
    try {
        value = JSON.parse(raw);
    } catch {
        throw new Error("Package receipt contains invalid JSON");
    }
    return parseReceipt(value);
}

export interface VerifiedPackageIdentity {
    metadata: PackageMetadata;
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

    let receipt: PackageReceipt;

    try {
        receipt = await readReceipt(fs, receiptPath);
    } catch (error) {
        throw new Error(`Invalid package receipt: ${name}`, { cause: error });
    }

    const metadata = receipt.package;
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
        receipt = await readReceipt(fs, receiptPath);
    } catch (error) {
        diagnostic?.record("receipt-invalid", { error });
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
    const receiptValid = true;

    if (!await fs.exists(installRoot)) {
        return {
            name,
            version: metadata.version,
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
        receipt = await readReceipt(fs, receiptPath);
    } catch (error) {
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
