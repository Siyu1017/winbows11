import Log, { type PreviousLog } from "./log";
import HeightIndex from "./height-index";
import styles from "./console.module.css";
import type ObjectInspector from "../../object-inspector/src";
import type { ConsoleMethod, ConsoleMethods } from "./types";

export default class Console {
    readonly version: string = '1.5.0';
    readonly container: HTMLDivElement;
    readonly logsArea: HTMLDivElement;
    readonly logsContainer: HTMLDivElement;
    readonly console: ConsoleMethods;

    constructor() {
        this.container = document.createElement('div');
        this.logsArea = document.createElement('div');
        this.logsContainer = document.createElement('div');

        this.container.className = styles.console;
        this.logsArea.className = styles.logsArea;
        this.logsContainer.className = styles.logsContainer;
        this.container.appendChild(this.logsArea);
        this.logsArea.appendChild(this.logsContainer);

        let logs: Log[] = [];
        let visibleLogs: Log[] = [];
        let heights = new HeightIndex();
        let lastLog: PreviousLog = null;
        let groupStack: Log[] = [];
        let mounted = new Set<Log>();
        let frame = 0;
        let rendering = false;
        let deferredOperations: (() => void)[] = [];
        let pendingTail = true;
        let following = true;
        let scrollAnchor: { log: Log; offset: number } | null = null;

        const timers = new Map<string, number>();
        const counters = new Map<string, number>();
        const viewport = this.container;
        const target = this.logsContainer;
        const area = this.logsArea;

        const schedule = () => {
            if (!frame) frame = requestAnimationFrame(() => {
                rendering = true;
                try {
                    renderViewport();
                } finally {
                    rendering = false;
                    const operations = deferredOperations;
                    deferredOperations = [];
                    for (const operation of operations) operation();
                }
            });
        };
        const observer = new ResizeObserver(schedule);
        observer.observe(viewport);

        function appendVisible(log: Log) {
            log.index = visibleLogs.length;
            visibleLogs.push(log);
            heights.append(log.height);
        }

        function captureAnchor() {
            if (!visibleLogs.length) return null;
            const padding = parseFloat(getComputedStyle(area).paddingTop) || 0;
            const index = heights.find(Math.max(0, viewport.scrollTop - padding));
            return { log: visibleLogs[index], offset: viewport.scrollTop - padding - heights.prefix(index) };
        }

        function rebuildVisible(group: Log) {
            scrollAnchor = captureAnchor();
            if (scrollAnchor?.log.groupStack.includes(group) && group.isCollapsed) {
                scrollAnchor = { log: group, offset: 0 };
            }
            pendingTail = false;
            visibleLogs = [];
            heights = new HeightIndex();
            for (const log of logs) {
                log.index = -1;
                if (!log.groupStack.some(parent => parent.isCollapsed)) appendVisible(log);
            }
            schedule();
        }

        function renderViewport() {
            frame = 0;
            const height = viewport.clientHeight;
            const width = viewport.clientWidth;
            if (!width || !height || !viewport.isConnected) {
                for (const log of mounted) {
                    if (log.container) observer.unobserve(log.container);
                    log.unmount();
                }
                mounted.clear();
                return;
            }

            const padding = parseFloat(getComputedStyle(area).paddingTop) || 0;
            const anchor = scrollAnchor || captureAnchor();
            scrollAnchor = null;

            function desiredTop() {
                const maximum = Math.max(0, heights.total + padding * 2 - height);
                if (pendingTail) return maximum;
                if (anchor && anchor.log.index >= 0) {
                    return Math.max(0, Math.min(maximum, padding + heights.prefix(anchor.log.index) + anchor.offset));
                }
                return Math.min(viewport.scrollTop, maximum);
            }

            const top = desiredTop();
            const start = heights.find(Math.max(0, top - padding - 600));
            const end = heights.find(top + height - padding + 600);
            const next = visibleLogs.slice(start, end + 1);
            const nextSet = new Set(next);

            for (const log of mounted) {
                if (nextSet.has(log)) continue;
                if (log.container) observer.unobserve(log.container);
                log.unmount();
            }

            let nextNode: HTMLDivElement | null = null;
            for (let i = next.length - 1; i >= 0; i--) {
                const log = next[i];
                const node = log.mount();
                if (node.parentNode !== target || node.nextSibling !== nextNode) {
                    target.insertBefore(node, nextNode);
                }
                if (!mounted.has(log)) observer.observe(node, { box: 'border-box' });
                nextNode = node;
            }
            mounted = nextSet;

            area.style.height = heights.total + padding * 2 + 'px';
            target.style.top = padding + heights.prefix(start) + 'px';

            // Finish DOM writes before measuring the mounted rows.
            let changed = false;
            for (const log of next) {
                const rect = log.container!.getBoundingClientRect();
                if (rect.height > 0) {
                    log.height = rect.height;
                    changed = heights.update(log.index, rect.height) || changed;
                }
            }

            area.style.height = heights.total + padding * 2 + 'px';
            target.style.top = padding + heights.prefix(start) + 'px';
            const finalTop = desiredTop();
            if (Math.abs(viewport.scrollTop - finalTop) > 0.5) viewport.scrollTop = finalTop;

            const rect = viewport.getBoundingClientRect();
            const viewportRect = {
                top: rect.top + viewport.clientTop,
                bottom: rect.top + viewport.clientTop + height
            };
            const inspectorUpdates: ObjectInspector[] = [];
            for (const log of next) log.readInspectorViewports(viewportRect, inspectorUpdates);
            for (const inspector of inspectorUpdates) inspector.refreshViewport();

            // A measured height can move the viewport outside the estimated range.
            const nextStart = heights.find(Math.max(0, finalTop - padding - 600));
            const nextEnd = heights.find(finalTop + height - padding + 600);
            if (changed && (nextStart !== start || nextEnd !== end)) {
                schedule();
            } else {
                pendingTail = false;
            }
            following = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 2;
        }

        viewport.addEventListener('scroll', () => {
            following = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 2;
            if (!following) pendingTail = false;
            schedule();
        }, { passive: true });

        // Log records are lightweight; batching is needed only for DOM work.
        const attach = (log: Log) => {
            if (log.equals(lastLog)) {
                lastLog.addCount();
            } else {
                log.first = !lastLog;
                log.previousNoSep = lastLog?.noSep;
                log.groupStack = [...groupStack];
                logs.push(log);
                if (!groupStack.some(parent => parent.isCollapsed)) appendVisible(log);
                if (log.type === 'group' || log.type === 'groupCollapsed') {
                    groupStack.push(log);
                    log.onChange = () => rebuildVisible(log);
                }
                lastLog = log;
            }
            if (following) pendingTail = true;
            schedule();
        };

        const methods: Record<ConsoleMethod, (...args: unknown[]) => void> = {
            //========== Output ==========//
            log: (...args) => {
                if (args.length == 0) return;
                attach(new Log('log', args));
            },
            info: (...args) => {
                if (args.length == 0) return;
                attach(new Log('info', args));
            },
            debug: (...args) => {
                if (args.length == 0) return;
                attach(new Log('debug', args));
            },
            warn: (...args) => {
                if (args.length == 0) return;
                attach(new Log('warn', args));
            },
            error: (...args) => {
                if (args.length == 0) return;
                attach(new Log('error', args));
            },

            //=========== Group ==========//
            group: (...args) => {
                if (!args[0]) {
                    args[0] = 'console.group';
                }
                attach(new Log('group', args));
            },
            groupCollapsed: (...args) => {
                if (!args[0]) {
                    args[0] = 'console.groupCollapsed';
                }
                attach(new Log('groupCollapsed', args));
            },
            groupEnd: () => {
                groupStack.pop();
                lastLog = { type: 'groupEnd' };
            },

            //=========== Count ==========//
            count: (label = 'default') => {
                const key = String(label);
                const current = (counters.get(key) || 0) + 1;
                counters.set(key, current);
                attach(new Log('log', [`${key}: ${current}`]));
            },
            countReset: (label = 'default') => {
                const key = String(label);
                if (!counters.has(key)) {
                    return attach(new Log('warn', [`Count for '${key}' does not exist`]));
                }
                counters.set(key, 0);
            },

            //=========== Time ===========//
            time: (label = 'default') => {
                const key = String(label);
                if (timers.has(key)) {
                    return attach(new Log('warn', [`Timer '${key}' already exists`]));
                }
                timers.set(key, performance.now());
            },
            timeLog: (label = 'default', ...args) => {
                const key = String(label);
                if (!timers.has(key)) {
                    return attach(new Log('warn', [`Timer '${key}' does not exist`]));
                }
                const duration = performance.now() - timers.get(key)!;
                attach(new Log('log', [`${key}: ${duration}ms`, ...args]));
            },
            timeEnd: (label = 'default') => {
                const key = String(label);
                if (!timers.has(key)) {
                    return attach(new Log('warn', [`Timer '${key}' does not exist`]));
                }
                const duration = performance.now() - timers.get(key)!;
                timers.delete(key);
                attach(new Log('log', [`${key}: ${duration}ms`]));
            },

            //=========== Other ==========//
            table: (...args) => {
                if (!args[0]) return;
                attach(new Log('table', args));
            },
            trace: (...args) => {
                if (!args[0]) args[0] = 'console.trace';
                attach(new Log('trace', args));
            },
            assert: (condition, ...args) => {
                if (!condition) attach(new Log('error', ['Assertion failed:', ...args]));
            },
            clear: () => {
                for (const log of logs) {
                    if (mounted.has(log) && log.container) observer.unobserve(log.container);
                    log.destroy();
                }
                logs = [];
                visibleLogs = [];
                heights = new HeightIndex();
                mounted = new Set();
                lastLog = null;
                groupStack = [];
                counters.clear();
                scrollAnchor = null;
                pendingTail = following = true;
                attach(new Log('clear', ['Console was cleared']));
            }
        };

        // Formatting user values can execute their conversion methods or proxy traps.
        // Keep any console calls they make ordered until the current DOM update finishes.
        for (const name of Object.keys(methods) as ConsoleMethod[]) {
            const method = methods[name];
            methods[name] = (...args) => {
                if (rendering) deferredOperations.push(() => method(...args));
                else return method(...args);
            };
        }
        this.console = methods;
    }
}
