import ObjectInspector from "../../object-inspector/src/index";
import { buildPreview } from "../../object-inspector/src/buildPreview";
import { isExpandable, safeGetType } from "../../object-inspector/src/utils";
import { ViewportProvider } from "../../object-inspector/src/viewportProvider";
import type { ViewportState } from "../../object-inspector/src/types";
import styles from "./log.module.css";
import * as utils from "./utils";

const sourceRegexp = /(?:blob:.+?\/[a-f0-9A-F\-]+|https?:\/\/([a-zA-Z0-9\-\.]+|localhost)(:\d+)?\/[a-zA-Z0-9?&#=.%_\-~/]*)/g;
const linkRegexp = /(?:blob:.+?\/[a-f0-9A-F\-]+|https?:\/\/([a-zA-Z0-9\-\.]+|localhost)(:\d+)?\/(?:[A-Za-z0-9\-._~!$&()*+,;=:@/?#]|%[0-9A-Fa-f]{2})*)/g;
const localFileRegexp = /([A-Z]:[\\/](?:[^<>:"|?*\r\n]+[\\/])*[^<>:"'|? *\r\n]*)/g;

type ValueArgument = {
    type: 'auto' | 'string' | 'number' | 'object';
    value: unknown;
    options?: { shallow?: boolean };
};
type PlaintextArgument = { type: 'plaintext'; value: (ValueArgument | StyledArgument)[] };
type StyledArgument = { type: 'styled'; value: ValueArgument[]; style: unknown };
type ParsedArgument = ValueArgument | PlaintextArgument | StyledArgument;
type ViewportBounds = Pick<DOMRectReadOnly, 'top' | 'bottom'>;
type LogInspector = { host: HTMLDivElement; provider: LogViewportProvider; inspector: ObjectInspector };
type LogType = 'log' | 'info' | 'debug' | 'warn' | 'error' | 'group' | 'groupCollapsed' | 'table' | 'trace' | 'clear';
export type PreviousLog = Log | { type: 'groupEnd'; noSep?: undefined } | null;

function getType(value: unknown): string {
    return safeGetType(value).toLowerCase();
}

function getPreview(value: unknown, level = 0): string {
    return buildPreview(value, { detail: level === 0, maxStringLength: level === 0 ? Infinity : 1000 });
}

function parseJSON(value: unknown): unknown {
    if (typeof value !== 'string') return value;
    try { return JSON.parse(value); } catch { return ''; }
}

function safeString(str: unknown): string {
    return utils.safeEscape(typeof str === 'string' ? str : String(str));
}

function parseLog(originalArgs: readonly unknown[]): ParsedArgument[] {
    const args = [...originalArgs];
    const arg0 = args.shift();
    const structure: ParsedArgument[] = [];

    if (typeof arg0 === 'string') {
        const len = arg0.length;
        const arg0Structure: PlaintextArgument = {
            type: 'plaintext',
            value: []
        }

        // TODO: ???
        let str = '';
        let styled: StyledArgument | null = null;
        for (let i = 0; i < len; i++) {
            const char = arg0[i];

            if (
                char == '%' &&  // Match '%' char
                i + 1 < len     // Make sure there are other chars after this char
            ) {
                const fc = arg0[++i];   // Format char
                const target = (styled != null ? styled.value : arg0Structure.value);

                if (
                    args.length == 0 ||         // No more args to reference
                    !'sdifoOcj'.includes(fc)    // Unknown format char
                ) {
                    str += '%';
                    str += fc != '%' ? fc : ''; // Handle %% ( %% -> % )
                    continue;
                }
                if (str) {
                    target.push({
                        type: 'auto',
                        value: str
                    })
                    str = '';
                }
                const arg = args.shift();
                switch (fc) {
                    case 's':
                        target.push({
                            type: 'string',
                            value: String(arg)
                        });
                        break;
                    case 'd':
                    case 'i':
                        target.push({
                            type: 'number',
                            value: parseInt(arg as string)
                        });
                        break;
                    case 'f':
                        target.push({
                            type: 'number',
                            value: utils.toNumber(arg)
                        });
                        break;
                    case 'O':
                        target.push({
                            type: 'object',
                            options: {
                                shallow: true
                            },
                            value: arg
                        });
                        break;
                    case 'o':
                        target.push({
                            type: 'object',
                            value: arg
                        });
                        break;
                    case 'c':
                        if (styled) arg0Structure.value.push(styled);
                        styled = {
                            type: 'styled',
                            value: [],
                            style: arg
                        }
                        break;
                    case 'j':
                        target.push({
                            type: 'object',
                            value: parseJSON(arg)
                        });
                        break;
                }
            } else {
                str += char;
            }
        }

        if (str) {
            (styled ? styled.value : arg0Structure.value).push({
                type: 'auto',
                value: str
            })
        }
        if (styled) arg0Structure.value.push(styled);

        structure.push(arg0Structure);
    } else {
        args.unshift(arg0);
    }

    while (args.length > 0) {
        structure.push({
            type: 'auto',
            value: args.shift()
        })
    }

    return structure;
}

function formatArgs(container: HTMLElement, originalArgs: readonly unknown[], inspectors: LogInspector[]): void {
    const structure = parseLog(originalArgs);
    const arg0 = structure[0];
    if (!arg0) return;
    const arg0IsString = arg0.type == 'plaintext' || typeof arg0.value == 'string';

    function traversal(structure: readonly ParsedArgument[], parent: HTMLElement, level = 0) {
        const isTopLevel = level == 0;

        for (const [index, arg] of structure.entries()) {
            let el: HTMLElement = document.createElement('span');

            // Top level types: plaintext | auto
            if (arg.type === 'plaintext') {
                // arg0
                el.className = styles.logPlaintext;
                traversal(arg.value, el, level + 1);
            } else if (arg.type === 'styled') {
                // styled ( allowed under top level )
                el.style.cssText = arg.style as string;
                el.className = styles.logStyled;
                traversal(arg.value, el, level + 1);
            } else {
                if (isExpandable(arg.value) && getType(arg.value) !== 'error') {
                    const host = document.createElement('div');
                    host.className = styles.logInspector;
                    const provider = new LogViewportProvider();
                    const inspector = new ObjectInspector(host, arg.value, {
                        width: 'viewport',
                        height: 'intrinsic',
                        shallow: arg.options?.shallow || false,
                        viewportProvider: provider,
                        active: false
                    });
                    inspectors.push({ host, provider, inspector });
                    el = host;
                } else if (isTopLevel) {
                    // auto type
                    const type = getType(arg.value);
                    if (type == 'error') {
                        if (index != 0) {
                            el.innerHTML = ' ';
                        }
                        const stack = (arg.value as Error).stack;
                        if (stack) {
                            el.innerHTML += safeString(stack).replace(sourceRegexp, (match) => {
                                return `<a href="${match}" target="_blank">${match}</a>`
                            }).replace(localFileRegexp, (match) => {
                                return `<a href="javascript:void(0)" data-href="${match}">${match}</a>`
                            })
                        } else {
                            el.innerHTML += safeString(arg.value);
                        }
                        el.innerHTML += '\n';
                    } else if (arg0IsString && type == 'string' && arg.type != 'object') {
                        el.innerHTML = (container.childElementCount > 0 ? ' ' : '') + safeString(arg.value).replace(linkRegexp, (match) => {
                            return `<a href="${match}" target="_blank">${match}</a>`
                        }).replace(localFileRegexp, (match) => {
                            return `<a href="javascript:void(0)" data-href="${match}">${match}</a>`
                        });
                    } else if (type == 'string') {
                        el.innerHTML = (container.childElementCount > 0 ? ' ' : '') + getPreview(arg.value).replace(linkRegexp, (match) => {
                            return `<a href="${match}" target="_blank">${match}</a>`
                        }).replace(localFileRegexp, (match) => {
                            return `<a href="javascript:void(0)" data-href="${match}">${match}</a>`
                        });
                    } else {

                        el.innerHTML = (container.childElementCount > 0 ? ' ' : '') + getPreview(arg.value);
                    }
                } else {
                    el.innerHTML = safeString(arg.value).replace(/\n/, '<br>').replace(linkRegexp, (match) => {
                        return `<a href="${match}" target="_blank">${match}</a>`
                    }).replace(localFileRegexp, (match) => {
                        return `<a href="javascript:void(0)" data-href="${match}">${match}</a>`
                    });
                }
            }
            parent.appendChild(el);
        }
    }

    traversal(structure, container, 0);
}

function formatTable(container: HTMLElement, args: readonly unknown[], inspectors: LogInspector[]): void {
    const data = args[0];
    const type = getType(args[0]);
    const rows: Record<string, unknown>[] = [];
    let columns = new Set<string>();

    if (type == 'array') {
        (data as unknown[]).forEach((item, index) => {
            const row = { "(index)": index, ...item as object };
            Object.keys(row).forEach(k => columns.add(k));
            rows.push(row);
        });
    } else if (type == 'object') {
        columns.add('(index)');
        const record = data as Record<string, unknown>;
        Object.keys(record).forEach(key => {
            const value = record[key];
            const row: Record<string, unknown> = { "(index)": key };
            if (value !== null && typeof value === 'object') {
                const keys = Object.keys(value)
                keys.length > 0 ? keys.forEach(k => {
                    if (columns.size > 20 && !columns.has(k)) return;
                    columns.add(k);
                    row[k] = (value as Record<string, unknown>)[k];
                }) : (
                    columns.add("Value"),
                    row["Value"] = value
                );
            } else {
                columns.add("Value");
                row["Value"] = value;
            }
            rows.push(row);
        });
    } else {
        return formatArgs(container, args, inspectors);
    }

    let columnsToShow = args[1];
    if (columnsToShow && Array.isArray(columnsToShow)) {
        const selected = new Set(['(index)', ...columnsToShow]);
        columns = new Set([...columns].filter(column => selected.has(column)));
    }

    const tableContainer = document.createElement('div');
    const table = document.createElement('table');
    const colgroup = document.createElement('colgroup');
    const header = document.createElement('thead');
    const headerRow = document.createElement('tr');
    const body = document.createElement('tbody');

    tableContainer.className = styles.tableContainer;
    table.className = styles.table;
    colgroup.className = styles.tableColgroup;
    header.className = styles.tableHeader;
    headerRow.className = styles.tableHeaderRow;
    body.className = styles.tableBody;

    container.appendChild(tableContainer);
    tableContainer.appendChild(table);
    table.appendChild(colgroup);
    table.appendChild(header);
    header.appendChild(headerRow);
    table.appendChild(body);

    columns.forEach((column, i) => {
        const header = document.createElement('th');
        header.className = styles.tableHeaderCell;
        header.textContent = column;
        headerRow.appendChild(header);
    })
    rows.forEach((row, i) => {
        const rowEl = document.createElement('tr');
        rowEl.className = styles.tableRow;
        body.appendChild(rowEl);

        columns.forEach(column => {
            const cell = document.createElement('td');
            cell.className = styles.tableCell;
            if (column == '(index)') {
                cell.textContent = String(row[column] ?? i);
            } else if (Object.prototype.hasOwnProperty.call(row, column)) {
                cell.innerHTML = getPreview(row[column], 1);
            } else {
                cell.textContent = '';
            }
            rowEl.appendChild(cell);
        })
    })

    formatArgs(container, [data], inspectors);

    {
        const rows = Array.from(body.rows);
        const headerCells = header.rows[0].cells;
        const caret = document.createElement('span');
        caret.className = styles.tableHeaderCellCaret;

        for (const th of headerCells) {
            const cellIndex = th.cellIndex;
            let dir = 0;
            th.addEventListener("click", () => {
                caret.remove();

                if (dir == 1) {
                    caret.classList.add(styles.up);
                } else {
                    caret.classList.remove(styles.up);
                }
                th.appendChild(caret);

                rows.sort((tr1, tr2) => {
                    const tr1Text = tr1.cells[cellIndex].textContent ?? '';
                    const tr2Text = tr2.cells[cellIndex].textContent ?? '';
                    return dir == 0 ? tr1Text.localeCompare(tr2Text) : tr2Text.localeCompare(tr1Text);
                });
                body.append(...rows);

                dir = dir == 0 ? 1 : 0;
            });
        }
    }
}

function collapsibleContainer(isCollapsed = true) {
    const cbs: ((collapsed: boolean) => void)[] = [];
    const container = document.createElement('div');
    const summaryContainer = document.createElement('div');
    const summaryIconContainer = document.createElement('div');
    const summaryIcon = document.createElement('div');
    const summary = document.createElement('div');
    const contentContainer = document.createElement('div');
    const content = document.createElement('div');

    container.className = styles.collapsibleContainer;
    summaryContainer.className = styles.collapsibleSummaryContainer;
    summaryIconContainer.className = styles.collapsibleSummaryIconContainer
    summaryIcon.className = styles.collapsibleSummaryIcon;
    summary.className = styles.collapsibleSummary;
    contentContainer.className = styles.collapsibleContentContainer;
    content.className = styles.collapsibleContent;

    container.appendChild(summaryContainer);
    summaryContainer.appendChild(summaryIconContainer);
    summaryIconContainer.appendChild(summaryIcon);
    summaryContainer.appendChild(summary);
    container.appendChild(contentContainer);
    contentContainer.appendChild(content);

    summaryContainer.addEventListener('click', toggle);

    function setCollapsed(val: boolean) {
        isCollapsed = val == true;
        if (isCollapsed) {
            container.classList.add(styles.collapsed);
        } else {
            container.classList.remove(styles.collapsed);
        }
        trigger(isCollapsed);
    }

    function toggle() {
        isCollapsed = isCollapsed != true;
        if (isCollapsed) {
            container.classList.add(styles.collapsed);
        } else {
            container.classList.remove(styles.collapsed);
        }
        trigger(isCollapsed);
    }

    function onChange(fn: (collapsed: boolean) => void) {
        cbs.push(fn);
    }

    function trigger(v: boolean) {
        cbs.forEach(fn => fn(v));
    }

    setCollapsed(isCollapsed);

    return {
        get isCollapsed() {
            return isCollapsed;
        },
        container, summary, content, setCollapsed, toggle, onChange
    }
}

class LogViewportProvider extends ViewportProvider {
    private state: ViewportState = { scrollTop: 0, clientHeight: 0, clientWidth: 0, scrollLeft: 0 };
    getScrollTop() { return this.state.scrollTop; }
    getScrollLeft() { return this.state.scrollLeft; }
    getClientHeight() { return this.state.clientHeight; }
    getClientWidth() { return this.state.clientWidth; }

    update(rect: DOMRectReadOnly, viewport: ViewportBounds): boolean {
        const scrollTop = Math.max(0, viewport.top - rect.top);
        const clientHeight = Math.max(0, Math.min(rect.bottom, viewport.bottom) - Math.max(rect.top, viewport.top));
        const state: ViewportState = { scrollTop, clientHeight, clientWidth: rect.width, scrollLeft: 0 };
        const changed = (Object.keys(state) as (keyof ViewportState)[]).some(key => state[key] !== this.state[key]);
        this.state = state;
        return changed;
    }
}

export default class Log {
    readonly type: LogType;
    readonly args: readonly unknown[];
    readonly noSep: boolean;
    count = 1;
    groupStack: Log[] = [];
    isSimple: boolean;
    private errorStacks?: Map<number, string>;
    isCollapsed: boolean;
    private detailsCollapsed = true;
    private inspectors: LogInspector[] = [];
    height = 24;
    index = -1;
    private readonly stack: string[];
    first = false;
    previousNoSep?: boolean;
    onChange?: (collapsed: boolean) => void;

    container: HTMLDivElement | null = null;
    private logIndent: HTMLDivElement | null = null;
    private logItem: HTMLDivElement | null = null;
    private logIconContainer: HTMLDivElement | null = null;
    private logIcon: HTMLDivElement | null = null;
    private logContent: HTMLDivElement | null = null;
    private logCountContainer: HTMLDivElement | null = null;
    private logCount: HTMLDivElement | null = null;

    constructor(type: LogType = 'log', args: readonly unknown[]) {
        this.type = type;
        this.args = args;
        this.noSep = ['info', 'warn', 'error'].includes(type);
        this.isSimple = args.every(arg => !isExpandable(arg));
        if (!this.isSimple) {
            // Repeated Errors from the same call site can still share a count badge.
            const errorStacks = this.errorStacks = new Map<number, string>();
            this.isSimple = args.every((arg, index) => {
                if (!isExpandable(arg)) return true;
                try {
                    if (!(arg instanceof Error) || Object.keys(arg).length) return false;
                    const stack = arg.stack;
                    if (typeof stack !== 'string') return false;
                    errorStacks.set(index, stack);
                    return true;
                } catch {
                    return false;
                }
            });
        }
        this.isCollapsed = type === 'groupCollapsed';
        this.stack = ['warn', 'error', 'trace'].includes(type) ? utils.getStackTrace() : [];
    }

    mount(): HTMLDivElement {
        if (!this.container) this.build();
        if (this.count > 1 && this.logCount?.textContent !== String(this.count)) this.updateCount();
        for (const { inspector } of this.inspectors) inspector.setActive(true);
        return this.container!;
    }

    unmount() {
        for (const { inspector } of this.inspectors) inspector.setActive(false);
        this.container?.remove();
        if (!this.inspectors.length && this.type !== 'table') this.releaseDOM();
    }

    private releaseDOM(): void {
        this.container = this.logIndent = this.logItem = this.logIconContainer = null;
        this.logIcon = this.logContent = this.logCountContainer = this.logCount = null;
    }

    destroy() {
        this.unmount();
        for (const { inspector } of this.inspectors) inspector.destroy();
        this.inspectors.length = 0;
        this.releaseDOM();
    }

    private build(): void {
        this.container = document.createElement('div');
        this.logIndent = document.createElement('div');
        this.logItem = document.createElement('div');
        this.logIconContainer = document.createElement('div');
        this.logIcon = document.createElement('div');
        this.logContent = document.createElement('div');

        this.container.className = styles.logContainer;
        this.logIndent.className = styles.logIndent;
        this.logItem.className = styles.logItem;
        this.logIconContainer.className = styles.logIconContainer;
        this.logIcon.className = styles.logIcon;
        this.logContent.className = styles.logContent;

        if (styles[this.type]) this.logItem.classList.add(styles[this.type]);
        if (this.noSep) {
            this.container.classList.add(styles.noSep);
            this.logIcon.classList.add(styles[this.type]);
        }
        if (this.first || (this.previousNoSep === false && this.noSep)) {
            this.container.classList.add(styles.pt0);
        } else if (this.previousNoSep === false && !this.noSep) {
            this.container.classList.add(styles.pt5);
        }

        for (let i = 0; i < this.groupStack.length; i++) {
            const indent = document.createElement('div');
            indent.className = styles.logLevelIndent;
            this.logIndent.appendChild(indent);
        }

        this.container.append(this.logIndent, this.logItem);
        this.logItem.append(this.logIconContainer, this.logContent);
        this.logIconContainer.appendChild(this.logIcon);

        const format = (container: HTMLElement, args = this.args) => {
            try {
                formatArgs(container, args, this.inspectors);
            } catch {
                for (const { inspector } of this.inspectors) inspector.destroy();
                this.inspectors.length = 0;
                container.textContent = args.map(arg => {
                    try { return String(arg); } catch { return '[Unable to inspect value]'; }
                }).join(' ');
            }
        };

        switch (this.type) {
            case 'warn':
            case 'error':
            case 'trace': {
                const { summary, content, container, onChange } = collapsibleContainer(this.detailsCollapsed);
                onChange(collapsed => { this.detailsCollapsed = collapsed; });
                format(summary);
                const traceList = document.createElement('div');
                for (const line of this.stack) {
                    const trace = document.createElement('div');
                    trace.innerHTML = safeString(line).replace(sourceRegexp, match =>
                        '<a href="' + match + '" target="_blank">' + match + '</a>'
                    ).replace(localFileRegexp, match =>
                        '<a href="javascript:void(0)" data-href="' + match + '">' + match + '</a>'
                    );
                    traceList.appendChild(trace);
                }
                content.appendChild(traceList);
                this.logContent.appendChild(container);
                break;
            }
            case 'clear':
                this.logContent.textContent = 'Console was cleared.';
                this.logContent.classList.add(styles.logClear);
                break;
            case 'group':
            case 'groupCollapsed': {
                const { summary, container, onChange } = collapsibleContainer(this.isCollapsed);
                format(summary);
                summary.style.fontWeight = 'bold';
                this.logContent.appendChild(container);
                onChange(collapsed => {
                    this.isCollapsed = collapsed;
                    this.onChange?.(collapsed);
                });
                break;
            }
            case 'table':
                try {
                    formatTable(this.logContent, this.args, this.inspectors);
                } catch {
                    for (const { inspector } of this.inspectors) inspector.destroy();
                    this.inspectors.length = 0;
                    this.logContent.replaceChildren();
                    format(this.logContent);
                }
                break;
            default:
                format(this.logContent);
        }
        if (this.count > 1) this.updateCount();
    }

    equals(log: PreviousLog): log is Log {
        return log instanceof Log && this.isSimple && log.isSimple &&
            !['group', 'groupCollapsed', 'table', 'clear'].includes(this.type) &&
            this.type === log.type && this.args.length === log.args.length &&
            this.args.every((arg, index) => Object.is(arg, log.args[index]) || (
                this.errorStacks?.has(index) === true && log.errorStacks?.has(index) === true &&
                this.errorStacks.get(index) === log.errorStacks.get(index)
            ));
    }

    addCount() {
        this.count++;
    }

    private updateCount(): void {
        if (!this.logCount) {
            this.logCountContainer = document.createElement('div');
            this.logCount = document.createElement('div');
            this.logCountContainer.className = styles.logCountContainer;
            this.logCount.className = styles.logCount;
            this.logIconContainer!.replaceWith(this.logCountContainer);
            this.logCountContainer.appendChild(this.logCount);
        }
        this.logCount.textContent = String(this.count);
    }

    readInspectorViewports(viewport: ViewportBounds, updates: ObjectInspector[]): void {
        for (const entry of this.inspectors) {
            const rect = entry.host.getBoundingClientRect();
            if (entry.provider.update(rect, viewport)) updates.push(entry.inspector);
        }
    }
}
