import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const locations = process.platform === "win32" ? [
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, "Google/Chrome/Application/chrome.exe"),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Google/Chrome/Application/chrome.exe"),
    process.env["ProgramFiles(x86)"] && path.join(process.env["ProgramFiles(x86)"], "Microsoft/Edge/Application/msedge.exe")
] : process.platform === "darwin" ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"] : ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"];

const browser = process.argv[2] ?? locations.find(file => file && existsSync(file)) ?? "chrome";
const checks = [
    { name: "TypeScript", args: ["node_modules/typescript/bin/tsc", "--noEmit"] },
    { name: "Signing, release and WRT parser regressions", args: ["--test", "tests/scripts/packages/signing.test.mjs", "tests/scripts/release/release.test.mjs", "tests/scripts/wrt-stdio/parser.test.mjs"] },
    { name: "Package signing, migration and execution browser regressions", args: ["tests/scripts/packages/run.mjs", browser] },
    { name: "Full boot and WRT stdio browser regression", args: ["tests/scripts/wrt-stdio/run.mjs", browser] }
];

try {
    if (process.argv.length > 3) throw new Error("Usage: npm run release:check [-- <Chromium executable>]");
    for (const { name, args } of checks) {
        console.log(`Release check: ${name}`);
        const result = spawnSync(process.execPath, args, { cwd: root, stdio: "inherit", windowsHide: true });
        if (result.error) throw result.error;
        if (result.status !== 0) throw new Error(`${name} failed (${result.status ?? result.signal})`);
    }
    console.log("All local release checks passed.");
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
