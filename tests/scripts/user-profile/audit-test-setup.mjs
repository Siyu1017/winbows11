import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import ts from 'typescript';

// Use the project's compiler semantics for extensionless and implicit type-only imports.
registerHooks({
    resolve(specifier, context, nextResolve) {
        // These older regression fixtures were moved under tests/scripts without adjusting their source imports.
        if (context.parentURL?.includes('/tests/scripts/') && specifier.startsWith('../../src/')) {
            return nextResolve('../' + specifier, context);
        }
        try {
            return nextResolve(specifier, context);
        } catch (error) {
            if (error.code !== 'ERR_MODULE_NOT_FOUND' || !specifier.startsWith('.') || /\.[a-z]+$/i.test(specifier)) throw error;
            return nextResolve(`${specifier}.ts`, context);
        }
    },
    load(url, context, nextLoad) {
        if (!new URL(url).pathname.endsWith('.ts')) return nextLoad(url, context);
        const source = readFileSync(new URL(url), 'utf8');
        return { format: 'module', shortCircuit: true, source: ts.transpileModule(source, {
            compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext }
        }).outputText };
    }
});

// Existing runtime diagnostics normally receive these constants from webpack.
globalThis.__BUILD_ID__ = '1234567890abcdef';
globalThis.__VERSION__ = 'audit';
globalThis.__MODE__ = 'development';
