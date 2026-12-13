import { VERSION_RE } from "../../shared/packages/constants";
import type { PackageRelease } from "./types";

function compareIdentifiers(left: string, right: string): number {
    if (left === right) return 0;
    const leftNumeric = /^\d+$/.test(left);
    const rightNumeric = /^\d+$/.test(right);
    if (leftNumeric && rightNumeric) return Math.sign(left.length - right.length) || (left < right ? -1 : 1);
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
    return left < right ? -1 : 1;
}

function prereleaseIdentifiers(version: string): string[] {
    const core = version.split("+", 1)[0];
    const start = core.indexOf("-");
    return start === -1 ? [] : core.slice(start + 1).split(".");
}

export function isNewerRelease(release: PackageRelease, installedVersion: string, installedHash: string | null): boolean {
    const available = VERSION_RE.exec(release.version);
    const installed = VERSION_RE.exec(installedVersion);
    if (!available) return false;
    if (!installed) return true;

    for (let index = 1; index <= 3; index++) {
        const order = compareIdentifiers(available[index], installed[index]);
        if (order) return order > 0;
    }

    const left = prereleaseIdentifiers(release.version);
    const right = prereleaseIdentifiers(installedVersion);
    if (left.length === 0 || right.length === 0) {
        if (left.length !== right.length) return left.length === 0;
    }
    for (let index = 0; index < Math.min(left.length, right.length); index++) {
        const order = compareIdentifiers(left[index], right[index]);
        if (order) return order > 0;
    }
    if (left.length !== right.length) return left.length > right.length;

    return release.version === installedVersion && release.archiveSha256 !== installedHash;
}
