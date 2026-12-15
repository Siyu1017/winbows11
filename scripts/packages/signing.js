import crypto from "node:crypto";

export function signData(data, privateKey) {
    const payload = Buffer.isBuffer(data) ? data : Buffer.from(data);
    return crypto.sign(null, payload, privateKey);
}

export function verifyData(data, signature, publicKey) {
    const payload = Buffer.isBuffer(data) ? data : Buffer.from(data);
    return crypto.verify(null, payload, publicKey, signature);
}
