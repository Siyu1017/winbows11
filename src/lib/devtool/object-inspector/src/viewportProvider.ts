import { EventEmitter } from "./utils";
import type { ViewportEvents, ViewportState } from "./types";

export class ViewportProvider extends EventEmitter<ViewportEvents> {
    constructor() {
        super();
    }
    getScrollTop() {
        console.warn("[ViewportProvider] getScrollTop() not implemented");
        return 0;
    }
    getScrollLeft() {
        console.warn("[ViewportProvider] getScrollLeft() not implemented");
        return 0;
    }
    getClientWidth() {
        console.warn("[ViewportProvider] getClientWidth() not implemented");
        return 0;
    }
    getClientHeight() {
        console.warn("[ViewportProvider] getClientHeight() not implemented");
        return 0;
    }
    destroy() {
    }
    notifyScroll() {
        this.emit("scroll", this.getState());
    }
    notifyResize() {
        this.emit("resize", this.getState());
    }
    protected getState(): ViewportState {
        return {
            clientWidth: this.getClientWidth(),
            clientHeight: this.getClientHeight(),
            scrollTop: this.getScrollTop(),
            scrollLeft: this.getScrollLeft(),
        };
    }
}
export class DefaultViewportProvider extends ViewportProvider {
    private readonly inspectorEl: HTMLDivElement;
    private readonly resizeObserver: ResizeObserver;
    private onScroll = () => this.notifyScroll();
    private onResize = (entries: ResizeObserverEntry[]) => {
        this.viewportWidth = entries[0].contentRect.width;
        this.viewportHeight = entries[0].contentRect.height;
        this.notifyResize();
    };
    private viewportWidth: number;
    private viewportHeight: number;
    constructor(inspectorEl: HTMLDivElement) {
        super();
        this.inspectorEl = inspectorEl;
        this.inspectorEl.addEventListener('scroll', this.onScroll);
        this.resizeObserver = new ResizeObserver(this.onResize);
        this.resizeObserver.observe(this.inspectorEl);
        this.viewportWidth = this.inspectorEl.clientWidth;
        this.viewportHeight = this.inspectorEl.clientHeight;
    }
    destroy() {
        this.resizeObserver?.disconnect();
        this.inspectorEl.removeEventListener("scroll", this.onScroll);
    }
    getScrollTop() {
        return this.inspectorEl.scrollTop;
    }
    getScrollLeft() {
        return this.inspectorEl.scrollLeft;
    }
    getClientWidth() {
        return this.viewportWidth;
    }
    getClientHeight() {
        return this.viewportHeight;
    }
}
