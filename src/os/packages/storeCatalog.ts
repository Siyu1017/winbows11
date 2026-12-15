import { PACKAGE_INDEX_SCHEMA_VERSION, PACKAGE_NAME_RE, SHA256_RE, SYSTEM_PACKAGE_PREFIX, VERSION_RE } from "../../shared/packages/constants";
import type { PackageRelease } from "./types";

export interface StoreRelease extends PackageRelease {
    displayName: string;
    url: string;
    iconUrl: string | null;
}

export async function fetchStoreCatalog(): Promise<Map<string, StoreRelease>> {
    const response = await fetch("/packages/packages.json", { cache: "no-store" });
    if (!response.ok) throw new Error(`Could not load the Store catalog (HTTP ${response.status}).`);

    const index = await response.json();
    if (index?.schemaVersion !== PACKAGE_INDEX_SCHEMA_VERSION || !Array.isArray(index.packages)) {
        throw new Error("Invalid Store catalog.");
    }

    const releases = new Map<string, StoreRelease>();
    for (const item of index.packages) {
        if (typeof item?.name !== "string" || !PACKAGE_NAME_RE.test(item.name) ||
            typeof item.version !== "string" || !VERSION_RE.test(item.version) ||
            typeof item.archiveSha256 !== "string" || !SHA256_RE.test(item.archiveSha256) || releases.has(item.name)) {
            throw new Error("Invalid app in the Store catalog.");
        }

        const baseUrl = `/packages/${item.name}/`;
        if (item.url !== `${baseUrl}package.json`) throw new Error(`Invalid catalog URL for ${item.name}.`);
        if (item.packageType !== undefined && item.packageType !== "system" && item.packageType !== "application") {
            throw new Error(`Invalid catalog package type for ${item.name}.`);
        }
        const iconUrl = typeof item.iconUrl === "string" && item.iconUrl.startsWith(baseUrl)
            ? new URL(item.iconUrl, location.origin)
            : null;

        releases.set(item.name, {
            name: item.name,
            version: item.version,
            archiveSha256: item.archiveSha256,
            packageType: item.packageType ?? (item.name.startsWith(SYSTEM_PACKAGE_PREFIX) ? "system" : "application"),
            displayName: typeof item.displayName === "string" && item.displayName.trim() ? item.displayName : item.name,
            url: item.url,
            iconUrl: iconUrl?.origin === location.origin && iconUrl.pathname.startsWith(baseUrl) ? iconUrl.href : null
        });
    }
    return releases;
}
