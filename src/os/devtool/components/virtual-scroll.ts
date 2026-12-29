import { EventEmitter } from "../../../shared/utils";
import { HeightMap } from "./height-map";
import { clampInt, computeFixedRange, computeVariableRange } from "./virtual-scroll.core";
import type {
    VirtualScrollItemKey,
    VirtualScrollOptions,
    VirtualScrollRange,
    VirtualScrollState,
} from "./virtual-scroll.types";
import "./virtual-scroll.css";

export type {
    VirtualScrollItemKey,
    VirtualScrollOptions,
    VirtualScrollRange,
    VirtualScrollState,
} from "./virtual-scroll.types";
export { computeFixedRange, computeVariableRange } from "./virtual-scroll.core";

interface MountedEntry<T> {
    element: HTMLElement;
    index: number;
    key: VirtualScrollItemKey;
    item: T;
}

interface ScrollAnchor {
    index: number;
    offsetWithinItem: number;
}

const DEFAULT_OVERSCAN = 4;

function createTableSpacer(columnCount: number): HTMLTableRowElement {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    row.className = "devtool-virtualscroll-spacer";
    row.setAttribute("aria-hidden", "true");
    cell.colSpan = columnCount;
    row.append(cell);
    return row;
}

/**
 * Framework-independent virtual scrolling primitive. Renders only the items
 * needed for the current viewport (plus overscan) regardless of collection
 * size, recycling DOM nodes where safe to do so.
 */
export class VirtualScroll<T> extends EventEmitter {
    private readonly container: HTMLElement;
    private readonly content: HTMLElement;
    private readonly tableSpacers: { top: HTMLTableRowElement; bottom: HTMLTableRowElement } | null;
    private itemsSource: T[] | (() => T[]);
    private readonly estimateItemHeight: number;
    private readonly overscan: number;
    private readonly poolSize: number;
    private readonly variableHeight: boolean;
    private readonly renderItem: (item: T, index: number) => HTMLElement;
    private readonly updateItemFn?: (element: HTMLElement, item: T, index: number) => void;
    private readonly destroyItemFn?: (element: HTMLElement, item: T, index: number) => void;
    private readonly keyFn?: (item: T, index: number) => VirtualScrollItemKey;
    private readonly keyboardNavigationEnabled: boolean;

    private count: number = 0;
    private heightMap: HeightMap | null = null;
    private totalHeight: number = 0;
    private viewportHeight: number = 0;
    private scrollTop: number = 0;
    private contentOffset: number = 0;
    private trailingOffset: number = 0;
    private lastContentHeight: number = -1;

    private mounted: Map<VirtualScrollItemKey, MountedEntry<T>> = new Map();
    private pool: MountedEntry<T>[] = [];
    private renderedRange: VirtualScrollRange = { start: 0, end: 0 };
    private visibleRange: VirtualScrollRange = { start: 0, end: 0 };

    private rafId: number | null = null;
    private pendingMeasure: Set<number> = new Set();
    private measureRafId: number | null = null;

    private readonly containerResizeObserver: ResizeObserver;
    private readonly itemResizeObserver: ResizeObserver | null = null;
    private readonly elementToIndex: WeakMap<Element, number> = new WeakMap();

    private activeIndex: number = -1;
    private destroyed: boolean = false;

    private readonly onScroll = (): void => {
        this.scrollTop = this.container.scrollTop;
        this.scheduleRender();
    };

    private readonly onKeyDown = (event: KeyboardEvent): void => {
        this.handleKeyDown(event);
    };

    constructor(options: VirtualScrollOptions<T>) {
        super();

        if (!(options.container instanceof HTMLElement)) {
            throw new TypeError("VirtualScroll: options.container must be an HTMLElement");
        }
        if (!Number.isFinite(options.estimateItemHeight) || options.estimateItemHeight <= 0) {
            throw new RangeError("VirtualScroll: options.estimateItemHeight must be a positive number");
        }
        if (typeof options.render !== "function") {
            throw new TypeError("VirtualScroll: options.render must be a function");
        }
        const overscan = options.overscan ?? DEFAULT_OVERSCAN;
        if (!Number.isInteger(overscan) || overscan < 0) {
            throw new RangeError("VirtualScroll: options.overscan must be a non-negative integer");
        }

        this.container = options.container;
        this.itemsSource = options.items;
        this.estimateItemHeight = options.estimateItemHeight;
        this.overscan = overscan;
        this.variableHeight = options.variableHeight ?? false;
        this.renderItem = options.render;
        this.updateItemFn = options.update;
        this.destroyItemFn = options.destroy;
        this.keyFn = options.key;
        this.poolSize = Math.max(8, options.poolSize ?? overscan * 4);
        this.keyboardNavigationEnabled = options.keyboardNavigation ?? false;

        if (options.table) {
            const { body, columnCount } = options.table;
            if (body.tagName !== "TBODY" || !this.container.contains(body) || body.childElementCount !== 0) {
                throw new TypeError("VirtualScroll: table.body must be an empty tbody inside the container");
            }
            if (!Number.isInteger(columnCount) || columnCount < 1) {
                throw new RangeError("VirtualScroll: table.columnCount must be a positive integer");
            }
            this.content = body;
            this.tableSpacers = { top: createTableSpacer(columnCount), bottom: createTableSpacer(columnCount) };
            this.content.append(this.tableSpacers.top, this.tableSpacers.bottom);
            this.container.classList.add("devtool-virtualscroll-table-container");
        } else {
            this.tableSpacers = null;
            this.content = document.createElement("div");
            this.content.className = "devtool-virtualscroll-content";
            this.container.appendChild(this.content);
        }
        this.container.classList.add("devtool-virtualscroll");

        const ariaRole = options.ariaRole === undefined ? (this.tableSpacers ? null : "list") : options.ariaRole;
        if (ariaRole) this.content.setAttribute("role", ariaRole);

        const computedOverflow = getComputedStyle(this.container).overflowY;
        if (computedOverflow === "visible" || computedOverflow === "") {
            this.container.style.overflowY = "auto";
        }
        if (!this.tableSpacers && getComputedStyle(this.container).position === "static") {
            this.container.style.position = "relative";
        }

        this.count = this.resolveItems().length;
        if (this.variableHeight) {
            this.heightMap = new HeightMap(this.count, this.estimateItemHeight);
            this.totalHeight = this.heightMap.totalHeight();
        } else {
            this.totalHeight = this.count * this.estimateItemHeight;
        }

        this.container.addEventListener("scroll", this.onScroll, { passive: true });

        this.containerResizeObserver = new ResizeObserver(() => this.handleContainerResize());
        this.containerResizeObserver.observe(this.container);
        if (options.table) {
            const header = options.table.body.closest("table")?.tHead;
            if (header) this.containerResizeObserver.observe(header);
        }

        if (this.variableHeight) {
            this.itemResizeObserver = new ResizeObserver((entries) => this.handleItemResize(entries));
        }

        if (this.keyboardNavigationEnabled) {
            if (!this.container.hasAttribute("tabindex")) this.container.tabIndex = 0;
            this.container.addEventListener("keydown", this.onKeyDown);
        }

        this.viewportHeight = this.container.clientHeight;
        this.scrollTop = this.container.scrollTop;
        this.writeContentHeight();
        this.renderRangeSync();
    }

    // ---- data access -------------------------------------------------

    private resolveItems(): T[] {
        return typeof this.itemsSource === "function" ? (this.itemsSource as () => T[])() : this.itemsSource;
    }

    private getItem(index: number): T {
        return this.resolveItems()[index];
    }

    private keyOf(item: T, index: number): VirtualScrollItemKey {
        return this.keyFn ? this.keyFn(item, index) : index;
    }

    // ---- layout math ---------------------------------------------------

    private offsetOf(index: number): number {
        if (this.heightMap) return this.heightMap.offsetOf(index);
        return index * this.estimateItemHeight;
    }

    private indexAtOffset(offset: number): number {
        if (this.heightMap) return this.heightMap.indexAt(offset);
        if (this.count === 0) return 0;
        return clampInt(Math.floor(offset / this.estimateItemHeight), 0, this.count - 1);
    }

    private computeRange(): { visible: VirtualScrollRange; rendered: VirtualScrollRange } {
        const scrollTop = this.tableSpacers ? Math.max(0, this.scrollTop - this.contentOffset) : this.scrollTop;
        const viewportHeight = this.tableSpacers
            ? Math.max(0, this.viewportHeight - Math.max(0, this.contentOffset - this.scrollTop))
            : this.viewportHeight;
        if (this.heightMap) {
            return computeVariableRange(this.heightMap, scrollTop, viewportHeight, this.overscan);
        }
        return computeFixedRange(scrollTop, viewportHeight, this.estimateItemHeight, this.count, this.overscan);
    }

    private updateTableGeometry(): void {
        if (!this.tableSpacers || !this.container.clientHeight) return;
        const content = this.content.getBoundingClientRect();
        const viewport = this.container.getBoundingClientRect();
        this.contentOffset = content.top - viewport.top - this.container.clientTop + this.container.scrollTop;
        if (this.container.scrollHeight > this.container.clientHeight) {
            this.trailingOffset = Math.max(0, this.container.scrollHeight - this.contentOffset - content.height);
        }
    }

    private writeContentHeight(): void {
        this.totalHeight = this.heightMap ? this.heightMap.totalHeight() : this.count * this.estimateItemHeight;
        if (this.tableSpacers) {
            const start = Math.min(this.renderedRange.start, this.count);
            const end = Math.min(this.renderedRange.end, this.count);
            this.tableSpacers.top.style.height = `${this.offsetOf(start)}px`;
            this.tableSpacers.bottom.style.height = `${this.totalHeight - this.offsetOf(end)}px`;
        } else if (this.totalHeight !== this.lastContentHeight) {
            this.content.style.height = `${this.totalHeight}px`;
            this.lastContentHeight = this.totalHeight;
        }
    }

    private maxScrollTop(): number {
        return Math.max(0, this.contentOffset + this.totalHeight + this.trailingOffset - this.viewportHeight);
    }

    // ---- scroll anchoring ------------------------------------------------

    private captureAnchor(): ScrollAnchor {
        if (this.count === 0) return { index: 0, offsetWithinItem: -this.contentOffset };
        const offset = this.scrollTop - this.contentOffset;
        const index = this.indexAtOffset(offset);
        return { index, offsetWithinItem: offset - this.offsetOf(index) };
    }

    private restoreAnchor(anchor: ScrollAnchor): void {
        if (this.count === 0) {
            this.setScrollTopInternal(0);
            return;
        }
        const index = clampInt(anchor.index, 0, this.count - 1);
        const target = this.contentOffset + this.offsetOf(index) + anchor.offsetWithinItem;
        this.setScrollTopInternal(clampInt(target, 0, this.maxScrollTop()));
    }

    private setScrollTopInternal(value: number): void {
        this.scrollTop = value;
        if (this.container.scrollTop !== value) this.container.scrollTop = value;
    }

    // ---- scroll / resize scheduling --------------------------------------

    private scheduleRender(): void {
        if (this.rafId !== null) return;
        this.rafId = requestAnimationFrame(() => {
            this.rafId = null;
            this.renderRangeSync();
        });
    }

    private handleContainerResize(): void {
        const anchor = this.captureAnchor();
        this.viewportHeight = this.container.clientHeight;
        const atTop = this.scrollTop === 0;
        this.updateTableGeometry();
        if (!this.tableSpacers || !atTop) this.restoreAnchor(anchor);
        this.renderRangeSync();
    }

    private handleItemResize(entries: ResizeObserverEntry[]): void {
        if (!this.heightMap) return;
        for (const entry of entries) {
            const index = this.elementToIndex.get(entry.target);
            if (index === undefined) continue;
            this.pendingMeasure.add(index);
        }
        if (this.measureRafId !== null) return;
        this.measureRafId = requestAnimationFrame(() => {
            this.measureRafId = null;
            this.flushMeasurements();
        });
    }

    private flushMeasurements(): void {
        if (!this.heightMap || this.pendingMeasure.size === 0) return;
        const anchor = this.captureAnchor();
        let anchorAdjust = 0;

        for (const index of this.pendingMeasure) {
            if (index < 0 || index >= this.count) continue;
            const entry = this.findMountedByIndex(index);
            if (!entry) continue;
            const measured = entry.element.getBoundingClientRect().height;
            if (measured <= 0) continue;
            const delta = this.heightMap.setHeight(index, measured);
            if (delta !== 0 && index < anchor.index) anchorAdjust += delta;
        }
        this.pendingMeasure.clear();

        this.writeContentHeight();

        if (anchorAdjust !== 0) {
            // The anchor item itself did not move relative to the top of the
            // content; only content above it grew/shrank, so shift scrollTop
            // by exactly that delta to keep the same content under the viewport.
            this.setScrollTopInternal(clampInt(this.scrollTop + anchorAdjust, 0, this.maxScrollTop()));
        }

        this.renderRangeSync();
    }

    private findMountedByIndex(index: number): MountedEntry<T> | undefined {
        for (const entry of this.mounted.values()) {
            if (entry.index === index) return entry;
        }
        return undefined;
    }

    // ---- render / recycling ----------------------------------------------

    private renderRangeSync(forceUpdate = false): void {
        if (this.destroyed) return;

        this.viewportHeight = this.viewportHeight || this.container.clientHeight;
        this.updateTableGeometry();
        const { visible, rendered } = this.computeRange();
        this.visibleRange = visible;
        this.renderedRange = rendered;

        if (this.count === 0) {
            this.unmountAll();
            return;
        }

        const items = this.resolveItems();
        const neededKeys = new Set<VirtualScrollItemKey>();
        for (let i = rendered.start; i < rendered.end; i++) {
            neededKeys.add(this.keyOf(items[i], i));
        }

        for (const [key, entry] of this.mounted) {
            if (!neededKeys.has(key)) {
                this.recycleOrDestroy(entry);
                this.mounted.delete(key);
            }
        }

        let nextElement = this.tableSpacers ? this.tableSpacers.top.nextElementSibling : this.content.firstElementChild;
        for (let i = rendered.start; i < rendered.end; i++) {
            const item = items[i];
            const key = this.keyOf(item, i);
            let entry = this.mounted.get(key);

            if (entry) {
                if (forceUpdate || entry.index !== i || !Object.is(entry.item, item)) {
                    entry.index = i;
                    entry.item = item;
                    this.updateItemFn?.(entry.element, item, i);
                    this.elementToIndex.set(entry.element, i);
                }
            } else {
                const element = this.acquireElement(item, i);
                entry = { element, index: i, key, item };
                this.mounted.set(key, entry);
                this.elementToIndex.set(element, i);
                this.itemResizeObserver?.observe(element);
            }

            // Keep DOM order in sync with the data order. Rows already in the
            // correct position stay attached, preserving native selection.
            if (entry.element !== nextElement) {
                this.content.insertBefore(entry.element, nextElement);
            }
            nextElement = entry.element.nextElementSibling;

            this.positionElement(entry.element, i);
            this.applyItemA11y(entry.element, i);
        }

        this.writeContentHeight();
        this._emit("rangeChange", { visible: this.visibleRange, rendered: this.renderedRange });
    }

    private acquireElement(item: T, index: number): HTMLElement {
        if (this.updateItemFn && this.pool.length > 0) {
            const { element } = this.pool.pop()!;
            this.updateItemFn(element, item, index);
            return element;
        }
        return this.renderItem(item, index);
    }

    private recycleOrDestroy(entry: MountedEntry<T>): void {
        this.itemResizeObserver?.unobserve(entry.element);
        entry.element.remove();
        if (this.updateItemFn && this.pool.length < this.poolSize) {
            this.pool.push(entry);
            return;
        }
        this.destroyItemFn?.(entry.element, entry.item, entry.index);
    }

    private unmountAll(): void {
        for (const entry of this.mounted.values()) {
            this.itemResizeObserver?.unobserve(entry.element);
            entry.element.remove();
            this.destroyItemFn?.(entry.element, entry.item, entry.index);
        }
        this.mounted.clear();
        this.writeContentHeight();
    }

    private positionElement(element: HTMLElement, index: number): void {
        element.classList.add("devtool-virtualscroll-item");
        if (!this.tableSpacers) {
            element.style.position = "absolute";
            element.style.top = `${this.offsetOf(index)}px`;
            element.style.left = "0";
            element.style.right = "0";
        }
        // CSS sibling positions start over as the rendered window moves.
        element.dataset.virtualscrollParity = index % 2 === 0 ? "odd" : "even";
    }

    private applyItemA11y(element: HTMLElement, index: number): void {
        if (this.tableSpacers) return;
        if (!element.hasAttribute("role")) element.setAttribute("role", "listitem");
        element.setAttribute("aria-setsize", String(this.count));
        element.setAttribute("aria-posinset", String(index + 1));
    }

    // ---- keyboard navigation ----------------------------------------------

    private handleKeyDown(event: KeyboardEvent): void {
        if (this.count === 0) return;
        const pageSize = Math.max(1, Math.round(this.viewportHeight / this.estimateItemHeight));
        let next = this.activeIndex < 0 ? this.visibleRange.start : this.activeIndex;

        switch (event.key) {
            case "ArrowDown": next += 1; break;
            case "ArrowUp": next -= 1; break;
            case "Home": next = 0; break;
            case "End": next = this.count - 1; break;
            case "PageDown": next += pageSize; break;
            case "PageUp": next -= pageSize; break;
            default: return;
        }

        event.preventDefault();
        this.setActiveIndex(clampInt(next, 0, this.count - 1));
    }

    getActiveIndex(): number {
        return this.activeIndex;
    }

    setActiveIndex(index: number, behavior: ScrollBehavior = "auto"): void {
        this.assertAlive();
        if (this.count === 0) {
            this.activeIndex = -1;
            return;
        }
        this.activeIndex = clampInt(index, 0, this.count - 1);
        this.scrollTo(this.activeIndex, behavior);
        this._emit("activeIndexChange", this.activeIndex);
    }

    // ---- public API ---------------------------------------------------

    refresh(): void {
        this.assertAlive();
        const anchor = this.captureAnchor();
        this.syncCount();
        this.restoreAnchor(anchor);

        // Refresh mounted content using its current key and index, even when
        // the backing item was mutated in place.
        this.renderRangeSync(true);
    }

    setItems(items: T[]): void {
        this.assertAlive();
        const anchor = this.captureAnchor();
        this.itemsSource = items;
        this.syncCount();
        this.restoreAnchor(anchor);
        this.renderRangeSync();
    }

    getItems(): T[] {
        return this.resolveItems();
    }

    private syncCount(): void {
        const newCount = this.resolveItems().length;
        if (newCount === this.count) return;

        if (this.heightMap) {
            if (newCount > this.count) {
                this.heightMap.insert(this.count, newCount - this.count, this.estimateItemHeight);
            } else {
                this.heightMap.remove(newCount, this.count - newCount);
            }
        }
        this.count = newCount;
        this.writeContentHeight();

        if (this.activeIndex >= newCount) this.activeIndex = newCount - 1;
    }

    getVisibleRange(): VirtualScrollRange {
        return { ...this.visibleRange };
    }

    getRenderedRange(): VirtualScrollRange {
        return { ...this.renderedRange };
    }

    scrollTo(index: number, behavior: ScrollBehavior = "auto"): void {
        this.assertAlive();
        if (this.count === 0) return;
        const clamped = clampInt(index, 0, this.count - 1);
        this.scrollToOffset(this.contentOffset + this.offsetOf(clamped), behavior);
    }

    scrollToOffset(offset: number, behavior: ScrollBehavior = "auto"): void {
        this.assertAlive();
        const target = clampInt(offset, 0, this.maxScrollTop());
        this.scrollTop = target;
        this.container.scrollTo({ top: target, behavior });
        this.scheduleRender();
    }

    getScrollOffset(): number {
        return this.scrollTop;
    }

    setScrollOffset(offset: number): void {
        this.assertAlive();
        const target = clampInt(offset, 0, this.maxScrollTop());
        this.setScrollTopInternal(target);
        this.renderRangeSync();
    }

    measure(index?: number): void {
        this.assertAlive();
        if (!this.heightMap) return;
        if (index === undefined) {
            for (const entry of this.mounted.values()) this.pendingMeasure.add(entry.index);
        } else {
            this.pendingMeasure.add(index);
        }
        this.flushMeasurements();
    }

    invalidate(index?: number): void {
        this.assertAlive();
        if (index === undefined) {
            for (const entry of this.mounted.values()) this.recycleOrDestroy(entry);
            this.mounted.clear();
        } else {
            const entry = this.findMountedByIndex(index);
            if (entry) {
                this.recycleOrDestroy(entry);
                this.mounted.delete(entry.key);
            }
        }
        this.renderRangeSync();
    }

    updateItem(index: number): void {
        this.assertAlive();
        if (index < 0 || index >= this.count) {
            throw new RangeError(`VirtualScroll.updateItem: index ${index} out of range [0, ${this.count})`);
        }
        const entry = this.findMountedByIndex(index);
        if (!entry) return;
        const item = this.getItem(index);
        entry.item = item;
        if (this.updateItemFn) {
            this.updateItemFn(entry.element, item, index);
        } else {
            const fresh = this.renderItem(item, index);
            entry.element.replaceWith(fresh);
            this.itemResizeObserver?.unobserve(entry.element);
            entry.element = fresh;
            this.elementToIndex.set(fresh, index);
            this.itemResizeObserver?.observe(fresh);
        }
        this.positionElement(entry.element, index);
        this.applyItemA11y(entry.element, index);
        if (this.heightMap) this.measure(index);
    }

    getState(): VirtualScrollState {
        return {
            scrollTop: this.scrollTop,
            viewportHeight: this.viewportHeight,
            totalHeight: this.totalHeight,
            visibleRange: { ...this.visibleRange },
            renderedRange: { ...this.renderedRange },
            renderedItemCount: this.mounted.size,
            itemCount: this.count,
        };
    }

    destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;

        this.container.removeEventListener("scroll", this.onScroll);
        if (this.keyboardNavigationEnabled) this.container.removeEventListener("keydown", this.onKeyDown);

        this.containerResizeObserver.disconnect();
        this.itemResizeObserver?.disconnect();

        if (this.rafId !== null) cancelAnimationFrame(this.rafId);
        if (this.measureRafId !== null) cancelAnimationFrame(this.measureRafId);
        this.rafId = null;
        this.measureRafId = null;

        for (const entry of this.mounted.values()) {
            entry.element.remove();
            this.destroyItemFn?.(entry.element, entry.item, entry.index);
        }
        this.mounted.clear();

        for (const entry of this.pool) {
            this.destroyItemFn?.(entry.element, entry.item, entry.index);
        }
        this.pool.length = 0;

        if (this.tableSpacers) {
            this.tableSpacers.top.remove();
            this.tableSpacers.bottom.remove();
            this.container.classList.remove("devtool-virtualscroll-table-container");
        } else {
            this.content.remove();
        }
        this.container.classList.remove("devtool-virtualscroll");
    }

    private assertAlive(): void {
        if (this.destroyed) throw new Error("VirtualScroll: cannot use a destroyed instance");
    }
}
