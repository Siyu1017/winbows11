import { canonicalLocale, DEFAULT_LOCALE, parseMessages } from "../../shared/i18n.js";

export type LocaleListener = (locale: string) => void;
export type TranslationParams = Record<string, string | number | boolean | null | undefined>;
export type Messages = Readonly<Record<string, string>>;
type Catalogs = ReadonlyMap<string, Messages>;
type PreferenceStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export const LANGUAGE_PREFERENCE = "WINBOWS_LANGUAGE";
export const NO_MESSAGES: Messages = Object.freeze(Object.create(null));

export function matchLocale(language: string, available: readonly string[]): string | undefined {
    const canonical = canonicalLocale(language);
    if (!canonical) return undefined;

    const locale = new Intl.Locale(canonical);
    const likely = locale.maximize();
    const languageScript = `${locale.language}-${likely.script}`;
    for (const candidate of [canonical, languageScript, likely.baseName, locale.language]) {
        if (available.includes(candidate)) return candidate;
    }

    const compatible = available.filter(candidate => {
        const other = new Intl.Locale(candidate).maximize();
        return other.language === likely.language && other.script === likely.script;
    });
    return compatible.includes(DEFAULT_LOCALE) ? DEFAULT_LOCALE : compatible[0];
}

export function translate(
    messages: Messages, fallbackMessages: Messages, key: string, params?: TranslationParams, fallback?: string
): string {
    const template = messages[key] ?? fallbackMessages[key] ?? fallback ?? key;
    return template.replace(/\{\{\s*([\w-]+)\s*\}\}/g, (token, name: string) => {
        const value = params && Object.hasOwn(params, name) ? params[name] : undefined;
        return value == null ? token : String(value);
    });
}

export function notifyLocaleListeners(listeners: ReadonlySet<LocaleListener>, locale: string): void {
    for (const listener of [...listeners]) {
        if (!listeners.has(listener)) continue;
        try {
            listener(locale);
        } catch (error) {
            console.error("Locale change listener failed", error);
        }
    }
}

export class LocalizationService {
    private readonly catalogs: Catalogs;
    private readonly listeners = new Set<LocaleListener>();
    private storage?: PreferenceStorage;
    private detectedLanguages: readonly string[] = [];
    private selectedLocale: string | null = null;
    private activeLocale = DEFAULT_LOCALE;

    readonly supportedLocales: readonly string[];

    constructor(resources: Record<string, unknown>) {
        this.catalogs = new Map(Object.entries(resources).map(([locale, resource]) => [locale, parseMessages(resource)]));
        if (!this.catalogs.has(DEFAULT_LOCALE)) throw new Error(`Missing system dictionary: ${DEFAULT_LOCALE}`);
        this.supportedLocales = Object.freeze([...this.catalogs.keys()]);
    }

    get locale(): string {
        return this.activeLocale;
    }

    get preference(): string | null {
        return this.selectedLocale;
    }

    initialize(languages: readonly string[], storage?: PreferenceStorage): void {
        this.storage = storage;
        this.detectedLanguages = languages;
        this.selectedLocale = null;
        try {
            const saved = canonicalLocale(storage?.getItem(LANGUAGE_PREFERENCE));
            if (saved && this.catalogs.has(saved)) this.selectedLocale = saved;
        } catch (error) {
            console.warn("Unable to read the language preference", error);
        }
        this.applyLocale();
    }

    setLocale(value: string | null): void {
        const locale = value === null ? null : canonicalLocale(value);
        if (locale !== null && (!locale || !this.catalogs.has(locale))) {
            throw new RangeError(`Unsupported system language: ${value}`);
        }

        if (locale === null) this.storage?.removeItem(LANGUAGE_PREFERENCE);
        else this.storage?.setItem(LANGUAGE_PREFERENCE, locale);
        this.selectedLocale = locale;
        this.applyLocale();
    }

    private applyLocale(): void {
        const locale = this.selectedLocale ?? this.detectedLanguages
            .map(language => matchLocale(language, this.supportedLocales))
            .find(Boolean) ?? DEFAULT_LOCALE;
        if (locale === this.activeLocale) return;
        this.activeLocale = locale;
        notifyLocaleListeners(this.listeners, locale);
    }

    onChange(listener: LocaleListener): () => void {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    }

    t(key: string, params?: TranslationParams, fallback?: string): string {
        return translate(this.catalogs.get(this.locale)!, this.catalogs.get(DEFAULT_LOCALE)!, key, params, fallback);
    }
}
