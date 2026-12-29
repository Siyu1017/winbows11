import { EventEmitter, findTextPosition, getTextOffset, isElement } from "./utils";
import styles from "./index.module.css";
import { ROW_HEIGHT, ROW_INDENT } from "./constants";
import { InspectorNodeManager } from "./inspectorNodeManager";
import { DefaultViewportProvider, ViewportProvider } from "./viewportProvider";
import { RowData } from "./rowData";
import type { InspectorNode } from "./inspectorNode";
import type { InspectorEvents, InspectorSelection, ObjectInspectorOptions, Row, ViewportState } from "./types";

export type { ObjectInspectorOptions, InspectorEvents, InspectorSize, ViewportState } from "./types";
export { ViewportProvider } from "./viewportProvider";

class ObjectInspector {
    readonly nodeManager: InspectorNodeManager;
    private readonly rows = new Map<number, Row>();
    private readonly rowElements = new WeakMap<Element, Row>();
    private readonly options: ObjectInspectorOptions & Required<Pick<ObjectInspectorOptions, 'width' | 'height'>>;
    private readonly inspectorEl = document.createElement('div');
    private readonly measureEl = document.createElement('div');
    private readonly rowsEl = document.createElement('div');
    private readonly menuEl = document.createElement('div');
    private readonly events = new EventEmitter<InspectorEvents>();
    private readonly onScroll: (state: ViewportState) => void;
    private readonly onResize: (state: ViewportState) => void;
    private selection: InspectorSelection | null = null;
    private selecting = false;
    private measureRow?: Row;
    private alive = true;
    private active = false;
    private renderFrame = 0;
    private viewportProvider!: ViewportProvider;
    private defaultViewportProvider?: DefaultViewportProvider;
    static readonly version = '1.2.2';
    static readonly ViewportProvider = ViewportProvider;
    get width() {
        return this.nodeManager.maxWidth;
    }
    get height() {
        return (this.nodeManager.root?.visibleSize || 0) * ROW_HEIGHT;
    }
    readonly on = <K extends keyof InspectorEvents>(event: K, listener: (...args: InspectorEvents[K]) => void): void => {
        this.events.on(event, listener);
    };
    readonly off = <K extends keyof InspectorEvents>(event: K, listener: (...args: InspectorEvents[K]) => void): void => {
        this.events.off(event, listener);
    };

    constructor(container: HTMLElement, obj: unknown, options: ObjectInspectorOptions = {}) {
        if (!isElement(container)) throw new Error('container must be an element');

        this.options = { ...options, width: options.width ?? 'viewport', height: options.height ?? 'viewport' };
        this.nodeManager = new InspectorNodeManager(obj, {
            detail: !this.options.shallow,
            measureWidth: this.options.width === 'intrinsic'
        });
        this.nodeManager.root!.on('visibleSizeChange', () => {
            this.rowsEl.style.height = this.height + 'px';
            this.events.emit('resize', { width: this.width, height: this.height });
            this.scheduleRender();
        });

        this.inspectorEl.className = styles.inspector;
        this.measureEl.className = styles.measure;
        this.rowsEl.className = styles.rows;
        this.menuEl.className = styles.contextmenu;
        container.appendChild(this.inspectorEl);
        this.inspectorEl.append(this.measureEl, this.rowsEl);
        this.rowsEl.style.height = this.height + 'px';
        if (this.options.width === 'intrinsic') {
            this.inspectorEl.classList.add(styles.widthIntrinsic);
            this.measureRow = this.createRow(true);
            this.measureEl.appendChild(this.measureRow.row);
        }
        if (this.options.height === 'intrinsic') {
            this.inspectorEl.classList.add(styles.heightIntrinsic);
        }
        this.onResize = () => this.scheduleRender();
        this.onScroll = () => this.scheduleRender();
        this.inspectorEl.addEventListener('pointerdown', this.onInspectorPointerDown);
        this.inspectorEl.addEventListener('dragstart', this.onDragStart);
        this.attachViewportProvider(options.viewportProvider || (
            this.defaultViewportProvider = new DefaultViewportProvider(this.inspectorEl)
        ));
        this.setActive(options.active !== false);
    }
    setActive(active: boolean): void {
        if (!this.alive || this.active === active) return;
        this.active = active;
        if (active) {
            window.addEventListener('click', this.onWindowClick);
            document.addEventListener('selectionchange', this.onSelectionChange);
            document.addEventListener('copy', this.onCopy);
            this.scheduleRender();
        } else {
            window.removeEventListener('click', this.onWindowClick);
            document.removeEventListener('selectionchange', this.onSelectionChange);
            document.removeEventListener('copy', this.onCopy);
            cancelAnimationFrame(this.renderFrame);
            this.renderFrame = 0;
            this.selection = null;
            this.selecting = false;
            this.menuEl.remove();
            for (const row of this.rows.values()) row.destroy();
            this.rows.clear();
        }
    }
    private scheduleRender(): void {
        if (!this.active || this.renderFrame) return;
        this.renderFrame = requestAnimationFrame(() => {
            this.renderFrame = 0;
            this.refreshViewport();
        });
    }
    refreshViewport() {
        if (!this.active || !this.alive) return;
        if (this.renderFrame) {
            cancelAnimationFrame(this.renderFrame);
            this.renderFrame = 0;
        }
        this.measureDirtyRows();
        this.render();
        this.restoreSelection();
    }
    destroy() {
        if (!this.alive) return;
        this.setActive(false);
        this.alive = false;
        this.inspectorEl.removeEventListener('pointerdown', this.onInspectorPointerDown);
        this.inspectorEl.removeEventListener('dragstart', this.onDragStart);
        this.detachCurrentProvider();
        this.defaultViewportProvider?.destroy();
        this.nodeManager.destroy();
        this.events.dispose();
        this.menuEl.remove();
        this.inspectorEl.remove();
    }
    private detachCurrentProvider = () => {
        if (!this.viewportProvider) {
            return;
        }
        this.viewportProvider.off("scroll", this.onScroll);
        this.viewportProvider.off("resize", this.onResize);
    };
    attachViewportProvider(provider: ViewportProvider): void {
        if (this.viewportProvider === provider || !this.alive) {
            return;
        }
        this.detachCurrentProvider();
        this.viewportProvider = provider;
        provider.on('resize', this.onResize);
        provider.on('scroll', this.onScroll);
        this.syncViewport();
    }
    detachViewportProvider() {
        this.defaultViewportProvider ||= new DefaultViewportProvider(this.inspectorEl);
        this.attachViewportProvider(this.defaultViewportProvider);
    }
    private syncViewport = () => {
        this.onResize({
            clientWidth: this.viewportProvider.getClientWidth(),
            clientHeight: this.viewportProvider.getClientHeight(),
            scrollTop: this.viewportProvider.getScrollTop(),
            scrollLeft: this.viewportProvider.getScrollLeft()
        });
        this.onScroll({
            clientWidth: this.viewportProvider.getClientWidth(),
            clientHeight: this.viewportProvider.getClientHeight(),
            scrollTop: this.viewportProvider.getScrollTop(),
            scrollLeft: this.viewportProvider.getScrollLeft()
        });
    };
    private buildContextMenu = (node: InspectorNode, x: number, y: number) => {
        this.menuEl.innerHTML = '';
        const items: { text: string; action: () => Promise<void> }[] = [];
        if (node.level !== 0 && // top-level object has no key!!!
            !node.flags.includes('[[prototype]]') && // [[Prototype]] is a virtual object that cannot be accessed via key
            !node.flags.includes('chunk') // large array chunks ( doesn't exist in real array )
        ) {
            items.push({
                text: 'Copy key',
                action: async () => {
                    try {
                        await navigator.clipboard.writeText(node.key ?? '');
                    }
                    catch (err) {
                        console.error("Failed to copy", err);
                    }
                }
            }, {
                text: 'Copy key path',
                action: async () => {
                    await navigator.clipboard.writeText(node.path || '');
                }
            });
        }
        items.push({
            text: 'Copy value',
            action: async () => {
                await navigator.clipboard.writeText(node.value as string);
            }
        });
        if (!node.valueGetter && node.hasChildren) {
            items.push({
                text: 'Expand recursively',
                action: async () => {
                    await this.nodeManager.expandNodeRecursively(node);
                    this.render();
                }
            });
        }
        for (const item of items) {
            const menuItem = document.createElement('div');
            menuItem.className = styles['contextmenu-item'];
            menuItem.textContent = item.text;
            menuItem.addEventListener('click', item.action);
            this.menuEl.appendChild(menuItem);
        }
        this.menuEl.style.left = `${x}px`;
        this.menuEl.style.top = `${y}px`;
        this.menuEl.style.display = 'flex';
        document.body.appendChild(this.menuEl);
        const height = this.menuEl.clientHeight;
        const width = this.menuEl.clientWidth;
        const windowHeight = window.innerHeight;
        const windowWidth = window.innerWidth;
        if (y + height > windowHeight) {
            this.menuEl.style.top = `${windowHeight - height}px`;
        }
        if (x + width > windowWidth) {
            this.menuEl.style.left = `${windowWidth - width}px`;
        }
    };
    private measureDirtyRows(): void {
        if (this.options.width !== 'intrinsic' || !this.inspectorEl.isConnected || !this.measureRow) return;
        const dirtyNodes = this.nodeManager.dirtyNodes.splice(0, 100);
        for (const id of dirtyNodes) {
            const node = this.nodeManager.nodeMap.get(id);
            if (!node) continue;
            this.measureRow.update(node);
            this.nodeManager.updateContentWidth(node, this.measureRow.measureWidth());
        }
        if (this.nodeManager.dirtyNodes.length) this.scheduleRender();
    }
    private onWindowClick = () => {
        this.menuEl.remove();
        if (!this.selecting) {
            this.selection = null;
        }
        else {
            this.selecting = false;
        }
    };
    private onInspectorPointerDown = () => {
        this.selecting = false;
    };
    private onSelectionChange = () => {
        const selection = window.getSelection();
        if (this.selecting === false) {
            this.selection = null;
        }
        this.selecting = !!selection && !selection.isCollapsed;
        if (!selection || selection.rangeCount === 0)
            return;
        const range = selection.getRangeAt(0);
        if (!this.inspectorEl.contains(range.commonAncestorContainer))
            return;
        const startRow = this.findRow(range.startContainer);
        const endRow = this.findRow(range.endContainer);
        if (!startRow || !endRow)
            return;
        const startOffset = getTextOffset(range.startContainer, range.startOffset, startRow.row);
        const endOffset = getTextOffset(range.endContainer, range.endOffset, endRow.row);
        this.selection = {
            startNode: startRow.node,
            endNode: endRow.node,
            startOffset: startOffset,
            endOffset: endOffset
        };
    };
    private onCopy = (e: ClipboardEvent) => {
        const selection = window.getSelection();
        if (!selection || selection.isCollapsed)
            return;
        const isInside = (node: Node | null) => {
            return !!node && this.inspectorEl.contains(node);
        };
        if (!isInside(selection.anchorNode) || !isInside(selection.focusNode))
            return;
        const text = this.buildSelectionText();
        if (text == null)
            return;
        e.preventDefault();
        e.clipboardData?.setData("text/plain", text);
    };
    private onDragStart = (e: DragEvent) => {
        if (!this.selection)
            return;
        const selection = window.getSelection();
        if (!selection || selection.isCollapsed)
            return;
        if (!this.inspectorEl.contains(selection.anchorNode) || !this.inspectorEl.contains(selection.focusNode))
            return;
        const text = this.buildSelectionText();
        e.dataTransfer?.setData('text/plain', text);
    };
    private findRow(node: Node): Row | undefined {
        const element = node instanceof HTMLElement ? node : node.parentElement;
        const rowElement = element?.closest(`.${styles.row}`);
        if (!rowElement)
            return;
        return this.rowElements.get(rowElement);
    }
    private getRowRange() {
        const top = this.viewportProvider.getScrollTop();
        const height = this.viewportProvider.getClientHeight();
        const count = this.nodeManager.visibleNodes.length;
        if (height <= 0 || top >= count * ROW_HEIGHT || top + height <= 0) {
            return { start: 0, end: -1 };
        }
        const tolerance = 10;
        return {
            start: Math.max(0, Math.floor(top / ROW_HEIGHT) - tolerance),
            end: Math.min(count - 1, Math.ceil((top + height) / ROW_HEIGHT) + tolerance)
        };
    }
    private createRow = (measure = false): Row => {
        const self = this;
        const rowData = new RowData();
        const row = document.createElement('div');
        const indent = document.createElement('div');
        const content = document.createElement('div');
        const expand = document.createElement('div');
        const key = document.createElement('div');
        const colon = document.createElement('div');
        const preview = document.createElement('div');
        row.className = styles.row;
        row.style.height = `${ROW_HEIGHT}px`;
        row.style.lineHeight = `${ROW_HEIGHT}px`;
        indent.className = styles['row-indent'];
        content.className = styles['row-content'];
        expand.className = styles['row-expand'];
        key.className = styles['row-key'];
        colon.className = styles['row-colon'];
        preview.className = styles['row-preview'];
        if (measure) {
            row.classList.add(styles.measure);
        }
        row.appendChild(indent);
        row.appendChild(content);
        content.appendChild(expand);
        content.appendChild(key);
        content.appendChild(colon);
        content.appendChild(preview);
        function updateNode(node: InspectorNode) {
            rowData.node = node;
            updateKey(rowData.node.key);
            updatePreview(rowData.node.preview);
            updateIndent(rowData.node.level);
        }
        let lastKey: string | undefined = '';
        function updateKey(val: string | undefined) {
            if (lastKey == val)
                return;
            lastKey = val;
            key.textContent = val ?? '';
        }
        let lastPreview = '';
        function updatePreview(val: string) {
            if (lastPreview == val)
                return;
            lastPreview = val;
            preview.innerHTML = val;
        }
        function updateIndent(level: number) {
            indent.style.minWidth = `${level * ROW_INDENT}px`;
        }
        function updatePosition(index: number) {
            rowData.index = index;
            row.style.top = `${rowData.index * ROW_HEIGHT}px`;
        }
        let lastMaxWidth = 0;
        function updateMaxWidth(width?: number) {
            // set the max-width to the viewport width when options.width is set to "viewport" mode
            if (self.options.width === 'intrinsic')
                return;
            if (width === lastMaxWidth)
                return;
            if (!width) {
                width = self.viewportProvider.getClientWidth();
            }
            row.style.maxWidth = `${width}px`;
            lastMaxWidth = width;
        }
        function measureWidth() {
            return row.scrollWidth;
        }
        function update(node: InspectorNode, index?: number) {
            const flags = node.flags;
            updateNode(node);
            if (!measure) {
                updatePosition(index!);
                updateMaxWidth();
            }
            key.style.removeProperty('opacity');
            key.style.removeProperty('font-weight');
            key.style.removeProperty('color');
            key.classList.toggle(styles.property, flags.includes('property'));
            key.classList.toggle(styles.virtualKey, flags.includes('[[prototype]]') || flags.includes('[[entries]]'));
            key.classList.toggle(styles.prototype, flags.includes('prototype'));
            row.classList.toggle(styles.getter, rowData.node.valueGetter && rowData.node.preview === '(...)' ? true : false);
            const colonContent = rowData.node.key && rowData.node.preview ? ': ' : '';
            if (colon.textContent != colonContent) {
                colon.textContent = colonContent;
            }
            if (rowData.node.hasChildren) {
                expand.classList.add(styles.visible);
            }
            else {
                expand.classList.remove(styles.visible);
            }
            if (rowData.node.expanded) {
                expand.classList.add(styles.expanded);
            }
            else {
                expand.classList.remove(styles.expanded);
            }
        }
        function onClick(e: MouseEvent) {
            e.stopPropagation();
            if (!rowData.node.hasChildren)
                return;
            if (rowData.node.expanded) {
                self.nodeManager.collapseNode(rowData.node);
                expand.classList.remove(styles.expanded);
            }
            else {
                self.nodeManager.expandNode(rowData.node);
                expand.classList.add(styles.expanded);
            }
            self.refreshViewport();
        }
        function onContextMenu(e: MouseEvent) {
            e.preventDefault();
            e.stopPropagation();
            self.buildContextMenu(rowData.node, e.clientX, e.clientY);
            return false;
        }
        function onPreviewClick(e: MouseEvent) {
            if (rowData.node.valueGetter && rowData.node.preview === '(...)') {
                e.preventDefault();
                e.stopPropagation();
                self.nodeManager.accessNodeGetter(rowData.node);
                update(rowData.node, rowData.index);
            }
        }
        function destroy() {
            row.removeEventListener('click', onClick);
            row.removeEventListener('contextmenu', onContextMenu);
            preview.removeEventListener('click', onPreviewClick);
            row.remove();
        }
        row.addEventListener('click', onClick);
        row.addEventListener('contextmenu', onContextMenu);
        preview.addEventListener('click', onPreviewClick);
        const rowObject = {
            get node() {
                return rowData.node;
            },
            row,
            updatePosition, measureWidth, updateMaxWidth, update, destroy,
        };
        this.rowElements.set(row, rowObject);
        return rowObject;
    };
    private findRowByNode(node: InspectorNode): Row | undefined {
        return this.rows.get(node.id);
    }
    private restoreSelection(): void {
        if (!this.selection || this.selecting)
            return;
        const startRow = this.findRowByNode(this.selection.startNode);
        const endRow = this.findRowByNode(this.selection.endNode);
        if (!startRow || !endRow)
            return;
        const start = findTextPosition(startRow.row, this.selection.startOffset);
        const end = findTextPosition(endRow.row, this.selection.endOffset);
        const range = document.createRange();
        range.setStart(start.node, start.offset);
        range.setEnd(end.node, end.offset);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
    }
    private buildSelectionText(): string {
        if (!this.selection)
            return '';
        let { startNode, endNode, startOffset, endOffset } = this.selection;
        let start = this.nodeManager.visibleNodeIndex.get(startNode);
        let end = this.nodeManager.visibleNodeIndex.get(endNode);
        if (start == undefined || end == undefined)
            return '';
        if (start > end) {
            let temp = start;
            start = end;
            end = temp;
        }
        if (start == end) {
            const node = this.nodeManager.visibleNodes[start];
            if (startOffset > endOffset) {
                let temp = startOffset;
                endOffset = startOffset;
                startOffset = temp;
            }
            const text = node.key && node.previewText ? node.key + ": " + node.previewText : node.key || node.previewText;
            return text.slice(startOffset, endOffset);
        }
        let lines = [];
        for (let i = start; i <= end; i++) {
            const node = this.nodeManager.visibleNodes[i];
            const text = node.key && node.previewText ? `${node.key}: ${node.previewText}` : node.key || node.previewText;
            if (i == start) {
                lines.push(text.slice(startOffset));
            }
            else if (i == end) {
                lines.push(text.slice(0, endOffset));
            }
            else {
                lines.push(text);
            }
        }
        return lines.join('\n');
    }
    selectAll() {
        const nodes = this.nodeManager.visibleNodes;
        if (!nodes.length)
            return;
        const node = nodes[nodes.length - 1];
        const text = node.key && node.previewText ? `${node.key}: ${node.previewText}` : node.key || node.previewText;
        this.selection = {
            startNode: nodes[0],
            endNode: nodes[nodes.length - 1],
            startOffset: 0,
            endOffset: text.length
        };
        this.render();
        this.restoreSelection();
    }
    private render = () => {
        if (!this.active || !this.alive)
            return;
        const rowRange = this.getRowRange();
        const { visibleNodes } = this.nodeManager;
        const selectionStartNode = this.selection?.startNode;
        const selectionEndNode = this.selection?.endNode;
        if (rowRange.end >= visibleNodes.length) {
            rowRange.end = visibleNodes.length - 1;
        }
        if (rowRange.end >= rowRange.start) {
            const nodesToRender: number[] = [];
            const nodeIds = new Set<number>();
            for (let i = rowRange.start; i <= rowRange.end; i++) {
                const node = visibleNodes[i];
                if (!nodeIds.has(node.id)) {
                    nodeIds.add(node.id);
                    nodesToRender.push(i);
                }
            }
            if (selectionStartNode) {
                const index = this.nodeManager.visibleNodeIndex.get(selectionStartNode);
                if (index !== undefined) {
                    if (!nodeIds.has(selectionStartNode.id)) {
                        nodeIds.add(selectionStartNode.id);
                        nodesToRender.push(index);
                    }
                }
            }
            if (selectionEndNode) {
                const index = this.nodeManager.visibleNodeIndex.get(selectionEndNode);
                if (index !== undefined) {
                    if (!nodeIds.has(selectionEndNode.id)) {
                        nodeIds.add(selectionEndNode.id);
                        nodesToRender.push(index);
                    }
                }
            }
            for (const [id, row] of this.rows.entries()) {
                if (!nodeIds.has(id)) {
                    row.destroy();
                    this.rows.delete(id);
                }
            }
            let last: HTMLDivElement | null = null;
            nodesToRender.sort((a, b) => a - b);
            for (let i = nodesToRender.length - 1; i >= 0; i--) {
                const index = nodesToRender[i];
                const node = visibleNodes[index];
                let row = this.rows.get(node.id);
                if (!row) {
                    row = this.createRow();
                    this.rows.set(node.id, row);
                }
                if (row.row.parentNode !== this.rowsEl || row.row.nextSibling !== last) {
                    this.rowsEl.insertBefore(row.row, last);
                }
                row.update(node, index);
                if (this.options.width === 'viewport') {
                    row.updateMaxWidth();
                }
                last = row.row;
            }
        }
        else {
            for (const [id, row] of this.rows.entries()) {
                row.destroy();
                this.rows.delete(id);
            }
        }
        if (this.options.width === 'intrinsic') this.rowsEl.style.minWidth = `${this.nodeManager.maxWidth}px`;
    };
}
export default ObjectInspector;
