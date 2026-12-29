import type { InspectorNode } from "./inspectorNode";

export class RowData {
    node!: InspectorNode;
    index!: number;
    lastUsed = Date.now();
}
