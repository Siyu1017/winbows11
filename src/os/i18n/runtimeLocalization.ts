import { DEFAULT_LOCALE, parseMessages } from "../../shared/i18n.js";
import type { PackageManager } from "../packages/packageManager";
import type { PackageReader } from "../packages/packageReader";
import i18n from "./i18n";
import { matchLocale, NO_MESSAGES, notifyLocaleListeners, translate, type LocaleListener, type Messages, type TranslationParams } from "./localization";

const packageMessages = new WeakMap<PackageReader, Map<string, Promise<Messages>>>();

function loadMessages(reader: PackageReader, locale: string): Promise<Messages> | undefined {
    const file = reader.metadata.locales?.[locale];
    if (!file) return;

    let cache = packageMessages.get(reader);
    if (!cache) {
        cache = new Map();
        packageMessages.set(reader, cache);
    }
    let pending = cache.get(locale);
    if (!pending) {
        const catalogs = cache;
        pending = reader.readText(file).then(text => parseMessages(JSON.parse(text))).catch(error => {
            catalogs.delete(locale);
            console.warn(`Unable to load ${reader.name} translations for ${locale}`, error);
            return NO_MESSAGES;
        });
        cache.set(locale, pending);
    }
    return pending;
}

export function createRuntimeLocalization(initialReader?: PackageReader, packageManager?: PackageManager) {
    const listeners = new Set<LocaleListener>();
    let locale = i18n.locale;
    let messages = NO_MESSAGES;
    let fallbackMessages = NO_MESSAGES;
    let disposed = false;
    let readerPromise = Promise.resolve(initialReader);
    let pending: Promise<void> | undefined;

    function refresh(): void {
        const requestedLocale = i18n.locale;
        const update = readerPromise.then(async reader => {
            const available = Object.keys(reader?.metadata.locales ?? {});
            const match = matchLocale(requestedLocale, available);
            const [next, fallback] = await Promise.all([
                reader && match ? loadMessages(reader, match) : undefined,
                reader ? loadMessages(reader, DEFAULT_LOCALE) : undefined
            ]);
            if (disposed || pending !== update) return;

            const changed = locale !== requestedLocale || messages !== (next ?? NO_MESSAGES) ||
                fallbackMessages !== (fallback ?? NO_MESSAGES);
            locale = requestedLocale;
            messages = next ?? NO_MESSAGES;
            fallbackMessages = fallback ?? NO_MESSAGES;
            if (changed) notifyLocaleListeners(listeners, locale);
        });
        pending = update;
    }

    const stopLocaleChanges = i18n.onChange(next => {
        if (initialReader) refresh();
        else {
            locale = next;
            notifyLocaleListeners(listeners, locale);
        }
    });
    const stopPackageChanges = initialReader && packageManager?.onPackageChange(initialReader.name, installed => {
        readerPromise = installed ? packageManager.openPackage(initialReader.name).catch(error => {
            console.warn(`Unable to refresh ${initialReader.name} translations`, error);
            return undefined;
        }) : Promise.resolve(undefined);
        refresh();
    });
    if (initialReader?.metadata.locales) refresh();

    return {
        api: Object.freeze({
            get locale() { return locale; },
            t(key: string, params?: TranslationParams, fallback?: string) {
                return translate(messages, fallbackMessages, key, params, fallback);
            },
            onChange(listener: LocaleListener) {
                if (!disposed) listeners.add(listener);
                return () => { listeners.delete(listener); };
            }
        }),
        async ready() {
            let previous;
            do {
                previous = pending;
                await previous;
            } while (!disposed && previous !== pending);
        },
        dispose() {
            disposed = true;
            stopLocaleChanges();
            stopPackageChanges?.();
            listeners.clear();
        }
    };
}
