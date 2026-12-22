import type { PackageReader } from "../../packages/packageReader";
import type { WRTModuleLoader } from "./moduleLoader";
import { getPackageRelativePath, readPackageWRTFileSource, resolveWRTPath } from "./wrtFileSource";

export function createPackageModuleLoader(reader: PackageReader): WRTModuleLoader {
    const packageRoot = reader.root;

    return {
        async resolve(specifier, context) {
            if (!specifier) {
                throw new Error("Module specifier cannot be empty");
            }

            const id = resolveWRTPath(specifier, resolveWRTPath(context.dirname, context.cwd));
            getPackageRelativePath(packageRoot, id);

            return { id };
        },

        async load(module) {
            return {
                format: "wrt",
                source: (await readPackageWRTFileSource(reader, module.id)).code
            };
        }
    };
}
