import SystemInformation from "./systemInformation.ts";
import raiseBSOD from "../errors/raiseBSOD.js";
import { WinbowsDebugLog } from "./debugLog.js";

const startTime = Date.now();
let lastTime = startTime;

export { WinbowsDebugLog };

export default class Logger {
    constructor({ module }) {
        this.module = typeof module === 'string' && module ? module : 'Unknown';
    }

    write(level, args) {
        const now = Date.now();
        const timestamp = new Date(now).toISOString();
        const delta = now - lastTime;
        const sum = now - startTime;

        lastTime = now;

        WinbowsDebugLog.append({ module: this.module, level, args });
        try {
            if (level === 'info' || (level === 'debug' && SystemInformation.mode === 'development')) {
                console.log(`%c${timestamp} Σ${sum}ms Δ${delta}ms\n%c[${this.module}]:%c`, 
                    'color: rgb(154 154 154);', 
                    'color: rgb(192 170 251);font-weight:bold;', 
                    'color: unset;font-weight:bold;', ...args);
            } else if (level === 'warn') {
                console.warn(`[${this.module}]`, ...args);
            } else if (level === 'error' || level === 'fatal') {
                console.error(`[${this.module}]`, ...args);
            }
        } catch {
            // The console may be unavailable during startup or shutdown.
        }
    }

    debug(...args) { this.write('debug', args); }
    info(...args) { this.write('info', args); }
    warn(...args) { this.write('warn', args); }
    error(...args) { this.write('error', args); }

    fatal(...args) {
        this.write('fatal', args);
        const error = args.find(arg => {
            try {
                return arg instanceof Error || (typeof DOMException !== 'undefined' && arg instanceof DOMException);
            } catch {
                return false;
            }
        });
        raiseBSOD(error ?? (typeof args[0] === 'string' ? new Error(args[0]) : args[0]), {
            caller: this.module
        });
    }
}
