import { PackageReleaseError } from "./verification";
import { parsePackageLocales } from "../../shared/packages/locales.js";
import { COMMAND_RE, PROTOCOL_RE, VERSION_RE, PACKAGE_TYPES, PACKAGE_NAME_RE } from "../../shared/packages/constants";
import type { AppType, PackageManifest, PackageMetadata } from "./types";

const METADATA_FIELDS: (keyof PackageManifest)[] = ["schemaVersion", "name", "displayName", "version", "description", "author", "type", "entry", "icon"];

function isObject(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function validateStringList(value: unknown, field: string, pattern: RegExp): void {
    if (value === undefined) return;
    if (!Array.isArray(value)) {
        throw new PackageReleaseError(`Package manifest ${field} must be an array`);
    }

    const seen = new Set<string>();
    for (const item of value) {
        if (typeof item !== "string" || !pattern.test(item)) {
            throw new PackageReleaseError(`Package manifest contains an invalid ${field} entry: ${String(item)}`);
        }
        if (seen.has(item)) {
            throw new PackageReleaseError(`Package manifest contains a duplicate ${field} entry: ${item}`);
        }

        seen.add(item);
    }
}

function stringListsEqual(a: string[] | undefined, b: string[] | undefined): boolean {
    const left = [...(a ?? [])].sort();
    const right = [...(b ?? [])].sort();

    return left.length === right.length && left.every((value, index) => value === right[index]);
}

export function normalizePackagePath(value: string, field: string): string {
    if (!value) {
        throw new PackageReleaseError(`Package manifest ${field} must be a non-empty string`);
    }

    if (value.includes("\\") || value.includes("\0")) {
        throw new PackageReleaseError(`Package manifest ${field} contains an invalid path`);
    }

    let normalized = value;
    while (normalized.startsWith("./")) {
        normalized = normalized.slice(2);
    }

    if (!normalized || normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) {
        throw new PackageReleaseError(`Package manifest ${field} must be a relative path`);
    }

    const parts = normalized.split("/");
    if (parts.some(part => !part || part === "." || part === "..")) {
        throw new PackageReleaseError(`Package manifest ${field} contains an unsafe path`);
    }

    return parts.join("/");
}

function validateManifest(value: unknown): asserts value is PackageManifest {
    if (!isObject(value)) {
        throw new PackageReleaseError("Package manifest must be an object");
    }

    if (value.schemaVersion !== 1) {
        throw new PackageReleaseError(`Unsupported package manifest schema version: ${String(value.schemaVersion)}`);
    }

    if (typeof value.name !== "string" || !PACKAGE_NAME_RE.test(value.name)) {
        throw new PackageReleaseError("Package manifest contains an invalid name");
    }

    if (typeof value.displayName !== "string" || !value.displayName.trim()) {
        throw new PackageReleaseError("Package manifest contains an invalid displayName");
    }

    if (typeof value.version !== "string" || !VERSION_RE.test(value.version)) {
        throw new PackageReleaseError("Package manifest contains an invalid version");
    }

    if (typeof value.description !== "string") {
        throw new PackageReleaseError("Package manifest description must be a string");
    }

    if (typeof value.author !== "string" || !value.author.trim()) {
        throw new PackageReleaseError("Package manifest contains an invalid author");
    }

    if (typeof value.type !== "string" || !PACKAGE_TYPES.has(value.type as AppType)) {
        throw new PackageReleaseError(`Unsupported package type: ${String(value.type)}`);
    }

    if (typeof value.entry !== "string" || typeof value.icon !== "string") {
        throw new PackageReleaseError("Package manifest contains invalid entry or icon paths");
    }

    normalizePackagePath(value.entry, "entry");
    normalizePackagePath(value.icon, "icon");
    validateStringList(value.commands, "commands", COMMAND_RE);
    validateStringList(value.protocols, "protocols", PROTOCOL_RE);
}

function validateMetadataMatch(manifest: PackageManifest, metadata: PackageMetadata): void {
    for (const field of METADATA_FIELDS) {
        if (manifest[field] !== metadata[field]) {
            throw new PackageReleaseError(`Package metadata does not match manifest field: ${field}`);
        }
    }

    if (!stringListsEqual(manifest.commands, metadata.commands)) {
        throw new PackageReleaseError("Package metadata does not match manifest field: commands");
    }

    if (!stringListsEqual(manifest.protocols, metadata.protocols)) {
        throw new PackageReleaseError("Package metadata does not match manifest field: protocols");
    }
    if (JSON.stringify(parsePackageLocales(manifest.locales)) !== JSON.stringify(parsePackageLocales(metadata.locales))) {
        throw new PackageReleaseError("Package metadata does not match manifest field: locales");
    }
}

/** Parse the authenticated archive/installed manifest and compare receipt metadata. */
export function parsePackageManifest(text: string, metadata: PackageMetadata): PackageManifest {
    let manifest: unknown;
    try {
        manifest = JSON.parse(text);
    } catch {
        throw new PackageReleaseError("Package manifest.json contains invalid JSON");
    }
    validateManifest(manifest);
    validateMetadataMatch(manifest, metadata);
    for (const field of ["entry", "icon"] as const) {
        if (!Object.hasOwn(metadata.content.files, normalizePackagePath(manifest[field], field))) {
            throw new PackageReleaseError(`Package ${field} does not exist: ${manifest[field]}`);
        }
    }
    return manifest;
}
