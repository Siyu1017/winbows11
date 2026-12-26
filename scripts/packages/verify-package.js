import fs from "node:fs/promises";
import process from "node:process";
import { verifyPackage } from "./package-signing.js";
import { assertPackageSigningPayloadVersion } from "../../src/shared/packages/signing-payload.js";
import { PACKAGE_NAME_RE, isSystemPackage } from "../../src/shared/packages/constants.js";
import { SYSTEM_PACKAGE_KEY_ID } from "../../src/shared/packages/system-key.js";
import { readPublicKeys } from "./signing-keys.js";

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

    const { packagePublicKey } = readPublicKeys();
    const valid = isSystemPackage(metadata.name) && metadata.signature.keyId === SYSTEM_PACKAGE_KEY_ID && verifyPackage(metadata, packagePublicKey);

    console.log(valid ? "Signature valid" : "Signature invalid");

    if (!valid) process.exitCode = 1;
}

main().catch(error => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
});
