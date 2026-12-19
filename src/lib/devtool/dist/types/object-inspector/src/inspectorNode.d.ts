import { EventEmitter } from "./utils";
import type { InspectorNodeEvents, NodeAttachment, NodeFlag, NodeOptions } from "./types";
export declare class InspectorNode extends EventEmitter<InspectorNodeEvents> {
    private _visibleSize;
    get visibleSize(): number;
    setVisibleSize(size: number): void;
    widthDirty: boolean;
    readonly id: number;
    parent?: InspectorNode;
    readonly level: number;
    key?: string;
    value: unknown;
    valueType: string;
    valueGetter: (() => unknown) | null;
    hasChildren: boolean;
    childrenLoaded: boolean;
    children: InspectorNode[];
    expanded: boolean;
    target: unknown;
    preview: string;
    previewText: string;
    flags: NodeFlag[];
    attachment: NodeAttachment | null;
    contentWidth: number;
    path?: string;
    constructor(id: number, { parent, key, value, valueGetter, preview, previewText, flags, target, attachment, detail }: NodeOptions);
    calculateVisibleSize(): number;
}
