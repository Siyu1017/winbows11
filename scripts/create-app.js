#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import * as p from "@clack/prompts";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, "..");
const templateRoot = path.join(scriptDir, "templates", "create-app");
const commonTemplateRoot = path.join(templateRoot, "common");
const defaultIconPath = path.join(commonTemplateRoot, "favicon.ico");
const defaultIgnorePath = path.join(commonTemplateRoot, ".winbowsignore");
const appsRoot = path.join(projectRoot, "src", "packages", "apps");
const systemAppsRoot = path.join(projectRoot, "src", "packages", "system-apps");
const packageRoots = [appsRoot, systemAppsRoot];

const PACKAGE_NAME_RE = /^[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z][A-Za-z0-9_-]*){0,2}$/;
const SYSTEM_PACKAGE_NAME_RE = /^Microhard\.Winbows\.[A-Za-z][A-Za-z0-9_-]*$/;
const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function usage() {
    console.log(`Usage:
  node scripts/create-app.js [display-name] [options]

Options:
  --system                 Create a system application
  --application            Create a normal application
  --gui                    Create a GUI application
  --cli                    Create a CLI application
  --developer <name>       Application developer/author
  --package-name <name>    Override generated package name
  --version <version>      Application version
  --description <text>     Application description
  -y, --yes                Skip final confirmation
  -h, --help               Show this help

Examples:
  node scripts/create-app.js
  node scripts/create-app.js Paint
  node scripts/create-app.js Paint --developer "Siyu Studio" --gui
  node scripts/create-app.js Explorer --system --gui
  node scripts/create-app.js Tool --developer Siyu --cli
  node scripts/create-app.js Paint --developer "Siyu Studio" --package-name Siyu.Paint
`);
}

function parseArgs(argv) {
    const args = argv.slice(2);
    const options = {
        displayName: null,
        packageType: null,
        appType: null,
        developer: null,
        packageName: null,
        version: null,
        description: null,
        yes: false
    };
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === "-h" || arg === "--help") {
            usage();
            process.exit(0);
        }
        if (arg === "-y" || arg === "--yes") {
            options.yes = true;
            continue;
        }
        if (arg === "--system") {
            if (options.packageType && options.packageType !== "system") throw new Error("--system and --application cannot be used together");
            options.packageType = "system";
            continue;
        }
        if (arg === "--application") {
            if (options.packageType && options.packageType !== "application") throw new Error("--system and --application cannot be used together");
            options.packageType = "application";
            continue;
        }
        if (arg === "--gui") {
            if (options.appType && options.appType !== "gui") throw new Error("--gui and --cli cannot be used together");
            options.appType = "gui";
            continue;
        }
        if (arg === "--cli") {
            if (options.appType && options.appType !== "cli") throw new Error("--gui and --cli cannot be used together");
            options.appType = "cli";
            continue;
        }
        if (arg === "--developer") {
            options.developer = args[++i];
            if (!options.developer) throw new Error("--developer requires a value");
            continue;
        }
        if (arg === "--package-name") {
            options.packageName = args[++i];
            if (!options.packageName) throw new Error("--package-name requires a value");
            continue;
        }
        if (arg === "--version") {
            options.version = args[++i];
            if (!options.version) throw new Error("--version requires a value");
            continue;
        }
        if (arg === "--description") {
            options.description = args[++i];
            if (options.description === undefined) throw new Error("--description requires a value");
            continue;
        }
        if (arg.startsWith("-")) throw new Error(`Unknown option: ${arg}`);
        if (options.displayName !== null) throw new Error(`Unexpected argument: ${arg}`);
        options.displayName = arg;
    }
    return options;
}

function cancelIfNeeded(value) {
    if (!p.isCancel(value)) return value;
    p.cancel("Operation cancelled.");
    process.exit(0);
}

function escapeJavaScriptString(value) {
    return JSON.stringify(value).slice(1, -1);
}

function validateDisplayName(value) {
    const displayName = value?.trim();
    if (!displayName) return "Application name is required";
    if (displayName.length > 128) return "Application name cannot exceed 128 characters";
    if (/[\x00-\x1f\x7f]/.test(displayName)) return "Application name cannot contain control characters";
}

function validateDeveloper(value) {
    const developer = value?.trim();
    if (!developer) return "Developer is required";
    if (developer.length > 128) return "Developer cannot exceed 128 characters";
    if (/[\x00-\x1f\x7f]/.test(developer)) return "Developer cannot contain control characters";
}

function validatePackageName(value, packageType) {
    const packageName = value?.trim();
    if (!packageName) return "Package name is required";
    if (packageName.length > 128) return "Package name cannot exceed 128 characters";
    if (!PACKAGE_NAME_RE.test(packageName)) return "Package name must contain 1-3 valid dot-separated segments";
    if (packageType === "system" && !SYSTEM_PACKAGE_NAME_RE.test(packageName)) return "System apps must use Microhard.Winbows.<Name>";
    if (packageType === "application" && packageName.startsWith("Microhard.Winbows.")) return "Microhard.Winbows.* is reserved for system apps";
}

function validateVersion(value) {
    const version = value?.trim();
    if (!version) return "Version is required";
    if (!VERSION_RE.test(version)) return "Version must be a valid semantic version";
}

function toIdentitySegment(displayName) {
    let value = displayName.trim().replace(/[^A-Za-z0-9_-]+/g, "");
    if (!value) return "App";
    if (!/^[A-Za-z]/.test(value)) value = `App${value}`;
    return value;
}

function toNamespaceSegment(developer) {
    let value = developer
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^A-Za-z0-9_-]+/g, "");
    if (!value) return null;
    if (!/^[A-Za-z]/.test(value)) value = `Developer${value}`;
    return value;
}

function createManifest({ packageName, displayName, version, description, author, appType }) {
    return {
        schemaVersion: 1,
        name: packageName,
        displayName,
        version,
        description,
        author,
        type: appType === "gui" ? "gui-app" : "cli-app",
        entry: "app.wrt",
        icon: "./favicon.ico"
    };
}

async function pathExists(target) {
    try {
        await fs.access(target);
        return true;
    } catch {
        return false;
    }
}

function relativeProjectPath(target) {
    return path.relative(projectRoot, target).replaceAll(path.sep, "/");
}

async function findExistingPackages(packageName) {
    const matches = [];
    for (const root of packageRoots) {
        const packageDir = path.join(root, packageName);
        if (await pathExists(packageDir)) matches.push(packageDir);
    }
    return matches;
}

async function assertPackageNameAvailable(packageName) {
    const matches = await findExistingPackages(packageName);
    if (matches.length === 0) return;
    throw new Error(`Package "${packageName}" already exists: ${matches.map(relativeProjectPath).join(", ")}`);
}

function renderTemplate(template, variables) {
    return template.replace(/\{\{([A-Z0-9_]+)\}\}/g, (match, key) => {
        if (!(key in variables)) throw new Error(`Unknown template variable: ${key}`);
        return variables[key];
    });
}

async function readTemplate(appType, fileName) {
    return fs.readFile(path.join(templateRoot, appType, fileName), "utf8");
}

async function createApplication({ packageName, displayName, version, description, author, packageType, appType }) {
    const sourceRoot = packageType === "system" ? systemAppsRoot : appsRoot;
    const appRoot = path.join(sourceRoot, packageName);
    await assertPackageNameAvailable(packageName);
    if (!await pathExists(defaultIconPath)) throw new Error(`Default icon is missing: ${relativeProjectPath(defaultIconPath)}`);
    if (!await pathExists(defaultIgnorePath)) throw new Error(`Default ignore file is missing: ${relativeProjectPath(defaultIgnorePath)}`);

    const appTemplate = await readTemplate(appType, "app.wrt");
    const variables = { APP_NAME: escapeJavaScriptString(displayName) };
    const manifest = createManifest({ packageName, displayName, version, description, author, appType });
    const files = [
        ["manifest.json", `${JSON.stringify(manifest, null, 2)}\n`],
        ["app.wrt", renderTemplate(appTemplate, variables)]
    ];

    if (appType === "gui") {
        const windowTemplate = await readTemplate("gui", "window.js");
        files.push(["window.js", renderTemplate(windowTemplate, variables)]);
    }

    await fs.mkdir(appRoot, { recursive: true });
    try {
        for (const [fileName, content] of files) {
            await fs.writeFile(path.join(appRoot, fileName), content, "utf8");
        }
        await Promise.all([
            fs.copyFile(defaultIconPath, path.join(appRoot, "favicon.ico")),
            fs.copyFile(defaultIgnorePath, path.join(appRoot, ".winbowsignore"))
        ]);
        return { appRoot, manifest };
    } catch (error) {
        await fs.rm(appRoot, { recursive: true, force: true });
        throw error;
    }
}

async function main() {
    const options = parseArgs(process.argv);
    p.intro("Create Winbows App");

    let displayName = options.displayName;
    if (displayName) {
        const error = validateDisplayName(displayName);
        if (error) throw new Error(error);
        displayName = displayName.trim();
    } else {
        displayName = cancelIfNeeded(await p.text({
            message: "Application name:",
            placeholder: "My First App",
            validate: validateDisplayName
        })).trim();
    }

    let description = options.description;
    if (description === null) {
        const value = cancelIfNeeded(await p.text({
            message: "Description:",
            placeholder: "A Winbows application"
        }));
        description = String(value ?? "").trim();
    } else {
        description = description.trim();
    }

    let version = options.version;
    if (version) {
        const error = validateVersion(version);
        if (error) throw new Error(error);
        version = version.trim();
    } else {
        version = cancelIfNeeded(await p.text({
            message: "Version:",
            initialValue: "1.0.0",
            validate: validateVersion
        })).trim();
    }

    let packageType = options.packageType;
    if (!packageType) {
        packageType = cancelIfNeeded(await p.select({
            message: "Package type:",
            options: [
                { value: "application", label: "Application", hint: "Normal Winbows application" },
                { value: "system", label: "System application", hint: "Built-in Winbows system app" }
            ],
            initialValue: "application"
        }));
    }

    let author;
    let suggestedNamespace;

    if (packageType === "system") {
        author = "Microhard Corporation";
        suggestedNamespace = "Microhard";
    } else {
        author = options.developer;

        if (author) {
            const error = validateDeveloper(author);
            if (error) throw new Error(error);
            author = author.trim();
        } else {
            author = cancelIfNeeded(await p.text({
                message: "Developer:",
                placeholder: "Developer",
                validate: validateDeveloper
            })).trim();
        }

        suggestedNamespace = toNamespaceSegment(author);
    }

    const identityName = toIdentitySegment(displayName);
    const suggestedPackageName = packageType === "system"
        ? `Microhard.Winbows.${identityName}`
        : suggestedNamespace
            ? `${suggestedNamespace}.${identityName}`
            : null;

    let packageName = options.packageName;
    if (packageName) {
        const error = validatePackageName(packageName, packageType);
        if (error) throw new Error(error);
        packageName = packageName.trim();
    } else {
        packageName = cancelIfNeeded(await p.text({
            message: "Package name:",
            ...(suggestedPackageName
                ? { initialValue: suggestedPackageName }
                : { placeholder: `namespace.${identityName}` }),
            validate(value) {
                return validatePackageName(value, packageType);
            }
        })).trim();
    }

    await assertPackageNameAvailable(packageName);

    let appType = options.appType;
    if (!appType) {
        appType = cancelIfNeeded(await p.select({
            message: "Application type:",
            options: [
                { value: "gui", label: "GUI", hint: "Application with a window" },
                { value: "cli", label: "CLI", hint: "Command-line application" }
            ],
            initialValue: "gui"
        }));
    }

    const sourceRoot = packageType === "system" ? systemAppsRoot : appsRoot;
    const targetPath = path.join(sourceRoot, packageName);

    p.note([
        `Name:         ${packageName}`,
        `Display name: ${displayName}`,
        `Version:      ${version}`,
        `Author:       ${author}`,
        `Description:  ${description || "(none)"}`,
        `Package type: ${packageType}`,
        `App type:     ${appType}`,
        `Entry:        app.wrt`,
        `Icon:         favicon.ico`,
        `Path:         ${relativeProjectPath(targetPath)}`
    ].join("\n"), "Application");

    if (!options.yes) {
        const confirmed = cancelIfNeeded(await p.confirm({
            message: `Create ${packageName}?`,
            initialValue: true
        }));
        if (!confirmed) {
            p.cancel("Operation cancelled.");
            return;
        }
    }

    const result = await createApplication({
        packageName,
        displayName,
        version,
        description,
        author,
        packageType,
        appType
    });

    const files = appType === "gui"
        ? ["manifest.json", ".winbowsignore", "app.wrt", "favicon.ico", "window.js"]
        : ["manifest.json", ".winbowsignore", "app.wrt", "favicon.ico"];

    p.note(files.map(file => `  ${file}`).join("\n"), relativeProjectPath(result.appRoot));
    p.outro(`Created ${packageName}`);
}

main().catch(error => {
    p.log.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
});