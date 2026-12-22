import type { PackageManager } from "../../packages/packageManager";
import type { WRTModuleLoader } from "./moduleLoader";
import { createPackageModuleLoader } from "./packageModuleLoader";

export function createSystemPackageModuleLoader(packageManager: PackageManager, packageName: string): WRTModuleLoader {
    let loader: Promise<WRTModuleLoader> | undefined;
    const getLoader = () => loader ??= packageManager.openSystemPackage(packageName).then(createPackageModuleLoader);

    return {
        async resolve(specifier, context) {
            return (await getLoader()).resolve(specifier, context);
        },
        async load(module, context) {
            return (await getLoader()).load(module, context);
        }
    };
}
