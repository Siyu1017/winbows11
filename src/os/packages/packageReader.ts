import type { NodeFS } from "../fs/nodeFs";
import path from "../fs/path";
import { getPackageInstallRoot, getPackageReceiptPath } from "./installer";
import { sha256Hex } from "./verification";
import { getVerifiedPackageIdentity } from "./verifier";
import { parsePackageManifest } from "./packageManifest";
import type { PackageMetadata, PackageTrustRole, PackageType } from "./types";

const textDecoder = new TextDecoder("utf-8", { fatal: true });
const verifiedReaders = new WeakSet<PackageReader>();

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

export class PackageReader {
    readonly name: string;
    readonly packageType: PackageType;
    readonly metadata: PackageMetadata;
    readonly root: string;
    readonly trusted: boolean;
    readonly role: PackageTrustRole | null;
    readonly keyId: string | null;
    private readonly receiptSource: string;

    private constructor(
        private readonly fs: NodeFS,
        identity: Awaited<ReturnType<typeof getVerifiedPackageIdentity>>
    ) {
        this.name = identity.metadata.name;
        this.packageType = identity.packageType;
        this.metadata = identity.metadata;
        this.root = getPackageInstallRoot(this.name, this.packageType);
        this.trusted = identity.trusted;
        this.role = identity.role;
        this.keyId = identity.keyId;
        this.receiptSource = identity.receiptSource;
    }

    static async open(fs: NodeFS, name: string): Promise<PackageReader> {
        const identity = await getVerifiedPackageIdentity(fs, name);
        const reader = new PackageReader(fs, identity);
        // The signed file table authenticates manifest.json, including launch
        // fields which are not individually included in the signing payload.
        try {
            parsePackageManifest(await reader.readText("manifest.json"), reader.metadata);
        } catch (error) {
            throw new Error(`Invalid installed package manifest or receipt: ${name}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
        }
        // A reader is a snapshot of the verified receipt. Do not allow callers
        // to change its file table or redirect reads after verification.
        for (const file of Object.values(reader.metadata.content.files)) Object.freeze(file);
        Object.freeze(reader.metadata.content.files);
        Object.freeze(reader.metadata.content);
        Object.freeze(reader.metadata.archive);
        if (reader.metadata.signature) Object.freeze(reader.metadata.signature);
        if (reader.metadata.commands) Object.freeze(reader.metadata.commands);
        if (reader.metadata.protocols) Object.freeze(reader.metadata.protocols);
        if (reader.metadata.locales) Object.freeze(reader.metadata.locales);
        Object.freeze(reader.metadata);
        Object.freeze(reader);
        verifiedReaders.add(reader);
        return reader;
    }

    static isVerified(reader: PackageReader): boolean {
        return verifiedReaders.has(reader);
    }

    static async openSystem(fs: NodeFS, name: string): Promise<PackageReader> {
        const reader = await PackageReader.open(fs, name);

        if (reader.packageType !== "system" || !reader.trusted || reader.role !== "system") {
            throw new Error(`Package is not a trusted system package: ${name}`);
        }

        return reader;
    }

    resolve(file: string): string {
        const relativePath = normalizePackageRelativePath(file);
        return path.join(this.root, ...relativePath.split("/"));
    }

    /** Refuse new execution reads from a package whose verified receipt changed. */
    async assertCurrentReceipt(): Promise<void> {
        const receiptPath = getPackageReceiptPath(this.name);
        if (!await this.fs.exists(receiptPath) || await this.fs.readFile(receiptPath, "utf8") !== this.receiptSource) {
            throw new Error(`Package receipt changed or is missing since verification: ${this.name}`);
        }
    }

    async readFile(file: string): Promise<Uint8Array> {
        const relativePath = normalizePackageRelativePath(file);
        const files = this.metadata.content.files;
        const expected = Object.hasOwn(files, relativePath) ? files[relativePath] : undefined;

        if (!expected) {
            throw new Error(`File is not part of the package ${this.name}: ${relativePath}`);
        }

        const absolutePath = path.join(this.root, ...relativePath.split("/"));
        if (!await this.fs.exists(absolutePath)) {
            throw new Error(`Package file is missing: ${this.name}/${relativePath}`);
        }

        const data = await this.fs.readFile(absolutePath);
        if (data.byteLength !== expected.size) {
            throw new Error(`Package file size mismatch: ${this.name}/${relativePath}
expected: ${expected.size}
actual:   ${data.byteLength}`);
        }

        const actualSha256 = await sha256Hex(data);
        if (actualSha256 !== expected.sha256) {
            throw new Error(`Package file integrity verification failed: ${this.name}/${relativePath}
expected: ${expected.sha256}
actual:   ${actualSha256}`);
        }

        return data;
    }

    async readText(file: string): Promise<string> {
        const data = await this.readFile(file);

        try {
            return textDecoder.decode(data);
        } catch {
            throw new Error(`Package file is not valid UTF-8: ${file}`);
        }
    }
}
