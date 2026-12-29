import { assertPackageSigningPayloadVersion, createPackageSigningPayloadBytes, CURRENT_PACKAGE_SIGNING_PAYLOAD_VERSION, decodePackageSignature } from "../../shared/packages/signing-payload.js";
import { parsePackageLocales } from "../../shared/packages/locales.js";
import { TRUSTED_PACKAGE_KEYS } from "./trustedKeys";
import { PACKAGE_NAME_RE, VERSION_RE, SHA256_RE, COMMAND_RE, PROTOCOL_RE, PACKAGE_TYPES, SYSTEM_PACKAGE_PREFIX, isSystemPackage } from "../../shared/packages/constants";
import type { AppType, PackageMetadata, PackageSignatureResult, PackageTrustRole, PackageType } from "./types";
import { pemToSpki, verifyEd25519, type Ed25519VerificationTrace } from "../../shared/crypto/ed25519";
import { sha256 } from "@noble/hashes/sha2.js";

/** An individual release failed validation. Callers must still reject the release. */
export class PackageReleaseError extends Error {}

export interface PackagePolicy {
    type: PackageType;
    system: boolean;
}

function isObject(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function validateStringList(value: unknown, field: string, pattern: RegExp): void {
    if (value === undefined) return;
    if (!Array.isArray(value)) {
        throw new PackageReleaseError(`Package metadata ${field} must be an array`);
    }

    const seen = new Set<string>();
    for (const item of value) {
        if (typeof item !== "string" || !pattern.test(item)) {
            throw new PackageReleaseError(`Package metadata contains an invalid ${field} entry`);
        }
        if (seen.has(item)) {
            throw new PackageReleaseError(`Package metadata contains a duplicate ${field} entry: ${item}`);
        }

        seen.add(item);
    }
}

function validateContentPath(name: string): void {
    if (!name || name.includes("\\") || name.includes("\0") || name.startsWith("/") || /^[A-Za-z]:/.test(name)) {
        throw new PackageReleaseError(`Package content contains an invalid path: ${name}`);
    }

    const parts = name.split("/");
    if (parts.some(part => !part || part === "." || part === "..")) {
        throw new PackageReleaseError(`Package content contains an unsafe path: ${name}`);
    }
}

export function parsePackageMetadata(value: unknown): PackageMetadata {
    if (!isObject(value)) {
        throw new PackageReleaseError("Package metadata must be an object");
    }

    if (value.signature !== undefined) {
        if (!isObject(value.signature)) throw new PackageReleaseError("Package signature metadata must be an object");
        assertPackageSigningPayloadVersion(value.signature);
        if (value.signature.algorithm !== "Ed25519") throw new PackageReleaseError("Package signature metadata has a missing or unsupported algorithm");
        if (typeof value.signature.keyId !== "string") throw new PackageReleaseError("Package signature metadata has a missing or invalid key ID");
        if (typeof value.signature.value !== "string") throw new PackageReleaseError("Package signature metadata has a missing or invalid value");
    }

    if (value.schemaVersion !== 1) {
        throw new PackageReleaseError("Unsupported package metadata schema version");
    }

    if (typeof value.name !== "string" || !PACKAGE_NAME_RE.test(value.name)) {
        throw new PackageReleaseError("Package metadata contains an invalid name");
    }

    if (typeof value.displayName !== "string" || !value.displayName.trim()) {
        throw new PackageReleaseError("Package metadata contains an invalid displayName");
    }

    if (typeof value.version !== "string" || !VERSION_RE.test(value.version)) {
        throw new PackageReleaseError("Package metadata contains an invalid version");
    }

    if (typeof value.description !== "string") {
        throw new PackageReleaseError("Package metadata description must be a string");
    }

    if (typeof value.author !== "string" || !value.author.trim()) {
        throw new PackageReleaseError("Package metadata contains an invalid author");
    }

    if (typeof value.type !== "string" || !PACKAGE_TYPES.has(value.type as AppType)) {
        throw new PackageReleaseError("Unsupported package type in metadata");
    }

    if (typeof value.entry !== "string" || typeof value.icon !== "string") {
        throw new PackageReleaseError("Package metadata contains invalid entry or icon paths");
    }

    validateStringList(value.commands, "commands", COMMAND_RE);
    validateStringList(value.protocols, "protocols", PROTOCOL_RE);

    if (!isObject(value.archive)) {
        throw new PackageReleaseError("Package archive metadata is required");
    }

    if (typeof value.archive.file !== "string" || !value.archive.file) {
        throw new PackageReleaseError("Package archive file is missing");
    }

    if (!Number.isSafeInteger(value.archive.size) || (value.archive.size as number) < 0) {
        throw new PackageReleaseError("Package archive size is invalid");
    }

    if (typeof value.archive.sha256 !== "string" || !SHA256_RE.test(value.archive.sha256)) {
        throw new PackageReleaseError("Package archive SHA-256 is invalid");
    }

    if (!isObject(value.content) || !isObject(value.content.files)) {
        throw new PackageReleaseError("Package content metadata is required");
    }

    const contentFiles = Object.entries(value.content.files);
    if (contentFiles.length === 0) {
        throw new PackageReleaseError("Package content files cannot be empty");
    }

    for (const [name, file] of contentFiles) {
        validateContentPath(name);

        if (!isObject(file)) {
            throw new PackageReleaseError(`Package content metadata is invalid: ${name}`);
        }

        if (!Number.isSafeInteger(file.size) || (file.size as number) < 0) {
            throw new PackageReleaseError(`Package content size is invalid: ${name}`);
        }

        if (typeof file.sha256 !== "string" || !SHA256_RE.test(file.sha256)) {
            throw new PackageReleaseError(`Package content SHA-256 is invalid: ${name}`);
        }
    }

    for (const file of Object.values(parsePackageLocales(value.locales) ?? {})) {
        if (!Object.hasOwn(value.content.files, file)) {
            throw new PackageReleaseError(`Locale resource is missing from package content metadata: ${file}`);
        }
    }

    return value as unknown as PackageMetadata;
}

export async function verifyPackageSignature(metadata: PackageMetadata): Promise<PackageSignatureResult> {
    const signature = metadata.signature;
    const diagnostics: PackageSignatureResult["diagnostics"] = { reason: null };
    const result = (status: PackageSignatureResult["status"], role: PackageTrustRole | null = null): PackageSignatureResult => ({
        status, valid: status === "valid", trusted: status === "valid", keyId: signature?.keyId ?? null, role, diagnostics
    });
    if (!signature) {
        diagnostics.reason = "missing-signature";
        return result("unsigned");
    }

    try {
        assertPackageSigningPayloadVersion(signature);
        diagnostics.payloadVersion = CURRENT_PACKAGE_SIGNING_PAYLOAD_VERSION;
    } catch (error) {
        diagnostics.reason = "unsupported-payload-version";
        diagnostics.error = error;
        return result("invalid");
    }

    const trustedKey = Object.hasOwn(TRUSTED_PACKAGE_KEYS, signature.keyId)
        ? TRUSTED_PACKAGE_KEYS[signature.keyId as keyof typeof TRUSTED_PACKAGE_KEYS]
        : undefined;
    if (!trustedKey) {
        diagnostics.reason = "unknown-key";
        return result("unknown-key");
    }

    diagnostics.trustedKeyRole = trustedKey.role;
    if (signature.algorithm !== "Ed25519" || trustedKey.algorithm !== "Ed25519") {
        diagnostics.reason = "unsupported-algorithm";
        return result("unsupported-algorithm");
    }
    diagnostics.algorithm = "Ed25519";

    let payload: Uint8Array;
    try {
        payload = createPackageSigningPayloadBytes(metadata);
        diagnostics.payloadBytes = payload.byteLength;
    } catch {
        diagnostics.reason = "payload-construction-failed";
        return result("invalid");
    }

    let signatureBytes: Uint8Array;
    try {
        signatureBytes = decodePackageSignature(signature.value);
        diagnostics.signatureBytes = signatureBytes.byteLength;
    } catch {
        diagnostics.reason = "invalid-base64";
        return result("invalid");
    }

    const trace: Ed25519VerificationTrace = {};
    try {
        const valid = await verifyEd25519(trustedKey.publicKeyPem, signatureBytes, payload, trace);
        diagnostics.backend = trace.backend;
        if (valid) return result("valid", trustedKey.role);
        diagnostics.reason = "signature-mismatch";
    } catch (error) {
        diagnostics.backend = trace.backend;
        diagnostics.reason = signatureBytes.byteLength !== 64 ? "invalid-signature-length" :
            trace.step === "key-import" ? "key-import-failed" : "verifier-error";
        diagnostics.error = error;
    }

    // Fingerprints allow a maintainer to compare the inputs with the published
    // build. A cryptographic mismatch alone cannot identify which input differs.
    try {
        diagnostics.payloadSha256 = await sha256Hex(payload);
        diagnostics.keyFingerprint = await sha256Hex(pemToSpki(trustedKey.publicKeyPem));
    } catch {
        // Fingerprinting is diagnostic only.
    }
    return result("invalid");
}

export async function sha256Hex(data: ArrayBuffer | Uint8Array): Promise<string> {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    const digest = sha256(bytes);
    return Array.from(new Uint8Array(digest)).map(byte => byte.toString(16).padStart(2, "0")).join("");
}

export function evaluatePackagePolicy(metadata: PackageMetadata, signature: PackageSignatureResult): PackagePolicy {
    const systemNamespace = isSystemPackage(metadata.name);
    const systemSignature = signature.valid && signature.trusted && signature.role === "system";

    if (systemNamespace && !systemSignature) {
        throw new PackageReleaseError(`System package requires a trusted system signature: ${metadata.name}`);
    }

    if (systemSignature && !systemNamespace) {
        throw new PackageReleaseError(`System-signed package must use the ${SYSTEM_PACKAGE_PREFIX} namespace: ${metadata.name}`);
    }
    return {
        type: systemNamespace ? "system" : "application",
        system: systemNamespace
    };
}
