
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import postcss from "rollup-plugin-postcss";
import commonjs from "@rollup/plugin-commonjs";
import resolve from "@rollup/plugin-node-resolve";
import terser from "@rollup/plugin-terser";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const resolvePath = (...parts) => path.join(__dirname, ...parts);

fs.rmSync(resolvePath("dist"), { recursive: true, force: true });
fs.rmSync(resolvePath("bin"), { recursive: true, force: true });

export default [
    {
        input: resolvePath("src/app.wrt"),
        output: {
            file: resolvePath("bin/App.wrt"),
            format: "cjs",
            banner: '//! $RTH={"type":"gui","icon":"../../favicon.ico"}',
            footer: "await module.exports();",
            plugins: [terser()],
            inlineDynamicImports: true
        },
        plugins: [resolve(), commonjs()]
    },
    {
        input: resolvePath("src/index.js"),
        output: {
            file: resolvePath("dist/index.js"),
            format: "cjs",
            plugins: [terser()],
            inlineDynamicImports: true
        },
        plugins: [
            resolve(),
            commonjs(),
            postcss({
                minimize: true
            })
        ]
    }
];
