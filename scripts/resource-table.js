import fs from "node:fs";
import path from "node:path";
import { comparePackageStrings } from "../src/shared/packages/signing-payload.js";
import { STARTUP_SYSTEM_RESOURCES } from "../src/os/startup/startupResources.js";

export function generateFileTable(publicDir) {
    let totalSize = 0;
    const fileTable = [];

    function walk(directory) {
        const entries = fs.readdirSync(directory, { withFileTypes: true });
        entries.sort((a, b) => comparePackageStrings(a.name, b.name));

        for (const entry of entries) {
            const filePath = path.join(directory, entry.name);

            if (entry.isDirectory()) {
                walk(filePath);
                continue;
            }

            const relative = path.relative(publicDir, filePath).replace(/\\/g, "/");

            const stats = fs.statSync(filePath);
            totalSize += stats.size;
            fileTable.push(`C:/${relative}`);
        }
    }

    walk(path.join(publicDir, "Winbows"));
    walk(path.join(publicDir, "User"));

    return { totalSize, fileTable };
}

export function additionalSystemResources(fileTable) {
    const startup = new Set(STARTUP_SYSTEM_RESOURCES);
    return fileTable.filter(file => file.startsWith("C:/Winbows/") && !startup.has(file));
}
