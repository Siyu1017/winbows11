import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

export const projectRoot = fileURLToPath(new URL("../", import.meta.url));

function readEnv(file) {
    try { return parseEnv(fs.readFileSync(file, "utf8")); }
    catch (error) { if (error.code === "ENOENT") return {}; throw error; }
}

// Resolve existing ancestors as well as files that are about to be created.
export function canonicalPath(file) {
    const absolute = path.resolve(file);
    try { return fs.realpathSync(absolute); }
    catch (error) {
        if (error.code !== "ENOENT") throw error;
        const parent = path.dirname(absolute);
        if (parent === absolute) throw error;
        return path.join(canonicalPath(parent), path.basename(absolute));
    }
}

export function isWithin(parent, file) {
    const relative = path.relative(parent, file);
    return relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`));
}

function samePath(a, b) { return path.relative(a, b) === ""; }

export function loadProjectConfig({ root = projectRoot, env = process.env } = {}) {
    root = canonicalPath(root);
    const files = { ...readEnv(path.join(root, ".env")), ...readEnv(path.join(root, ".env.local")) };
    const value = name => env[name] ?? files[name];
    function resolve(name, fallback) {
        const input = value(name) ?? fallback;
        if (typeof input !== "string" || !input.trim()) throw new Error(`Invalid ${name}`);
        return canonicalPath(path.resolve(root, input));
    }
    const keysDirectory = path.join(root, "keys");
    const releaseRoot = path.join(root, "dev/releases");
    const candidateRoot = path.join(root, "dev/packages");
    const historyFile = path.join(keysDirectory, "catalog-release-history.json");
    const lockFile = path.join(keysDirectory, "official-release.lock");
    for (const directory of [keysDirectory, releaseRoot, candidateRoot]) {
        if (!samePath(directory, canonicalPath(directory))) throw new Error("Project directory must not be redirected: " + directory);
    }
    const systemPrivateKey = resolve("WINBOWS_SYSTEM_PRIVATE_KEY_PATH", path.join(keysDirectory, "winbows-system-private.pem"));
    const catalogPrivateKey = resolve("WINBOWS_CATALOG_PRIVATE_KEY_PATH", path.join(keysDirectory, "winbows-catalog-private.pem"));
    const protectedFiles = [systemPrivateKey, catalogPrivateKey, historyFile, lockFile];
    for (const file of protectedFiles) {
        if (isWithin(root, file) && !isWithin(keysDirectory, file)) throw new Error("Signing keys and history inside the repository must be under keys/");
        if (protectedFiles.filter(other => samePath(file, other)).length !== 1) throw new Error("Signing key, history and lock paths must be distinct");
    }
    for (const file of [historyFile, lockFile]) {
        if (!samePath(file, canonicalPath(file))) throw new Error("Release state must not be redirected: " + file);
    }
    return Object.freeze({ root, releaseRoot, candidateRoot, systemPrivateKey, catalogPrivateKey, historyFile, lockFile,
        archiveOrigin: value("WINBOWS_CATALOG_ARCHIVE_ORIGIN"),
        vercelProjectId: value("VERCEL_PROJECT_ID") ?? value("NOW_PROJECT_ID"),
        vercelOrgId: value("VERCEL_ORG_ID") ?? value("NOW_ORG_ID"),
        catalogSequenceOverride: value("WINBOWS_CATALOG_SEQUENCE") });
}
