export const DEFAULT_LOCALE = "en-US";

/** Canonical language tag, without formatting extensions, or undefined. */
export function canonicalLocale(value) {
    if (typeof value !== "string") return undefined;
    try {
        return new Intl.Locale(value).baseName;
    } catch {
        return undefined;
    }
}

/** @param {unknown} value @returns {Record<string, string>} */
export function parseMessages(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new TypeError("Translation resources must be a JSON object");
    }

    const messages = Object.create(null);
    for (const [key, text] of Object.entries(value)) {
        if (!/^[\w-]+(?:\.[\w-]+)*$/.test(key) || typeof text !== "string") {
            throw new TypeError(`Invalid translation entry: ${key}`);
        }
        messages[key] = text;
    }
    return Object.freeze(messages);
}
