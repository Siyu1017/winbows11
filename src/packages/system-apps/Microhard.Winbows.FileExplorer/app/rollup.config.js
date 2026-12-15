
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import postcss from "rollup-plugin-postcss";
import commonjs from "@rollup/plugin-commonjs";
import resolve from "@rollup/plugin-node-resolve";
import terser from "@rollup/plugin-terser";
import json from "@rollup/plugin-json";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const resolvePath = (...parts) => path.join(__dirname, ...parts);

fs.rmSync(resolvePath("dist"), { recursive: true, force: true });
fs.rmSync(resolvePath("bin"), { recursive: true, force: true });

const apps = ["FileExplorer", "FilePicker", "FileViewerChooser", "FileTransfer", "Properties"];

export default apps.map(name => {
    const list = [];
    const appPath = resolvePath(`src/packages/${name}/app.wrt`);
    const indexPath = resolvePath(`src/packages/${name}/index.js`);
    if (fs.existsSync(appPath)) {
        list.push({
            input: appPath,
            output: {
                file: resolvePath(`bin/${name}.wrt`),
                format: "cjs",
                banner: '//! $RTH={"type":"gui"}',
                footer: "await module.exports();",
                plugins: [terser()]
            },
            plugins: [resolve(), commonjs()]
        })
    }
    if (fs.existsSync(indexPath)) {
        list.push({
            input: indexPath,
            output: {
                file: resolvePath(`dist/${name}.js`),
                format: "es",
                plugins: [terser()],
                inlineDynamicImports: true
            },
            plugins: [
                resolve(),
                postcss({ minimize: true, extract: false })
            ]
        })
    }
    return list;
}).flat().concat(fs.readdirSync(resolvePath("src/packages/shared/pages")).filter(file => file.endsWith('.js')).map(file => ({
    input: resolvePath(`src/packages/shared/pages/${file}`),
    output: {
        file: resolvePath("dist/pages/" + file),
        format: "cjs",
        plugins: [terser()],
        inlineDynamicImports: true
    },
    plugins: [
        resolve(),
        commonjs(),
        json(),
        postcss({ minimize: true, extract: false })
    ]
}))).concat([{
    input: resolvePath("src/packages/shared/explorer/_router.js"),
    output: {
        file: resolvePath("dist/_router.js"),
        format: "cjs",
        plugins: [terser()],
        inlineDynamicImports: true
    },
    plugins: [
        resolve(),
        commonjs()
    ]
}]);

// export default [
//     {
//         input: {
//             FileExplorer: resolvePath("src/packages/FileExplorer/app.wrt"),
//             FilePicker: resolvePath("src/packages/FilePicker/app.wrt")
//         },
//         output: {
//             dir: resolvePath("bin"),
//             entryFileNames: "[name].wrt",
//             format: "cjs",
//             banner: '//! $RTH={"type":"gui"}',
//             footer: "await module.exports();",
//             plugins: [terser()]
//         },
//         plugins: [resolve(), commonjs()]
//     },
//     {
//         input: {
//             FileExplorer: resolvePath("src/packages/FileExplorer/index.js"),
//             FilePicker: resolvePath("src/packages/FilePicker/index.js")
//         },
//         output: {
//             dir: resolvePath("dist"),
//             entryFileNames: "[name].js",
//             format: "es",
//             plugins: [terser()],
//             inlineDynamicImports: true
//         },
//         plugins: [
//             resolve(),
//             postcss({
//                 minimize: true,
//                 extract: false
//             })
//         ]
//     },
//     {
//         input: resolvePath("src/packages/shared/explorer/_router.js"),
//         output: {
//             file: resolvePath("dist/_router.js"),
//             format: "cjs",
//             plugins: [terser()],
//             inlineDynamicImports: true
//         },
//         plugins: [
//             resolve(),
//             commonjs()
//         ]
//     }
// ];
