import path from "../../fs/path";
import type { NodeFS, Stats } from "../../fs/nodeFs";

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
    return {
        async resolve(specifier, context) {
            if (!specifier) {
                throw new Error("Module specifier cannot be empty");
            }

            return {
                id: path.resolve(context.dirname, specifier)
            };
        },

        async load(module, context) {
            const fs = await getFS(context.cwd);

            if (!await fs.exists(module.id)) {
                throw new Error(`Module not found: ${module.id}`);
            }

            const stat = await fs.stat(module.id) as Stats;
            if (!stat.isFile()) {
                throw new Error(`Module is not a file: ${module.id}`);
            }

            return {
                format: "wrt",
                source: await fs.readFile(module.id, "utf8")
            };
        }
    };
}
