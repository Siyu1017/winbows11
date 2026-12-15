import { PACKAGE_NAME_RE } from "../../shared/packages/constants";
import type { ApplicationCatalog, ApplicationInfo } from "../packages/applicationCatalog";

type PinTarget = "taskbar" | "start";
type PinLists = Record<PinTarget, string[]>;

const STORAGE_KEY = "WINBOWS_APP_PINS";
const LEGACY_TASKBAR_ORDER_KEY = "WINBOWS_TASKBAR_APP_ORDER";
const DEFAULT_PINS: PinLists = {
    taskbar: [
        "Microhard.Winbows.FileExplorer",
        "Microhard.Winbows.Edge",
        "Microhard.Winbows.MicrohardStore",
        "Microhard.Winbows.CommandPrompt"
    ],
    start: [
        "Microhard.Winbows.FileExplorer",
        "Microhard.Winbows.Edge",
        "Microhard.Winbows.CommandPrompt",
        "Microhard.Winbows.Info",
        "Microhard.Winbows.Taskmgr",
        "Microhard.Winbows.Photos",
        "Microhard.Winbows.Notepad",
        "Microhard.Winbows.Settings"
    ]
};

function orderTaskbarPins(pins: string[], requested: readonly unknown[]): string[] {
    const ordered = [...new Set(requested.filter((name): name is string =>
        typeof name === "string" && pins.includes(name)
    ))];
    const reordered = new Set(ordered);

    // Keep the slots of pins whose apps are currently unavailable.
    let index = 0;
    return pins.map(name => reordered.has(name) ? ordered[index++] : name);
}

function readPins(storage: Storage): PinLists {
    let saved: Partial<Record<PinTarget, unknown>> | null = null;
    try {
        saved = JSON.parse(storage.getItem(STORAGE_KEY) ?? "null");
    } catch (error) {
        console.warn("Could not read app pins", error);
    }

    function readList(target: PinTarget): string[] {
        const entries = saved?.[target];
        if (!Array.isArray(entries)) return [...DEFAULT_PINS[target]];
        return [...new Set(entries.filter(name => typeof name === "string" && PACKAGE_NAME_RE.test(name)))];
    }

    const pins = { taskbar: readList("taskbar"), start: readList("start") };
    try {
        const legacyOrder = storage.getItem(LEGACY_TASKBAR_ORDER_KEY);
        if (legacyOrder !== null) {
            const order = JSON.parse(legacyOrder);
            if (Array.isArray(order)) {
                pins.taskbar = orderTaskbarPins(pins.taskbar, order);
                storage.setItem(STORAGE_KEY, JSON.stringify(pins));
            }
            storage.removeItem(LEGACY_TASKBAR_ORDER_KEY);
        }
    } catch (error) {
        console.warn("Could not migrate the taskbar pin order", error);
    }

    return pins;
}

export function createAppPins(
    catalog: ApplicationCatalog,
    storage: Storage,
    getTaskbarOrder: () => readonly string[] = () => []
) {
    let pins = readPins(storage);
    const listeners = {
        taskbar: new Set<() => void>(),
        start: new Set<() => void>()
    };

    function notify(target: PinTarget): void {
        for (const listener of listeners[target]) {
            try {
                listener();
            } catch (error) {
                console.error(error);
            }
        }
    }

    function update(target: PinTarget, names: string[]): void {
        const updated = { ...pins, [target]: names };
        storage.setItem(STORAGE_KEY, JSON.stringify(updated));
        pins = updated;
        notify(target);
    }

    function validateTarget(target: PinTarget): void {
        if (target !== "taskbar" && target !== "start") throw new TypeError(`Unknown pin target: ${target}`);
    }

    catalog.onChange(() => {
        notify("taskbar");
        notify("start");
    });

    return {
        api: Object.freeze({
            isPinned(packageName: string, target: PinTarget): boolean {
                validateTarget(target);
                return pins[target].includes(packageName);
            },
            pin(packageName: string, target: PinTarget): void {
                validateTarget(target);
                if (!catalog.get(packageName)) throw new Error(`Application is not installed: ${packageName}`);
                if (pins[target].includes(packageName)) return;

                const names = [...pins[target], packageName];
                if (target === "taskbar") {
                    const visibleOrder = getTaskbarOrder();
                    if (visibleOrder.includes(packageName)) {
                        update(target, orderTaskbarPins(names, visibleOrder));
                        return;
                    }
                }
                update(target, names);
            },
            unpin(packageName: string, target: PinTarget): void {
                validateTarget(target);
                if (pins[target].includes(packageName)) update(target, pins[target].filter(name => name !== packageName));
            }
        }),
        list(target: PinTarget): ApplicationInfo[] {
            return pins[target].map(name => catalog.get(name)).filter(app => app !== null);
        },
        setTaskbarOrder(packageNames: readonly string[]): void {
            const ordered = orderTaskbarPins(pins.taskbar, packageNames);
            if (ordered.some((name, index) => name !== pins.taskbar[index])) update("taskbar", ordered);
        },
        onChange(target: PinTarget, listener: () => void): void {
            listeners[target].add(listener);
        }
    };
}
