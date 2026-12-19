// A Fenwick tree keeps the scroll offset index current when individual rows resize.
export default class HeightIndex {
    private values: number[] = [];
    private tree: number[] = [0];

    append(height: number): void {
        const index = this.values.length + 1;
        const start = index - (index & -index);
        this.tree.push(height + this.prefix(index - 1) - this.prefix(start));
        this.values.push(height);
    }

    update(index: number, height: number): boolean {
        const delta = height - this.values[index];
        if (!delta) return false;
        this.values[index] = height;
        for (let i = index + 1; i < this.tree.length; i += i & -i) {
            this.tree[i] += delta;
        }
        return true;
    }

    prefix(count: number): number {
        let sum = 0;
        for (let i = count; i > 0; i -= i & -i) sum += this.tree[i];
        return sum;
    }

    get total() {
        return this.prefix(this.values.length);
    }

    // Find the row containing the offset, clamping to the last row.
    find(offset: number): number {
        let index = 0;
        let bit = 1;
        while (bit * 2 <= this.values.length) bit *= 2;
        for (; bit > 0; bit >>= 1) {
            const next = index + bit;
            if (next < this.tree.length && this.tree[next] <= offset) {
                index = next;
                offset -= this.tree[next];
            }
        }
        return Math.max(0, Math.min(index, this.values.length - 1));
    }
}
