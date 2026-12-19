import type { ConsoleMethods } from "./types";
export default class Console {
    readonly version: string;
    readonly container: HTMLDivElement;
    readonly logsArea: HTMLDivElement;
    readonly logsContainer: HTMLDivElement;
    readonly console: ConsoleMethods;
    constructor();
}
