import { buildPreview } from "./buildPreview";
import { symbols } from "./symbols";
import { InspectorNode } from "./inspectorNode";
import { extractKeys, getType, isElement, isExpandable, safeEscape } from "./utils";
import type { ArrayKind, NodeExpandOptions, NodeFlag, NodeOptions } from "./types";

interface PropertyData {
    key: string;
    type: 'getterFunc' | 'setterFunc' | 'getter' | 'common' | 'plaintext';
    value: unknown;
    isSymbol: boolean;
    getter?: () => unknown;
}

export class InspectorNodeManager {
    private nextId = 0;
    readonly nodeMap = new Map<number, InspectorNode>();
    readonly dirtyNodes: number[] = [];
    root: InspectorNode | null;
    visibleNodes: InspectorNode[] = [];
    readonly visibleNodeIndex = new Map<InspectorNode, number>();
    alive = true;
    maxWidth = 0;
    private readonly measureWidth: boolean;

    constructor(rootValue: unknown, { detail = true, measureWidth = true } = {}) {
        this.measureWidth = measureWidth;
        this.root = this.createNode({
            value: rootValue,
            detail
        });
        this.buildVisibleNodes(this.root);
        this.updateVisibleNodeIndex();
    }
    allocateId() {
        return this.nextId++;
    }
    updateContentWidth(node: InspectorNode, width: number): void {
        node.contentWidth = width;
        node.widthDirty = false;
        if (width >= this.maxWidth) {
            this.maxWidth = width;
        }
    }
    markWidthDirty(node: InspectorNode): void {
        if (!this.measureWidth || node.widthDirty)
            return;
        node.widthDirty = true;
        this.dirtyNodes.push(node.id);
    }
    recalculateMaxWidth() {
        let maxWidth = 0;
        for (const node of this.visibleNodes) {
            if (node.contentWidth > maxWidth) {
                maxWidth = node.contentWidth;
            }
        }
        this.maxWidth = maxWidth;
    }
    createNode({ parent, key, value, valueGetter, preview, previewText, flags = [], target, attachment = null, detail = true }: NodeOptions): InspectorNode {
        const node = new InspectorNode(this.allocateId(), { parent, key, value, valueGetter, preview, previewText, flags, target, attachment, detail });
        node.contentWidth = 0;
        node.path = this.getNodePath(node);
        this.nodeMap.set(node.id, node);
        this.markWidthDirty(node);
        return node;
    }
    accessNodeGetter(node: InspectorNode): void {
        if (!node.valueGetter)
            return;
        try {
            node.value = node.valueGetter();
            node.valueType = getType(node.value);
            node.hasChildren = isExpandable(node.value);
            if (!(node.valueType.includes('Element') && !isElement(node.value))) {
                node.target = node.value;
            }
            if (node.flags.includes('prototype')) {
                node.preview = buildPreview(node.value, {
                    detail: false
                });
                node.previewText = buildPreview(node.value, {
                    detail: false,
                    type: 'plaintext'
                });
            }
            else {
                node.preview = buildPreview(node.value);
                node.previewText = buildPreview(node.value, { type: 'plaintext' });
            }
        }
        catch (e) {
            const message = `[Exception: ${e}]`;
            node.value = message;
            node.valueType = 'string';
            node.hasChildren = false;
            node.flags.push('plaintext');
            node.preview = safeEscape(message);
            node.previewText = message;
        }
        this.markWidthDirty(node);
    }
    expandNode(node: InspectorNode, options: NodeExpandOptions = {
        prototype: true,
        symbols: true
    }): boolean {
        if (!this.alive || !node.hasChildren)
            return false;
        if (node.parent && !this.checkParentExpanded(node))
            return false;
        const expandQueue: InspectorNode[] = [];
        if (!node.childrenLoaded) {
            try {
                const type = getType(node.value);
                const originalType = node.attachment?.originalType;
                if (type === 'Array' &&
                    !node.flags.includes('[[prototype]]')) {
                    this.handleLargeArray(node, node.value as unknown[], originalType || 'Array');
                }
                else if (node.attachment && node.flags.includes('chunk')) {
                    this.handleLargeArray(node, node.value as unknown[], originalType || 'Array');
                }
                else if ((type === 'Map' || type === "Set") &&
                    !node.flags.includes('[[prototype]]')) {
                    const arr: { key?: unknown; value: unknown }[] = [];
                    if (type === 'Map') {
                        for (const [key, value] of Map.prototype.entries.call(node.value as Map<unknown, unknown>)) arr.push({ key, value });
                    } else {
                        for (const value of Set.prototype.values.call(node.value as Set<unknown>)) arr.push({ value });
                    }
                    const child = this.createNode({
                        parent: node,
                        key: '[[Entries]]',
                        value: arr,
                        preview: '',
                        previewText: '',
                        flags: ['[[entries]]'],
                        attachment: {
                            originalType: type
                        }
                    });
                    node.children.push(child);
                    expandQueue.push(child);
                }
                else {
                    const value = node.value as object;
                    const commonKeys = Object.keys(value).sort();
                    const commonSet = new Set(commonKeys);
                    const propertyKeys = Object.getOwnPropertyNames(value).filter(t => !commonSet.has(t)).sort();
                    const symbolKeys = Object.getOwnPropertySymbols(value);
                    const commons = extractKeys(value, [...commonKeys, ...symbolKeys]);
                    const properties = extractKeys(value, propertyKeys);
                    this.createNodes(node, commons.common, ['common']);
                    this.createNodes(node, properties.common, ['property']);
                    this.createNodes(node, commons.accessors.concat(properties.accessors), ['property', 'accessors']);
                }
                const __proto__ = Object.getPrototypeOf(node.value);
                if (__proto__ &&
                    !node.flags.includes('dummy-object') &&
                    !node.flags.includes('[[entries]]') &&
                    !node.flags.includes('chunk') &&
                    options.prototype === true) {
                    let preview;
                    let previewText;
                    if (type.includes('Element')) {
                        previewText = getType(__proto__);
                        preview = safeEscape(previewText);
                    }
                    else {
                        preview = buildPreview(__proto__, {
                            detail: false
                        });
                        previewText = buildPreview(__proto__, {
                            detail: false,
                            type: 'plaintext'
                        });
                    }
                    const child = this.createNode({
                        parent: node,
                        key: '[[Prototype]]',
                        value: __proto__,
                        flags: ['[[prototype]]'],
                        target: (type.includes('Element')) ? node.target : node.value,
                        preview: preview,
                        previewText: previewText
                    });
                    node.children.push(child);
                }
            } catch (error) {
                node.children.push(this.createNode({
                    parent: node,
                    previewText: '[Unable to inspect properties]',
                    value: null
                }));
            }
            node.childrenLoaded = true;
        }
        node.expanded = true;
        this.visibleNodes = [];
        this.buildVisibleNodes(this.root);
        this.updateVisibleNodeIndex();
        this.updateVisibleSize(node);
        for (const item of expandQueue) {
            this.expandNode(item);
        }
        this.recalculateMaxWidth();
        return true;
    }
    collapseNode(node: InspectorNode): void {
        if (node.valueGetter) {
            this.removeChildren(node);
            node.childrenLoaded = false;
            node.children = [];
        }
        for (const child of node.children) {
            if (child.valueGetter) {
                if (child.hasChildren && child.childrenLoaded) {
                    this.removeChildren(child);
                }
                child.children = [];
                child.childrenLoaded = false;
                child.hasChildren = false;
                child.value = '(...)';
                child.valueType = 'string';
                child.preview = '(...)';
                child.previewText = '(...)';
                child.expanded = false;
            }
        }
        node.expanded = false;
        this.visibleNodes = [];
        this.buildVisibleNodes(this.root);
        this.updateVisibleNodeIndex();
        this.updateVisibleSize(node);
        this.recalculateMaxWidth();
    }
    destroyNode(node: InspectorNode, self = true): void {
        for (const child of node.children.splice(0)) {
            this.destroyNode(child);
        }
        node.children.length = 0;
        node.setVisibleSize(1);
        if (self) {
            this.nodeMap.delete(node.id);
            if (node.parent) {
                const index = node.parent.children.indexOf(node);
                if (index !== -1) {
                    node.parent.children.splice(index, 1);
                }
                node.parent = undefined;
            }
            node.dispose();
        }
    }
    private createNodes(node: InspectorNode, keys: readonly PropertyKey[], type: readonly ('common' | 'property' | 'accessors')[]): void {
        if (!this.alive)
            return;
        keys.forEach(key => {
            const datas: PropertyData[] = [];
            if (type.includes('accessors')) {
                const desc = Object.getOwnPropertyDescriptor(node.value, key);
                const getter = desc && desc.get;
                const setter = desc && desc.set;
                const isSymbol = typeof key === 'symbol';
                if (getter) {
                    datas.push({
                        key: 'get ' + String(key),
                        type: 'getterFunc',
                        value: getter,
                        isSymbol
                    });
                }
                if (setter) {
                    datas.push({
                        key: 'set ' + String(key),
                        type: 'setterFunc',
                        value: setter,
                        isSymbol
                    });
                }
            }
            else {
                const desc = Object.getOwnPropertyDescriptor(node.value, key);
                const isSymbol = typeof key === 'symbol';
                try {
                    if (desc && desc.get) {
                        datas.push({
                            key: String(key),
                            type: 'getter',
                            value: '(...)',
                            getter: () => {
                                return Reflect.get(node.value as object, key, node.target || node.value);
                            },
                            isSymbol
                        });
                    }
                    else {
                        datas.push({
                            key: String(key),
                            type: 'common',
                            value: desc?.value,
                            isSymbol
                        });
                    }
                }
                catch (e) {
                    datas.push({
                        key: String(key),
                        type: 'plaintext',
                        value: `[${e}]`,
                        isSymbol
                    });
                }
            }
            const flags: NodeFlag[] = [];
            if (node.flags.includes('[[prototype]]'))
                flags.push('prototype');
            if (type.includes('property'))
                flags.push('property');
            datas.forEach(data => {
                let childFlags = [...flags];
                if (data.type === 'getter') {
                    childFlags.push('plaintext');
                    childFlags.push('getter');
                }
                if (data.type === 'plaintext')
                    childFlags.push('plaintext');
                if (data.isSymbol) {
                    childFlags.push('symbol');
                }
                const child = this.createNode({
                    parent: node,
                    key: data.key,
                    value: data.value,
                    flags: childFlags,
                    previewText: childFlags.includes('plaintext') ? String(data.value) : undefined,
                    target: data.value,
                    valueGetter: data.getter
                });
                node.children.push(child);
            });
        });
    }
    destroy() {
        this.alive = false;
        if (this.root) this.destroyNode(this.root);
        this.root = null;
        this.visibleNodes.length = 0;
        this.nodeMap.clear();
        this.visibleNodeIndex.clear();
        this.dirtyNodes.length = 0;
    }
    getNodePath(node: InspectorNode): string {
        let path = node.parent?.path || '';
        if (node.parent?.flags.includes('[[prototype]]'))
            return String(node.key);
        if (node.parent?.flags.includes('dummy-object') ||
            node.flags.includes('dummy-object') ||
            node.flags.includes('chunk') ||
            node.level === 0)
            return path;
        if (node.parent?.valueType === 'Array') {
            path += `[${node.key}]`;
        }
        else if (node.flags.includes('symbol')) {
            path += `["${String(node.key)}"]`;
        }
        else {
            path += path ? `.${node.key}` : String(node.key);
        }
        return path;
    }
    private handleLargeArray(node: InspectorNode, valueRef: readonly unknown[], originalType: ArrayKind): void {
        const start = node.attachment?.startIndex ?? 0;
        const end = Math.min(node.attachment?.endIndex ?? valueRef.length, valueRef.length);
        const length = Math.max(0, end - start);
        if (length > 100) {
            const chunkSize = 100 ** Math.floor(Math.log10(length - 1) / 2);
            for (let from = start; from < end; from += chunkSize) {
                const to = Math.min(end, from + chunkSize);
                if (to === from + 1) {
                    this.createNodes(node, [String(from)], ['common']);
                } else {
                    node.children.push(this.createNode({
                        parent: node,
                        value: valueRef,
                        previewText: '[' + from + ' ' + symbols.ellipsis + ' ' + (to - 1) + ']',
                        flags: ['chunk'],
                        attachment: { startIndex: from, endIndex: to, originalType }
                    }));
                }
            }
            return;
        }

        for (let index = start; index < end; index++) {
            const key = String(index);
            const descriptor = Object.getOwnPropertyDescriptor(valueRef, key);
            if (originalType === 'Array') {
                if (descriptor?.get) this.createNodes(node, [key], ['common']);
                else node.children.push(this.createNode({
                    parent: node, key, value: descriptor?.value,
                    previewText: descriptor ? undefined : '<empty>'
                }));
                continue;
            }
            const value = descriptor?.value as { key?: unknown; value: unknown };
            const previewText = originalType === 'Map'
                ? '{' + buildPreview(value.key, { type: 'plaintext' }) + ' => ' +
                    buildPreview(value.value, { detail: false, type: 'plaintext' }) + '}'
                : buildPreview(value.value, { detail: false, type: 'plaintext' });
            node.children.push(this.createNode({
                parent: node, key, value, previewText, flags: ['dummy-object']
            }));
        }
    }
    updateVisibleSize(node: InspectorNode): void {
        let current: InspectorNode | undefined = node;
        while (current != undefined) {
            const size = current.calculateVisibleSize();
            current.setVisibleSize(size);
            current = current.parent;
        }
    }
    async expandNodeRecursively(node: InspectorNode): Promise<boolean> {
        if (!this.alive)
            return false;
        try {
            if (node.valueGetter) {
                // not expanding nodes with valueGetter to avoid potential infinite loops or side effects
                return true;
            }
            if (!node.hasChildren)
                return true;
        }
        catch (e) { }
        ;
        try {
            await new Promise<void>((resolve, reject) => {
                requestAnimationFrame(() => {
                    const result = this.expandNode(node);
                    if (result === false) {
                        return reject();
                    }
                    resolve();
                });
            });
        }
        catch (e) {
            return false;
        }
        for (const child of node.children) {
            if (child.key === '[[Prototype]]' || child.key === 'prototype')
                continue;
            if (!await this.expandNodeRecursively(child)) {
                // failed to expand child node, stop expanding further
                return false;
            }
        }
        return true;
    }
    checkParentExpanded(node: InspectorNode): boolean {
        return node.parent ? node.parent.expanded && this.checkParentExpanded(node.parent) : true;
    }
    findChildrenSize(node: InspectorNode): number {
        if (!node.hasChildren || !node.childrenLoaded || !node.expanded)
            return 0;
        let size = 0;
        for (const child of node.children) {
            size += this.findChildrenSize(child) + 1;
        }
        return size;
    }
    removeNode(node: InspectorNode): void {
        this.destroyNode(node);
        this.visibleNodes = [];
        this.buildVisibleNodes(this.root);
        this.updateVisibleNodeIndex();
    }
    removeChildren(node: InspectorNode): void {
        this.destroyNode(node, false);
        this.visibleNodes = [];
        this.buildVisibleNodes(this.root);
        this.updateVisibleNodeIndex();
    }
    buildVisibleNodes(node: InspectorNode | null): void {
        if (!node) return;
        this.visibleNodes.push(node);
        if (node.expanded && node.childrenLoaded && node.children) {
            for (const child of node.children) {
                this.buildVisibleNodes(child);
            }
        }
    }
    updateVisibleNodeIndex() {
        this.visibleNodeIndex.clear();
        for (let i = 0; i < this.visibleNodes.length; i++) {
            this.visibleNodeIndex.set(this.visibleNodes[i], i);
        }
    }
}
