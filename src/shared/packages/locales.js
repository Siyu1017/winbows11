import { canonicalLocale, DEFAULT_LOCALE } from "../i18n.js";

/** @param {unknown} value @returns {Record<string, string> | undefined} */
export function parsePackageLocales(value) {
    if (value === undefined) return undefined;
    if (!value || typeof value !== "object" || Array.isArray(value) || !Object.hasOwn(value, DEFAULT_LOCALE)) {
        throw new TypeError(`Package locales must include a ${DEFAULT_LOCALE} resource`);
    }

    const entries = Object.entries(value);
    for (const [locale, file] of entries) {
        if (canonicalLocale(locale) !== locale) {
            throw new TypeError(`Non-canonical package locale: ${locale}`);
        }
        if (typeof file !== "string" || !file.endsWith(".json") ||
            /[\\:\0]/.test(file) || file.split("/").some(part => !part || part === "." || part === "..")) {
            throw new TypeError(`Invalid package locale resource: ${String(file)}`);
        }
    }
    return Object.fromEntries(Object.keys(value).sort().map(locale => [locale, value[locale]]));
}
