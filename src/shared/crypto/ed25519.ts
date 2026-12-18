import * as ed25519 from "@noble/ed25519";
import { sha256, sha512 } from "@noble/hashes/sha2.js";

ed25519.hashes.sha512 = sha512;

const spkiPrefix = new Uint8Array([
    0x30, 0x2a,
    0x30, 0x05,
    0x06, 0x03, 0x2b, 0x65, 0x70,
    0x03, 0x21, 0x00
]);
const publicKeyLength = 32;
const signatureLength = 64;
const probeSpki = new Uint8Array([
    ...spkiPrefix,
    0xd7, 0x5a, 0x98, 0x01, 0x82, 0xb1, 0x0a, 0xb7,
    0xd5, 0x4b, 0xfe, 0xd3, 0xc9, 0x64, 0x07, 0x3a,
    0x0e, 0xe1, 0x72, 0xf3, 0xda, 0xa6, 0x23, 0x25,
    0xaf, 0x02, 0x1a, 0x68, 0xf7, 0x07, 0x51, 0x1a
]);

let nativeSupport: Promise<boolean> | null = null;

const nativeKeyCache = new Map<string, Promise<CryptoKey>>();
const rawKeyCache = new Map<string, Uint8Array>();

function getRawPublicKey(publicKeyPem: string): Uint8Array {
    const cached = rawKeyCache.get(publicKeyPem);
    if (cached) {
        return cached;
    }

    const raw = spkiToRaw(pemToSpki(publicKeyPem));
    rawKeyCache.set(publicKeyPem, raw);
    return raw;
}

function getNativePublicKey(publicKeyPem: string): Promise<CryptoKey> {
    const cached = nativeKeyCache.get(publicKeyPem);
    if (cached) {
        return cached;
    }

    const promise = (async () => {
        const spki = pemToSpki(publicKeyPem);
        return crypto.subtle.importKey("spki", toArrayBuffer(spki), { name: "Ed25519" }, false, ["verify"]);
    })();
    nativeKeyCache.set(publicKeyPem, promise);
    promise.catch(() => {
        if (nativeKeyCache.get(publicKeyPem) === promise) {
            nativeKeyCache.delete(publicKeyPem);
        }
    });

    return promise;
}

function decodeBase64(value: string): Uint8Array {
    let binary: string;

    try {
        binary = atob(value.replace(/\s+/g, ""));
    } catch {
        throw new Error("Invalid base64");
    }

    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }

    return bytes;
}

function validateSpki(spki: Uint8Array): void {
    if (spki.length !== spkiPrefix.length + publicKeyLength) {
        throw new Error("Invalid Ed25519 SPKI public key length");
    }

    for (let i = 0; i < spkiPrefix.length; i++) {
        if (spki[i] !== spkiPrefix[i]) {
            throw new Error("Invalid Ed25519 SPKI public key");
        }
    }
}

function toArrayBuffer(value: Uint8Array<ArrayBufferLike>): ArrayBuffer {
    const buffer = new ArrayBuffer(value.byteLength);
    new Uint8Array(buffer).set(value);
    return buffer;
}

export function pemToSpki(publicKeyPem: string): Uint8Array {
    if (typeof publicKeyPem !== "string") {
        throw new TypeError("Ed25519 public key must be a PEM string");
    }

    const match = publicKeyPem.trim().match(/^-----BEGIN PUBLIC KEY-----\s*([\s\S]*?)\s*-----END PUBLIC KEY-----$/);
    if (!match) {
        throw new Error("Invalid Ed25519 public key PEM");
    }

    const spki = decodeBase64(match[1]);
    validateSpki(spki);

    return spki;
}

function spkiToRaw(spki: Uint8Array): Uint8Array {
    validateSpki(spki);
    return spki.slice(spkiPrefix.length);
}

async function supportsNativeEd25519(): Promise<boolean> {
    if (nativeSupport) {
        return nativeSupport;
    }

    nativeSupport = (async () => {
        if (!globalThis.crypto?.subtle) {
            return false;
        }

        try {
            await crypto.subtle.importKey("spki", probeSpki, { name: "Ed25519" }, false, ["verify"]);
            return true;
        } catch {
            return false;
        }
    })();

    return nativeSupport;
}

export interface Ed25519VerificationTrace {
    backend?: "webcrypto" | "noble";
    step?: "key-import" | "verify";
}

export async function verifyEd25519(
    publicKeyPem: string,
    signature: Uint8Array,
    data: Uint8Array,
    trace?: Ed25519VerificationTrace
): Promise<boolean> {
    if (!(signature instanceof Uint8Array)) {
        throw new TypeError("Ed25519 signature must be a Uint8Array");
    }

    if (!(data instanceof Uint8Array)) {
        throw new TypeError("Ed25519 data must be a Uint8Array");
    }

    if (signature.length !== signatureLength) {
        throw new Error("Invalid Ed25519 signature length");
    }

    if (await supportsNativeEd25519()) {
        if (trace) Object.assign(trace, { backend: "webcrypto", step: "key-import" });
        const key = await getNativePublicKey(publicKeyPem);
        if (trace) trace.step = "verify";
        return crypto.subtle.verify({ name: "Ed25519" }, key, toArrayBuffer(signature), toArrayBuffer(data));
    }

    if (trace) Object.assign(trace, { backend: "noble", step: "key-import" });
    const key = getRawPublicKey(publicKeyPem);
    if (trace) trace.step = "verify";
    return ed25519.verify(signature, data, key, { zip215: false });
}
