import fs from "node:fs";
import crypto from "node:crypto";
import { OFFICIAL_SYSTEM_PACKAGE_PUBLIC_KEY, SYSTEM_PACKAGE_PUBLIC_KEY } from "../../src/shared/packages/system-key.js";
import { OFFICIAL_SYSTEM_CATALOG_PUBLIC_KEY, SYSTEM_CATALOG_PUBLIC_KEY } from "../../src/shared/packages/catalog-key.js";

function publicKey(value) {
    if (typeof value !== "string" || !value.trim().startsWith("-----BEGIN PUBLIC KEY-----")) throw new Error("Expected an Ed25519 public PEM key");
    const key = crypto.createPublicKey(value);
    if (key.asymmetricKeyType !== "ed25519") throw new Error("Expected an Ed25519 public key");
    return key;
}

export function keyFingerprint(value) {
    const key = typeof value === "string" ? publicKey(value) : value;
    return crypto.createHash("sha256").update(key.export({ type: "spki", format: "der" })).digest("hex");
}

export function trustFingerprints(keys) {
    return { systemKeyFingerprint: keyFingerprint(keys.packagePublicKey), catalogKeyFingerprint: keyFingerprint(keys.catalogPublicKey) };
}

export const officialPublicKeys = Object.freeze({
    packagePublicKey: OFFICIAL_SYSTEM_PACKAGE_PUBLIC_KEY,
    catalogPublicKey: OFFICIAL_SYSTEM_CATALOG_PUBLIC_KEY
});

export function readPublicKeys() {
    const keys = { packagePublicKey: SYSTEM_PACKAGE_PUBLIC_KEY, catalogPublicKey: SYSTEM_CATALOG_PUBLIC_KEY };
    if (keyFingerprint(keys.packagePublicKey) === keyFingerprint(keys.catalogPublicKey)) throw new Error("System and catalog signing keys must be independent");
    return Object.freeze(keys);
}

export function requireBootstrapKeys() {
    const keys = readPublicKeys();
    const pins = Object.values(officialPublicKeys).map(keyFingerprint);
    if (Object.values(keys).some(key => pins.includes(keyFingerprint(key)))) {
        throw new Error("Bootstrap requires two independent development public keys in the source files");
    }
    return keys;
}

export function requireOfficialPins() {
    const keys = readPublicKeys();
    for (const [name, pin] of Object.entries(officialPublicKeys)) {
        if (keyFingerprint(keys[name]) !== keyFingerprint(pin)) throw new Error("Official public key pin mismatch: " + name);
    }
    return keys;
}

export function readPrivateKey(file, expectedPublicKey, { optional = false } = {}) {
    let pem;
    try { pem = fs.readFileSync(file, "utf8"); }
    catch (error) { if (optional && error.code === "ENOENT") return undefined; throw error; }
    const key = crypto.createPrivateKey(pem);
    if (key.asymmetricKeyType !== "ed25519" || keyFingerprint(crypto.createPublicKey(key)) !== keyFingerprint(expectedPublicKey)) {
        throw new Error(`Signing private key does not match its configured public key: ${file}`);
    }
    return key;
}
