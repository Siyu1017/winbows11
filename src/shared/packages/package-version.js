import { VERSION_RE } from "./constants.js";

function compareIdentifiers(left, right) {
    if (left === right) return 0;
    const leftNumeric = /^\d+$/.test(left);
    const rightNumeric = /^\d+$/.test(right);
    if (leftNumeric && rightNumeric) return Math.sign(left.length - right.length) || (left < right ? -1 : 1);
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
    return left < right ? -1 : 1;
}

function prereleaseIdentifiers(version) {
    const core = version.split("+", 1)[0];
    const start = core.indexOf("-");
    return start === -1 ? [] : core.slice(start + 1).split(".");
}

export function comparePackageVersions(availableVersion, installedVersion) {
    const available = VERSION_RE.exec(availableVersion);
    const installed = VERSION_RE.exec(installedVersion);
    if (!available || !installed) throw new Error("Invalid package version comparison");
    for (let index = 1; index <= 3; index++) {
        const order = compareIdentifiers(available[index], installed[index]);
        if (order) return order;
    }
    const left = prereleaseIdentifiers(availableVersion);
    const right = prereleaseIdentifiers(installedVersion);
    if (left.length === 0 || right.length === 0) {
        if (left.length !== right.length) return left.length === 0 ? 1 : -1;
    }
    for (let index = 0; index < Math.min(left.length, right.length); index++) {
        const order = compareIdentifiers(left[index], right[index]);
        if (order) return order;
    }
    return Math.sign(left.length - right.length);
}
