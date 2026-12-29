import { VirtualScroll } from "../../../src/os/devtool/components/virtual-scroll.ts";
import Network from "../../../src/os/devtool/panels/network/index.ts";
import { EventEmitter } from "../../../src/shared/utils.ts";

const results = [];
const selection = document.getSelection();
window.virtualScrollProgress = "initial checks";

function assert(condition, message) {
    if (!condition) throw new Error(message);
}

async function test(name, run) {
    try {
        await run();
        results.push({ name, passed: true });
    } catch (error) {
        results.push({ name, passed: false, error: String(error) });
    } finally {
        selection.removeAllRanges();
    }
}

function createList(variableHeight = false) {
    const container = document.createElement("div");
    container.style.cssText = "height: 100px; width: 300px; overflow-y: auto";
    document.body.append(container);
    const items = Array.from({ length: 100 }, (_, id) => ({ id }));
    const update = (element, item) => {
        const label = `Row-${item.id}`;
        if (element.textContent !== label) element.textContent = label;
        element.style.height = variableHeight && item.id % 2 === 0 ? "24px" : "20px";
    };
    const vs = new VirtualScroll({
        container, items, estimateItemHeight: 20, overscan: 2, variableHeight,
        key: item => item.id,
        render(item) {
            const element = document.createElement("div");
            update(element, item);
            return element;
        },
        update,
    });
    const rows = () => [...container.querySelectorAll(".devtool-virtualscroll-item")];
    const rowAt = index => rows().find(row => Number(row.getAttribute("aria-posinset")) === index + 1);
    const verifyOrder = () => {
        const { start, end } = vs.getRenderedRange();
        const positions = rows().map(row => Number(row.getAttribute("aria-posinset")) - 1);
        const expected = Array.from({ length: end - start }, (_, i) => start + i);
        assert(String(positions) === String(expected), `DOM order ${positions}; expected ${expected}`);
        assert(vs.getState().renderedItemCount === expected.length, "Unexpected mounted item count");
    };
    return { vs, items, rows, rowAt, verifyOrder, dispose() { vs.destroy(); container.remove(); } };
}

await test("Fixed and measured rows remain in DOM order while scrolling both ways", () => {
    for (const variableHeight of [false, true]) {
        const list = createList(variableHeight);
        try {
            for (const offset of [0, 400, 440, 420, 380, 0, 1700]) {
                list.vs.setScrollOffset(offset);
                if (variableHeight) list.vs.measure();
                list.verifyOrder();
            }
        } finally { list.dispose(); }
    }
});

await test("Native selection follows visual row order after scrolling upward", () => {
    const list = createList();
    try {
        list.vs.setScrollOffset(440);
        list.vs.setScrollOffset(400);
        const start = list.rowAt(19).firstChild;
        const end = list.rowAt(23).firstChild;
        selection.setBaseAndExtent(start, 0, end, end.length);
        const labels = selection.toString().match(/Row-\d+/g);
        assert(String(labels) === "Row-19,Row-20,Row-21,Row-22,Row-23", `Selection order: ${labels}`);

        list.vs.setScrollOffset(380);
        assert(selection.anchorNode === start && selection.focusNode === end, "Scroll detached retained selection endpoints");
        assert(String(selection.toString().match(/Row-\d+/g)) === String(labels), "Scroll changed selected text");

        selection.setBaseAndExtent(end, end.length, start, 0);
        list.vs.setScrollOffset(400);
        assert(selection.anchorNode === end && selection.focusNode === start, "Scroll changed backward selection direction");
        assert(String(selection.toString().match(/Row-\d+/g)) === String(labels), "Scroll changed backward selected text");
    } finally { list.dispose(); }
});

await test("Keyed reorders and invalidation keep mounted rows ordered", () => {
    const list = createList();
    try {
        const row = list.rowAt(3);
        [list.items[2], list.items[3]] = [list.items[3], list.items[2]];
        list.vs.refresh();
        list.verifyOrder();
        assert(list.rowAt(2) === row && row.textContent === "Row-3", "Keyed identity/content lost on reorder");
        assert(row.dataset.virtualscrollParity === "odd", "Reordered row did not update parity");
        list.vs.invalidate(3);
        list.verifyOrder();
    } finally { list.dispose(); }
});

await test("Destroy releases mounted and pooled rows", () => {
    const container = document.createElement("div");
    container.style.cssText = "height: 100px; width: 300px; overflow-y: auto";
    document.body.append(container);
    const created = new Set();
    const destroyed = new Set();
    const vs = new VirtualScroll({
        container, items: Array.from({ length: 100 }, (_, index) => index),
        estimateItemHeight: 20, overscan: 2,
        render() {
            const row = document.createElement("div");
            created.add(row);
            return row;
        },
        update() {},
        destroy(row) { destroyed.add(row); },
    });
    try {
        vs.setScrollOffset(400);
        vs.setScrollOffset(0);
        assert(created.size > vs.getState().renderedItemCount, "Fixture did not populate recycle pool");
        vs.destroy();
        assert(created.size === destroyed.size, "Pooled rows were not released");
    } finally { vs.destroy(); container.remove(); }
});

await test("Native table virtualization preserves row flow, measured height and the supplied tbody", () => {
    const container = document.createElement("div");
    container.style.cssText = "height: 100px; width: 300px; padding: 10px; box-sizing: border-box; overflow: auto";
    const table = document.createElement("table");
    table.style.cssText = "border-spacing: 0; width: 100%; border: 1px solid";
    table.createTHead().insertRow().insertCell().textContent = "Header";
    const body = table.createTBody();
    container.append(table);
    document.body.append(container);
    const items = Array.from({ length: 100 }, (_, i) => i);
    const update = (row, item) => {
        row.cells[0].style.cssText = `padding: 0; height: ${item % 2 ? 36 : 20}px`;
        row.cells[0].textContent = `Row-${item}`;
    };
    const vs = new VirtualScroll({
        container, table: { body, columnCount: 1 }, items,
        estimateItemHeight: 20, variableHeight: true, overscan: 3,
        render(item) {
            const row = document.createElement("tr");
            row.insertCell();
            update(row, item);
            return row;
        },
        update,
    });
    try {
        for (const offset of [0, 500, 540, 520, 0, 3000]) {
            vs.setScrollOffset(offset);
            vs.measure();
            vs.measure();
            const state = vs.getState();
            const rows = [...body.rows].slice(1, -1);
            const { start, end } = state.renderedRange;
            assert(rows.length === end - start, "Table contains the wrong number of mounted rows");
            assert(rows.every((row, i) => row.cells[0].textContent === `Row-${start + i}`), "Table rows are out of order");
            assert(rows.every(row => getComputedStyle(row).position === "static"), "Table rows left normal flow");
            assert(Math.abs(body.getBoundingClientRect().height - state.totalHeight) < 2, "Table spacer height differs from logical content height");
            assert(rows.some(row => row.getBoundingClientRect().bottom > container.getBoundingClientRect().top &&
                row.getBoundingClientRect().top < container.getBoundingClientRect().bottom), "No mounted row intersects the viewport");
        }
        vs.setItems([]);
        assert(body.rows.length === 2 && body.getBoundingClientRect().height === 0, "Empty table retained virtual height");
        vs.destroy();
        assert(table.tBodies[0] === body && body.rows.length === 0 && table.tHead.rows.length === 1, "Destroy removed the supplied table structure");
    } finally { vs.destroy(); container.remove(); }
});

const nextFrame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));

window.HMGR = new EventEmitter();
const panel = Network();
panel.style.cssText = "width: 600px; height: 220px";
document.body.append(panel);
const timeline = panel.querySelector(".devtool-network-timeline-items");
timeline.style.height = "168px";
for (let id = 0; id < 100; id++) {
    window.HMGR.emit("NIC:REQUEST:SENT", {
        id: String(id), url: `/request-${id}`, method: "GET", destination: "fetch", headers: [],
    });
}

await test("Network striping follows the full list across odd and even render offsets", async () => {
    for (const offset of [0, 28 * 11, 28 * 12, 28 * 10]) {
        timeline.scrollTop = offset;
        await nextFrame();
        const rows = timeline.querySelectorAll(".devtool-virtualscroll-item");
        assert(rows.length > 1 && rows.length < 100, "Network rows are not virtualized");
        assert(timeline.scrollTop === offset, `Expected offset ${offset}, got ${timeline.scrollTop}`);
        for (const row of rows) {
            const position = Number(row.getAttribute("aria-posinset"));
            const expected = position % 2 ? "rgb(30, 30, 30)" : "rgb(15, 15, 15)";
            assert(getComputedStyle(row).backgroundColor === expected, `Wrong stripe for row ${position} at offset ${offset}`);
        }
    }
});

await test("A Network response updates changed cells without detaching selected URL text", async () => {
    timeline.scrollTop = 0;
    await nextFrame();
    const row = timeline.querySelector('[aria-posinset="2"]');
    const nameText = row.firstElementChild.firstChild;
    selection.setBaseAndExtent(nameText, 0, nameText, nameText.length);
    window.HMGR.emit("NIC:REQUEST:RECEIVED", {
        id: "1", ok: true, statusCode: 200, responseHeaders: [], response: new ArrayBuffer(64),
    });
    assert(row.children[1].textContent === "200", "Response status was not updated");
    assert(row.children[3].textContent === "64 Bytes", "Response size was not updated");
    assert(selection.anchorNode === nameText && selection.focusNode === nameText, "URL selection endpoints detached");
    assert(selection.toString() === "request-1", "URL selection text changed");
});

// Load the Task panel after the Network checks because the system viewport
// module initializes the document when imported for the first time.
window.virtualScrollProgress = "import system filesystem";
const { initializeSystemFS } = await import("../../../src/os/fs/systemFs.ts");
window.virtualScrollProgress = "import module manager";
const { default: ModuleManager } = await import("../../../src/os/moduleManager.js");
window.virtualScrollProgress = "initialize system filesystem";
const fs = await initializeSystemFS();
window.virtualScrollProgress = "import Tasks panel";
const { default: taskPanel } = await import("../../../src/os/devtool/panels/tasks/index.ts");
window.virtualScrollProgress = "Tasks checks";

class TaskList extends EventEmitter {
    tasks = new Map();
    list() { return this.tasks.keys(); }
    get(id) { return this.tasks.get(id); }
    add(id, task) {
        this.tasks.set(id, task);
        this.emit("add", { id, task });
    }
    remove(id) {
        this.tasks.delete(id);
        this.emit("remove", { id });
    }
    update(id, key, value) {
        this.tasks.get(id)[key] = value;
        this.emit("update", { id, key, value });
    }
}

const taskList = new TaskList();
const taskIcon = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
const makeTask = index => ({
    runtimeId: `runtime-${index}`, title: `Task-${index}`, __filename: `C:/apps/${index}.wrt`,
    process: { pid: index + 1000 }, icon: taskIcon,
});
for (let index = 0; index < 300; index++) taskList.add(`runtime-${index}`, makeTask(index));
const taskHost = document.createElement("div");
taskHost.style.cssText = "width: 650px; height: 250px; display: none; font-size: 12px";
taskPanel.style.boxSizing = "border-box";
taskHost.append(taskPanel);
document.body.append(taskHost);
ModuleManager.register("tasklist", taskList, "original");
const taskTable = taskPanel.querySelector("table");
const taskBody = taskTable.tBodies[0];
const taskRows = () => [...taskBody.querySelectorAll(".devtool-virtualscroll-item")];
const taskRow = id => taskRows().find(row => row.children[3].textContent === id);
const scrollTasks = async index => {
    const contentOffset = taskBody.getBoundingClientRect().top - taskPanel.getBoundingClientRect().top + taskPanel.scrollTop;
    taskPanel.scrollTop = index === 0 ? 0 : contentOffset + 24 * index;
    await nextFrame();
    await nextFrame();
};

await test("Tasks render a bounded, ordered window with aligned columns after the tab opens", async () => {
    taskHost.style.display = "block";
    await nextFrame();
    assert(taskPanel.clientHeight === 250 && taskPanel.scrollHeight > taskPanel.clientHeight, "Unexpected Tasks viewport size");
    assert(taskPanel.scrollTop === 0, "Opening the Tasks tab unexpectedly hid the header");
    const headerCells = [...taskTable.tHead.rows[0].cells];
    for (const index of [0, 100, 101, 99, 0]) {
        await scrollTasks(index);
        assert(taskRows().length > 0 && taskRows().length < 30, `Unexpected ${taskRows().length} mounted task rows`);
        const rows = taskRows();
        const positions = rows.map(row => Number(row.getAttribute("aria-rowindex")) - 1);
        assert(positions.every((pos, i) => !i || pos === positions[i - 1] + 1), `Wrong Tasks DOM order: ${positions}`);
        assert(taskRow(`runtime-${index}`), `Missing visible task ${index}`);
        for (const row of rows) {
            const position = Number(row.getAttribute("aria-rowindex")) - 1;
            assert(row.tagName === "TR" && row.cells.length === 5 && getComputedStyle(row).position === "static", "Tasks lost native table layout");
            assert(row.children[3].textContent === `runtime-${position - 1}`, "Tasks row identity differs from list order");
            const expected = position % 2 ? "rgb(22, 22, 22)" : "rgb(33, 33, 33)";
            assert(getComputedStyle(row).backgroundColor === expected, "Tasks stripe differs from global row parity");
            [...row.children].forEach((cell, i) => {
                const header = headerCells[i].getBoundingClientRect();
                const bounds = cell.getBoundingClientRect();
                assert(Math.abs(header.left - bounds.left) < 1 && Math.abs(header.width - bounds.width) < 1,
                    `Header column ${i} is misaligned (${header.width} vs ${bounds.width})`);
            });
        }
    }
    taskHost.style.width = "200px";
    await nextFrame();
    assert(taskPanel.scrollWidth > taskPanel.clientWidth, "Narrow Tasks panel lost horizontal overflow");
    const narrowRow = taskRows()[0];
    [...narrowRow.children].forEach((cell, i) => {
        const header = headerCells[i].getBoundingClientRect();
        const bounds = cell.getBoundingClientRect();
        assert(Math.abs(header.left - bounds.left) < 1 && Math.abs(header.width - bounds.width) < 1,
            `Narrow header column ${i} is misaligned`);
    });
    taskHost.style.width = "650px";
    await nextFrame();
});

await test("Tasklist add, remove and visible/offscreen updates keep the right task data and selection", async () => {
    await scrollTasks(0);
    const row = taskRow("runtime-1");
    assert(row, "Initial task is missing");
    const filename = row.children[2].firstChild;
    selection.setBaseAndExtent(filename, 0, filename, filename.length);
    taskList.update("runtime-1", "title", "Renamed task");
    assert(row.children[1].textContent === "Renamed task", "Visible title did not update");
    assert(selection.anchorNode === filename && selection.toString() === "1.wrt", "Task update detached unchanged selection");

    taskList.update("runtime-150", "title", "Offscreen title");
    taskList.remove("runtime-149");
    taskList.add("runtime-300", makeTask(300));
    assert(taskTable.getAttribute("aria-rowcount") === "301", "Task count did not reflect mutation");
    selection.removeAllRanges();
    await scrollTasks(149);
    const updated = taskRow("runtime-150");
    assert(updated?.children[1].textContent === "Offscreen title", "Offscreen title did not survive recycling");
    assert(updated.children[4].textContent === "1150", "Task PID mismatch");
    assert(!taskRow("runtime-149"), "Removed task still mounted");
    await scrollTasks(299);
    assert(taskRow("runtime-300"), "Appended task was not rendered");
});

await test("A delayed VFS icon cannot overwrite a recycled task row", async () => {
    await scrollTasks(0);
    const oldRow = taskRow("runtime-1");
    const previousReadFile = fs.readFile;
    const previousRevoke = URL.revokeObjectURL;
    const revoked = [];
    let finishRead;
    fs.readFile = function(path, ...args) {
        if (path === "C:/slow-icon.ico") return new Promise(resolve => { finishRead = resolve; });
        return previousReadFile.call(this, path, ...args);
    };
    URL.revokeObjectURL = function(url) {
        revoked.push(url);
        previousRevoke.call(this, url);
    };
    try {
        taskList.update("runtime-1", "icon", "C:/slow-icon.ico");
        assert(finishRead, "Virtual row did not start loading its VFS icon");
        await scrollTasks(150);
        assert(oldRow.isConnected && oldRow.children[3].textContent !== "runtime-1", "Fixture row was not recycled");
        const image = oldRow.querySelector(".devtool-tasks-icon");
        const expected = image.style.backgroundImage;
        assert(expected.includes("data:image/gif"), "Recycled row did not render its new task icon");
        finishRead(new Uint8Array([1, 2, 3]));
        await nextFrame();
        assert(image.style.backgroundImage === expected, "Late icon overwrote a recycled task row");
        assert(revoked.length === 1, "Stale icon URL was not released");

        const id = oldRow.children[3].textContent;
        taskList.update(id, "icon", "C:/slow-icon.ico");
        finishRead(new Uint8Array([1, 2, 3]));
        await nextFrame();
        assert(image.style.backgroundImage.includes("blob:"), "Current VFS icon did not render");
        taskList.update(id, "icon", taskIcon);
        assert(image.style.backgroundImage === expected && revoked.length === 2, "Replacing an icon did not release its owned URL");
    } finally {
        fs.readFile = previousReadFile;
        URL.revokeObjectURL = previousRevoke;
    }
});

window.virtualScrollResults = results;
