import { isSystemPackage, SHA256_RE, VERSION_RE } from "./constants.js";
import { comparePackageStrings } from "./signing-payload.js";

export const SYSTEM_CATALOG_SCHEMA_VERSION = 2;
export const SYSTEM_CATALOG_KEY_ID = "winbows-catalog-1";
// Manually raise this floor only when older signed catalogs must no longer be accepted.
export const MIN_SYSTEM_CATALOG_SEQUENCE = 1;
export function officialArchivePath(name) {
    return `/packages/${name}/${name}.zip`;
}

/** Catalog resource locators may be absolute or relative to the response URL. */
export function resolveCatalogResourceUrl(value, baseUrl = "https://winbows.invalid/") {
    if (typeof value !== "string" || !value.trim()) throw new Error("Invalid catalog resource URL");
    const url = new URL(value, baseUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
        throw new Error("Invalid catalog resource URL");
    }
    return url.href;
}

export function validateOfficialReleaseUrls(pkg) {
    try { resolveCatalogResourceUrl(pkg.url); }
    catch { throw new Error(`Invalid official metadata URL for ${pkg.name}`); }
    try { resolveCatalogResourceUrl(pkg.archiveUrl); }
    catch { throw new Error(`Invalid official archive URL for ${pkg.name}`); }
}

/** A fixed UTF-8 JSON array specifies field order and canonical package ordering. */
export function createSystemCatalogPayloadBytes(catalog) {
    if (catalog?.schemaVersion !== SYSTEM_CATALOG_SCHEMA_VERSION || catalog.keyId !== SYSTEM_CATALOG_KEY_ID ||
        !Number.isSafeInteger(catalog.releaseSequence) || catalog.releaseSequence < 1 ||
        typeof catalog.generatedAt !== "string" || !Number.isFinite(Date.parse(catalog.generatedAt)) ||
        new Date(catalog.generatedAt).toISOString() !== catalog.generatedAt || !Array.isArray(catalog.packages)) {
        throw new Error("Invalid official system catalog header");
    }
    const names = new Set();
    const entries = catalog.packages.map(pkg => {
        if (!pkg || !isSystemPackage(pkg.name) || names.has(pkg.name) ||
            typeof pkg.version !== "string" || !VERSION_RE.test(pkg.version) ||
            typeof pkg.archiveSha256 !== "string" || !SHA256_RE.test(pkg.archiveSha256)) {
            throw new Error(`Invalid official system catalog package: ${pkg?.name}`);
        }
        validateOfficialReleaseUrls(pkg);
        names.add(pkg.name);
        return [pkg.name, pkg.version, pkg.url, pkg.archiveSha256, pkg.archiveUrl];
    }).sort((a, b) => comparePackageStrings(a[0], b[0]));
    return new TextEncoder().encode(JSON.stringify(["winbows-system-catalog-v2", catalog.schemaVersion, catalog.keyId,
        catalog.releaseSequence, catalog.generatedAt, entries]));
}
