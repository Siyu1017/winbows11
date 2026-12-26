import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { verifySystemCatalog } from "./packages/catalog-signing.js";
import { isDeepStrictEqual } from "node:util";
import { setTimeout as delay } from "node:timers/promises";

export const projectRoot = fileURLToPath(new URL("../", import.meta.url));
export const releaseRoot = path.join(projectRoot, "dev", "releases");
export const historyFile = path.join(projectRoot, "keys", "catalog-release-history.json");
export const lockFile = path.join(projectRoot, "keys", "official-release.lock");
const activeLocks = new WeakSet();

export async function renameReleaseArtifact(source, destination) {
    for (let attempt = 0; ; attempt++) {
        try { await fs.rename(source, destination); return; }
        catch (error) {
            // Windows may briefly deny a rename while a reader or scanner holds the file.
            if (process.platform !== "win32" || !["EPERM", "EBUSY", "EACCES"].includes(error.code) || attempt >= 10) throw error;
            await delay(100 * (attempt + 1));
        }
    }
}

export function requireOfficialReleaseLock(ownership, file = lockFile) {
    if (!ownership || !activeLocks.has(ownership) || ownership.file !== file) throw new Error("Release lock is required for this checkout");
}

export async function atomicWriteJson(file, value) {
    const temporary = `${file}.${crypto.randomUUID()}.tmp`;
    await fs.mkdir(path.dirname(file), { recursive: true });
    let handle;
    try {
        handle = await fs.open(temporary, "wx", 0o600);
        await handle.writeFile(`${JSON.stringify(value)}\n`, "utf8");
        await handle.sync();
        await handle.close();
        handle = undefined;
        await renameReleaseArtifact(temporary, file);
    } finally {
        await handle?.close();
        await fs.rm(temporary, { force: true });
    }
}

export async function withReleaseLock(operation, file = lockFile) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    let handle;
    try { handle = await fs.open(file, "wx", 0o600); }
    catch (error) {
        if (error.code === "EEXIST") throw new Error(`An official release owns ${file}. If its process crashed, run packages:release -- --recover-lock after checking the owner.`);
        throw error;
    }
    const ownership = Object.freeze({ file });
    try {
        await handle.writeFile(JSON.stringify({ pid: process.pid, host: os.hostname(), startedAt: new Date().toISOString() }));
        await handle.sync();
        activeLocks.add(ownership);
        return await operation(ownership);
    } finally {
        activeLocks.delete(ownership);
        await handle.close();
        await fs.unlink(file);
    }
}

/** Explicit recovery only; a normal release never removes another process's lock. */
export async function recoverReleaseLock(file = lockFile) {
    const recoveryFile = `${file}.recovery`;
    const recovery = await fs.open(recoveryFile, "wx", 0o600);
    try {
        const owner = JSON.parse(await fs.readFile(file, "utf8"));
        if (owner.host !== os.hostname() || !Number.isSafeInteger(owner.pid) || owner.pid < 1) throw new Error("Cannot establish that the release lock is stale");
        try {
            process.kill(owner.pid, 0);
        } catch (error) {
            if (error.code !== "ESRCH") throw new Error("Cannot establish that the release owner has exited", { cause: error });
            await fs.unlink(file);
            return;
        }
        throw new Error(`Release owner PID ${owner.pid} is still running`);
    } finally {
        await recovery.close();
        await fs.unlink(recoveryFile);
    }
}

export async function readReleaseHistory(file = historyFile, publicKey, trustRoot) {
    let history;
    try { history = JSON.parse(await fs.readFile(file, "utf8")); }
    catch (error) { throw new Error("Authoritative catalog release history is missing or unreadable. Restore it before releasing.", { cause: error }); }
    if (history?.schemaVersion !== 1 || !Array.isArray(history.catalogs) || !history.catalogs.length ||
        (history.latestPackageArtifact !== null && (typeof history.latestPackageArtifact !== "string" || !/^\d+-[a-f0-9]{64}$/.test(history.latestPackageArtifact)))) {
        throw new Error("Invalid authoritative catalog release history");
    }
    if (trustRoot !== undefined && !isDeepStrictEqual(history.trustRoot, trustRoot)) throw new Error("Release history belongs to a different signing trust root");
    if (trustRoot === undefined && history.trustRoot !== undefined) throw new Error("Release history requires its original signing trust root");
    let previous;
    for (const catalog of history.catalogs) {
        verifySystemCatalog(catalog, publicKey);
        if (previous && catalog.releaseSequence !== previous.releaseSequence + 1) throw new Error("Catalog release history is not consecutive");
        previous = catalog;
    }
    if (history.latestPackageArtifact && !history.latestPackageArtifact.startsWith(`${previous.releaseSequence}-`)) throw new Error("Catalog history package snapshot sequence mismatch");
    if (history.pending !== undefined) {
        const pending = history.pending;
        if (!pending || typeof pending.candidate !== "string" || !/^pending-[A-Za-z0-9-]+$/.test(pending.candidate) ||
            typeof pending.artifact !== "string" || !/^\d+-[a-f0-9]{64}$/.test(pending.artifact)) throw new Error("Invalid pending package release journal");
        const payload = verifySystemCatalog(pending.catalog, publicKey);
        const sequence = pending.catalog.releaseSequence;
        if (!pending.artifact.startsWith(`${sequence}-`) || (sequence !== previous.releaseSequence + 1 &&
            (sequence !== previous.releaseSequence || !Buffer.from(payload).equals(Buffer.from(verifySystemCatalog(previous, publicKey)))))) {
            throw new Error("Pending catalog release conflicts with authoritative history");
        }
    }
    return history;
}
