import type { HeightMap } from "./height-map";
import type { VirtualScrollRange } from "./virtual-scroll.types";

export function clampInt(value: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, value));
}

/** Pure fixed-height range math, independent of the DOM so it is unit-testable directly. */
export function computeFixedRange(
    scrollTop: number,
    viewportHeight: number,
    itemHeight: number,
    count: number,
    overscan: number,
): { visible: VirtualScrollRange; rendered: VirtualScrollRange } {
    if (count <= 0 || itemHeight <= 0) {
        const empty = { start: 0, end: 0 };
        return { visible: empty, rendered: { ...empty } };
    }
    const firstVisible = clampInt(Math.floor(scrollTop / itemHeight), 0, count - 1);
    const lastVisible = clampInt(Math.ceil((scrollTop + viewportHeight) / itemHeight), firstVisible + 1, count);
    const visible: VirtualScrollRange = { start: firstVisible, end: lastVisible };
    const rendered: VirtualScrollRange = {
        start: clampInt(firstVisible - overscan, 0, count),
        end: clampInt(lastVisible + overscan, 0, count),
    };
    return { visible, rendered };
}

/** Pure variable-height range math built on a HeightMap, independent of the DOM. */
export function computeVariableRange(
    heightMap: HeightMap,
    scrollTop: number,
    viewportHeight: number,
    overscan: number,
): { visible: VirtualScrollRange; rendered: VirtualScrollRange } {
    const count = heightMap.size();
    if (count <= 0 || viewportHeight <= 0) {
        const empty = { start: 0, end: 0 };
        return { visible: empty, rendered: { ...empty } };
    }
    const firstVisible = heightMap.indexAt(scrollTop);
    const lastVisible = clampInt(heightMap.indexAt(scrollTop + viewportHeight) + 1, firstVisible + 1, count);
    const visible: VirtualScrollRange = { start: firstVisible, end: lastVisible };
    const rendered: VirtualScrollRange = {
        start: clampInt(firstVisible - overscan, 0, count),
        end: clampInt(lastVisible + overscan, 0, count),
    };
    return { visible, rendered };
}
