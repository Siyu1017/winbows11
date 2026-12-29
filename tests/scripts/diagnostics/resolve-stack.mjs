import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { SourceMap } from 'node:module';

const [logPath, mapRoot = 'logs/private-source-maps'] = process.argv.slice(2);
if (!logPath) throw new Error('Usage: node tests/scripts/diagnostics/resolve-stack.mjs <debug.log> [private-map-root]');

const [header, ...lines] = (await readFile(logPath, 'utf8')).trimEnd().split(/\r?\n/);
if (header !== '//VERSION=2,TYPE=NDJSON') throw new Error('Unsupported debug log format');
const rows = lines.map(line => JSON.parse(line));
const session = JSON.parse(rows[0]?.args?.[0] ?? 'null');
const buildId = session?.system?.buildId;
if (!/^[a-f\d]{16}$/i.test(buildId)) throw new Error('The log needs a production kernel Build ID');

const maps = new Map();
const frames = new Set();
function gather(value) {
    if (!value || typeof value !== 'object') return;
    if (typeof value.stack === 'string') {
        for (const match of value.stack.matchAll(/\b((?:\d+\.)?kernel\.js):(\d+):(\d+)\b/g)) frames.add(match[0]);
    }
    for (const nested of Object.values(value)) gather(nested);
}
for (const row of rows) {
    if (row.level === 'ERROR' || row.level === 'FATAL') {
        for (const arg of row.args) gather(JSON.parse(arg));
    }
}
for (const frame of frames) {
    const [file, line, column] = frame.split(':');
    if (!maps.has(file)) {
        const map = await readFile(path.join(mapRoot, buildId, file + '.map'), 'utf8')
            .catch(error => { if (error.code !== 'ENOENT') throw error; });
        maps.set(file, map ? new SourceMap(JSON.parse(map)) : null);
    }
    const origin = maps.get(file)?.findOrigin(Number(line), Number(column));
    console.log(origin?.fileName
        ? `${frame} → ${origin.fileName}:${origin.lineNumber}:${origin.columnNumber}`
        : `${frame} → mapping unavailable for build ${buildId}`);
}
if (!frames.size) console.log('No kernel stack frames in the error and fatal events.');
