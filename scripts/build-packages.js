#!/usr/bin/env node
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ZipArchive } from "archiver";
import ignore from "ignore";
import chokidar from "chokidar";
import { signPackage } from "./packages/package-signing.js";
import { parsePackageLocales } from "../src/shared/packages/locales.js";
import { parseMessages } from "../src/shared/i18n.js";
import { officialArchivePath } from "../src/shared/packages/catalog-payload.js";
import { SYSTEM_PACKAGE_KEY_ID } from "../src/shared/packages/system-key.js";
import { comparePackageStrings } from "../src/shared/packages/signing-payload.js";
import { PACKAGE_SCHEMA_VERSION, PACKAGE_INDEX_SCHEMA_VERSION, PACKAGE_NAME_RE, VERSION_RE, COMMAND_RE, PROTOCOL_RE, PACKAGE_TYPES, SHA256_RE, isSystemPackage } from "../src/shared/packages/constants.js";
import { loadProjectConfig, canonicalPath } from "./project-config.js";
import { readPublicKeys, readPrivateKey } from "./packages/signing-keys.js";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, "..");
const appsRoot = path.join(projectRoot, "src", "packages", "apps");
const systemAppsRoot = path.join(projectRoot, "src", "packages", "system-apps");
const packageRoots = [appsRoot, systemAppsRoot];

const IGNORE_FILE = ".winbowsignore";
const BUILDER_IGNORES = [".git/", "node_modules/", IGNORE_FILE];

// Zip entries default to the source file's mtime, which drifts between
// checkouts/machines even when the file's content is unchanged. Pinning
// every entry to a fixed timestamp keeps the produced archive - and its
// sha256 - reproducible across builds.
const REPRODUCIBLE_ENTRY_DATE = new Date("1980-01-01T00:00:00.000Z");

function usage() {
    console.log(`Usage:
  node scripts/build-packages.js
  node scripts/build-packages.js [<package-name>] [options]

Options:
  --local          Update all packages or the named package in public/packages
  --catalog-only   Regenerate development indexes from existing candidate metadata
  -w, --watch    Watch the specified package
  -h, --help     Show this help

Examples:
  node scripts/build-packages.js
  node scripts/build-packages.js Microhard.VisualStudioCode
  node scripts/build-packages.js Microhard.VisualStudioCode --watch
`);
}

function parseArgs(argv) {
    const args = argv.slice(2);
    const options = {
        packageName: null,
        watch: false,
        catalogOnly: false,
        local: false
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
        if (arg === "--local") { options.local = true; continue; }
        if (arg === "--catalog-only") { options.catalogOnly = true; continue; }
        if (arg.startsWith("-")) throw new Error(`Unknown option: ${arg}`);
        if (options.packageName !== null) throw new Error(`Unexpected argument: ${arg}`);
        options.packageName = arg;
    }
    if (options.local && options.catalogOnly) throw new Error("--local cannot be combined with --catalog-only");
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
    const systemSource = path.dirname(path.resolve(packageDir)) === path.resolve(systemAppsRoot);
    if (systemSource !== isSystemPackage(manifest.name)) {
        throw new Error(`Package namespace does not match source directory: ${manifest.name}`);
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
    for (const file of Object.values(parsePackageLocales(manifest.locales) ?? {})) {
        parseMessages(JSON.parse(await fsp.readFile(path.join(packageDir, file), "utf8")));
    }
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
        normalizePackagePath(manifest.icon),
        ...Object.values(manifest.locales ?? {})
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
    entries.sort((a, b) => comparePackageStrings(a.name, b.name));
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
    const includedPaths = new Set(files.map(file => file.relativePath));
    for (const file of Object.values(manifest.locales ?? {})) {
        if (!includedPaths.has(file)) throw new Error(`Locale resource is excluded from the package: ${file}`);
    }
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
            // Package extraction does not use host filesystem permission bits.
            archive.file(file.absolutePath, { name: file.relativePath, date: REPRODUCIBLE_ENTRY_DATE, mode: 0o644 });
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

    for (const file of [...files].sort((a, b) => comparePackageStrings(a.relativePath, b.relativePath))) {
        const data = await fsp.readFile(file.absolutePath);

        content[file.relativePath] = {
            size: data.byteLength,
            sha256: crypto.createHash("sha256").update(data).digest("hex")
        };
    }

    return content;
}

function storeEntry(metadata) {
    const baseUrl = `/packages/${metadata.name}`;
    const release = {
        name: metadata.name,
        version: metadata.version,
        url: `${baseUrl}/package.json`,
        archiveSha256: metadata.archive.sha256
    };
    const system = isSystemPackage(metadata.name);
    const iconPath = normalizePackagePath(metadata.icon).split("/").map(encodeURIComponent).join("/");
    return {
        ...release,
        displayName: metadata.displayName,
        packageType: system ? "system" : "application",
        iconUrl: `${baseUrl}/${iconPath}`
    };
}

async function writePackageIndex(outputRoot, config) {
    const packages = await discoverPackages();
    const entries = [];
    const systemEntries = [];
    const archiveOrigin = config.archiveOrigin;
    const archiveBase = archiveOrigin === undefined ? null : new URL(archiveOrigin);
    if (archiveBase) {
        if (!["http:", "https:"].includes(archiveBase.protocol) || archiveBase.username || archiveBase.password) throw new Error("Invalid catalog archive base URL");
        if (!archiveBase.pathname.endsWith("/")) archiveBase.pathname += "/";
    }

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

        if (!SHA256_RE.test(metadata.archive?.sha256 ?? "")) {
            throw new Error(`Invalid built package archive hash: ${pkg.name}`);
        }

        const entry = storeEntry(metadata);
        const { name, version, url, archiveSha256 } = entry;
        const release = { name, version, url, archiveSha256 };
        if (entry.packageType === "system") {
            const archivePath = officialArchivePath(metadata.name);
            systemEntries.push({ ...release, archiveUrl: archiveBase ? new URL(archivePath.slice(1), archiveBase).href : archivePath });
        }
        entries.push(entry);
    }

    await Promise.all([
        fsp.writeFile(path.join(outputRoot, "packages.json"), `${JSON.stringify({ schemaVersion: PACKAGE_INDEX_SCHEMA_VERSION, packages: entries })}\n`, "utf8"),
        fsp.writeFile(path.join(outputRoot, "system-packages.candidate.json"), `${JSON.stringify({ packages: systemEntries })}\n`, "utf8")
    ]);
    return systemEntries;
}

async function buildPackage(packageDir, outputRoot, config) {
    const manifest = await readManifest(packageDir);
    const privateKey = isSystemPackage(manifest.name) ? readPrivateKey(config.systemPrivateKey, readPublicKeys().packagePublicKey) : undefined;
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

    if (privateKey) {
        packageMetadata.signature = signPackage(packageMetadata, privateKey, SYSTEM_PACKAGE_KEY_ID);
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
        entry: storeEntry(packageMetadata),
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
    packages.sort((a, b) => comparePackageStrings(a.name, b.name));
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

async function watchPackage(packageDir, rebuild) {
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
            const result = await rebuild();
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

async function buildPackageBatch(selected, outputRoot, config) {
    const results = [];
    console.log(`Building ${selected.length} package(s)...`);
    for (const pkg of selected) {
        const result = await buildPackage(pkg.packageDir, outputRoot, config);
        results.push(result);
        console.log(`Built ${result.name}@${result.version} (${result.size} bytes)`);
    }

    return results;
}

export async function buildAllPackages(outputRoot, { config = loadProjectConfig(), packageName } = {}) {
    outputRoot = path.resolve(outputRoot);
    const candidateRoot = path.join(config.releaseRoot, "packages");
    if (outputRoot !== config.candidateRoot && (path.dirname(outputRoot) !== candidateRoot || !/^pending-[A-Za-z0-9-]+$/.test(path.basename(outputRoot)))) {
        throw new Error("Package output must be an isolated development or release directory");
    }
    await fsp.mkdir(outputRoot, { recursive: true });
    if (path.relative(outputRoot, canonicalPath(outputRoot)) !== "") throw new Error("Package output must not be redirected");
    const packages = await discoverPackages();
    if (packages.length === 0) {
        throw new Error("No packages found");
    }

    const entries = await fsp.readdir(outputRoot, { withFileTypes: true });
    for (const entry of entries) {
        if (entry.isDirectory() && !packages.find(pkg => pkg.name === entry.name)) {
            if (packageName) throw new Error(`Package membership changed (${entry.name}). Bootstrap all packages first.`);
            await fsp.rm(path.join(outputRoot, entry.name), { force: true, recursive: true });
            console.log(`Removed ${entry.name}`)
        }
    }

    const selected = packageName ? packages.filter(pkg => pkg.name === packageName) : packages;
    if (!selected.length) throw new Error(`Package not found: ${packageName}`);
    if (packageName) for (const pkg of packages) {
        if (pkg.name !== packageName && !await exists(path.join(outputRoot, pkg.name, "package.json"))) throw new Error(`Cannot reuse missing package ${pkg.name}. Bootstrap all packages first.`);
    }
    await buildPackageBatch(selected, outputRoot, config);

    const catalogEntries = await writePackageIndex(outputRoot, config);

    console.log(`Packages written to ${relativeProjectPath(outputRoot)}`);
    return catalogEntries;
}

async function buildSelected(pkg, rebuild, watch) {
    const result = await rebuild();
    console.log(`Built ${result.name}@${result.version} (${result.size} bytes)`);
    if (watch) {
        await watchPackage(pkg.packageDir, rebuild);
        console.log(`Watching ${result.name}...`);
    }
}

async function main() {
    const options = parseArgs(process.argv);
    const config = loadProjectConfig();
    const outputRoot = config.candidateRoot;
    if (!options.local) {
        await fsp.mkdir(outputRoot, { recursive: true });
        if (!(await fsp.realpath(outputRoot)).startsWith(path.resolve(await fsp.realpath(projectRoot)) + path.sep)) {
            throw new Error("Package output resolved outside the project");
        }
    }
    if (options.catalogOnly) {
        if (options.packageName || options.watch) throw new Error("--catalog-only cannot be combined with a package name or watch mode");
        await writePackageIndex(outputRoot, config);
        return;
    }

    if (options.packageName) {
        // A local update only needs the selected source and the verified active
        // packages. Unfinished manifests in unrelated apps can be ignored.
        const pkg = options.local
            ? { name: options.packageName, packageDir: path.join(isSystemPackage(options.packageName) ? systemAppsRoot : appsRoot, options.packageName) }
            : await findPackage(options.packageName);
        if (!pkg || !await exists(pkg.packageDir)) throw new Error(`Package not found: ${options.packageName}`);
        const rebuild = async () => {
            if (options.local) {
                const { updateLocalPackages } = await import("./packages/local-update.js");
                const [result] = await updateLocalPackages(config, pkg.name, async stage => [
                    await buildPackage(pkg.packageDir, stage, config)
                ]);
                return result;
            }
            const result = await buildPackage(pkg.packageDir, outputRoot, config);
            await writePackageIndex(outputRoot, config);
            return result;
        };
        await buildSelected(pkg, rebuild, options.watch);
        return;
    }

    if (options.local) {
        const selected = await discoverPackages();
        if (!selected.length) throw new Error("No packages found");
        const { updateLocalPackages } = await import("./packages/local-update.js");
        await updateLocalPackages(config, null, stage => buildPackageBatch(selected, stage, config));
        return;
    }

    await buildAllPackages(outputRoot, { config });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main().catch(error => {
    console.error(`build-packages: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
});
