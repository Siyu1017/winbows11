import path from "../../fs/path";
import { getPackageInstallRoot } from "../../packages/installer";
import type { PackageManager } from "../../packages/packageManager";
import type { WRTModuleLoader } from "./moduleLoader";

function getPackageRelativePath(packageRoot: string, file: string): string {
    const relative = path.relative(packageRoot, file).replace(/\\/g, "/");

    if (!relative || relative === ".." || relative.startsWith("../") || path.isAbsolute(relative)) {
        throw new Error(`Module is outside package root: ${file}`);
    }

    return relative;
}

export function createSystemPackageModuleLoader(packageManager: PackageManager, packageName: string): WRTModuleLoader {
    const packageRoot = path.normalize(getPackageInstallRoot(packageName, "system"));
    const readerPromise = packageManager.openSystemPackage(packageName);

    return {
        async resolve(specifier, context) {
            if (!specifier) {
                throw new Error("Module specifier cannot be empty");
            }

            const id = path.normalize(path.resolve(context.dirname, specifier));
            getPackageRelativePath(packageRoot, id);

            return { id };
        },

        async load(module) {
            const reader = await readerPromise;
            const relativePath = getPackageRelativePath(packageRoot, module.id);

            return {
                format: "wrt",
                source: await reader.readText(relativePath)
            };
        }
    };
}
