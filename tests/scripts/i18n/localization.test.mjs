import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import { LocalizationService, LANGUAGE_PREFERENCE, matchLocale } from "../../../src/os/i18n/localization.ts";
import { parsePackageLocales } from "../../../src/shared/packages/locales.js";

const dictionaries = {
    "en-US": { "test.message": "Hello {{ name }}", "test.fallback": "English", "test.empty": "English" },
    "zh-TW": { "test.message": "你好 {{name}}", "test.empty": "" }
};

test("matches canonical BCP 47 tags, language and likely script", () => {
    const available = Object.keys(dictionaries);
    assert.equal(matchLocale("EN-us", available), "en-US");
    assert.equal(matchLocale("en-GB-u-nu-latn", available), "en-US");
    assert.equal(matchLocale("zh-Hant-HK", available), "zh-TW");
    assert.equal(matchLocale("zh-CN", available), undefined);
    assert.equal(matchLocale("not_a_locale", available), undefined);
});

test("follows language priority and persists and clears a manual preference", () => {
    const values = new Map();
    const storage = {
        getItem: key => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, value),
        removeItem: key => values.delete(key)
    };
    const service = new LocalizationService(dictionaries);
    service.initialize(["fr", "zh-Hant-HK", "en"], storage);
    assert.equal(service.locale, "zh-TW");
    const changes = [];
    const unsubscribe = service.onChange(locale => changes.push(locale));
    service.setLocale("EN-us");
    assert.equal(values.get(LANGUAGE_PREFERENCE), "en-US");
    const reboot = new LocalizationService(dictionaries);
    reboot.initialize(["zh-TW"], storage);
    assert.equal(reboot.locale, "en-US");
    assert.throws(() => service.setLocale("invalid_tag"), RangeError);
    service.setLocale(null);
    assert.equal(service.locale, "zh-TW");
    assert.equal(values.has(LANGUAGE_PREFERENCE), false);
    unsubscribe();
    service.setLocale("en-US");
    assert.deepEqual(changes, ["en-US", "zh-TW"]);
});

test("uses the English dictionary, explicit fallback and key in order", () => {
    const service = new LocalizationService(dictionaries);
    service.initialize(["zh-TW"]);
    assert.equal(service.t("test.message", { name: 0 }), "你好 0");
    assert.equal(service.t("test.message", { name: false }), "你好 false");
    assert.equal(service.t("test.message"), "你好 {{name}}");
    assert.equal(service.t("test.fallback", {}, "inline"), "English");
    assert.equal(service.t("test.empty"), "");
    assert.equal(service.t("test.missing", {}, "inline"), "inline");
    assert.equal(service.t("test.missing"), "test.missing");
});

test("validates package locale declarations without requiring them on legacy packages", () => {
    assert.equal(parsePackageLocales(undefined), undefined);
    assert.throws(() => parsePackageLocales({ "zh-TW": "locales/zh-TW.json" }), /en-US/);
    assert.throws(() => parsePackageLocales({ "en-US": "C:/locales/en-US.json" }), /resource/);
    assert.throws(() => parsePackageLocales({ "en-US": "../en-US.json" }), /resource/);
    assert.throws(() => parsePackageLocales({ "en-US": "en-US.json", "zh-tw": "zh-TW.json" }), /canonical/);
});

test("validates placeholders across the shipped English and Traditional Chinese dictionaries", async () => {
    const systemRoot = new URL("../../../src/os/i18n/locales/", import.meta.url);
    const dictionaries = [[new URL("en-US.json", systemRoot), new URL("zh-TW.json", systemRoot)]];
    for (const directory of ["apps", "system-apps"]) {
        const root = new URL(`../../../src/packages/${directory}/`, import.meta.url);
        for (const entry of await readdir(root, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue;
            const packageRoot = new URL(`${entry.name}/`, root);
            const manifest = JSON.parse(await readFile(new URL("manifest.json", packageRoot), "utf8"));
            if (manifest.locales?.["zh-TW"]) {
                dictionaries.push(["en-US", "zh-TW"].map(locale => new URL(manifest.locales[locale], packageRoot)));
            }
        }
    }
    const placeholders = text => [...text.matchAll(/\{\{\s*([\w-]+)\s*\}\}/g)].map(match => match[1]).sort();
    for (const [enFile, zhFile] of dictionaries) {
        const english = JSON.parse(await readFile(enFile, "utf8"));
        const chinese = JSON.parse(await readFile(zhFile, "utf8"));
        for (const key of Object.keys(chinese).filter(key => Object.hasOwn(english, key))) {
            assert.deepEqual(placeholders(chinese[key]), placeholders(english[key]), `${zhFile.pathname} ${key}`);
        }
    }
});
