import type { InspectorNode } from "./inspectorNode";
import type { ViewportProvider } from "./viewportProvider";

export interface ViewportState {
    scrollTop: number;
    scrollLeft: number;
    clientWidth: number;
    clientHeight: number;
}

export interface InspectorSize {
    width: number;
    height: number;
}

export interface InspectorEvents {
    resize: [size: InspectorSize];
}

export interface ViewportEvents {
    resize: [state: ViewportState];
    scroll: [state: ViewportState];
}

export interface InspectorNodeEvents {
    visibleSizeChange: [];
}

/** Sizing and lifecycle options for an object inspector. */
export interface ObjectInspectorOptions {
    width?: 'viewport' | 'intrinsic';
    height?: 'viewport' | 'intrinsic';
    shallow?: boolean;
    viewportProvider?: ViewportProvider;
    active?: boolean;
}

export interface Row {
    readonly node: InspectorNode;
    row: HTMLDivElement;
    updatePosition(index: number): void;
    updateMaxWidth(width?: number): void;
    measureWidth(): number;
    update(node: InspectorNode, index?: number): void;
    destroy(): void;
}

export type ArrayKind = 'Array' | 'Map' | 'Set';

export interface NodeAttachment {
    originalType?: ArrayKind;
    startIndex?: number;
    endIndex?: number;
}

export type NodeFlag = '[[prototype]]' | '[[entries]]' | 'chunk' | 'dummy-object' |
    'plaintext' | 'prototype' | 'property' | 'getter' | 'symbol';

export interface NodeOptions {
    parent?: InspectorNode;
    key?: string;
    value: unknown;
    valueGetter?: () => unknown;
    preview?: string;
    previewText?: string;
    flags?: NodeFlag[];
    target?: unknown;
    attachment?: NodeAttachment | null;
    detail?: boolean;
}

export interface NodeExpandOptions {
    prototype?: boolean;
    symbols?: boolean;
}

export interface BuildPreviewOptions {
    depth?: number;
    detail?: boolean;
    maxArrayLength?: number;
    maxObjectLength?: number;
    maxMapLength?: number;
    maxSetLength?: number;
    maxStringLength?: number;
    type?: 'normal' | 'plaintext';
    self?: unknown;
}

export interface InspectorSelection {
    startNode: InspectorNode;
    endNode: InspectorNode;
    startOffset: number;
    endOffset: number;
}
