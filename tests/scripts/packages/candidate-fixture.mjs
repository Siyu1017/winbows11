import { cp, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { generateKeyPairSync } from "node:crypto";
import { pathToFileURL } from "node:url";
import { writeTestPublicKeys } from "./test-baseline.mjs";
import { readCatalogIdentity } from "../../../scripts/packages/catalog-signing.js";

export async function buildCandidateFixture(root) {
    // Build package candidates in a disposable project with test-only signing keys.
    // The production catalog, signing keys and release history are never modified.
    const fixture = path.join(root, "fixture");
    for (const relative of ["src/packages", "src/shared/packages", "scripts", "types/wrt"]) {
        await cp(path.resolve(relative), path.join(fixture, relative), { recursive: true });
    }
    await cp(path.resolve("src/shared/i18n.js"), path.join(fixture, "src/shared/i18n.js"));
    await writeFile(path.join(fixture, "package.json"), JSON.stringify({ type: "module" }));
    await mkdir(path.join(fixture, "keys"), { recursive: true });
    await mkdir(path.join(fixture, "public"));
    const system = generateKeyPairSync("ed25519");
    const catalog = generateKeyPairSync("ed25519");
    const systemPublicKey = system.publicKey.export({ type: "spki", format: "pem" });
    const catalogPublicKey = catalog.publicKey.export({ type: "spki", format: "pem" });
    const systemKeyPath = path.join(fixture, "keys/winbows-system-public.pem");
    const catalogKeyPath = path.join(fixture, "keys/winbows-catalog-public.pem");
    await writeFile(path.join(fixture, "keys/winbows-system-private.pem"), system.privateKey.export({ type: "pkcs8", format: "pem" }), {mode: 0o600});
    await writeFile(path.join(fixture, "keys/winbows-catalog-private.pem"), catalog.privateKey.export({ type: "pkcs8", format: "pem" }), {mode: 0o600});
    await writeFile(systemKeyPath, systemPublicKey);
    await writeFile(catalogKeyPath, catalogPublicKey);
    writeTestPublicKeys(path.join(fixture, "src/shared/packages"), { packagePublicKey: systemPublicKey, catalogPublicKey });
    const { loadProjectConfig } = await import(pathToFileURL(path.join(fixture, "scripts/project-config.js")).href);
    const config = loadProjectConfig({ env: {} });
    const { withReleaseLock } = await import(pathToFileURL(path.join(fixture, "scripts/release-state.js")).href);
    const { bootstrapPackages } = await import(pathToFileURL(path.join(fixture, "scripts/packages/bootstrap.js")).href);
    await withReleaseLock(owner => bootstrapPackages(owner, { config }), config.lockFile);
    const packages = path.join(fixture, "public/packages");
    const catalogPath = path.join(packages, "system-packages.json");
    const identity = await readCatalogIdentity(catalogPath, catalogPublicKey);
    return { packages, identity, publicKeys: { packagePublicKey: systemPublicKey, catalogPublicKey }, systemKeyPath, catalogKeyPath, fixture, config };
}
