import type { PackageManager } from "../packages/packageManager";
import { fetchStoreCatalog } from "../packages/storeCatalog";
import { WinbowsDebugLog } from "../runtime/debugLog.js";

interface StartupPackageInstallationOptions {
    onStart?: () => void;
    warn?: (message: string, error?: unknown) => void;
}

export async function installStartupPackages(
    manager: PackageManager,
    packageNames: readonly string[],
    { onStart, warn = console.warn }: StartupPackageInstallationOptions = {}
): Promise<void> {
    if (!packageNames.length) return;

    const installed = new Set((await manager.list()).map(app => app.name));
    const missing = [...new Set(packageNames)].filter(name => !installed.has(name));
    WinbowsDebugLog.append({ module: "Boot", level: "info", args: [
        { event: "startup-package-availability", requested: packageNames.length, missing }
    ] });
    if (!missing.length) return;

    onStart?.();
    let releases;
    try {
        releases = await fetchStoreCatalog();
    } catch (error) {
        warn("Could not load the catalog for startup app installation.", error);
        return;
    }

    for (const name of missing) {
        const release = releases.get(name);
        if (!release) {
            warn(`Startup app is unavailable in the catalog: ${name}`);
            continue;
        }

        try {
            await manager.install(release.url, undefined, release);
        } catch (error) {
            warn(`Could not install startup app: ${name}`, error);
        }
    }
}
