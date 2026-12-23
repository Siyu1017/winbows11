import { SHA256_RE, COMMAND_RE, PROTOCOL_RE } from "./constants.js";
import { parsePackageLocales } from "./locales.js";

export const CURRENT_PACKAGE_SIGNING_PAYLOAD_VERSION = 2;

/** Compare strings lexicographically by their UTF-16 code units, without collation or normalization. */
export function comparePackageStrings(a, b) {
    return a < b ? -1 : a > b ? 1 : 0;
}

export class UnsupportedPackageSigningPayloadVersionError extends Error {
    constructor(version) {
        super(version === undefined
            ? "Missing package signature payload version; expected version 2"
            : "Unsupported package signature payload version; expected version 2");
        this.name = "UnsupportedPackageSigningPayloadVersionError";
    }
}

export function assertPackageSigningPayloadVersion(signature) {
    const version = signature && Object.hasOwn(signature, "payloadVersion") ? signature.payloadVersion : undefined;
    if (version !== CURRENT_PACKAGE_SIGNING_PAYLOAD_VERSION) {
        throw new UnsupportedPackageSigningPayloadVersionError(version);
    }
}

function normalizeStringList(value, field, pattern) {
    if (value === undefined) return [];
    if (!Array.isArray(value)) {
        throw new TypeError(`Package ${field} must be an array`);
    }

    const seen = new Set();
    for (const item of value) {
        if (typeof item !== "string" || !pattern.test(item)) {
            throw new TypeError(`Invalid package ${field} entry: ${String(item)}`);
        }
        if (seen.has(item)) {
            throw new TypeError(`Duplicate package ${field} entry: ${item}`);
        }

        seen.add(item);
    }

    return [...value].sort(comparePackageStrings);
}

export function createPackageSigningPayload(metadata) {
    if (!metadata || typeof metadata !== "object") {
        throw new TypeError("Package metadata must be an object");
    }

    if (metadata.signature !== undefined) assertPackageSigningPayloadVersion(metadata.signature);

    if (typeof metadata.name !== "string" || !metadata.name) {
        throw new TypeError("Package name is required");
    }

    if (typeof metadata.version !== "string" || !metadata.version) {
        throw new TypeError("Package version is required");
    }

    const archiveSha256 = metadata.archive?.sha256;
    if (typeof archiveSha256 !== "string" || !SHA256_RE.test(archiveSha256)) {
        throw new TypeError("Package archive SHA-256 must be 64 lowercase hexadecimal characters");
    }

    const files = metadata.content?.files;
    if (!files || typeof files !== "object" || Array.isArray(files)) {
        throw new TypeError("Package content files are required");
    }

    const fileEntries = Object.entries(files).sort(([a], [b]) => comparePackageStrings(a, b));
    if (fileEntries.length === 0) {
        throw new TypeError("Package content files cannot be empty");
    }

    const fileLines = fileEntries.map(([name, file]) => {
        if (!file || typeof file !== "object" || Array.isArray(file)) {
            throw new TypeError(`Invalid package content file metadata: ${name}`);
        }

        if (!Number.isSafeInteger(file.size) || file.size < 0) {
            throw new TypeError(`Invalid package content file size: ${name}`);
        }

        if (typeof file.sha256 !== "string" || !SHA256_RE.test(file.sha256)) {
            throw new TypeError(`Invalid package content file SHA-256: ${name}`);
        }

        return `${name}:${file.size}:${file.sha256}`;
    });

    const commands = normalizeStringList(metadata.commands, "commands", COMMAND_RE);
    const protocols = normalizeStringList(metadata.protocols, "protocols", PROTOCOL_RE);
    const locales = parsePackageLocales(metadata.locales);

    return [
        "winbows-package-v2",
        `commands:${JSON.stringify(commands)}`,
        `protocols:${JSON.stringify(protocols)}`,
        ...(locales ? [`locales:${JSON.stringify(locales)}`] : []),
        metadata.name,
        metadata.version,
        archiveSha256,
        ...fileLines
    ].join("\n");
}

const encoder = new TextEncoder();

export function createPackageSigningPayloadBytes(metadata) {
    return encoder.encode(createPackageSigningPayload(metadata));
}

export function decodePackageSignature(value) {
    const binary = atob(value);
    return Uint8Array.from(binary, character => character.charCodeAt(0));
}
