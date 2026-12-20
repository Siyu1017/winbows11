import type { NodeFS } from './nodeFs';
import type { LocalizationService, TranslationParams } from '../i18n/localization';
import { setDiagnosticState, WinbowsDebugLog } from '../runtime/debugLog.js';
import { serializeLogValue } from '../runtime/logSerialization.js';
import { affectsLegacyProfile, importLegacyStorageRecords, validateLegacyStorageRecords, verifyLegacyStorageRecords } from '../users/legacyProfileImport';
import { beginLegacyImport, markLegacyImport } from '../users/profileMigrationStorage';
import { hasPendingLegacyStorage, legacyDataToBytes, snapshotLegacyStorage } from './legacyStorage';
export { legacyDataToBytes } from './legacyStorage';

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
export async function showMigrationUI(i18n: Pick<LocalizationService, 't'>, runMigration: (update: MigrationUpdate) => Promise<void>): Promise<void> {
    const overlay = document.createElement('div');
    const dialog = document.createElement('div');
    const title = document.createElement('div');
    const content = document.createElement('div');
    const button = document.createElement('button');
    const buttonStyle = 'color: rgb(255, 255, 255);margin-bottom: 0.5rem;padding: 0.625rem 1.25rem;background: rgb(0, 103, 192);border-radius: 0.5rem;font-size: 1rem;text-decoration: none;cursor: pointer;user-select: none;-webkit-user-drag: none;outline: 0px;border: 0px;margin-top: 1.5rem;font-family: inherit;font-weight: 600;';
    overlay.style.cssText = 'position: fixed;top: 0px;left: 0px;width: 100vw;height: var(--winbows-screen-height);display: flex;align-items: center;justify-content: center;background-color: rgba(0, 0, 0, 0.5);z-index: 99999;font-family: -apple-system, BlinkMacSystemFont, &quot;Segoe UI&quot;, Roboto, Oxygen-Sans, Ubuntu, Cantarell, &quot;Helvetica Neue&quot;, sans-serif;';
    dialog.style.cssText = 'display: flex;flex-direction: column;align-items: center;justify-content: center;background-color: rgb(255, 255, 255);padding: 2rem 4rem;border-radius: 1.5rem;box-shadow: rgba(0, 0, 0, 0.2) 0px 0px 1rem;max-width: min(600px, -2rem + 100vw);width: 100%;max-height: min(calc(var(--winbows-screen-height) * 80%), calc(var(--winbows-screen-height) - 2rem));overflow: auto;color:#000;';
    title.style.cssText = 'font-size: 175%;font-weight: 600;margin: .5rem 0 1.5rem;';
    title.textContent = i18n.t('migration.title');
    const summary = document.createElement('div');
    summary.textContent = i18n.t('migration.description');
    const details = document.createElement('div');
    details.style.marginTop = '1rem';
    details.textContent = i18n.t('migration.details');
    content.append(summary, details);
    button.textContent = i18n.t('dialog.continue');
    button.style.cssText = buttonStyle;
    dialog.append(title, content, button);
    overlay.append(dialog);
    document.body.append(overlay);

    await new Promise<void>(resolve => button.addEventListener('click', () => resolve(), { once: true }));
    dialog.replaceChildren();
    dialog.style.padding = '2rem';
    const progress = document.createElement('div');
    const tasks = document.createElement('div');
    progress.className = 'migrate-progress';
    tasks.className = 'migrate-task';
    dialog.append(progress, tasks);

    const rows = new Map<string, { bar: HTMLDivElement; row: HTMLDivElement; text: HTMLDivElement; finish: () => void; reject: () => void }>();
    for (const key of phases) {
        const bar = document.createElement('div');
        const row = document.createElement('div');
        const text = document.createElement('div');
        bar.className = 'migrate-progress-bar';
        row.className = 'migrate-task-item';
        row.innerHTML = '<div class="migrate-task-icon"><svg class="migrate-loading-spinner" width="16" height="16" viewBox="0 0 16 16"><circle cx="8px" cy="8px" r="7px"></circle></svg></div>';
        text.className = 'migrate-task-item-text';
        text.textContent = i18n.t(`migration.${key}.label`);
        row.append(text); progress.append(bar); tasks.append(row);
        rows.set(key, {
            bar, row, text,
            finish: () => {
                bar.classList.remove('rejected');
                bar.classList.add('fulfilled');
                row.classList.remove('rejected');
                row.classList.add('fulfilled');
            },
            reject: () => {
                bar.classList.add('rejected');
                row.classList.add('rejected');
            }
        });
    }
    let active = 0;
    const update: MigrationUpdate = (phase, params) => {
        const next = phases.indexOf(phase);
        while (active < next) rows.get(phases[active++])!.finish();
        const key = `migration.${phase}.${params?.skipped ? 'skipped' : 'progress'}`;
        rows.get(phase)!.text.textContent = i18n.t(key, params);
        active = next;
    };

    const run = async (): Promise<void> => {
        try {
            await runMigration(update);
            phases.forEach(key => rows.get(key)!.finish());
            const continueButton = document.createElement('button');
            continueButton.textContent = i18n.t('dialog.continue');
            continueButton.style.cssText = 'color: rgb(255, 255, 255);padding: 0.625rem 1.25rem;background: rgb(0, 103, 192);border-radius: 0.5rem;font-size: 1rem;text-decoration: none;cursor: pointer;user-select: none;-webkit-user-drag: none;outline: 0px;border: 0px;margin-top: 1rem;font-family: inherit;font-weight: 600;';
            dialog.append(continueButton);
            await new Promise<void>(resolve => continueButton.addEventListener('click', () => location.reload(), { once: true }));
            overlay.remove();
        } catch (error) {
            const phase = phases[active];
            logMigration('failed', { phase }, serializeLogValue(error, { errorMessage: `Legacy migration failed during ${phase}` }));
            rows.get(phase)!.reject();
            rows.get(phase)!.text.textContent = i18n.t(`migration.${phase}.error`, {
                detail: error instanceof Error ? error.message : String(error)
            });
            const buttons = document.createElement('div');
            const laterBtn = document.createElement('button');
            const retryBtn = document.createElement('button');
            const downloadBtn = document.createElement('button');

            buttons.className = 'migrate-buttons';
            laterBtn.className = 'migrate-button outline';
            retryBtn.className = 'migrate-button';
            downloadBtn.className = 'migrate-button outline';

            laterBtn.textContent = i18n.t('migration.later');
            retryBtn.textContent = i18n.t('migration.retry');
            downloadBtn.textContent = i18n.t('error.crash.download');
            downloadBtn.addEventListener('click', () => WinbowsDebugLog.export(`winbows-debug-${Date.now()}.log`));

            dialog.appendChild(buttons);
            buttons.append(laterBtn, retryBtn, downloadBtn);

            return new Promise(resolve => {
                retryBtn.addEventListener('click', () => {
                    location.reload();
                })
                laterBtn.addEventListener('click', () => {
                    logMigration('deferred', { phase: phases[active] });
                    overlay.remove();
                    resolve();
                })
            })
        }
    };
    await run();
}
