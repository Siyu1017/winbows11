import { CURRENT_PACKAGE_SIGNING_PAYLOAD_VERSION, createPackageSigningPayloadBytes, decodePackageSignature } from "../../src/shared/packages/signing-payload.js";
import { signData, verifyData } from "./signing.js";

export function signPackage(metadata, privateKey, keyId) {
    const unsignedMetadata = { ...metadata };
    delete unsignedMetadata.signature;
    const payload = createPackageSigningPayloadBytes(unsignedMetadata);
    const signature = signData(payload, privateKey);

    return {
        algorithm: "Ed25519",
        payloadVersion: CURRENT_PACKAGE_SIGNING_PAYLOAD_VERSION,
        keyId,
        value: signature.toString("base64")
    };
}

export function verifyPackage(metadata, publicKey) {
    const signature = metadata.signature;

    if (!signature) return false;
    if (signature.algorithm !== "Ed25519") return false;
    if (typeof signature.value !== "string") return false;

    let payload, signatureBytes;
    try {
        payload = createPackageSigningPayloadBytes(metadata);
        signatureBytes = decodePackageSignature(signature.value);
    } catch {
        return false;
    }
    return signatureBytes.length === 64 && verifyData(payload, signatureBytes, publicKey);
}
