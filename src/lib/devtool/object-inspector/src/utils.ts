export function getType(obj: unknown): string {
    return {}.toString.call(obj).slice(8, -1);
}
export function isExpandable(value: unknown): value is object {
    if (value === null)
        return false;
    const t = typeof value;
    if (t !== "object" && t !== "function")
        return false;
    return true;
}
export function isElement(obj: unknown): obj is Element {
    try {
        return obj instanceof Element;
    }
    catch (e) {
        const candidate = obj as { nodeType?: unknown; style?: unknown; ownerDocument?: unknown } | null;
        return typeof obj === 'object' && candidate !== null &&
            candidate.nodeType === 1 && typeof candidate.style === 'object' &&
            typeof candidate.ownerDocument === 'object';
    }
}
export function safeEscape(html: string): string {
    return html.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
export function functionToCode(fn: unknown): string {
    try {
        return Function.prototype.toString.call(fn);
    }
    catch (e) { }
    try {
        return (fn as string) + '';
    }
    catch (e) { }
    return '';
}
export function safeString(str: unknown, escape = true): string {
    const text = typeof str === 'string' ? str : String(str);
    return escape ? safeEscape(text) : text;
}
export function isProxy(value: unknown): boolean {
    try {
        Reflect.getPrototypeOf(value as object);
        return false;
    }
    catch {
        return true;
    }
}
export function safeGetType(obj: unknown): string {
    try {
        return getType(obj);
    }
    catch {
        return 'Proxy';
    }
}
export function extractKeys(self: object, keys: readonly PropertyKey[]) {
    const result: PropertyKey[] = [];
    const accessors: PropertyKey[] = [];
    keys.forEach(k => {
        const desc = Object.getOwnPropertyDescriptor(self, k);
        const hasGetter = desc && desc.get;
        const hasSetter = desc && desc.set;
        result.push(k);
        if (hasGetter || hasSetter)
            accessors.push(k);
    });
    return {
        common: result,
        accessors: accessors
    };
}
export class EventEmitter<Events extends { [K in keyof Events]: unknown[] }> {
    // A handler's argument tuple is determined by its event key.
    private readonly listeners = new Map<keyof Events, unknown[]>();
    on<K extends keyof Events>(eventName: K, handler: (...args: Events[K]) => void): void {
        let handlers = this.listeners.get(eventName);
        if (!handlers) {
            handlers = [];
            this.listeners.set(eventName, handlers);
        }
        handlers.push(handler);
    }
    off<K extends keyof Events>(eventName: K, handler: (...args: Events[K]) => void): void {
        const handlers = this.listeners.get(eventName);
        if (!handlers) return;
        const index = handlers.indexOf(handler);
        if (index === -1)
            return;
        handlers.splice(index, 1);
    }
    once<K extends keyof Events>(eventName: K, handler: (...args: Events[K]) => void): void {
        const onceHandler = (...args: Events[K]) => {
            this.off(eventName, onceHandler);
            handler(...args);
        };
        this.on(eventName, onceHandler);
    }
    emit<K extends keyof Events>(eventName: K, ...args: Events[K]): void {
        const handlers = this.listeners.get(eventName);
        if (handlers) {
            for (const fn of handlers.slice()) {
                try {
                    (fn as (...args: Events[K]) => void)(...args);
                }
                catch (e) {
                    console.error(`Error in handler for ${String(eventName)}:`, e);
                }
            }
        }
    }
    dispose() {
        this.listeners.clear();
    }
}
export function getTextOffset(container: Node, offset: number, root: HTMLElement): number {
    const range = document.createRange();
    range.setStart(root, 0);
    range.setEnd(container, offset);
    return range.toString().length;
}
export function findTextPosition(root: HTMLElement, offset: number): { node: Node; offset: number } {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let current = 0;
    while (walker.nextNode()) {
        const textNode = walker.currentNode as Text;
        const length = textNode.length;
        if (offset <= current + length) {
            return {
                node: textNode,
                offset: offset - current
            };
        }
        current += length;
    }
    return {
        node: root,
        offset: root.childNodes.length
    };
}
