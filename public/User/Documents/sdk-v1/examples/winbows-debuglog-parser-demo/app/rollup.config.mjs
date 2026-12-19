import resolve from '@rollup/plugin-node-resolve';
import terser from "@rollup/plugin-terser";
import fs from "fs";
import postcss from "rollup-plugin-postcss";
import commonjs from '@rollup/plugin-commonjs';
import typescript from '@rollup/plugin-typescript';
import { fileURLToPath } from 'node:url';

fs.rmSync('./dist', { recursive: true, force: true });

export default [{
    input: `./src/index.js`,
    output: {
        name: '_',
        file: `./dist/index.js`,
        format: 'es',
        banner: `/*!
 * Winbows Debug Log Parser Demo
 * Copyright (c) Microhard ${new Date().getFullYear()}
 * Github : Siyu1017/winbows11
 */`,
        plugins: [terser()]
    },
    plugins: [
        resolve({ extensions: [".mjs", ".js", ".json", ".node", ".ts"] }),
        typescript({
            tsconfig: fileURLToPath(new URL("../../../../../../../tsconfig.json", import.meta.url)),
            filterRoot: fileURLToPath(new URL("../../../../../../../", import.meta.url)),
            include: ["src/lib/devtool/**/*.ts"],
            compilerOptions: {
                allowJs: false,
                outDir: fileURLToPath(new URL("./dist", import.meta.url)),
                types: []
            }
        }),
        commonjs(),
        postcss({
            minimize: true
        })
    ],
    external: []
}];