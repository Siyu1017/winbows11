import type { NodeFS } from "../fs/nodeFs";
import path from "../fs/path";
import { getPackageInstallRoot } from "./installer";
import { sha256Hex } from "./verification";
import { getVerifiedPackageIdentity } from "./verifier";
import type { PackageMetadata, PackageTrustRole, PackageType } from "./types";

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

export class PackageReader {
    readonly name: string;
    readonly packageType: PackageType;
    readonly metadata: PackageMetadata;
    readonly root: string;
    readonly trusted: boolean;
    readonly role: PackageTrustRole | null;
    readonly keyId: string | null;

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
    }

    static async open(fs: NodeFS, name: string): Promise<PackageReader> {
        const identity = await getVerifiedPackageIdentity(fs, name);
        return new PackageReader(fs, identity);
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

    async readFile(file: string): Promise<Uint8Array> {
        const relativePath = normalizePackageRelativePath(file);
        const expected = this.metadata.content.files[relativePath];

        if (!expected) {
            throw new Error(`File is not part of the package: ${relativePath}`);
        }

        const absolutePath = path.join(this.root, ...relativePath.split("/"));
        if (!await this.fs.exists(absolutePath)) {
            throw new Error(`Package file is missing: ${relativePath}`);
        }

        const data = await this.fs.readFile(absolutePath);
        if (data.byteLength !== expected.size) {
            throw new Error(`Package file size mismatch: ${relativePath}
expected: ${expected.size}
actual:   ${data.byteLength}`);
        }

        const actualSha256 = await sha256Hex(data);
        if (actualSha256 !== expected.sha256) {
            throw new Error(`Package file integrity verification failed: ${relativePath}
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
