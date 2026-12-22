import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { comparePackageStrings } from "../src/shared/packages/signing-payload.js";

const root = fileURLToPath(new URL("../", import.meta.url));

export async function renderVSCodeWrtTypes(typeRoot = path.join(root, "types/wrt")) {
    const files = [];

    async function collect(directory) {
        const entries = await fs.readdir(directory, { withFileTypes: true });
        entries.sort((a, b) => comparePackageStrings(a.name, b.name));

        for (const entry of entries) {
            const entryPath = path.join(directory, entry.name);
            if (entry.isDirectory()) await collect(entryPath);
            else if (entry.name.endsWith(".d.ts") && entry.name !== "index.d.ts") files.push(entryPath);
        }
    }

    await collect(typeRoot);

    const withoutReferences = source => source.replace(/\r\n/g, "\n").replace(/^\/\/\/\s*<reference[^\n]*>\s*\r?\n/gm, "");
    const declarations = await Promise.all(files.map(async file => withoutReferences(await fs.readFile(file, "utf8"))));
    const index = await fs.readFile(path.join(typeRoot, "index.d.ts"), "utf8");
    const globals = withoutReferences(index).replace(/export\s*\{\s*\};?\s*/, "").replace(/declare global\s*\{([\s\S]*)\}\s*$/, "$1");

    return `/* Auto-generated from types/wrt. Do not edit. */\n\n${declarations.join("\n")}\n${globals}\n`;
}

export async function bundleVSCodeWrtTypes(typeRoot = path.join(root, "types/wrt"), wrtOutput = path.join(root, "src/packages/apps/Microhard.VisualStudioCode/wrt.d.ts")) {
    const declaration = await renderVSCodeWrtTypes(typeRoot);
    await fs.mkdir(path.dirname(wrtOutput), { recursive: true });
    await fs.writeFile(wrtOutput, declaration);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    bundleVSCodeWrtTypes().then(() => console.log("Generated VSCode WRT declarations")).catch(error => {
        console.error(error);
        process.exitCode = 1;
    });
}
