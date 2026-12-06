#!/usr/bin/env node
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { ZipArchive } from "archiver";
import ignore from "ignore";
import chokidar from "chokidar";
import { signPackage } from "./packages/package-signing.js";
import { PACKAGE_SCHEMA_VERSION, PACKAGE_INDEX_SCHEMA_VERSION, PACKAGE_NAME_RE, VERSION_RE, COMMAND_RE, PROTOCOL_RE, PACKAGE_TYPES } from "../src/shared/packages/constants.js";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, "..");
const appsRoot = path.join(projectRoot, "src", "packages", "apps");
const systemAppsRoot = path.join(projectRoot, "src", "packages", "system-apps");
const packageRoots = [appsRoot, systemAppsRoot];
const outputRoot = path.join(projectRoot, "public", "packages");
const systemPackageIndexPath = path.join(outputRoot, "system-packages.json");
const packgeIndexPath = path.join(outputRoot, "packages.json");
const systemPrivateKeyPath = path.join(projectRoot, "keys", "winbows-system-private.pem");

const SYSTEM_SIGNING_KEY_ID = "winbows-system-1";
const IGNORE_FILE = ".winbowsignore";
const BUILDER_IGNORES = [".git/", "node_modules/", IGNORE_FILE];

// Zip entries default to the source file's mtime, which drifts between
// checkouts/machines even when the file's content is unchanged. Pinning
// every entry to a fixed timestamp keeps the produced archive - and its
// sha256 - reproducible across builds.
const REPRODUCIBLE_ENTRY_DATE = new Date("1980-01-01T00:00:00.000Z");

let systemPrivateKey = null;

async function getSystemPrivateKey() {
    if (systemPrivateKey !== null) return systemPrivateKey;
    try {
        systemPrivateKey = await fsp.readFile(systemPrivateKeyPath, "utf8");
    } catch (error) {
        if (error?.code === "ENOENT") {
            throw new Error(`System signing private key is missing: ${relativeProjectPath(systemPrivateKeyPath)}`);
        }
        throw error;
    }
    return systemPrivateKey;
}

function usage() {
    console.log(`Usage:
  node scripts/build-packages.js
  node scripts/build-packages.js <package-name> [options]

Options:
  -w, --watch    Watch the specified package
  -h, --help     Show this help

Examples:
  node scripts/build-packages.js
  node scripts/build-packages.js Microhard.VisualStudioCode
  node scripts/build-packages.js Microhard.VisualStudioCode --watch
`);
}

function isSystemPackage(packageDir) {
    return path.dirname(path.resolve(packageDir)) === path.resolve(systemAppsRoot);
}

function parseArgs(argv) {
    const args = argv.slice(2);
    const options = {
        packageName: null,
        watch: false
    };
    for (const arg of args) {
        if (arg === "-h" || arg === "--help") {
            usage();
            process.exit(0);
        }
        if (arg === "-w" || arg === "--watch") {
            options.watch = true;
            continue;
        }
        if (arg.startsWith("-")) throw new Error(`Unknown option: ${arg}`);
        if (options.packageName !== null) throw new Error(`Unexpected argument: ${arg}`);
        options.packageName = arg;
    }
    if (options.watch && !options.packageName) throw new Error("--watch requires a package name");
    if (options.packageName && !PACKAGE_NAME_RE.test(options.packageName)) {
        throw new Error(`Invalid package name: ${options.packageName}`);
    }
    return options;
}

async function exists(target) {
    try {
        await fsp.access(target);
        return true;
    } catch {
        return false;
    }
}

function relativeProjectPath(target) {
    return path.relative(projectRoot, target).replaceAll(path.sep, "/");
}

function normalizePackagePath(value) {
    return value.replaceAll("\\", "/").replace(/^\.\//, "");
}

function validatePackagePath(value, field) {
    if (typeof value !== "string" || !value.trim()) {
        throw new Error(`${field} must be a non-empty string`);
    }
    const normalized = value.replaceAll("\\", "/");
    if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized) || normalized.split("/").includes("..")) {
        throw new Error(`${field} must point inside the package`);
    }
}

function validateStringList(value, field, pattern) {
    if (value === undefined) return;
    if (!Array.isArray(value)) {
        throw new Error(`${field} must be an array`);
    }

    const seen = new Set();
    for (const item of value) {
        if (typeof item !== "string" || !pattern.test(item)) {
            throw new Error(`Invalid ${field} entry: ${String(item)}`);
        }
        if (seen.has(item)) {
            throw new Error(`Duplicate ${field} entry: ${item}`);
        }
        seen.add(item);
    }
}

function validateManifest(manifest, packageDir) {
    if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
        throw new Error("manifest.json must contain an object");
    }
    if (manifest.schemaVersion !== PACKAGE_SCHEMA_VERSION) {
        throw new Error(`Unsupported schemaVersion: ${manifest.schemaVersion}`);
    }
    if (!PACKAGE_NAME_RE.test(manifest.name ?? "")) {
        throw new Error(`Invalid package name: ${manifest.name}`);
    }
    const directoryName = path.basename(packageDir);
    if (manifest.name !== directoryName) {
        throw new Error(`Package directory "${directoryName}" does not match manifest name "${manifest.name}"`);
    }
    if (typeof manifest.displayName !== "string" || !manifest.displayName.trim()) {
        throw new Error("displayName is required");
    }
    if (!VERSION_RE.test(manifest.version ?? "")) {
        throw new Error(`Invalid version: ${manifest.version}`);
    }
    if (typeof manifest.description !== "string") {
        throw new Error("description must be a string");
    }
    if (typeof manifest.author !== "string" || !manifest.author.trim()) {
        throw new Error("author is required");
    }
    if (!PACKAGE_TYPES.has(manifest.type)) {
        throw new Error(`Unsupported package type: ${manifest.type}`);
    }
    validatePackagePath(manifest.entry, "entry");
    validatePackagePath(manifest.icon, "icon");
    validateStringList(manifest.commands, "commands", COMMAND_RE);
    validateStringList(manifest.protocols, "protocols", PROTOCOL_RE);
}

async function readManifest(packageDir) {
    const manifestPath = path.join(packageDir, "manifest.json");
    let source;
    try {
        source = await fsp.readFile(manifestPath, "utf8");
    } catch (error) {
        if (error?.code === "ENOENT") {
            throw new Error(`Missing manifest.json: ${relativeProjectPath(packageDir)}`);
        }
        throw error;
    }
    let manifest;
    try {
        manifest = JSON.parse(source);
    } catch {
        throw new Error(`Invalid JSON: ${relativeProjectPath(manifestPath)}`);
    }
    validateManifest(manifest, packageDir);
    const entryPath = path.resolve(packageDir, manifest.entry);
    const iconPath = path.resolve(packageDir, manifest.icon);
    if (!await exists(entryPath)) throw new Error(`Entry does not exist: ${manifest.entry}`);
    if (!await exists(iconPath)) throw new Error(`Icon does not exist: ${manifest.icon}`);
    return manifest;
}

async function createIgnoreMatcher(packageDir) {
    const matcher = ignore();
    matcher.add(BUILDER_IGNORES);
    const ignorePath = path.join(packageDir, IGNORE_FILE);
    try {
        matcher.add(await fsp.readFile(ignorePath, "utf8"));
    } catch (error) {
        if (error?.code !== "ENOENT") throw error;
    }
    return matcher;
}

function ensureRequiredFilesIncluded(manifest, matcher) {
    const requiredFiles = [
        "manifest.json",
        normalizePackagePath(manifest.entry),
        normalizePackagePath(manifest.icon)
    ];
    for (const file of requiredFiles) {
        if (matcher.ignores(file)) {
            throw new Error(`Required package file cannot be ignored: ${file}`);
        }
    }
}

async function collectFiles(root, matcher, relative = "") {
    const directory = path.join(root, relative);
    const entries = await fsp.readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    const files = [];
    for (const entry of entries) {
        const relativePath = path.join(relative, entry.name);
        const packagePath = relativePath.replaceAll(path.sep, "/");
        const matchPath = entry.isDirectory() ? `${packagePath}/` : packagePath;
        if (matcher.ignores(matchPath)) continue;
        if (entry.isDirectory()) {
            files.push(...await collectFiles(root, matcher, relativePath));
            continue;
        }
        if (!entry.isFile()) continue;
        files.push({
            absolutePath: path.join(root, relativePath),
            relativePath: packagePath
        });
    }
    return files;
}

async function createArchive(sourceDir, outputFile, manifest) {
    const matcher = await createIgnoreMatcher(sourceDir);
    ensureRequiredFilesIncluded(manifest, matcher);
    const files = await collectFiles(sourceDir, matcher);
    await fsp.mkdir(path.dirname(outputFile), { recursive: true });

    await new Promise((resolve, reject) => {
        const output = fs.createWriteStream(outputFile);
        const archive = new ZipArchive({
            zlib: { level: 9 },
            forceUTC: true,
            // Archiver stats files concurrently and queues each entry as its
            // stat resolves, so with the default concurrency the write order
            // (and therefore the resulting archive bytes) can vary between
            // runs even though `files` itself is sorted. Serializing the stat
            // queue keeps entries in the same, sorted order every build.
            statConcurrency: 1
        });

        output.on("close", resolve);
        output.on("error", reject);
        archive.on("error", reject);
        archive.pipe(output);

        for (const file of files) {
            archive.file(file.absolutePath, { name: file.relativePath, date: REPRODUCIBLE_ENTRY_DATE });
        }

        archive.finalize();
    });

    return files;
}

async function hashFile(file) {
    return new Promise((resolve, reject) => {
        const hash = crypto.createHash("sha256");
        const stream = fs.createReadStream(file);
        stream.on("data", chunk => hash.update(chunk));
        stream.on("error", reject);
        stream.on("end", () => resolve(hash.digest("hex")));
    });
}

async function createContentManifest(files) {
    const content = {};

    for (const file of [...files].sort((a, b) => a.relativePath.localeCompare(b.relativePath))) {
        const data = await fsp.readFile(file.absolutePath);

        content[file.relativePath] = {
            size: data.byteLength,
            sha256: crypto.createHash("sha256").update(data).digest("hex")
        };
    }

    return content;
}

async function writePackageIndex() {
    const packages = await discoverPackages();
    const entries = [];

    for (const pkg of packages) {
        const metadataPath = path.join(outputRoot, pkg.name, "package.json");
        if (!await exists(metadataPath)) continue;

        const metadata = JSON.parse(await fsp.readFile(metadataPath, "utf8"));
        if (metadata.name !== pkg.name) {
            throw new Error(`Built package name mismatch: ${pkg.name}`);
        }

        if (!VERSION_RE.test(metadata.version ?? "")) {
            throw new Error(`Invalid built package version: ${pkg.name}`);
        }

        if (!/^[a-f0-9]{64}$/.test(metadata.archive?.sha256 ?? "")) {
            throw new Error(`Invalid built package archive hash: ${pkg.name}`);
        }

        entries.push({
            name: metadata.name,
            version: metadata.version,
            url: `/packages/${metadata.name}/package.json`,
            archiveSha256: metadata.archive.sha256
        });
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));

    await fsp.writeFile(packgeIndexPath, `${JSON.stringify({ schemaVersion: PACKAGE_INDEX_SCHEMA_VERSION, packages: entries })}\n`, "utf8");
}

async function writeSystemPackageIndex() {
    const packages = (await discoverPackages()).filter(pkg => isSystemPackage(pkg.packageDir));
    const entries = [];

    for (const pkg of packages) {
        const metadataPath = path.join(outputRoot, pkg.name, "package.json");
        if (!await exists(metadataPath)) continue;

        const metadata = JSON.parse(await fsp.readFile(metadataPath, "utf8"));
        if (metadata.name !== pkg.name) {
            throw new Error(`Built package name mismatch: ${pkg.name}`);
        }

        if (!VERSION_RE.test(metadata.version ?? "")) {
            throw new Error(`Invalid built package version: ${pkg.name}`);
        }

        if (!/^[a-f0-9]{64}$/.test(metadata.archive?.sha256 ?? "")) {
            throw new Error(`Invalid built package archive hash: ${pkg.name}`);
        }

        entries.push({
            name: metadata.name,
            version: metadata.version,
            url: `/packages/${metadata.name}/package.json`,
            archiveSha256: metadata.archive.sha256
        });
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));

    await fsp.writeFile(systemPackageIndexPath, `${JSON.stringify({ schemaVersion: PACKAGE_INDEX_SCHEMA_VERSION, packages: entries })}\n`, "utf8");
}

async function buildPackage(packageDir) {
    const manifest = await readManifest(packageDir);
    const outputDir = path.join(outputRoot, manifest.name);
    const archiveName = `${manifest.name}.zip`;
    const archivePath = path.join(outputDir, archiveName);
    await fsp.rm(outputDir, { recursive: true, force: true });
    await fsp.mkdir(outputDir, { recursive: true });

    const files = await createArchive(packageDir, archivePath, manifest);
    const stat = await fsp.stat(archivePath);
    const sha256 = await hashFile(archivePath);
    const contentFiles = await createContentManifest(files);
    const packageMetadata = {
        ...manifest,
        archive: {
            file: archiveName,
            size: stat.size,
            sha256
        },
        content: {
            files: contentFiles
        }
    };

    if (isSystemPackage(packageDir)) {
        const privateKey = await getSystemPrivateKey();
        packageMetadata.signature = signPackage(packageMetadata, privateKey, SYSTEM_SIGNING_KEY_ID);
    }
    await fsp.writeFile(path.join(outputDir, "package.json"), `${JSON.stringify(packageMetadata)}\n`, "utf8");
    const iconRelativePath = normalizePackagePath(manifest.icon);
    const iconSource = path.resolve(packageDir, iconRelativePath);
    const iconOutput = path.join(outputDir, ...iconRelativePath.split("/"));
    await fsp.mkdir(path.dirname(iconOutput), { recursive: true });
    await fsp.copyFile(iconSource, iconOutput);
    return {
        name: manifest.name,
        version: manifest.version,
        size: stat.size,
        sha256
    };
}

async function discoverPackages() {
    const packages = [];
    const names = new Map();
    for (const root of packageRoots) {
        if (!await exists(root)) continue;
        const entries = await fsp.readdir(root, { withFileTypes: true });
        for (const entry of entries) {
            if (!entry.isDirectory()) continue;
            const packageDir = path.join(root, entry.name);
            const manifest = await readManifest(packageDir);
            const existing = names.get(manifest.name);
            if (existing) {
                throw new Error(`Duplicate package name "${manifest.name}": ${relativeProjectPath(existing.packageDir)}, ${relativeProjectPath(packageDir)}`);
            }
            const record = {
                name: manifest.name,
                packageDir,
                manifest
            };
            names.set(manifest.name, record);
            packages.push(record);
        }
    }
    packages.sort((a, b) => a.name.localeCompare(b.name));
    return packages;
}

async function findPackage(packageName) {
    const packages = await discoverPackages();
    return packages.find(pkg => pkg.name === packageName) ?? null;
}

function isBuilderWatchIgnored(packageDir, filePath) {
    const relativePath = path.relative(packageDir, filePath).replaceAll(path.sep, "/");
    if (!relativePath || relativePath.startsWith("..")) return false;
    const segments = relativePath.split("/");
    return segments.includes(".git") || segments.includes("node_modules");
}

async function watchPackage(packageDir) {
    let matcher = await createIgnoreMatcher(packageDir);
    let timer = null;
    let building = false;
    let pending = false;

    const runBuild = async () => {
        if (building) {
            pending = true;
            return;
        }
        building = true;
        try {
            const result = await buildPackage(packageDir);
            if (isSystemPackage(packageDir)) {
                await writeSystemPackageIndex();
            }
            await writePackageIndex();
            console.log(`Rebuilt ${result.name}@${result.version} (${result.size} bytes)`);
        } catch (error) {
            console.error(`Build failed: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
            building = false;
            if (pending) {
                pending = false;
                scheduleBuild();
            }
        }
    };

    const scheduleBuild = () => {
        clearTimeout(timer);
        timer = setTimeout(runBuild, 100);
    };

    const watcher = chokidar.watch(packageDir, {
        ignoreInitial: true,
        ignored: filePath => isBuilderWatchIgnored(packageDir, filePath)
    });

    watcher.on("all", async (event, filePath) => {
        if (!["add", "change", "unlink", "addDir", "unlinkDir"].includes(event)) return;
        const relativePath = path.relative(packageDir, filePath).replaceAll(path.sep, "/");
        if (!relativePath || relativePath.startsWith("..")) return;
        if (relativePath === IGNORE_FILE) {
            try {
                matcher = await createIgnoreMatcher(packageDir);
            } catch (error) {
                console.error(`Failed to reload ${IGNORE_FILE}: ${error instanceof Error ? error.message : String(error)}`);
                return;
            }
            scheduleBuild();
            return;
        }
        const matchPath = event === "addDir" || event === "unlinkDir" ? `${relativePath}/` : relativePath;
        if (matcher.ignores(matchPath)) return;
        scheduleBuild();
    });

    watcher.on("error", error => {
        console.error(`Watch error: ${error instanceof Error ? error.message : String(error)}`);
    });

    return watcher;
}

async function main() {
    const options = parseArgs(process.argv);
    await fsp.mkdir(outputRoot, { recursive: true });

    if (options.packageName) {
        const pkg = await findPackage(options.packageName);
        if (!pkg) throw new Error(`Package not found: ${options.packageName}`);
        const result = await buildPackage(pkg.packageDir);
        if (isSystemPackage(pkg.packageDir)) {
            await writeSystemPackageIndex();
        }
        await writePackageIndex();
        console.log(`Built ${result.name}@${result.version} (${result.size} bytes)`);
        if (options.watch) {
            await watchPackage(pkg.packageDir);
            console.log(`Watching ${result.name}...`);
        }
        return;
    }

    const packages = await discoverPackages();
    if (packages.length === 0) {
        console.log("No packages found.");
        return;
    }

    const entries = await fsp.readdir(outputRoot, { withFileTypes: true });
    for (const entry of entries) {
        if (entry.isDirectory() && !packages.find(pkg => pkg.name === entry.name)) {
            await fsp.rmdir(path.join(outputRoot, entry.name), { force: true, recursive: true });
            console.log(`Removed ${entry.name}`)
        }
    }

    console.log(`Building ${packages.length} package(s)...`);
    for (const pkg of packages) {
        const result = await buildPackage(pkg.packageDir);
        console.log(`Built ${result.name}@${result.version} (${result.size} bytes)`);
    }

    await writeSystemPackageIndex();
    await writePackageIndex();

    console.log(`Packages written to ${relativeProjectPath(outputRoot)}`);
}

main().catch(error => {
    console.error(`build-packages: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
});
