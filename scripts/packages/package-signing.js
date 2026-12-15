import { createPackageSigningPayload } from "../../src/shared/packages/signing-payload.js";
import { signData, verifyData } from "./signing.js";

export function signPackage(metadata, privateKey, keyId) {
    const payload = createPackageSigningPayload(metadata);
    const signature = signData(payload, privateKey);

    return {
        algorithm: "Ed25519",
        keyId,
        value: signature.toString("base64")
    };
}

export function verifyPackage(metadata, publicKey) {
    const signature = metadata.signature;

    if (!signature) return false;
    if (signature.algorithm !== "Ed25519") return false;
    if (typeof signature.value !== "string") return false;

    return verifyData(
        createPackageSigningPayload(metadata),
        Buffer.from(signature.value, "base64"),
        publicKey
    );
}
