export default class HeightIndex {
    private values;
    private tree;
    append(height: number): void;
    update(index: number, height: number): boolean;
    prefix(count: number): number;
    get total(): number;
    find(offset: number): number;
}
