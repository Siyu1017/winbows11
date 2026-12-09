import path from "../../fs/path";
import type { PackageReader } from "../../packages/packageReader";
import type { WRTModuleLoader } from "./moduleLoader";

function getPackageRelativePath(packageRoot: string, file: string): string {
    const relative = path.relative(packageRoot, file).replace(/\\/g, "/");
    if (!relative || relative === ".." || relative.startsWith("../") || path.isAbsolute(relative)) {
        throw new Error(`Module is outside package root: ${file}`);
    }

    return relative;
}

export function createPackageModuleLoader(reader: PackageReader): WRTModuleLoader {
    const packageRoot = path.normalize(reader.root);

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
            const relativePath = getPackageRelativePath(packageRoot, module.id);

            return {
                format: "wrt",
                source: await reader.readText(relativePath)
            };
        }
    };
}
