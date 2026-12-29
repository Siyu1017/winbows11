#!/usr/bin/env node
import crypto from "node:crypto";
import fsp, { constants } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";
import { loadProjectConfig } from "./project-config.js";
import { readPrivateKey, keyFingerprint, officialPublicKeys } from "./packages/signing-keys.js";

const officialPins = Object.values(officialPublicKeys).map(keyFingerprint);

function keyPair(name, privatePath) {
    const directory = path.dirname(privatePath);
    const stem = path.basename(privatePath).replace(/(?:-private)?\.pem$/i, "");
    const publicPath = path.join(directory, stem + "-public.pem");
    const staging = path.join(directory, "." + path.basename(privatePath) + ".generating");
    return { name, privatePath, publicPath, staging };
}

async function existingFile(file) {
    try {
        const stat = await fsp.lstat(file);
        if (!stat.isFile()) throw new Error("Signing key must be a regular file: " + file);
        return stat;
    } catch (error) {
        if (error.code !== "ENOENT") throw error;
        return null;
    }
}

async function inspect(pair) {
    const privateFile = await existingFile(pair.privatePath);
    const publicFile = await existingFile(pair.publicPath);
    const fingerprints = [];
    for (const [file, isPrivate] of [[pair.privatePath, true], [pair.publicPath, false]]) {
        if (!(isPrivate ? privateFile : publicFile)) continue;
        const pem = await fsp.readFile(file);
        try {
            const key = isPrivate ? crypto.createPublicKey(crypto.createPrivateKey(pem)) : pem.toString("utf8");
            fingerprints.push(keyFingerprint(key));
        } catch {
            // Invalid PEMs are replaceable, but a readable half may still be an official key.
        }
    }
    if (fingerprints.some(value => officialPins.includes(value))) {
        throw new Error("Refusing to replace an official signing key: " + pair.name);
    }
    let warning;
    if (Boolean(privateFile) !== Boolean(publicFile)) warning = "Incomplete " + pair.name + " key pair";
    else if (privateFile && fingerprints.length !== 2) warning = "Invalid " + pair.name + " Ed25519 key pair";
    else if (privateFile && fingerprints[0] !== fingerprints[1]) warning = "Mismatched " + pair.name + " key pair";
    return { ...pair, privateFile, publicFile, fingerprints, warning };
}

async function confirmReplacement(replacements) {
    if (!replacements.length) return true;
    for (const pair of replacements) {
        if (pair.warning) console.warn(pair.warning + ". Both files will be regenerated.");
        else console.log(pair.name + " key fingerprint (SHA-256): " + pair.fingerprints[0]);
        console.log("Private: " + pair.privatePath + "\nPublic:  " + pair.publicPath);
    }
    const phrase = replacements.length === 2 ? "replace all signing keys" : "replace " + replacements[0].name + " key";
    process.stdout.write('Type "' + phrase + '" to replace the key pair(s). Any other input cancels: ');
    const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
    try {
        for await (const line of input) return line === phrase;
        return false;
    } finally {
        input.close();
    }
}

async function stagePair(pair, used) {
    const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519", {
        privateKeyEncoding: { type: "pkcs8", format: "pem" },
        publicKeyEncoding: { type: "spki", format: "pem" }
    });
    const fingerprint = keyFingerprint(publicKey);
    if (used.has(fingerprint)) throw new Error("Signing keys must be independent and differ from official keys");
    used.add(fingerprint);
    const files = [
        { target: pair.privatePath, previous: pair.privateFile, content: privateKey, mode: 0o600 },
        { target: pair.publicPath, previous: pair.publicFile, content: publicKey, mode: 0o644 }
    ];
    for (const file of files) {
        file.next = path.join(pair.staging, path.basename(file.target));
        file.backup = file.next + ".previous";
        await fsp.writeFile(file.next, file.content, { mode: file.mode, flag: "wx" });
    }
    readPrivateKey(files[0].next, await fsp.readFile(files[1].next, "utf8"));
    return files;
}

async function installPairs(pairs, used) {
    const directories = [];
    const files = [];
    const installed = [];
    let preserveBackups = false;
    try {
        for (const pair of pairs) {
            await fsp.mkdir(path.dirname(pair.privatePath), { recursive: true });
            await fsp.mkdir(pair.staging, { mode: 0o700 });
            directories.push(pair.staging);
            files.push(...await stagePair(pair, used));
        }
        // Keep all originals reachable until every new pair has been installed and verified.
        for (const file of files) {
            const current = await existingFile(file.target);
            if (current?.ino !== file.previous?.ino || current?.dev !== file.previous?.dev ||
                current?.mtimeMs !== file.previous?.mtimeMs || current?.size !== file.previous?.size) {
                throw new Error("Signing key changed during generation: " + file.target);
            }
            if (current) await fsp.writeFile(file.backup, await fsp.readFile(file.target), { mode: 0o600, flag: "wx" });
        }
        for (const file of files) {
            if (file.previous) await fsp.rename(file.next, file.target);
            else await fsp.copyFile(file.next, file.target, constants.COPYFILE_EXCL);
            installed.push(file);
        }
        for (const pair of pairs) {
            readPrivateKey(pair.privatePath, await fsp.readFile(pair.publicPath, "utf8"));
        }
    } catch (error) {
        try {
            for (const file of installed.reverse()) {
                if (file.previous) await fsp.rename(file.backup, file.target);
                else await fsp.unlink(file.target);
            }
        } catch {
            preserveBackups = true;
            throw new Error("Key replacement interrupted. Original files retained in: " + directories.join(", "));
        }
        throw error;
    } finally {
        if (!preserveBackups) {
            for (const directory of directories) await fsp.rm(directory, { recursive: true, force: true });
        }
    }
}

async function main() {
    const args = process.argv.slice(2);
    if (args.length > 1 || (args.length && !["--all", "--catalog"].includes(args[0]))) {
        throw new Error("Usage: generate-package-key.js [--all | --catalog]");
    }
    const config = loadProjectConfig();
    const pairs = [keyPair("system", config.systemPrivateKey), keyPair("catalog", config.catalogPrivateKey)];
    const paths = [...pairs.flatMap(pair => [pair.privatePath, pair.publicPath, pair.staging]), config.historyFile, config.lockFile];
    if (paths.some((file, index) => paths.slice(0, index).some(other => !path.relative(file, other)))) {
        throw new Error("Signing key and release state paths must be distinct");
    }
    const inspected = await Promise.all(pairs.map(inspect));
    if (inspected[0].fingerprints.some(value => inspected[1].fingerprints.includes(value))) {
        throw new Error("System and catalog signing keys must be independent");
    }
    const selected = args[0] === "--all" ? inspected : [inspected[args[0] === "--catalog" ? 1 : 0]];
    const replacements = selected.filter(pair => pair.privateFile || pair.publicFile);
    if (!await confirmReplacement(replacements)) {
        console.error("Key generation cancelled. No files changed.");
        process.exitCode = 1;
        return;
    }
    const used = new Set([...officialPins, ...inspected.flatMap(pair => pair.fingerprints)]);
    await installPairs(selected, used);
    for (const pair of selected) console.log("Generated " + pair.name + " signing key pair. Public: " + pair.publicPath);
}

main().catch(error => {
    console.error("generate-package-key: " + error.message);
    process.exitCode = 1;
});
