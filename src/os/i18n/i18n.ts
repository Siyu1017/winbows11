import { canonicalLocale } from "../../shared/i18n.js";
import { LocalizationService } from "./localization";

// Use webpack's synchronous context so the dictionaries are also available
// when the kernel boots from ROM without a network connection.
declare const require: {
    context(directory: string, recursive: boolean, pattern: RegExp): {
        keys(): string[];
        (file: string): unknown;
    };
};

const resources = require.context("../../../public/Winbows/System/Locales", false, /^\.\/[\w-]+\.json$/);
const catalogs: Record<string, unknown> = Object.create(null);
for (const file of resources.keys()) {
    const locale = file.slice(2, -5);
    if (canonicalLocale(locale) !== locale) throw new Error(`Invalid system locale filename: ${file}`);
    catalogs[locale] = resources(file);
}

const i18n = new LocalizationService(catalogs);

export function initializeLocalization(): void {
    const applyLanguage = () => { document.documentElement.lang = i18n.locale; };
    i18n.onChange(applyLanguage);
    let storage: Storage | undefined;
    try {
        storage = window.localStorage;
    } catch (error) {
        console.warn("Language preferences are unavailable", error);
    }
    i18n.initialize(navigator.languages?.length ? navigator.languages : [navigator.language], storage);
    applyLanguage();
}

export const languageSettings = Object.freeze({
    get locale() { return i18n.locale; },
    get preference() { return i18n.preference; },
    supportedLocales: i18n.supportedLocales,
    setLocale: (value: string | null) => i18n.setLocale(value)
});

export default i18n;
