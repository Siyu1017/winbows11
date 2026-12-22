import type { NodeFS } from "../../fs/nodeFs";
import path from "../../fs/path";
import { formatVolumePath, resolveVolumePath } from "../../fs/volume";
import ModuleManager from "../../moduleManager";
import { REGULAR_PACKAGES_ROOT, SYSTEM_PACKAGES_ROOT } from "../../packages/installer";
import type { PackageManager } from "../../packages/packageManager";
import { PackageReader } from "../../packages/packageReader";
import type { PackageType } from "../../packages/types";

export interface WRTFileSource {
    readonly code: string;
    readonly filename: string;
    readonly dirname: string;
    readonly packageReader: PackageReader | null;
}

interface ManagedPackageFile {
    name: string;
    root: string;
    packageType: PackageType;
}

type OpenPackage = (name: string) => Promise<PackageReader>;

const verifiedSources = new WeakSet<WRTFileSource>();

/** Use the VFS's volume-qualified paths, including volume-root-relative paths. */
export function resolveWRTPath(filename: string, cwd = "C:/"): string {
    const normalized = filename.replaceAll("\\", "/");
    const base = resolveVolumePath(cwd, "C:/");
    if (normalized.startsWith("/")) return formatVolumePath(base.volumeId, normalized);
    const resolved = resolveVolumePath(normalized, formatVolumePath(base.volumeId, base.path));
    return formatVolumePath(resolved.volumeId, resolved.path);
}

export function getManagedPackageFile(filename: string): ManagedPackageFile | null {
    const roots = [
        { root: SYSTEM_PACKAGES_ROOT, packageType: "system" as const },
        { root: REGULAR_PACKAGES_ROOT, packageType: "application" as const }
    ];
    for (const { root, packageType } of roots) {
        if (filename !== root && !filename.startsWith(`${root}/`)) continue;
        const [name, ...parts] = filename.slice(root.length + 1).split("/");
        if (!name || parts.length === 0) {
            throw new Error(`Invalid executable path inside package root: ${filename}`);
        }
        return { name, root: `${root}/${name}`, packageType };
    }
    return null;
}

export function getPackageRelativePath(root: string, filename: string): string {
    if (!filename.startsWith(`${root}/`)) {
        throw new Error(`Module is outside package root: ${filename}`);
    }
    return filename.slice(root.length + 1);
}

function createFileSource(filename: string, code: string, packageReader: PackageReader | null): WRTFileSource {
    const source = Object.freeze({ filename, dirname: path.dirname(filename), code, packageReader });
    verifiedSources.add(source);
    return source;
}

export function isVerifiedWRTFileSource(source: WRTFileSource | undefined, filename: string, code: string): boolean {
    return !!source && verifiedSources.has(source) && source.filename === filename && source.code === code;
}

/** Resolve the manager lazily. Unmanaged scripts also run before package startup. */
async function openInstalledPackage(name: string): Promise<PackageReader> {
    const manager = ModuleManager.get("PackageManager") as PackageManager | null;
    if (!manager) throw new Error(`Package Manager is unavailable for managed execution: ${name}`);
    return manager.openPackage(name);
}

export async function readPackageWRTFileSource(reader: PackageReader, filename: string): Promise<WRTFileSource> {
    if (!PackageReader.isVerified(reader)) throw new Error(`Package reader has not been verified: ${filename}`);
    const resolved = resolveWRTPath(filename);
    const relative = getPackageRelativePath(reader.root, resolved);
    await reader.assertCurrentReceipt();
    return createFileSource(resolved, await reader.readText(relative), reader);
}

/** Resolve before reading, so no spelling of a managed path falls back to raw FS reads. */
export async function readWRTFileSource(fs: NodeFS, filename: string, cwd = "C:/", openPackage: OpenPackage = openInstalledPackage): Promise<WRTFileSource> {
    const resolved = resolveWRTPath(filename, cwd);
    const managed = getManagedPackageFile(resolved);
    if (!managed) return createFileSource(resolved, await fs.readFile(resolved, "utf8"), null);

    try {
        const reader = await openPackage(managed.name);
        if (reader.packageType !== managed.packageType || reader.root !== managed.root) {
            throw new Error(`Package type or identity does not match managed package root: ${managed.name}`);
        }
        return await readPackageWRTFileSource(reader, resolved);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw Object.assign(new Error(`Managed package verification failed for ${resolved}: ${message}`, { cause: error }), {
            code: "ERR_PACKAGE_VERIFICATION"
        });
    }
}

/** Local HTML scripts are read through the same source policy before being combined. */
export async function readWRTWindowHTML(fs: NodeFS, source: WRTFileSource) {
    if (!verifiedSources.has(source)) throw new Error("Window HTML source has not been verified");
    const template = document.createElement("template");
    template.innerHTML = source.code;
    const scripts: string[] = [];
    const externalScripts: string[] = [];
    for (const script of template.content.querySelectorAll("script")) {
        const src = script.getAttribute("src");
        if (!src) {
            scripts.push(script.textContent || "");
        } else if (!src.startsWith("/") && !/^[a-z]:[\\/]/i.test(src) && /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(src)) {
            // An external URL is explicitly requested by the HTML document.
            externalScripts.push(src);
        } else {
            const filename = resolveWRTPath(src, source.dirname);
            const scriptSource = source.packageReader
                ? await readPackageWRTFileSource(source.packageReader, filename)
                : await readWRTFileSource(fs, filename);
            if (!source.packageReader && scriptSource.packageReader) {
                throw new Error(`Managed package script requires a managed window context: ${filename}`);
            }
            scripts.push(scriptSource.code);
        }
        script.remove();
    }
    return { template, externalScripts, source: createFileSource(source.filename, scripts.join("\n"), source.packageReader) };
}
