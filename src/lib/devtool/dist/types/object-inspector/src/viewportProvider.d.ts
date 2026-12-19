import { EventEmitter } from "./utils";
import type { ViewportEvents, ViewportState } from "./types";
export declare class ViewportProvider extends EventEmitter<ViewportEvents> {
    constructor();
    getScrollTop(): number;
    getScrollLeft(): number;
    getClientWidth(): number;
    getClientHeight(): number;
    destroy(): void;
    notifyScroll(): void;
    notifyResize(): void;
    protected getState(): ViewportState;
}
export declare class DefaultViewportProvider extends ViewportProvider {
    private readonly inspectorEl;
    private readonly resizeObserver;
    private onScroll;
    private onResize;
    private viewportWidth;
    private viewportHeight;
    constructor(inspectorEl: HTMLDivElement);
    destroy(): void;
    getScrollTop(): number;
    getScrollLeft(): number;
    getClientWidth(): number;
    getClientHeight(): number;
}
