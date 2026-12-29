export declare function getJsonFromURL(url?: string): Record<string, string>;
export declare function getType(val: unknown): string;
export declare function randomID(count: number, chars?: string): string;
export declare function getStackTrace(): string[];
/**
 * Parse the args like ["FOO=1", "BAR=test"] to { FOO: "1", BAR: "test" }
 * @param {string[]} args
 * @returns {Record<string, string>}
 */
export declare function parseKeyValueArgs(args: readonly string[]): Record<string, string>;
export declare function isElement(obj: unknown): obj is HTMLElement;
export declare function isArray(val: unknown): val is unknown[];
export declare function isString(val: unknown): val is string | String;
export declare function isJSON(item: unknown): boolean;
export declare function isObject(obj: unknown): obj is object;
export declare function isNumber(value: unknown): value is number;
export declare function isFunction(fn: unknown): fn is (...args: never[]) => unknown;
/**
 * Find the distance of an element from the upper left corner of the document
 * @param {Element} element
 * @returns {Object}
 */
export declare function getPosition(element: Element): {
    x: number;
    y: number;
};
export declare function capitalizeFirstLetter(val: unknown): string;
export declare function replaceHTMLTags(content?: string): string;
export declare function toNumber(val: unknown): number;
export declare function functionToCode(fn: unknown): string | undefined;
export declare function safeEscape(html: string): string;
export declare function detectCycle(obj: unknown): boolean;
export declare function debounce<TContext, TArgs extends unknown[]>(fn: (this: TContext, ...args: TArgs) => void, delay?: number): (this: TContext, ...args: TArgs) => void;
export declare function throttle<TContext, TArgs extends unknown[]>(fn: (this: TContext, ...args: TArgs) => void): (this: TContext, ...args: TArgs) => void;
export declare function isHidden(el: Element | null | undefined): boolean;
