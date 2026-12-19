import { buildPreview } from "./buildPreview";
import { EventEmitter, isExpandable, safeEscape, safeGetType } from "./utils";
import type { InspectorNodeEvents, NodeAttachment, NodeFlag, NodeOptions } from "./types";

export class InspectorNode extends EventEmitter<InspectorNodeEvents> {
    private _visibleSize = 1;
    get visibleSize() {
        return this._visibleSize;
    }
    setVisibleSize(size: number): void {
        if (size === this._visibleSize) return;
        this._visibleSize = size;
        this.emit('visibleSizeChange');
    }
    widthDirty = false;
    readonly id: number;
    parent?: InspectorNode;
    readonly level: number;
    key?: string;
    value: unknown;
    valueType: string;
    valueGetter: (() => unknown) | null;
    hasChildren: boolean;
    childrenLoaded = false;
    children: InspectorNode[] = [];
    expanded = false;
    target: unknown;
    preview: string;
    previewText: string;
    flags: NodeFlag[];
    attachment: NodeAttachment | null;
    contentWidth = 0;
    path?: string;
    constructor(id: number, { parent, key, value, valueGetter, preview, previewText, flags = [], target, attachment = null, detail = true }: NodeOptions) {
        super();
        if (previewText && typeof previewText === 'string' && !preview) {
            // no preview HTML is provided
            preview = safeEscape(previewText);
        }
        const valueType = safeGetType(value);
        try {
            if (typeof preview !== 'string') {
                preview = buildPreview(value, {
                    detail,
                    self: valueType.includes('Element') ? target : null
                });
            }
            if (typeof previewText !== 'string') {
                previewText = buildPreview(value, {
                    detail,
                    self: valueType.includes('Element') ? target : null,
                    type: 'plaintext'
                });
            }
        }
        catch (e) {
            previewText = '[Unable to inspect value]';
            preview = safeEscape(previewText);
        }
        this.id = id;
        this.parent = parent;
        this.level = (parent ? parent.level : -1) + 1;
        this.key = key;
        this.value = value;
        this.valueGetter = valueGetter || null;
        this.valueType = valueType;
        this.hasChildren = isExpandable(value);
        this.target = target;
        this.preview = preview || '';
        this.previewText = previewText || '';
        this.flags = flags;
        this.attachment = attachment || null;
        if (this.hasChildren && !flags.includes('chunk') && !flags.includes('[[prototype]]')) {
            for (let ancestor = parent; ancestor; ancestor = ancestor.parent) {
                if (ancestor.value === value) {
                    this.hasChildren = false;
                    this.preview = this.previewText = '[Circular]';
                    break;
                }
            }
        }
    }
    calculateVisibleSize() {
        let size = 1;
        if (!this.expanded)
            return size;
        for (const child of this.children) {
            size += child.visibleSize;
        }
        return size;
    }
}
