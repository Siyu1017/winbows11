export type PackageType = "system" | "application";
export type AppType = "gui-app" | "cli-app";
export type PackageTrustRole = "system" | "publisher";
export type PackageSignatureStatus = "unsigned" | "valid" | "invalid" | "unknown-key" | "unsupported-algorithm";
export type PackageIntegrityReason = "invalid-expected-hash" | "hash-mismatch" | null;

export interface PackageFileAssociation {
    extensions: string[];
    command: string;
}

export interface PackageManifest {
    schemaVersion: number;
    name: string;
    displayName: string;
    version: string;
    description: string;
    author: string;
    type: AppType;
    entry: string;
    icon: string;
    commands?: string[];
    protocols?: string[];
    fileAssociations?: PackageFileAssociation[];
    locales?: Record<string, string>;
}

export interface PackageArchiveMetadata {
    file: string;
    size: number;
    sha256: string;
}

export interface PackageSignature {
    algorithm: "Ed25519";
    payloadVersion: 2;
    keyId: string;
    value: string;
}

export interface PackageTrust {
    signed: boolean;
    trusted: boolean;
    role: PackageTrustRole | null;
    keyId: string | null;
}

export interface PackageIntegrity {
    valid: boolean;
    expected: string | null;
    actual: string | null;
    reason: PackageIntegrityReason;
}

export interface LoadedPackage {
    metadata: PackageMetadata;
    manifest: PackageManifest;
    files: Map<string, Uint8Array>;
    archive: ArrayBuffer;
    packageType: PackageType;
    trust: PackageTrust;
    integrity: PackageIntegrity;
}

export interface InstalledPackage {
    name: string;
    displayName: string;
    version: string;
    packageType: PackageType;
    path: string;
    manifest: PackageManifest;
    trust: PackageTrust;
}

export interface TrustedPackageKey {
    role: PackageTrustRole;
    algorithm: "Ed25519";
    publicKeyPem: string;
}

export interface PackageSignatureResult {
    status: PackageSignatureStatus;
    valid: boolean;
    trusted: boolean;
    keyId: string | null;
    role: PackageTrustRole | null;
    diagnostics: {
        reason: "missing-signature" | "unknown-key" | "unsupported-algorithm" | "unsupported-payload-version" | "payload-construction-failed" |
            "invalid-base64" | "invalid-signature-length" | "key-import-failed" | "verifier-error" |
            "signature-mismatch" | null;
        algorithm?: "Ed25519";
        payloadVersion?: 2;
        trustedKeyRole?: PackageTrustRole;
        backend?: "webcrypto" | "noble";
        signatureBytes?: number;
        payloadBytes?: number;
        payloadSha256?: string;
        keyFingerprint?: string;
        error?: unknown;
    };
}

export interface PackageRegistryEntry {
    name: string;
    displayName: string;
    version: string;
    installedAt: string;
    updatedAt: string;
}

export interface PackageRegistryData {
    schemaVersion: 1;
    packages: Record<string, PackageRegistryEntry>;
    removedSystemPackages?: string[];
}

export interface PackageRelease {
    name: string;
    version: string;
    archiveSha256: string;
    packageType: PackageType;
    /** Present on authenticated official releases. */
    archiveUrl?: string;
}

export interface PackageRegistration {
    name: string;
    displayName: string;
    version: string;
}

export interface PackageContentFileMetadata {
    size: number;
    sha256: string;
}

export interface PackageContentMetadata {
    files: Record<string, PackageContentFileMetadata>;
}

export interface PackageMetadata extends PackageManifest {
    archive: PackageArchiveMetadata;
    content: PackageContentMetadata;
    signature?: PackageSignature;
}

export interface PackageReceipt {
    schemaVersion: 1;
    package: PackageMetadata;
}

export interface InstalledPackageVerification {
    name: string;
    version: string | null;
    archiveSha256: string | null;
    packageType: PackageType | null;
    valid: boolean;
    trusted: boolean;
    role: PackageTrustRole | null;
    keyId: string | null;
    receiptValid: boolean;
    modifiedFiles: string[];
    missingFiles: string[];
    unexpectedFiles: string[];
}

export type PackageInstallStage = "metadata" | "download" | "verify" | "extract" | "write" | "commit" | "complete";

export interface PackageInstallProgress {
    stage: PackageInstallStage;
    progress: number;
    packageName?: string;
    detail?: string;
}

export type PackageInstallProgressHandler = (progress: PackageInstallProgress) => void;
