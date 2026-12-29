/**
 * Public types for the VirtualScroll component.
 * Kept dependency-free (no DOM lib assumptions beyond lib.dom.d.ts).
 */

export interface VirtualScrollRange {
    /** Inclusive index of the first rendered item. */
    start: number;
    /** Exclusive index one past the last rendered item. */
    end: number;
}

export interface VirtualScrollState {
    scrollTop: number;
    viewportHeight: number;
    totalHeight: number;
    /** Range that is actually visible in the viewport (no overscan). */
    visibleRange: VirtualScrollRange;
    /** Range currently mounted in the DOM (visible range + overscan). */
    renderedRange: VirtualScrollRange;
    renderedItemCount: number;
    itemCount: number;
}

export interface VirtualScrollOptions<T> {
    /** Scrollable element. The component owns and appends its DOM inside it. */
    container: HTMLElement;
    /**
     * Virtualize native table rows inside an existing, empty tbody in the scrollable
     * container. The table should have zero vertical border spacing and render
     * should return a tr. Spacer rows retain the native table layout.
     */
    table?: { body: HTMLTableSectionElement; columnCount: number };
    /** Initial item collection, or a function that returns the current collection. */
    items: T[] | (() => T[]);
    /** Initial/estimated height in pixels used before an item is measured. */
    estimateItemHeight: number;
    /** Number of extra items to render before/after the visible range. Default 4. */
    overscan?: number;
    /**
     * Creates the DOM node for an item entering the render range.
     * Rows are mounted in data order and receive data-virtualscroll-parity
     * ("odd" for the first item, "even" for the second, etc.) for stable striping.
     */
    render: (item: T, index: number) => HTMLElement;
    /** Updates a recycled/existing element in place for a (possibly new) item/index. */
    update?: (element: HTMLElement, item: T, index: number) => void;
    /** Called when an element is evicted from the recycle pool for good (never to be reused). */
    destroy?: (element: HTMLElement, item: T, index: number) => void;
    /** Stable identity for an item, used to preserve DOM nodes across reorders/mutations. */
    key?: (item: T, index: number) => string | number;
    /** Enables per-item measured heights instead of a uniform fixed height. Default false. */
    variableHeight?: boolean;
    /** Maximum number of detached elements kept around for reuse. Default overscan * 4, min 8. */
    poolSize?: number;
    /** ARIA role applied to the content element. Default "list" for regular lists; native for tables. */
    ariaRole?: string | null;
    /** Enables built-in arrow/home/end/page-up/page-down keyboard navigation. Default false. */
    keyboardNavigation?: boolean;
}

export type VirtualScrollItemKey = string | number;
