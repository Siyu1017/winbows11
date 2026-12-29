import { createSystemCatalogPayloadBytes, MIN_SYSTEM_CATALOG_SEQUENCE, resolveCatalogResourceUrl } from "../../shared/packages/catalog-payload.js";
import { REQUIRED_SYSTEM_PACKAGE_NAMES } from "../../shared/packages/constants.js";
import { SYSTEM_CATALOG_PUBLIC_KEY } from "../../shared/packages/catalog-key.js";
import { decodePackageSignature } from "../../shared/packages/signing-payload.js";
import { verifyEd25519 } from "../../shared/crypto/ed25519";
import type { PackageOperation } from "./packageDiagnostics";
import type { PackageRelease } from "./types";

export interface SystemPackageIndexEntry extends PackageRelease {
    packageType: "system";
    url: string;
    archiveUrl: string;
}

export interface SignedSystemCatalog {
    schemaVersion: number;
    keyId: string;
    releaseSequence: number;
    generatedAt: string;
    signature: string;
    packages: Omit<SystemPackageIndexEntry, "packageType">[];
}

export interface AuthenticatedSystemCatalog {
    document: SignedSystemCatalog;
    sourceUrl: string;
    packages: SystemPackageIndexEntry[];
}

/** A catalog response that cannot be used. Never authorizes a release. */
export class SystemCatalogError extends Error {}

// Only releases created after catalog authentication may authorize an official load.
const authenticatedReleases = new WeakSet<SystemPackageIndexEntry>();

/** Authenticate the catalog against the developer-selected minimum sequence. */
export async function verifySystemPackageCatalog(document: unknown, sourceUrl = new URL("/packages/system-packages.json", location.href).href): Promise<AuthenticatedSystemCatalog> {
    const catalog = document as SignedSystemCatalog;
    const payload = createSystemCatalogPayloadBytes(catalog);
    if (catalog.releaseSequence < MIN_SYSTEM_CATALOG_SEQUENCE) throw new SystemCatalogError("Official system catalog is older than the client release floor");
    let signature: Uint8Array;
    try { signature = decodePackageSignature(catalog.signature); }
    catch { throw new SystemCatalogError("Invalid official system catalog signature encoding"); }
    if (signature.length !== 64 || !await verifyEd25519(SYSTEM_CATALOG_PUBLIC_KEY, signature, payload)) {
        throw new SystemCatalogError("Official system catalog signature verification failed");
    }
    for (const name of REQUIRED_SYSTEM_PACKAGE_NAMES) {
        if (!catalog.packages.some(pkg => pkg.name === name)) throw new SystemCatalogError(`Authenticated catalog is missing essential package ${name}`);
    }
    const packages = catalog.packages.map(pkg => Object.freeze({
        name: pkg.name, version: pkg.version, archiveSha256: pkg.archiveSha256, packageType: "system" as const,
        url: resolveCatalogResourceUrl(pkg.url, sourceUrl), archiveUrl: resolveCatalogResourceUrl(pkg.archiveUrl, sourceUrl)
    }));
    for (const release of packages) authenticatedReleases.add(release);
    // Keep the signed URL strings intact for persistence and re-verification.
    return { document: catalog, sourceUrl, packages };
}

export function isAuthenticatedSystemRelease(release: PackageRelease | undefined): release is SystemPackageIndexEntry {
    return !!release && authenticatedReleases.has(release as SystemPackageIndexEntry);
}

export async function fetchAuthenticatedSystemCatalog(diagnostic?: PackageOperation): Promise<AuthenticatedSystemCatalog> {
    diagnostic?.step("fetch-system-index");
    const url = new URL("/packages/system-packages.json", location.href);
    const response = await fetch(url, { cache: "no-store" }).catch(error => {
        if (!(error instanceof TypeError)) throw error;
        throw new SystemCatalogError(error.message, { cause: error });
    });
    diagnostic?.record("response", { httpStatus: response.status });
    if (!response.ok) throw new SystemCatalogError(`Failed to load system package index: ${response.status}`);
    diagnostic?.step("validate-system-index");
    return verifySystemPackageCatalog(await response.json(), response.url || url.href);
}

export async function fetchSystemPackageIndex(diagnostic?: PackageOperation): Promise<SystemPackageIndexEntry[]> {
    return (await fetchAuthenticatedSystemCatalog(diagnostic)).packages;
}
