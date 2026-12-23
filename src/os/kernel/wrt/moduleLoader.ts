import type { NodeFS, Stats } from "../../fs/nodeFs";
import type { PackageReader } from "../../packages/packageReader";
import { getManagedPackageFile, getPackageRelativePath, readPackageWRTFileSource, readWRTFileSource, resolveWRTPath } from "./wrtFileSource";

export interface WRTModuleResolveContext {
    dirname: string;
    cwd: string;
    parentURL: string;
}

export interface WRTModuleLoadContext {
    dirname: string;
    cwd: string;
    parentURL: string;
}

export interface WRTResolvedModule {
    id: string;
}

export type WRTLoadedModule =
    | {
        format: "wrt";
        source: string;
    }
    | {
        format: "builtin";
        exports: unknown;
    };

export interface WRTModuleLoader {
    resolve(specifier: string, context: WRTModuleResolveContext): Promise<WRTResolvedModule>;
    load(module: WRTResolvedModule, context: WRTModuleLoadContext): Promise<WRTLoadedModule>;
}

export type WRTFileSystemProvider = (cwd: string) => Promise<NodeFS>;

export function createDefaultWRTModuleLoader(getFS: WRTFileSystemProvider): WRTModuleLoader {
    // An unmanaged runtime can import a managed module. Keep the authenticated
    // package version pinned for its subsequent imports within this runtime.
    const readers = new Map<string, PackageReader>();
    const checkParentScope = (filename: string, parentURL: string, cwd: string) => {
        const parent = getManagedPackageFile(resolveWRTPath(parentURL, cwd));
        if (parent) getPackageRelativePath(parent.root, filename);
    };
    return {
        async resolve(specifier, context) {
            if (!specifier) {
                throw new Error("Module specifier cannot be empty");
            }

            const id = resolveWRTPath(specifier, resolveWRTPath(context.dirname, context.cwd));
            checkParentScope(id, context.parentURL, context.cwd);
            return { id };
        },

        async load(module, context) {
            const filename = resolveWRTPath(module.id, context.cwd);
            checkParentScope(filename, context.parentURL, context.cwd);
            const fs = await getFS(context.cwd);

            const managed = getManagedPackageFile(filename);
            if (!managed) {
                if (!await fs.exists(filename)) throw new Error(`Module not found: ${filename}`);
                const stat = await fs.stat(filename) as Stats;
                if (!stat.isFile()) throw new Error(`Module is not a file: ${filename}`);
            }

            const reader = managed && readers.get(managed.root);
            const source = reader ? await readPackageWRTFileSource(reader, filename) : await readWRTFileSource(fs, filename);
            if (source.packageReader) readers.set(source.packageReader.root, source.packageReader);
            return {
                format: "wrt",
                source: source.code
            };
        }
    };
}
