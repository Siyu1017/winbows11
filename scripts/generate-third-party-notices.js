import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, "..");

const packageLockPath = path.join(projectRoot, "package-lock.json");
const licensesDir = path.join(projectRoot, "licenses");
const thirdPartyDir = path.join(licensesDir, "third-party");
const noticePath = path.join(licensesDir, "THIRD_PARTY_NOTICES.md");

const licenseFilePattern = /^(license|licence|copying|notice)(\..*)?$/i;

function normalizeRepository(repository) {
    if (typeof repository === "string") {
        return repository;
    }

    if (repository && typeof repository.url === "string") {
        return repository.url;
    }

    return null;
}

function normalizeLicense(pkg) {
    if (typeof pkg.license === "string") {
        return pkg.license;
    }

    if (Array.isArray(pkg.licenses)) {
        return pkg.licenses.map(license => typeof license === "string" ? license : license?.type).filter(Boolean).join(" OR ");
    }

    return "UNKNOWN";
}

function createLicenseFileName(name, version) {
    const safeName = name.replace(/^@/, "").replaceAll("/", "__").replace(/[^A-Za-z0-9._-]/g, "_");
    const safeVersion = version.replace(/[^A-Za-z0-9._+-]/g, "_");
    return `${safeName}-${safeVersion}.txt`;
}

async function readJSON(filePath) {
    return JSON.parse(await fs.readFile(filePath, "utf8"));
}

async function findLicenseFiles(packageRoot) {
    let entries;

    try {
        entries = await fs.readdir(packageRoot, {
            withFileTypes: true
        });
    } catch {
        return [];
    }

    return entries.filter(entry => entry.isFile() && licenseFilePattern.test(entry.name)).map(entry => entry.name).sort((a, b) => a.localeCompare(b));
}

async function readLicenseText(packageRoot, files) {
    const sections = [];

    for (const file of files) {
        let content;

        try {
            content = await fs.readFile(path.join(packageRoot, file), "utf8");
        } catch {
            continue;
        }

        sections.push([`===== ${file} =====`, "", content.trim()].join("\n"));
    }

    return sections.join("\n\n");
}

async function collectPackages() {
    const lock = await readJSON(packageLockPath);

    if (!lock.packages || typeof lock.packages !== "object") {
        throw new Error("package-lock.json does not contain a packages table");
    }

    const packages = new Map();

    for (const [packagePath, lockEntry] of Object.entries(lock.packages)) {
        if (!packagePath || !packagePath.includes("node_modules/")) {
            continue;
        }

        if (lockEntry.link || lockEntry.dev === true) {
            continue;
        }

        const packageRoot = path.join(projectRoot, packagePath);
        const packageJsonPath = path.join(packageRoot, "package.json");

        let pkg;

        try {
            pkg = await readJSON(packageJsonPath);
        } catch {
            console.warn(`Skipping package without readable package.json: ${packagePath}`);
            continue;
        }

        if (typeof pkg.name !== "string" || typeof pkg.version !== "string") {
            console.warn(`Skipping invalid package metadata: ${packagePath}`);
            continue;
        }

        const key = `${pkg.name}@${pkg.version}`;

        if (packages.has(key)) {
            continue;
        }

        packages.set(key, {
            name: pkg.name,
            version: pkg.version,
            license: normalizeLicense(pkg),
            repository: normalizeRepository(pkg.repository),
            homepage: typeof pkg.homepage === "string" ? pkg.homepage : null,
            packageRoot
        });
    }

    return [...packages.values()].sort((a, b) => {
        const name = a.name.localeCompare(b.name);

        if (name !== 0) {
            return name;
        }

        return a.version.localeCompare(b.version);
    });
}

async function generate() {
    const packages = await collectPackages();

    await fs.rm(thirdPartyDir, {
        recursive: true,
        force: true
    });

    await fs.mkdir(thirdPartyDir, {
        recursive: true
    });

    const notice = [
        "# Third-Party Notices",
        "",
        "Winbows11 includes third-party software distributed under their respective licenses.",
        "",
        "The presence of a package in this file does not change the license of Winbows11 itself.",
        "",
        `Generated from production dependencies in package-lock.json. ${packages.length} package versions found.`,
        ""
    ];

    const missingLicenses = [];

    for (const pkg of packages) {
        const licenseFiles = await findLicenseFiles(pkg.packageRoot);
        const licenseText = await readLicenseText(pkg.packageRoot, licenseFiles);
        const licenseFileName = createLicenseFileName(pkg.name, pkg.version);
        const relativeLicensePath = `third-party/${licenseFileName}`;

        notice.push(
            `## ${pkg.name}`,
            "",
            `- Version: ${pkg.version}`,
            `- License: ${pkg.license}`
        );

        if (pkg.repository) {
            notice.push(`- Repository: ${pkg.repository}`);
        }

        if (pkg.homepage) {
            notice.push(`- Homepage: ${pkg.homepage}`);
        }

        if (licenseText) {
            await fs.writeFile(path.join(thirdPartyDir, licenseFileName), `${licenseText}\n`, "utf8");
            notice.push(`- License text: \`${relativeLicensePath}\``);
        } else {
            notice.push("- License text: Not found in installed package");
            missingLicenses.push(`${pkg.name}@${pkg.version} (${pkg.license})`);
        }

        notice.push("");
    }

    await fs.writeFile(noticePath, `${notice.join("\n")}\n`, "utf8");

    console.log(`Generated third-party notices for ${packages.length} production package versions.`);
    console.log(`Notice: ${path.relative(projectRoot, noticePath)}`);
    console.log(`License files: ${path.relative(projectRoot, thirdPartyDir)}`);

    if (missingLicenses.length > 0) {
        console.warn("");
        console.warn("Packages without a bundled license file:");

        for (const pkg of missingLicenses) {
            console.warn(`  - ${pkg}`);
        }

        process.exitCode = 0;
    }
}

generate().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
