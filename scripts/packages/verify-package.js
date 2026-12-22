import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { verifyPackage } from "./package-signing.js";
import { assertPackageSigningPayloadVersion } from "../../src/shared/packages/signing-payload.js";
import { PACKAGE_NAME_RE, isSystemPackage } from "../../src/shared/packages/constants.js";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, "../..");
const publicKeyPath = path.join(projectRoot, "keys", "winbows-system-public.pem");

async function main() {
    const packageJsonPath = process.argv[2];
    if (!packageJsonPath) {
        throw new Error("Usage: node scripts/packages/verify-package.js <package.json>");
    }

    const metadata = JSON.parse(await fs.readFile(packageJsonPath, "utf8"));
    if (typeof metadata?.name !== "string" || !PACKAGE_NAME_RE.test(metadata.name)) throw new Error("Invalid package name");
    if (metadata.signature === undefined) {
        if (isSystemPackage(metadata.name)) {
            throw new Error("System package requires a trusted signing payload version 2 signature");
        }
        console.log("Unsigned package");
        return;
    }

    assertPackageSigningPayloadVersion(metadata.signature);

    const publicKey = await fs.readFile(publicKeyPath, "utf8");
    const valid = verifyPackage(metadata, publicKey);

    console.log(valid ? "Signature valid" : "Signature invalid");

    if (!valid) process.exitCode = 1;
}

main().catch(error => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
});
