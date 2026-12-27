import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import process from "node:process";
import webpack from "webpack";
import { fileURLToPath } from "node:url";
import { bundleVSCodeWrtTypes } from "./generate-vscode-types.js";
import { comparePackageStrings } from "../src/shared/packages/signing-payload.js";
import { readCatalogIdentity } from "./packages/catalog-signing.js";
import { verifyPackageArtifacts } from "./packages/verify-artifacts.js";
import { loadProjectConfig, canonicalPath } from "./project-config.js";
import { readPublicKeys, trustFingerprints } from "./packages/signing-keys.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, "..");
process.chdir(rootDir);
const projectConfig = loadProjectConfig();
const outputIndex = process.argv.indexOf("--output-dir");
const publicDir = outputIndex === -1 ? path.join(rootDir, "public") : path.resolve(rootDir, process.argv[outputIndex + 1] ?? "");
const stagingDir = path.dirname(publicDir);
if (publicDir !== path.join(rootDir, "public") && (path.dirname(stagingDir) !== projectConfig.releaseRoot ||
    !/^incomplete-[A-Za-z0-9-]+$/.test(path.basename(stagingDir)) || path.basename(publicDir) !== "public")) {
    throw new Error("Kernel output must be public or an isolated release directory under dev/releases");
}
const scriptsDir = path.join(publicDir, "assets", "scripts");
const styleDir = path.join(publicDir, "assets", "styles");
const buildJson = path.join(publicDir, "build.json");
const buildFetchJson = path.join(publicDir, "build-fetch.json");

function parseArgs() {
    const args = process.argv.slice(2);
    const modeIndex = args.indexOf("--mode");
    const mode = modeIndex !== -1 ? args[modeIndex + 1] : "production";
    if (!["production", "development", "none"].includes(mode)) throw new Error(`Invalid webpack mode: ${mode}`);
    return {
        mode,
        watch: args.includes("--watch"),
        privateSourceMaps: args.includes("--private-source-maps"),
        typesGenerated: args.includes("--types-generated")
    };
}

function formatBytes(bytes, decimals = 2) {
    if (bytes === 0) return "0 Bytes";
    const k = 1024;
    const dm = Math.max(0, decimals);
    const sizes = ["Bytes", "KB", "MB", "GB", "TB", "PB", "EB", "ZB", "YB"];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${parseFloat((bytes / Math.pow(k, i)).toFixed(dm))} ${sizes[i]}`;
}

function createBuildId() {
    return crypto.randomBytes(8).toString("hex");
}

async function clean() {
    if (!(await fs.promises.realpath(publicDir)).startsWith(path.resolve(await fs.promises.realpath(rootDir)) + path.sep)) throw new Error("Kernel output resolved outside the project");
    await Promise.all([
        fs.promises.rm(scriptsDir, { recursive: true, force: true }),
        fs.promises.rm(styleDir, { recursive: true, force: true }),
        fs.promises.rm(path.join(publicDir, "install.html"), { force: true }),
        fs.promises.rm(buildJson, { force: true }),
        fs.promises.rm(buildFetchJson, { force: true })
    ]);
}

async function generateFileTable() {
    let totalSize = 0;
    const fileTable = [];
    const ignored = new Set([
        "build.json",
        "build-fetch.json"
    ]);

    async function walk(directory) {
        const entries = await fs.promises.readdir(directory, { withFileTypes: true });
        entries.sort((a, b) => comparePackageStrings(a.name, b.name));

        for (const entry of entries) {
            const filePath = path.join(directory, entry.name);

            if (entry.isDirectory()) {
                await walk(filePath);
                continue;
            }

            const relative = path.relative(publicDir, filePath).replace(/\\/g, "/");
            if (ignored.has(relative)) continue;

            const stats = await fs.promises.stat(filePath);
            totalSize += stats.size;
            fileTable.push(`C:/${relative}`);
        }
    }

    await walk(path.join(publicDir, "Winbows"));
    await walk(path.join(publicDir, "User"));

    return { totalSize, fileTable };
}

async function finalizeBuild(buildId, catalogIdentity, publicKeys) {
    const currentCatalog = await readCatalogIdentity(path.join(publicDir, "packages", "system-packages.json"), publicKeys.catalogPublicKey);
    if (currentCatalog.catalog_sha256 !== catalogIdentity.catalog_sha256) throw new Error("Official catalog changed during Kernel build");
    const { totalSize, fileTable } = await generateFileTable();
    const buildTime = Date.now();

    const fingerprints = trustFingerprints(publicKeys);
    const trust = { system_key_fingerprint: fingerprints.systemKeyFingerprint, catalog_key_fingerprint: fingerprints.catalogKeyFingerprint };
    await Promise.all([
        fs.promises.writeFile(buildJson, JSON.stringify({
            build_id: buildId,
            build_time: buildTime,
            size: totalSize,
            ...catalogIdentity,
            ...trust,
            table: fileTable
        })),
        fs.promises.writeFile(buildFetchJson, JSON.stringify({
            size: totalSize,
            build_time: buildTime,
            build_id: buildId,
            ...catalogIdentity,
            ...trust
        }))
    ]);

    console.log(`Build ID: ${buildId}`);
    console.log(`Total size: ${formatBytes(totalSize)}`);
}

function printWebpackStats(stats) {
    console.log(stats.toString({
        colors: true,
        chunks: false,
        modules: false,
        children: true
    }));
}

async function main() {
    const { mode, watch, privateSourceMaps, typesGenerated } = parseArgs();
    if (path.relative(publicDir, canonicalPath(publicDir)) !== "") throw new Error("Kernel output must not be redirected");
    const publicKeys = readPublicKeys();
    const catalogIdentity = await readCatalogIdentity(path.join(publicDir, "packages", "system-packages.json"), publicKeys.catalogPublicKey);
    await verifyPackageArtifacts(path.join(publicDir, "packages"), publicKeys);
    const buildId = createBuildId();
    if (privateSourceMaps && (mode !== "production" || watch)) {
        throw new Error("--private-source-maps requires a one-time production build");
    }
    const mapDirectory = privateSourceMaps && path.join(rootDir, "logs", "private-source-maps", buildId);

    await clean();
    if (!typesGenerated) await bundleVSCodeWrtTypes();

    const { default: webpackConfig } = await import("../webpack.config.js");
    const config = typeof webpackConfig === "function"
        ? webpackConfig({ BUILD_ID: buildId, PRIVATE_SOURCE_MAPS: mapDirectory, PUBLIC_DIR: publicDir, CATALOG_IDENTITY: catalogIdentity }, { mode })
        : webpackConfig;

    const configs = Array.isArray(config) ? config : [config];
    for (const item of configs) item.mode ??= mode;

    const compiler = webpack(configs);
    if (watch) {
        compiler.watch({}, async (error, stats) => {
            if (error) {
                console.error(error);
                return;
            }
            printWebpackStats(stats);
            if (stats.hasErrors()) return;

            try {
                await finalizeBuild(buildId, catalogIdentity, publicKeys);
            } catch (error) {
                console.error("Failed to finalize build:", error);
            }
        });

        return;
    }

    compiler.run(async (error, stats) => {
        if (error) {
            console.error(error);
            process.exitCode = 1;
            return;
        }

        printWebpackStats(stats);

        if (stats.hasErrors()) {
            process.exitCode = 1;
            compiler.close(() => { });
            return;
        }

        try {
            await finalizeBuild(buildId, catalogIdentity, publicKeys);
            if (mapDirectory) console.log(`Private kernel source maps: ${mapDirectory}`);
        } catch (error) {
            console.error("Failed to finalize build:", error);
            process.exitCode = 1;
        } finally {
            compiler.close(closeError => {
                if (closeError) {
                    console.error(closeError);
                    process.exitCode = 1;
                }
            });
        }
    });
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
