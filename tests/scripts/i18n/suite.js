import "../../../src/os/startup/boot.js";
import ModuleManager from "../../../src/os/moduleManager.js";
import i18n from "../../../src/os/i18n/i18n.ts";
import { LANGUAGE_PREFERENCE } from "../../../src/os/i18n/localization.ts";
import { sha256Hex } from "../../../src/os/packages/verification.ts";
import { zipSync, strToU8 } from "fflate";
import { testBundledUI } from "./ui-suite.js";

const name = "Example.Localization";
const otherName = "Example.Legacy";
const endpoint = "/i18n-test-packages/";
const probe = `
    const publish = () => window.i18nProbe.push([
        process.argv[2], Localization.locale,
        Localization.t("test.message", { name: "Sam", count: 0 }),
        Localization.t("test.fallback"),
        Localization.t("test.missing", {}, "Inline fallback"),
        Localization.t("lockscreen.signin")
    ]);
    const unsubscribe = Localization.onChange(publish);
    if (process.argv[2] === "legacy") unsubscribe();
    publish();
`;

async function fixture(packageName, version, messages) {
    const manifest = {
        schemaVersion: 1, name: packageName, version, type: "cli-app",
        displayName: packageName, description: "", author: "Test",
        entry: "app.wrt", icon: "icon.ico",
        ...(messages ? { locales: { "en-US": "locales/en-US.json", "zh-TW": "locales/zh-TW.json" } } : {})
    };
    const files = {
        "manifest.json": strToU8(JSON.stringify(manifest)),
        "app.wrt": strToU8(probe),
        "icon.ico": new Uint8Array()
    };
    for (const [locale, catalog] of Object.entries(messages ?? {})) {
        files[manifest.locales[locale]] = strToU8(JSON.stringify(catalog));
    }
    const archive = zipSync(files);
    const content = await Promise.all(Object.entries(files).map(async ([file, bytes]) =>
        [file, { sha256: await sha256Hex(bytes), size: bytes.length }]
    ));
    const metadata = {
        ...manifest, archive: { file: "archive.zip", size: archive.length, sha256: await sha256Hex(archive) },
        content: { files: Object.fromEntries(content) }
    };
    return { archive, metadata };
}

function check(actual, expected) {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        throw new Error(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
}

async function nextProbe(label, expected) {
    const deadline = performance.now() + 4000;
    while (!window.i18nProbe.length && performance.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    check(window.i18nProbe.shift(), [label, ...expected]);
}

async function test() {
    const system = ModuleManager.get("System");
    const originalFetch = window.fetch;
    const manager = ModuleManager.get("PackageManager");
    const launcher = ModuleManager.get("WRTLauncher");
    const preference = localStorage.getItem(LANGUAGE_PREFERENCE);
    check([...navigator.languages], ["fr-FR", "zh-Hant-HK", "en-US"]);
    check([...system.language.supportedLocales], ["en-US", "zh-TW"]);
    check(system.language.locale, preference ?? "zh-TW");
    check(document.documentElement.lang, system.language.locale);
    if (preference) return "Restored explicit preference after reload";

    const first = await fixture(name, "1.0.0", {
        "en-US": { "test.message": "Hello {{name}} ({{count}})", "test.fallback": "English fallback" },
        "zh-TW": { "test.message": "你好，{{ name }}（{{count}}）", "lockscreen.signin": "Package text" }
    });
    const update = await fixture(name, "1.0.0", {
        "en-US": { "test.message": "Welcome {{name}}", "test.fallback": "English fallback" },
        "zh-TW": { "test.message": "歡迎 {{name}}" }
    });
    const legacy = await fixture(otherName, "1.0.0");
    const unsafeLocales = { "en-US": "../other/locales/en-US.json" };
    const fixtures = {
        first, update, legacy,
        unsafe: { ...first, metadata: { ...first.metadata, locales: unsafeLocales } },
        mismatch: { ...first, metadata: { ...first.metadata, locales: { "en-US": "locales/zh-TW.json" } } }
    };
    const packageUrl = release => endpoint + release + "/package.json";
    window.fetch = (url, options) => {
        const pathname = new URL(url, location.href).pathname;
        if (!pathname.startsWith(endpoint)) return originalFetch(url, options);
        const [release, file] = pathname.slice(endpoint.length).split("/");
        return Promise.resolve(file === "package.json"
            ? Response.json(fixtures[release].metadata)
            : new Response(fixtures[release].archive));
    };

    window.i18nProbe = [];
    const runtimeByLabel = {};
    async function launch(packageName, label) {
        const { runtime } = await launcher.createPackage(packageName, { argv: [label], keepAlive: true });
        runtimeByLabel[label] = runtime;
        return { done: runtime.main() };
    }

    try {
        for (const release of ["unsafe", "mismatch"]) {
            const result = await manager.install(packageUrl(release)).then(() => "installed", error => error.message);
            if (!result.toLowerCase().includes("locale")) throw new Error(`Locale manifest was not rejected: ${result}`);
        }
        await manager.install(packageUrl("first"));
        await manager.install(packageUrl("legacy"));
        const { done } = await launch(name, "localized");
        await nextProbe("localized", ["zh-TW", "你好，Sam（0）", "English fallback", "Inline fallback", "Package text"]);
        await launch(otherName, "legacy");
        await nextProbe("legacy", ["zh-TW", "test.message", "test.fallback", "Inline fallback", "lockscreen.signin"]);
        check(i18n.t("lockscreen.signin"), "登入");
        system.language.setLocale("en-us");
        await nextProbe("localized", ["en-US", "Hello Sam (0)", "English fallback", "Inline fallback", "lockscreen.signin"]);
        system.language.setLocale(null);
        await nextProbe("localized", ["zh-TW", "你好，Sam（0）", "English fallback", "Inline fallback", "Package text"]);
        await manager.update(packageUrl("update"), undefined, {
            name, version: update.metadata.version, archiveSha256: update.metadata.archive.sha256, packageType: "application"
        });
        await nextProbe("localized", ["zh-TW", "歡迎 Sam", "English fallback", "Inline fallback", "lockscreen.signin"]);
        await launch(name, "updated");
        await nextProbe("updated", ["zh-TW", "歡迎 Sam", "English fallback", "Inline fallback", "lockscreen.signin"]);
        await runtimeByLabel.updated.process.exit(0);
        await manager.uninstall(name);
        await nextProbe("localized", ["zh-TW", "test.message", "test.fallback", "Inline fallback", "lockscreen.signin"]);
        check(await manager.has(name), false);
        await manager.install(packageUrl("first"));
        await nextProbe("localized", ["zh-TW", "你好，Sam（0）", "English fallback", "Inline fallback", "Package text"]);
        await runtimeByLabel.localized.process.exit(0);
        check((await done).exitCode, 0);
        await testBundledUI(system, ModuleManager.get("WindowManager"));
        system.language.setLocale("en-US");
        await new Promise(resolve => setTimeout(resolve, 80));
        check(window.i18nProbe, []);
        check(localStorage.getItem(LANGUAGE_PREFERENCE), "en-US");
        return "First boot, fallback, interpolation, isolation, legacy packages, package lifecycle, subscription cleanup and live app switching with unsaved input";
    } finally {
        window.fetch = originalFetch;
        await Promise.all(Object.values(runtimeByLabel).map(runtime => runtime.process.exit(0)));
    }
}

test().then(message => { window.i18nTestResult = { message }; }, error => {
    window.i18nTestResult = { error: error.stack ?? String(error) };
});
