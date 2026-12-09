/**
 * Cumulative-height index for variable-height virtualization.
 *
 * Backed by a Fenwick tree (binary indexed tree) over per-item heights so that:
 *  - point update of one item's height is O(log n)
 *  - prefix sum (offset of an index) is O(log n)
 *  - locating the item under a given pixel offset is O(log n)
 *
 * Bulk operations (reset/insert/remove) rebuild the tree, which is O(n) but only
 * happens on explicit data mutations, never on the scroll hot path.
 */
export class HeightMap {
    private heights: Float64Array;
    private tree: Float64Array;
    private count: number = 0;
    private total: number = 0;

    constructor(count: number, estimate: number) {
        this.heights = new Float64Array(0);
        this.tree = new Float64Array(1);
        this.reset(count, estimate);
    }

    private build(): void {
        const n = this.count;
        const tree = new Float64Array(n + 1);
        for (let i = 1; i <= n; i++) {
            tree[i] += this.heights[i - 1];
            const parent = i + (i & -i);
            if (parent <= n) tree[parent] += tree[i];
        }
        this.tree = tree;
        let total = 0;
        for (let i = 0; i < n; i++) total += this.heights[i];
        this.total = total;
    }

    reset(count: number, estimate: number): void {
        if (count < 0) throw new RangeError("HeightMap: count must be >= 0");
        this.count = count;
        this.heights = new Float64Array(count).fill(estimate);
        this.build();
    }

    size(): number {
        return this.count;
    }

    totalHeight(): number {
        return this.total;
    }

    getHeight(index: number): number {
        this.assertInRange(index);
        return this.heights[index];
    }

    setHeight(index: number, height: number): number {
        this.assertInRange(index);
        if (!(height >= 0)) throw new RangeError("HeightMap: height must be a non-negative number");
        const delta = height - this.heights[index];
        if (delta === 0) return 0;
        this.heights[index] = height;
        this.total += delta;
        for (let i = index + 1; i <= this.count; i += i & -i) {
            this.tree[i] += delta;
        }
        return delta;
    }

    /** Sum of heights of items [0, index). */
    offsetOf(index: number): number {
        if (index <= 0) return 0;
        if (index >= this.count) return this.total;
        let sum = 0;
        for (let i = index; i > 0; i -= i & -i) sum += this.tree[i];
        return sum;
    }

    /** Index of the item containing pixel `offset`, clamped to [0, count-1]. */
    indexAt(offset: number): number {
        if (this.count === 0) return 0;
        if (offset <= 0) return 0;
        if (offset >= this.total) return this.count - 1;

        let pos = 0;
        let remaining = offset;
        let logSize = 1;
        while (logSize << 1 <= this.count) logSize <<= 1;

        for (let step = logSize; step > 0; step >>= 1) {
            const next = pos + step;
            if (next <= this.count && this.tree[next] <= remaining) {
                pos = next;
                remaining -= this.tree[next];
            }
        }
        // pos = number of whole items whose cumulative height <= offset; the
        // containing item is the next one, clamped defensively.
        return Math.min(pos, this.count - 1);
    }

    /** Insert `insertCount` new items at `index`, seeded with `estimate` height. */
    insert(index: number, insertCount: number, estimate: number): void {
        if (insertCount <= 0) return;
        const clamped = Math.max(0, Math.min(index, this.count));
        const next = new Float64Array(this.count + insertCount);
        next.set(this.heights.subarray(0, clamped), 0);
        next.fill(estimate, clamped, clamped + insertCount);
        next.set(this.heights.subarray(clamped), clamped + insertCount);
        this.heights = next;
        this.count += insertCount;
        this.build();
    }

    /** Remove `removeCount` items starting at `index`. */
    remove(index: number, removeCount: number): void {
        if (removeCount <= 0) return;
        const clamped = Math.max(0, Math.min(index, this.count));
        const end = Math.min(clamped + removeCount, this.count);
        const next = new Float64Array(this.count - (end - clamped));
        next.set(this.heights.subarray(0, clamped), 0);
        next.set(this.heights.subarray(end), clamped);
        this.heights = next;
        this.count = next.length;
        this.build();
    }

    private assertInRange(index: number): void {
        if (!Number.isInteger(index) || index < 0 || index >= this.count) {
            throw new RangeError(`HeightMap: index ${index} out of range [0, ${this.count})`);
        }
    }
}
