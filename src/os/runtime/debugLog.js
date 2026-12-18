import SystemInformation from './systemInformation.ts';
import { serializeLogValue } from './logSerialization.js';

const MAX_ENTRIES = 1500;
const MAX_BYTES = 1024 * 1024;
const MAX_ENTRY_BYTES = 16 * 1024;
const levels = new Set(['DEBUG', 'INFO', 'WARN', 'ERROR', 'FATAL']);
const encoder = new TextEncoder();
const entries = new Array(MAX_ENTRIES);
let head = 0;
let size = 0;
let bytes = 0;
let dropped = 0;
let lastTime = SystemInformation.startTime;
const state = Object.create(null);
const failures = new WeakMap();

function getEnvironment() {
    try {
        const ua = globalThis.navigator?.userAgent ?? '';
        const match = /\b(EdgiOS|EdgA|Edg|OPR|Firefox|FxiOS|HeadlessChrome|Chrome|CriOS|Version)\/([\d.]+)/.exec(
            // These browsers also include a Chromium or Safari version token.
            ua.match(/\b(?:EdgiOS|EdgA|Edg|OPR|FxiOS|CriOS)\/[\d.]+/)?.[0] ?? ua
        );
        const browserNames = { Edg: 'Edge', EdgA: 'Edge', EdgiOS: 'Edge', OPR: 'Opera', FxiOS: 'Firefox', HeadlessChrome: 'Chrome', CriOS: 'Chrome', Version: 'Safari' };
        return {
            browser: match && { name: browserNames[match[1]] ?? match[1], version: match[2] },
            os: /iPad|iPhone|iPod/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' :
                /Windows/.test(ua) ? 'Windows' : /Macintosh|Mac OS/.test(ua) ? 'macOS' :
                /CrOS/.test(ua) ? 'ChromeOS' : /Linux/.test(ua) ? 'Linux' : 'unknown',
            capabilities: {
                secureContext: globalThis.isSecureContext === true,
                webCrypto: Boolean(globalThis.crypto?.subtle),
                indexedDB: typeof globalThis.indexedDB !== 'undefined',
                indexedDBEnumeration: typeof globalThis.indexedDB?.databases === 'function',
                streams: typeof ReadableStream === 'function',
                abortTimeout: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
            }
        };
    } catch {
        return { status: 'unavailable' };
    }
}

export function setDiagnosticState(section, data) {
    state[section] = serializeLogValue(data);
}

export function associateDiagnosticFailure(error, context) {
    if ((typeof error === 'object' && error !== null) || typeof error === 'function') {
        // Preserve the innermost operation when a parent logs the same exception.
        if (!failures.has(error)) failures.set(error, context);
    }
}

export function getFailureContext(error) {
    return failures.get(error) ?? null;
}

function makeEntry(module, level, args, now, previous) {
    return {
        time: new Date(now).toISOString(),
        sum: now - SystemInformation.startTime,
        delta: now - previous,
        module,
        level,
        args
    };
}

function append({ module, level, args }) {
    try {
        level = level.toUpperCase();
        if (!levels.has(level)) return;
        const now = Date.now();
        const encoded = [];
        let argBytes = 0;
        for (const arg of args.slice(0, 12)) {
            const remaining = MAX_ENTRY_BYTES - argBytes - 512;
            let value = JSON.stringify(serializeLogValue(arg));
            // Account for the second layer of JSON quoting in the v2 format.
            let weight = encoder.encode(JSON.stringify(value)).byteLength;
            if (weight > remaining && remaining > 1024) {
                value = JSON.stringify(serializeLogValue(arg, { characterLimit: Math.min(2500, Math.floor(remaining / 6)) }));
                weight = encoder.encode(JSON.stringify(value)).byteLength;
            }
            if (weight > remaining) {
                encoded.push(JSON.stringify('[arguments truncated]'));
                break;
            }
            argBytes += weight + 1;
            encoded.push(value);
        }
        if (args.length > 12) encoded.push(JSON.stringify('[arguments truncated]'));
        const entry = makeEntry(serializeLogValue(module).slice(0, 100), level, encoded, now, lastTime);
        let line = JSON.stringify(entry);
        let weight = encoder.encode(line).byteLength + 1;
        if (weight > MAX_ENTRY_BYTES) {
            entry.args = [JSON.stringify('[entry too large]')];
            line = JSON.stringify(entry);
            weight = encoder.encode(line).byteLength + 1;
        }
        while (size === MAX_ENTRIES || bytes + weight > MAX_BYTES) {
            bytes -= entries[head].weight;
            entries[head] = undefined;
            head = (head + 1) % MAX_ENTRIES;
            size--;
            dropped++;
        }
        entries[(head + size) % MAX_ENTRIES] = { line, weight };
        size++;
        bytes += weight;
        lastTime = now;
        return entry;
    } catch {
        dropped++;
    }
}

function toNDJSON() {
    const start = SystemInformation.startTime;
    const metadata = makeEntry('Diagnostics', 'INFO', [JSON.stringify({
        event: 'diagnostic-session',
        system: SystemInformation,
        environment: getEnvironment(),
        state,
        retention: { droppedEntries: dropped, retainedEntries: size, maxEntries: MAX_ENTRIES, maxEventBytes: MAX_BYTES }
    })], start, start);
    const lines = ['//VERSION=2,TYPE=NDJSON', JSON.stringify(metadata)];
    for (let index = 0; index < size; index++) lines.push(entries[(head + index) % MAX_ENTRIES].line);
    return lines.join('\n');
}

function exportFile(filename) {
    try {
        const blob = new Blob([toNDJSON()], { type: 'application/winbowslog' });
        const url = URL.createObjectURL(blob);
        try {
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = filename || 'debug.log';
            anchor.click();
        } finally {
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        }
    } catch (error) {
        append({ module: 'Diagnostics', level: 'error', args: ['Debug log export failed', error] });
    }
}

export const WinbowsDebugLog = { append, export: exportFile, toNDJSON };
