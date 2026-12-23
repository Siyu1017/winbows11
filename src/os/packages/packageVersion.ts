import { VERSION_RE } from "../../shared/packages/constants";
import type { PackageRelease } from "./types";
import { comparePackageVersions } from "../../shared/packages/package-version.js";
export { comparePackageVersions };

export function isNewerRelease(release: PackageRelease, installedVersion: string, installedHash: string | null): boolean {
    if (!VERSION_RE.test(release.version)) return false;
    if (!VERSION_RE.test(installedVersion)) return true;
    const comparison = comparePackageVersions(release.version, installedVersion);
    return comparison > 0 || (comparison === 0 && release.version === installedVersion && release.archiveSha256 !== installedHash);
}
