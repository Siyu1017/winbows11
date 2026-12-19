export declare function getType(obj: unknown): string;
export declare function isExpandable(value: unknown): value is object;
export declare function isElement(obj: unknown): obj is Element;
export declare function safeEscape(html: string): string;
export declare function functionToCode(fn: unknown): string;
export declare function safeString(str: unknown, escape?: boolean): string;
export declare function isProxy(value: unknown): boolean;
export declare function safeGetType(obj: unknown): string;
export declare function extractKeys(self: object, keys: readonly PropertyKey[]): {
    common: PropertyKey[];
    accessors: PropertyKey[];
};
export declare class EventEmitter<Events extends {
    [K in keyof Events]: unknown[];
}> {
    private readonly listeners;
    on<K extends keyof Events>(eventName: K, handler: (...args: Events[K]) => void): void;
    off<K extends keyof Events>(eventName: K, handler: (...args: Events[K]) => void): void;
    once<K extends keyof Events>(eventName: K, handler: (...args: Events[K]) => void): void;
    emit<K extends keyof Events>(eventName: K, ...args: Events[K]): void;
    dispose(): void;
}
export declare function getTextOffset(container: Node, offset: number, root: HTMLElement): number;
export declare function findTextPosition(root: HTMLElement, offset: number): {
    node: Node;
    offset: number;
};
