import crypto from "node:crypto";
import fs from "node:fs/promises";
import { createSystemCatalogPayloadBytes, SYSTEM_CATALOG_KEY_ID, SYSTEM_CATALOG_SCHEMA_VERSION, MIN_SYSTEM_CATALOG_SEQUENCE } from "../../src/shared/packages/catalog-payload.js";
import { SYSTEM_CATALOG_PUBLIC_KEY } from "../../src/shared/packages/catalog-key.js";
import { comparePackageStrings, decodePackageSignature } from "../../src/shared/packages/signing-payload.js";

export function verifySystemCatalog(catalog, publicKey = SYSTEM_CATALOG_PUBLIC_KEY) {
    const payload = createSystemCatalogPayloadBytes(catalog);
    let signature;
    try { if (typeof catalog.signature === "string") signature = decodePackageSignature(catalog.signature); } catch { /* rejected below */ }
    if (signature?.length !== 64 || !crypto.verify(null, payload, publicKey, signature)) {
        throw new Error("Official catalog signature is invalid");
    }
    return payload;
}

export function hashBytes(bytes) {
    return crypto.createHash("sha256").update(bytes).digest("hex");
}

export async function readCatalogIdentity(file, publicKey = SYSTEM_CATALOG_PUBLIC_KEY) {
    const bytes = await fs.readFile(file);
    const catalog = JSON.parse(bytes.toString("utf8"));
    const payload = verifySystemCatalog(catalog, publicKey);
    if (catalog.releaseSequence < MIN_SYSTEM_CATALOG_SEQUENCE) throw new Error("Official catalog is below the client release floor");
    return {
        catalog_release_sequence: catalog.releaseSequence,
        catalog_fingerprint: hashBytes(payload),
        catalog_sha256: hashBytes(bytes)
    };
}

function createSignedCatalog(packages, sequence, privateKey, publicKey) {
    if (!privateKey) throw new Error("Catalog signing key is required to publish a changed official catalog");
    const trustedPublicKey = publicKey?.type === "public" ? publicKey : crypto.createPublicKey(publicKey);
    const sameKey = crypto.createPublicKey(privateKey).export({ type: "spki", format: "der" })
        .equals(trustedPublicKey.export({ type: "spki", format: "der" }));
    if (!sameKey) throw new Error("Catalog signing private key does not match the pinned catalog public key");
    const catalog = { schemaVersion: SYSTEM_CATALOG_SCHEMA_VERSION, keyId: SYSTEM_CATALOG_KEY_ID, releaseSequence: sequence,
        generatedAt: new Date().toISOString(), packages: [...packages].sort((a, b) => comparePackageStrings(a.name, b.name)) };
    return { ...catalog, signature: crypto.sign(null, createSystemCatalogPayloadBytes(catalog), privateKey).toString("base64") };
}

/** Used only for a new local release history while holding its release lock. */
export function signInitialSystemCatalog(packages, privateKey, publicKey) {
    return createSignedCatalog(packages, MIN_SYSTEM_CATALOG_SEQUENCE, privateKey, publicKey);
}

/** Re-sign only the working catalog, preserving its existing sequence. */
export function signLocalSystemCatalog(packages, privateKey, previous, publicKey = SYSTEM_CATALOG_PUBLIC_KEY) {
    const payload = verifySystemCatalog(previous, publicKey);
    if (previous.releaseSequence < MIN_SYSTEM_CATALOG_SEQUENCE) throw new Error("Local catalog is below the client release floor");
    if (Buffer.from(payload).equals(Buffer.from(createSystemCatalogPayloadBytes({ ...previous, packages })))) return previous;
    return createSignedCatalog(packages, previous.releaseSequence, privateKey, publicKey);
}

/** Official release signing. Its caller must hold the local release lock and supply verified history. */
export function signSystemCatalog(packages, privateKey, previous, publicKey = SYSTEM_CATALOG_PUBLIC_KEY) {
    if (!previous) throw new Error("Official catalog release history is required");
    const previousPayload = verifySystemCatalog(previous, publicKey);
    const sorted = [...packages].sort((a, b) => comparePackageStrings(a.name, b.name));
    const candidate = { ...previous, packages: sorted };
    const unchanged = Buffer.from(previousPayload).equals(Buffer.from(createSystemCatalogPayloadBytes(candidate)));
    if (unchanged) {
        if (previous.releaseSequence < MIN_SYSTEM_CATALOG_SEQUENCE) throw new Error("Unchanged catalog is below the client release floor");
        return previous;
    }
    const sequence = previous.releaseSequence + 1;
    if (!Number.isSafeInteger(sequence) || sequence < MIN_SYSTEM_CATALOG_SEQUENCE) throw new Error("Next catalog sequence is invalid or below the client release floor");
    return createSignedCatalog(sorted, sequence, privateKey, publicKey);
}
