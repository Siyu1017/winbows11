import { cp, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { generateKeyPairSync, sign } from "node:crypto";
import { pathToFileURL } from "node:url";
import webpack from "webpack";
import { createSystemCatalogPayloadBytes, MIN_SYSTEM_CATALOG_SEQUENCE, SYSTEM_CATALOG_KEY_ID, SYSTEM_CATALOG_SCHEMA_VERSION } from "../../../src/shared/packages/catalog-payload.js";
import { readCatalogIdentity } from "../../../scripts/packages/catalog-signing.js";
import { verifyPackageArtifacts } from "../../../scripts/packages/verify-artifacts.js";

export async function buildCandidateFixture(root) {
    // Build package candidates in a disposable project with test-only signing keys.
    // The production catalog, signing keys and release history are never modified.
    const fixture = path.join(root, "fixture");
    for (const relative of ["src/packages", "src/shared/packages", "scripts/packages"]) {
        await cp(path.resolve(relative), path.join(fixture, relative), { recursive: true });
    }
    await cp(path.resolve("src/shared/i18n.js"), path.join(fixture, "src/shared/i18n.js"));
    await cp(path.resolve("scripts/build-packages.js"), path.join(fixture, "scripts/build-packages.js"));
    await writeFile(path.join(fixture, "package.json"), JSON.stringify({ type: "module" }));
    await mkdir(path.join(fixture, "keys"));
    const system = generateKeyPairSync("ed25519");
    const catalog = generateKeyPairSync("ed25519");
    const systemPublicKey = system.publicKey.export({ type: "spki", format: "pem" });
    const catalogPublicKey = catalog.publicKey.export({ type: "spki", format: "pem" });
    await writeFile(path.join(fixture, "keys/winbows-system-private.pem"), system.privateKey.export({ type: "pkcs8", format: "pem" }));
    const systemKeyPath = path.join(fixture, "src/shared/packages/system-key.js");
    const catalogKeyPath = path.join(fixture, "src/shared/packages/catalog-key.js");
    await writeFile(systemKeyPath, "export const SYSTEM_PACKAGE_KEY_ID = \"winbows-system-1\"; export const SYSTEM_PACKAGE_PUBLIC_KEY = " + JSON.stringify(systemPublicKey) + ";");
    await writeFile(catalogKeyPath, "export const SYSTEM_CATALOG_PUBLIC_KEY = " + JSON.stringify(catalogPublicKey) + ";");
    const { buildAllPackages } = await import(pathToFileURL(path.join(fixture, "scripts/build-packages.js")).href);
    const packages = path.join(fixture, "dev/packages");
    const entries = await buildAllPackages(packages);
    const document = { schemaVersion: SYSTEM_CATALOG_SCHEMA_VERSION, keyId: SYSTEM_CATALOG_KEY_ID,
        releaseSequence: MIN_SYSTEM_CATALOG_SEQUENCE, generatedAt: new Date().toISOString(), packages: entries };
    const signed = { ...document, signature: sign(null, createSystemCatalogPayloadBytes(document), catalog.privateKey).toString("base64") };
    const catalogPath = path.join(packages, "system-packages.json");
    await writeFile(catalogPath, JSON.stringify(signed));
    await verifyPackageArtifacts(packages, { catalogPublicKey, packagePublicKey: systemPublicKey });
    const identity = await readCatalogIdentity(catalogPath, catalogPublicKey);

    return { packages, identity, plugins: [
        new webpack.NormalModuleReplacementPlugin(/system-key\.js$/, systemKeyPath),
        new webpack.NormalModuleReplacementPlugin(/catalog-key\.js$/, catalogKeyPath)
    ] };
}
