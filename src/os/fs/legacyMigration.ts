import type { NodeFS } from './nodeFs';
import type { LocalizationService, TranslationParams } from '../i18n/localization';
import { setDiagnosticState, WinbowsDebugLog } from '../runtime/debugLog.js';
import { serializeLogValue } from '../runtime/logSerialization.js';
import { affectsLegacyProfile, importLegacyStorageRecords, validateLegacyStorageRecords, verifyLegacyStorageRecords } from '../users/legacyProfileImport';
import { beginLegacyImport, markLegacyImport } from '../users/profileMigrationStorage';
import { hasPendingLegacyStorage, legacyDataToBytes, snapshotLegacyStorage } from './legacyStorage';
export { legacyDataToBytes } from './legacyStorage';
import { showMigrationDialog } from '../ui/migrationUI';

const phases = ['open', 'read', 'migrate', 'delete'] as const;
type MigrationUpdate = (phase: typeof phases[number], params?: TranslationParams) => void;

function logMigration(status: string, details = {}, error?: unknown): void {
    const data = { event: 'storage-migration', status, ...details };
    setDiagnosticState('migration', data);
    WinbowsDebugLog.append({
        module: 'VFS', level: error === undefined ? 'info' : 'warn',
        args: error === undefined ? [data] : [data, error]
    });
}

/** This check runs before a new VFS driver or object store is opened. */
export async function hasLegacyFilesystem(strict = false): Promise<boolean> {
    const state = await detectLegacyFilesystem();
    if (strict && state.status === 'unavailable') throw state.error;
    return state.status === 'available';
}

export async function detectLegacyFilesystem(): Promise<{ status: 'available' | 'absent' } | { status: 'unavailable'; error: unknown }> {
    try {
        const databases = (indexedDB as IDBFactory & { databases?: () => Promise<Array<{ name?: string }>> }).databases;
        if (!databases) {
            logMigration('detection-unavailable');
            return { status: 'unavailable', error: new Error('Previous filesystem detection is unavailable.') };
        }
        const detected = await hasPendingLegacyStorage();
        logMigration(detected ? 'pending' : 'not-detected');
        return { status: detected ? 'available' : 'absent' };
    } catch (error) {
        // Private browsing can expose IndexedDB but reject every operation.
        // Migration is impossible there, so let the system mount its ephemeral disk.
        logMigration('detection-failed', {}, error);
        return { status: 'unavailable', error };
    }
}

export async function writeLegacyFile(target: Pick<NodeFS, 'createFile'>, path: string, data: unknown): Promise<void> {
    await target.createFile(path, await legacyDataToBytes(data));
}

export async function migrateLegacyFilesystem(target: NodeFS, update: MigrationUpdate): Promise<void> {
    logMigration('started');
    update('open');
    update('read');
    const snapshot = await snapshotLegacyStorage();
    validateLegacyStorageRecords(snapshot.records);
    const importState = affectsLegacyProfile(snapshot.records) ? await beginLegacyImport(target) : undefined;
    let completed = 0;
    const total = snapshot.records.length;
    update('migrate', { completed, total, skipped: 0 });
    const imported = await importLegacyStorageRecords(target, snapshot.records, snapshot.read, () => {
        update('migrate', { completed: ++completed, total, skipped: 0 });
    }, importState);
    if (imported.length !== total) throw new Error('Incomplete legacy filesystem import.');
    await verifyLegacyStorageRecords(target, imported, snapshot.read);
    if (importState) await markLegacyImport(target, importState.id, 'verified');
    logMigration('copy-finished', { records: completed, skippedRecords: 0, writeFailures: 0 });
    update('delete');
    await snapshot.archive();
    if (importState) await markLegacyImport(target, importState.id, 'completed');
    logMigration('completed', { cleanup: 'archived' });
}

/** A deliberately blocking pre-boot UI. No kernel code runs behind this screen. */
export async function showMigrationUI(i18n: Pick<LocalizationService, 't'>, runMigration: (update: MigrationUpdate) => Promise<void>, reloadOnContinue = true): Promise<void> {
    await showMigrationDialog({
        title: i18n.t('migration.title'),
        paragraphs: [i18n.t('migration.description'), i18n.t('migration.details')],
        tasks: phases.map(key => ({
            key, label: i18n.t(`migration.${key}.label`),
            failure: detail => i18n.t(`migration.${key}.error`, { detail })
        })),
        allowDefer: true,
        deferLabel: i18n.t('migration.later'),
        reloadOnContinue,
        onFailure(key, error) {
            logMigration('failed', { phase: key }, serializeLogValue(error, { errorMessage: `Legacy migration failed during ${key}` }));
        },
        onDefer: key => logMigration('deferred', { phase: key })
    }, async update => {
        let active = 0;
        await runMigration((phase, params) => {
            const next = phases.indexOf(phase);
            while (active < next) update({ key: phases[active++], complete: true });
            update({ key: phase, text: i18n.t(`migration.${phase}.${params?.skipped ? 'skipped' : 'progress'}`, params) });
            active = next;
        });
    });
}
