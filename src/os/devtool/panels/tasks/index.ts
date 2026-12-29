import { VirtualScroll } from "../../components/virtual-scroll";
import fsUtils from "../../../fs/path";
import { getSystemFS } from "../../../fs/systemFs";
import { createFileURL } from "../../../fs/fileUrl";
import ModuleManager from "../../../moduleManager.js";
import type { WRT, WRTTaskList } from "../../../kernel/wrt/wrt";
import "./index.css";

const fs = getSystemFS();
const rowHeight = 24;
const defaultIcon = 'C:/Winbows/System32/icons/files/program.ico';
const columns = ['Icon', 'Title', 'File', 'RuntimeID', 'PID'];

const tasks = document.createElement('div');
const table = document.createElement('table');
const header = document.createElement('thead');
const headerRow = document.createElement('tr');
const body = document.createElement('tbody');

tasks.className = 'devtool-tasks';
table.setAttribute('aria-rowcount', '1');
headerRow.setAttribute('aria-rowindex', '1');

for (const title of columns) {
    const cell = document.createElement('th');
    cell.textContent = title;
    headerRow.append(cell);
}

header.append(headerRow);
table.append(header, body);
tasks.append(table);

interface TaskRecord {
    id: string;
    title: string;
    file: string;
    pid: string;
    icon?: string;
    packageName?: string;
}

interface RowIcon {
    source: string;
    ownedURL?: string;
}

const records: TaskRecord[] = [];
const rowIcons = new WeakMap<HTMLElement, RowIcon>();

function releaseIcon(row: HTMLElement): void {
    const icon = rowIcons.get(row);
    if (icon?.ownedURL) URL.revokeObjectURL(icon.ownedURL);
    rowIcons.delete(row);
}

function updateIcon(row: HTMLElement, task: TaskRecord): void {
    const app = !task.icon && task.packageName ? ModuleManager.get('System')?.applications.get(task.packageName) : null;
    const source = task.icon || app?.iconPath || defaultIcon;
    if (rowIcons.get(row)?.source === source) return;

    releaseIcon(row);
    const state: RowIcon = { source };
    rowIcons.set(row, state);
    const image = row.firstElementChild!.firstElementChild as HTMLElement;
    image.style.backgroundImage = '';

    if (!/^[A-Za-z]:[\\/]/.test(source)) {
        image.style.backgroundImage = `url(${JSON.stringify(source)})`;
        return;
    }

    createFileURL(fs, source).then(url => {
        // The row may have been recycled before the VFS read completed.
        if (rowIcons.get(row) !== state) {
            URL.revokeObjectURL(url);
            return;
        }
        state.ownedURL = url;
        image.style.backgroundImage = `url(${JSON.stringify(url)})`;
    }).catch(() => {
        if (rowIcons.get(row) === state) rowIcons.delete(row);
    });
}

function updateRow(row: HTMLElement, task: TaskRecord, index: number): void {
    const values = [task.title, task.file, task.id, task.pid];

    for (const [cellIndex, value] of values.entries()) {
        const cell = row.children[cellIndex + 1] as HTMLElement;
        if (cell.textContent !== value) {
            cell.textContent = value;
            cell.title = value;
        }
    }
    row.setAttribute('aria-rowindex', String(index + 2));
    updateIcon(row, task);
}

function createRow(record: TaskRecord, index: number): HTMLElement {
    const row = document.createElement('tr');

    for (const [cellIndex] of columns.entries()) {
        const cell = document.createElement('td');
        if (cellIndex === 0) {
            const image = document.createElement('div');
            image.className = 'devtool-tasks-icon';
            cell.append(image);
        }
        row.append(cell);
    }

    updateRow(row, record, index);
    return row;
}

const vs = new VirtualScroll<TaskRecord>({
    container: tasks,
    table: { body, columnCount: columns.length },
    items: records,
    estimateItemHeight: rowHeight,
    variableHeight: true,
    overscan: 6,
    key: record => record.id,
    render: createRow,
    update: updateRow,
    destroy: releaseIcon,
});

function createRecord(id: string, task: WRT): TaskRecord {
    return {
        id,
        title: task.title ?? 'Task',
        file: task.__filename ? fsUtils.basename(task.__filename) : 'UNKNOWN',
        pid: task.process?.pid == null ? 'UNKNOWN' : String(task.process.pid),
        icon: task.icon,
        packageName: task.packageName,
    };
}

function refreshList(): void {
    table.setAttribute('aria-rowcount', String(records.length + 1));
    vs.setItems(records);
}

function bindTaskList(tasklist: WRTTaskList): void {
    for (const id of tasklist.list()) {
        const task = tasklist.get(id);
        if (task) records.push(createRecord(id, task));
    }
    refreshList();

    tasklist.on('add', ({ id, task }: { id: string; task: WRT }) => {
        const index = records.findIndex(record => record.id === id);
        const record = createRecord(id, task);
        if (index < 0) records.push(record);
        else records[index] = record;
        refreshList();
    });

    tasklist.on('remove', ({ id }: { id: string }) => {
        const index = records.findIndex(record => record.id === id);
        if (index < 0) return;
        records.splice(index, 1);
        refreshList();
    });

    tasklist.on('update', ({ id }: { id: string }) => {
        const index = records.findIndex(record => record.id === id);
        const task = tasklist.get(id);
        if (index < 0 || !task) return;
        records[index] = createRecord(id, task);
        vs.updateItem(index);
    });
}

ModuleManager.on('register', (event: { name: string; module: WRTTaskList }) => {
    if (event.name === 'tasklist') bindTaskList(event.module);
});

if (Array.from(ModuleManager.list()).includes('tasklist')) {
    bindTaskList(ModuleManager.get('tasklist'));
}

export default tasks;
