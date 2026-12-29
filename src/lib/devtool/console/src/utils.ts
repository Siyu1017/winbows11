export function getJsonFromURL(url?: string): Record<string, string> {
    if (!url) url = location.search;
    var query = url.substr(1);
    const result: Record<string, string> = {};
    query.split("&").forEach(function (part) {
        var item = part.split("=");
        result[item[0]] = decodeURIComponent(item[1]);
    });
    return result;
}

export function getType(val: unknown): string {
    return Object.prototype.toString.call(val);
}

export function randomID(count: number, chars?: string): string {
    const alphabet = chars || 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let result = '';
    const length = alphabet.length;
    for (let i = 0; i < count; i++) {
        result += alphabet.charAt(Math.floor(Math.random() * length));
    }
    return result;
};

export function getStackTrace(): string[] {
    let stack: string;

    try {
        throw new Error('');
    } catch (error) {
        stack = error instanceof Error ? error.stack || '' : '';
    }

    const lines = stack.split('\n').map(line => line.trim());
    return lines.splice(lines[0] == 'Error' ? 2 : 1);
}

/**
 * Parse the args like ["FOO=1", "BAR=test"] to { FOO: "1", BAR: "test" }
 * @param {string[]} args
 * @returns {Record<string, string>}
 */
export function parseKeyValueArgs(args: readonly string[]): Record<string, string> {
    const result: Record<string, string> = {};
    for (const arg of args) {
        const [key, value] = arg.split("=", 2);
        if (key && value !== undefined) {
            result[key] = value;
        }
    }
    return result;
}

export function isElement(obj: unknown): obj is HTMLElement {
    try {
        return obj instanceof HTMLElement;
    }
    catch (e) {
        const candidate = obj as Partial<HTMLElement> | null;
        return typeof obj === 'object' && candidate !== null &&
            candidate.nodeType === 1 && typeof candidate.style === 'object' &&
            typeof candidate.ownerDocument === 'object';
    }
}

export function isArray(val: unknown): val is unknown[] {
    return Array.isArray(val);
}

export function isString(val: unknown): val is string | String {
    return getType(val) === '[object String]';
}

export function isJSON(item: unknown): boolean {
    let value: unknown = typeof item !== "string" ? JSON.stringify(item) : item;
    try {
        value = JSON.parse(value as string);
    } catch (e) {
        return false;
    }

    return typeof value === "object" && value !== null;
}

export function isObject(obj: unknown): obj is object {
    var type = typeof obj;
    return type === 'function' || type === 'object' && !!obj;
};

export function isNumber(value: unknown): value is number {
    return typeof value === 'number' && isFinite(value);
}

export function isFunction(fn: unknown): fn is (...args: never[]) => unknown {
    return typeof fn === 'function';
}

/**
 * Find the distance of an element from the upper left corner of the document
 * @param {Element} element 
 * @returns {Object}
 */
export function getPosition(element: Element): { x: number; y: number } {
    function offset(el: Element) {
        var rect = el.getBoundingClientRect(),
            scrollLeft = window.pageXOffset || document.documentElement.scrollLeft,
            scrollTop = window.pageYOffset || document.documentElement.scrollTop;
        return { top: rect.top + scrollTop, left: rect.left + scrollLeft }
    }
    return { x: offset(element).left, y: offset(element).top };
}

export function capitalizeFirstLetter(val: unknown): string {
    return String(val).charAt(0).toUpperCase() + String(val).slice(1);
}

export function replaceHTMLTags(content = '') {
    return content.replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function toNumber(val: unknown): number {
    if (isNumber(val)) return val;

    const candidate = val as { valueOf?: () => unknown } | null | undefined;
    const temp = isFunction(candidate?.valueOf) ? candidate.valueOf() : val;
    val = isObject(temp) ? (temp as unknown as string) + '' : temp;

    return +(val as number);
}

export function functionToCode(fn: unknown): string | undefined {
    try {
        return Function.prototype.toString.call(fn);
    } catch (e) { }
    try {
        return (fn as string) + '';
    } catch (e) { }
}

export function safeEscape(html: string): string {
    return html.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function detectCycle(obj: unknown): boolean {
    const seen = new WeakSet<object>();
    function detect(val: unknown): boolean {
        if (typeof val === 'object' && val !== null) {
            if (seen.has(val)) return true;
            seen.add(val);
            for (let key in val) {
                if (detect((val as Record<string, unknown>)[key])) return true;
            }
        }
        return false;
    }
    return detect(obj);
}

export function debounce<TContext, TArgs extends unknown[]>(fn: (this: TContext, ...args: TArgs) => void, delay = 16) {
    let timeout: ReturnType<typeof setTimeout> | undefined;

    return function debouncedFn(this: TContext, ...args: TArgs) {
        clearTimeout(timeout);

        timeout = setTimeout(() => {
            fn.apply(this, args);
        }, delay);
    }
}

export function throttle<TContext, TArgs extends unknown[]>(fn: (this: TContext, ...args: TArgs) => void) {
    let timeout: ReturnType<typeof setTimeout> | null = null;

    return function (this: TContext, ...args: TArgs) {
        const throttler = () => {
            timeout = null;
            fn.apply(this, args);
        };

        if (!timeout) timeout = setTimeout(throttler, 16);
    };
}

export function isHidden(el: Element | null | undefined): boolean {
    if (!el || !el.isConnected) return true;

    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();

    if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        style.opacity === '0'
    ) {
        return true;
    }

    // overflow
    let current: Element | null = el;
    while ((current = current.parentElement)) {
        const computedStyle = getComputedStyle(el);
        if (computedStyle.overflow === 'scroll' || computedStyle.overflow === 'hidden') {
            const containerRect = current.getBoundingClientRect();
            if (rect.right < containerRect.left ||
                rect.left > containerRect.right ||
                rect.bottom < containerRect.top ||
                rect.top > containerRect.bottom
            ) return true;
        }
    }

    return rect.width === 0 && rect.height === 0;
}
