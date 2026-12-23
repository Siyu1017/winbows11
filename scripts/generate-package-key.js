#!/usr/bin/env node
import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, "..");
const outputDir = path.join(projectRoot, "keys");
const keyName = process.argv.includes("--catalog") ? "winbows-catalog" : "winbows-system";
const privateKeyPath = path.join(outputDir, `${keyName}-private.pem`);
const publicKeyPath = path.join(outputDir, `${keyName}-public.pem`);

async function exists(target) {
    try {
        await fsp.access(target);
        return true;
    } catch {
        return false;
    }
}

async function main() {
    if (await exists(privateKeyPath) || await exists(publicKeyPath)) {
        throw new Error(`${keyName} signing key already exists`);
    }

    const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519", {
        privateKeyEncoding: {
            type: "pkcs8",
            format: "pem"
        },
        publicKeyEncoding: {
            type: "spki",
            format: "pem"
        }
    });

    await fsp.mkdir(outputDir, { recursive: true });
    await Promise.all([
        fsp.writeFile(privateKeyPath, privateKey, { encoding: "utf8", mode: 0o600, flag: "wx" }),
        fsp.writeFile(publicKeyPath, publicKey, { encoding: "utf8", flag: "wx" })
    ]);

    console.log(`Generated ${keyName} signing key pair:`);
    console.log(`  Private: ${path.relative(projectRoot, privateKeyPath)}`);
    console.log(`  Public:  ${path.relative(projectRoot, publicKeyPath)}`);
}

main().catch(error => {
    console.error(`generate-package-key: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
});
