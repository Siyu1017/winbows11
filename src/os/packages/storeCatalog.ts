import { PACKAGE_INDEX_SCHEMA_VERSION, PACKAGE_NAME_RE, SHA256_RE, isSystemPackage, VERSION_RE } from "../../shared/packages/constants";
import type { PackageRelease } from "./types";
import { fetchSystemPackageIndex } from "./systemPackageCatalog";
import { resolveCatalogResourceUrl } from "../../shared/packages/catalog-payload.js";

export interface StoreRelease extends PackageRelease {
    displayName: string;
    url: string;
    iconUrl: string | null;
}

export async function fetchStoreCatalog(): Promise<Map<string, StoreRelease>> {
    const requestedUrl = new URL("/packages/packages.json", location.href);
    const response = await fetch(requestedUrl, { cache: "no-store" });
    if (!response.ok) throw new Error(`Could not load the Store catalog (HTTP ${response.status}).`);

    const index = await response.json();
    const sourceUrl = response.url || requestedUrl.href;
    if (index?.schemaVersion !== PACKAGE_INDEX_SCHEMA_VERSION || !Array.isArray(index.packages)) {
        throw new Error("Invalid Store catalog.");
    }

    const releases = new Map<string, StoreRelease>();
    const official = new Map((await fetchSystemPackageIndex()).map(entry => [entry.name, entry]));
    for (const item of index.packages) {
        if (typeof item?.name !== "string" || !PACKAGE_NAME_RE.test(item.name) ||
            typeof item.version !== "string" || !VERSION_RE.test(item.version) ||
            typeof item.archiveSha256 !== "string" || !SHA256_RE.test(item.archiveSha256) || releases.has(item.name)) {
            throw new Error("Invalid app in the Store catalog.");
        }

        let url: string;
        try { url = resolveCatalogResourceUrl(item.url, sourceUrl); }
        catch { throw new Error(`Invalid catalog URL for ${item.name}.`); }
        if (item.packageType !== undefined && item.packageType !== "system" && item.packageType !== "application") {
            throw new Error(`Invalid catalog package type for ${item.name}.`);
        }
        let iconUrl: string | null = null;
        try { iconUrl = resolveCatalogResourceUrl(item.iconUrl, sourceUrl); }
        catch { /* An unavailable preview icon should not hide an installable package. */ }

        const system = isSystemPackage(item.name);
        const authorized = official.get(item.name);
        if (system && !authorized) continue;
        if (!system && item.packageType === "system") throw new Error(`Invalid official package identity: ${item.name}`);
        releases.set(item.name, {
            name: item.name,
            version: item.version,
            archiveSha256: item.archiveSha256,
            packageType: system ? "system" : "application",
            displayName: typeof item.displayName === "string" && item.displayName.trim() ? item.displayName : item.name,
            url,
            iconUrl,
            ...authorized
        });
    }
    return releases;
}
