import type { NodeFS, Stats } from './nodeFs';
import { setDiagnosticState, WinbowsDebugLog } from '../runtime/debugLog.js';
import { serializeLogValue } from '../runtime/logSerialization.js';
import { showMigrationDialog } from '../ui/migrationUI';

const LEGACY_DATABASE = 'WINBOWS_STORAGE';

function logMigration(status: string, details = {}, error?: unknown): void {
    const data = { event: 'storage-migration', status, ...details };
    setDiagnosticState('migration', data);
    WinbowsDebugLog.append({
        module: 'VFS', level: error === undefined ? 'info' : 'warn',
        args: error === undefined ? [data] : [data, error]
    });
}

/** This check runs before a new VFS driver or object store is opened. */
export async function hasLegacyFilesystem(): Promise<boolean> {
    try {
        const databases = (indexedDB as IDBFactory & { databases?: () => Promise<Array<{ name?: string }>> }).databases;
        if (!databases) {
            logMigration('detection-unavailable');
            return false;
        }
        const detected = (await databases.call(indexedDB)).some(database => database.name === LEGACY_DATABASE);
        logMigration(detected ? 'pending' : 'not-detected');
        return detected;
    } catch (error) {
        // Private browsing can expose IndexedDB but reject every operation.
        // Migration is impossible there, so let the system mount its ephemeral disk.
        logMigration('detection-failed', {}, error);
        return false;
    }
}

/** Converts legacy IDBFS values at the migration boundary. */
export async function legacyDataToBytes(data: unknown): Promise<Uint8Array> {
    if (data instanceof Uint8Array) return data.slice();
    if (typeof data === 'string') return new TextEncoder().encode(data);
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) {
        return new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
    }
    if (typeof Blob !== 'undefined' && data instanceof Blob) {
        return new Uint8Array(await data.arrayBuffer());
    }
    throw new TypeError(`Unsupported legacy file data: ${Object.prototype.toString.call(data)}`);
}

export async function writeLegacyFile(target: Pick<NodeFS, 'writeFile'>, path: string, data: unknown): Promise<void> {
    await target.writeFile(path, await legacyDataToBytes(data));
}

export async function migrateLegacyFilesystem(target: NodeFS, update: (text: string) => void): Promise<void> {
    logMigration('started');
    update('Opening previous filesystem…');
    const { IDBFS } = await import('../../shared/fs.js');
    const legacy: any = IDBFS('~VFS-MIGRATION');
    try {
        update('Reading previous filesystem…');
        if (legacy.exists('C:/')) {
            const paths: string[] = await legacy.readdir('C:/', { recursive: true });
            paths.sort((a, b) => a.split('/').length - b.split('/').length);
            const records = paths.map(source => {
                const entry = legacy.stat(source);
                const relativePath = source.slice(3).replace(/\/$/, '');
                return {
                    source,
                    entry,
                    path: relativePath ? `C:/${relativePath}` : 'C:/',
                    isDirectory: entry.isDirectory?.() === true || entry.type === 'directory',
                    isFile: entry.isFile?.() === true || entry.type === 'file'
                };
            });
            // Older IDBFS versions could leave both `name` and `name/` records.
            // They map to one VFS path; a directory must win over the invalid file.
            const directoryPaths = new Set(records.filter(record => record.isDirectory).map(record => record.path));
            let completed = 0;
            let skippedConflicts = 0;
            let writeFailures = 0;
            update(`Migrating ${completed}/${records.length} files…`);
            for (const record of records) {
                if (record.isDirectory) await target.mkdir(record.path, { recursive: true });
                else if (record.isFile) {
                    if (directoryPaths.has(record.path)) {
                        skippedConflicts++;
                    } else if (await target.exists(record.path) && (await target.stat(record.path) as Stats).isDirectory()) {
                        skippedConflicts++;
                    } else {
                        try {
                            const path = record.path;
                            const separator = path.lastIndexOf('/');
                            const parent = separator <= 2 ? 'C:/' : path.slice(0, separator);
                            await target.mkdir(parent, { recursive: true });
                            await writeLegacyFile(target, path, await legacy.readFile(record.source));
                        } catch (e) {
                            if (writeFailures++ === 0) {
                                logMigration('write-failed', {}, serializeLogValue(e, { errorMessage: 'Could not copy a legacy file' }));
                            }
                            skippedConflicts++;
                        }
                    }
                }
                completed++;
                update(`Migrating ${completed}/${records.length} files${skippedConflicts ? ` (${skippedConflicts} conflicting records skipped)` : ''}…`);
            }
            logMigration('copy-finished', { records: completed, skippedRecords: skippedConflicts, writeFailures });
        }
        update('Removing previous filesystem…');
        await new Promise<void>((resolve, reject) => {
            const request = indexedDB.deleteDatabase(LEGACY_DATABASE);
            request.onsuccess = () => resolve();
            request.onerror = () => reject(request.error);
            request.onblocked = () => reject(new Error('Close other Winbows tabs before migration can finish.'));
        });
        logMigration('completed');
    } finally {
        legacy.quit?.();
    }
}

/** A deliberately blocking pre-boot UI. No kernel code runs behind this screen. */
export async function showMigrationUI(runMigration: (update: (text: string) => void) => Promise<void>): Promise<void> {
    const phases = [
        { key: 'open', label: 'Open previous filesystem', failure: 'Failed to open previous filesystem' },
        { key: 'read', label: 'Read previous filesystem', failure: 'Failed to read previous filesystem' },
        { key: 'migrate', label: 'Migrate files to the new filesystem', failure: 'Failed to migrate' },
        { key: 'delete', label: 'Remove previous filesystem', failure: 'Failed to remove previous filesystem' }
    ];
    await showMigrationDialog({
        title: 'Data migration required',
        paragraphs: [
            'We detected files saved with a previous version of the Winbows filesystem. They must be migrated before Winbows can start, preventing data loss and inconsistent file records.',
            'This update replaces path-based storage with a file table and record IDs for more reliable access.'
        ],
        tasks: phases,
        allowDefer: true,
        reloadOnContinue: true,
        onFailure(key, error) {
            const phase = phases.find(item => item.key === key)!;
            logMigration('failed', { phase: key }, serializeLogValue(error, { errorMessage: phase.failure }));
        },
        onDefer: key => logMigration('deferred', { phase: key })
    }, async update => {
        let active = 0;
        await runMigration(message => {
            const next = message.startsWith('Opening') ? 0 : message.startsWith('Reading') ? 1 : message.startsWith('Migrating') ? 2 : 3;
            while (active < next) update({ key: phases[active++].key, complete: true });
            update({ key: phases[next].key, text: message });
            active = next;
        });
    });
}
