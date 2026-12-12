import URI from 'uri-js';
import fsUtils from '../../fs/path.ts';
import { expandEnvironmentVariables } from './commandParser.js';

const EXECUTABLE_EXTENSIONS = ['.wrt', '.wbsf', '.js'];

export function resolveShellPath(shell, input) {
    if (!input) throw new Error('Expected a file path.');
    // Retain the existing path-only $NAME syntax using the session environment.
    let value = input.replace(/\$([A-Za-z_][\w]*)/g, (match, key) => shell.getEnv(key) ?? match);
    if (/^[A-Za-z]:$/.test(value)) value += '/';
    if (/^[\\/]/.test(value)) value = shell.root + value.slice(1);
    const path = fsUtils.resolve(shell.getPwd(), value);
    if (!path.toUpperCase().startsWith(shell.root)) throw new Error(`Access denied: ${input}`);
    return path;
}

/** Search the current directory and the session's semicolon-separated PATH. */
export async function findExecutablePaths(shell, name) {
    const extension = fsUtils.extname(name).toLowerCase();
    if (extension && !EXECUTABLE_EXTENSIONS.includes(extension)) return [];
    const candidates = extension ? [name] : EXECUTABLE_EXTENSIONS.map(ext => name + ext);
    const qualified = /[\\/:]/.test(name);
    const directories = qualified ? [''] : [
        shell.getPwd(),
        ...(shell.getEnv('PATH') ?? '').split(';').map(entry => entry.trim()).filter(Boolean)
    ];
    const matches = new Set();
    for (const directory of directories) {
        const expanded = expandEnvironmentVariables(directory.replace(/^"(.*)"$/, '$1'), key => shell.getEnv(key));
        for (const candidate of candidates) {
            const input = expanded ? expanded + '/' + candidate : candidate;
            // An unmounted PATH entry does not stop the rest of the search.
            if (!qualified && /^[A-Za-z]:/.test(input) && !input.toUpperCase().startsWith(shell.root)) continue;
            const path = resolveShellPath(shell, input);
            if (await shell.fs.exists(path) && (await shell.fs.stat(path)).isFile()) matches.add(path);
        }
    }
    return [...matches];
}

export function terminalTable(term, head = [], config = {
    gap: 1,
    horizontalSeparator: '=',
    verticalSeparator: ' '
}) {
    const { gap, horizontalSeparator, verticalSeparator } = config;
    const cols = head.length;
    const sizes = head.map(h => h.size);
    const aligns = head.map(h => h.align || 'left');
    const truncate = (text, size) => text.length > size ? `${text.slice(0, Math.max(0, size - 1))}…` : text;

    term.write('\r\n');
    for (let index = 0; index < cols; index++) {
        const cell = head[index];
        const text = truncate(String(cell.text ?? ''), sizes[index]);
        term.write((cell.align === 'right' ? text.padStart(sizes[index]) : text.padEnd(sizes[index])) + (verticalSeparator).repeat(gap));
    }

    term.write('\r\n');
    for (let index = 0; index < cols; index++) {
        // seperator line
        term.write((horizontalSeparator).repeat(sizes[index]) + (verticalSeparator).repeat(gap));
    }

    return {
        row: (cells = []) => {
            term.write('\r\n');
            for (let index = 0; index < cols; index++) {
                const cell = cells[index];
                const text = cell?.text == null ? '' : truncate(String(cell.text), sizes[index]);
                const align = cell?.align || aligns[index];
                term.write((align === 'right' ? text.padStart(sizes[index]) : text.padEnd(sizes[index])) + (verticalSeparator).repeat(gap));
            }
        }
    };
}

export function formatTwoColumns(left, right, tabSize = 16) {
    const padding = Math.max(1, tabSize - left.length);
    return left + " ".repeat(padding) + right;
}

export const parseURI = URI.parse;

export function getScheme(uri) {
    if (typeof uri !== 'string') return null;
    const idx = uri.indexOf(':');
    if (idx === -1) return null;

    const scheme = uri.slice(0, idx);
    if (/^[A-Za-z]([A-Za-z0-9+\-.]*[A-Za-z0-9])?$/.test(scheme)) {
        return scheme;
    }
    return null;
}
