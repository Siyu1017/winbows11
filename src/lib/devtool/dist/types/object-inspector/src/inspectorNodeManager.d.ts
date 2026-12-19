import { InspectorNode } from "./inspectorNode";
import type { NodeExpandOptions, NodeOptions } from "./types";
export declare class InspectorNodeManager {
    private nextId;
    readonly nodeMap: Map<number, InspectorNode>;
    readonly dirtyNodes: number[];
    root: InspectorNode | null;
    visibleNodes: InspectorNode[];
    readonly visibleNodeIndex: Map<InspectorNode, number>;
    alive: boolean;
    maxWidth: number;
    private readonly measureWidth;
    constructor(rootValue: unknown, { detail, measureWidth }?: {
        detail?: boolean | undefined;
        measureWidth?: boolean | undefined;
    });
    allocateId(): number;
    updateContentWidth(node: InspectorNode, width: number): void;
    markWidthDirty(node: InspectorNode): void;
    recalculateMaxWidth(): void;
    createNode({ parent, key, value, valueGetter, preview, previewText, flags, target, attachment, detail }: NodeOptions): InspectorNode;
    accessNodeGetter(node: InspectorNode): void;
    expandNode(node: InspectorNode, options?: NodeExpandOptions): boolean;
    collapseNode(node: InspectorNode): void;
    destroyNode(node: InspectorNode, self?: boolean): void;
    private createNodes;
    destroy(): void;
    getNodePath(node: InspectorNode): string;
    private handleLargeArray;
    updateVisibleSize(node: InspectorNode): void;
    expandNodeRecursively(node: InspectorNode): Promise<boolean>;
    checkParentExpanded(node: InspectorNode): boolean;
    findChildrenSize(node: InspectorNode): number;
    removeNode(node: InspectorNode): void;
    removeChildren(node: InspectorNode): void;
    buildVisibleNodes(node: InspectorNode | null): void;
    updateVisibleNodeIndex(): void;
}
