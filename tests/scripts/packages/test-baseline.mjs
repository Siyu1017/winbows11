import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import webpack from "webpack";
import { readPublicKeys, trustFingerprints } from "../../../scripts/packages/signing-keys.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));
export const packageDirectory = process.env.WINBOWS_TEST_PACKAGES_DIR ?? path.join(root, "public/packages");
export const testPublicKeys = process.env.WINBOWS_TEST_PACKAGES_DIR ? {
    packagePublicKey: fs.readFileSync(process.env.WINBOWS_TEST_SYSTEM_PUBLIC_KEY_FILE, "utf8"),
    catalogPublicKey: fs.readFileSync(process.env.WINBOWS_TEST_CATALOG_PUBLIC_KEY_FILE, "utf8")
} : readPublicKeys();

export function isolatedSigningEnvironment(env = process.env) {
    return Object.fromEntries(Object.entries(env).filter(([name]) => !/^WINBOWS_(SYSTEM_|CATALOG_)/i.test(name)));
}

// Replace only the source modules of the disposable browser bundle.
export function writeTestPublicKeys(directory, keys) {
    fs.mkdirSync(directory, { recursive: true });
    for (const [name, constant, pem] of [
        ["system", "SYSTEM_PACKAGE_PUBLIC_KEY", keys.packagePublicKey],
        ["catalog", "SYSTEM_CATALOG_PUBLIC_KEY", keys.catalogPublicKey]
    ]) {
        const file = name + "-key.js";
        const source = fs.readFileSync(path.join(root, "src/shared/packages", file), "utf8");
        const declaration = new RegExp("export const " + constant + " = .*;");
        if (!declaration.test(source)) throw new Error("Missing public key constant: " + constant);
        const updated = source.replace(declaration, "export const " + constant + " = " + JSON.stringify(pem) + ";");
        fs.writeFileSync(path.join(directory, file), updated);
    }
}

export function useTestPublicKeys(kernel, scratch, keys) {
    const directory = path.join(scratch, "test-public-keys");
    writeTestPublicKeys(directory, keys);
    kernel.plugins.push(new webpack.NormalModuleReplacementPlugin(
        /shared[\\/]packages[\\/](system|catalog)-key\.js$/,
        resource => { resource.request = path.join(directory, path.basename(resource.request)); }
    ));
    const fingerprints = trustFingerprints(keys);
    const definitions = kernel.plugins.find(plugin => plugin instanceof webpack.DefinePlugin).definitions;
    definitions.__WINBOWS_SYSTEM_KEY_FINGERPRINT__ = JSON.stringify(fingerprints.systemKeyFingerprint);
    definitions.__WINBOWS_CATALOG_KEY_FINGERPRINT__ = JSON.stringify(fingerprints.catalogKeyFingerprint);
}
