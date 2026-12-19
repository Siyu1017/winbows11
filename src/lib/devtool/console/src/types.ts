/** Logging methods exposed by a Console instance. */
export interface ConsoleMethods {
    log(...args: unknown[]): void;
    info(...args: unknown[]): void;
    debug(...args: unknown[]): void;
    warn(...args: unknown[]): void;
    error(...args: unknown[]): void;

    group(...args: unknown[]): void;
    groupCollapsed(...args: unknown[]): void;
    groupEnd(): void;

    count(label?: unknown): void;
    countReset(label?: unknown): void;

    time(label?: unknown): void;
    timeLog(label?: unknown, ...args: unknown[]): void;
    timeEnd(label?: unknown): void;

    table(data?: unknown, columns?: readonly string[]): void;
    trace(...args: unknown[]): void;
    assert(condition?: unknown, ...args: unknown[]): void;
    clear(): void;
}

export type ConsoleMethod = keyof ConsoleMethods;
