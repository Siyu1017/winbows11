import i18n from "../i18n/i18n";
import { WinbowsDebugLog } from "../runtime/debugLog.js";

export interface MigrationTask {
    key: string;
    label: string;
    failure: string | ((detail: string) => string);
}

export interface MigrationTaskUpdate {
    key: string;
    text?: string;
    progress?: number;
    complete?: boolean;
    failed?: boolean;
}

interface MigrationDialogOptions {
    title: string;
    paragraphs: readonly string[];
    tasks: readonly MigrationTask[];
    resume?: boolean;
    allowDefer?: boolean | ((key: string, error: unknown) => boolean);
    reloadOnContinue?: boolean;
    wrapTaskText?: boolean;
    retryInPlace?: boolean;
    isPartialFailure?: (error: unknown) => boolean;
    onFailure?: (key: string, error: unknown) => void;
    onDefer?: (key: string) => void;
    deferMigration?: (update: (event: MigrationTaskUpdate) => void) => Promise<void>;
    deferLabel?: string;
}

const primaryButtonStyle = 'color: rgb(255, 255, 255);padding: 0.625rem 1.25rem;background: rgb(0, 103, 192);border-radius: 0.5rem;font-size: 1rem;text-decoration: none;cursor: pointer;user-select: none;-webkit-user-drag: none;outline: 0px;border: 0px;font-family: inherit;font-weight: 600;';

function primaryButton(label: string, marginTop: string): HTMLButtonElement {
    const button = document.createElement('button');
    button.textContent = label;
    button.style.cssText = primaryButtonStyle + `margin-top:${marginTop};`;
    return button;
}

/** Shared pre-boot migration interface. The caller owns migration execution and recovery. */
export async function showMigrationDialog(options: MigrationDialogOptions,
    runMigration: (update: (event: MigrationTaskUpdate) => void) => Promise<void>): Promise<void> {
    const reload = () => location.reload();
    const overlay = document.createElement('div');
    const dialog = document.createElement('div');
    const title = document.createElement('div');
    const content = document.createElement('div');
    overlay.style.cssText = 'position: fixed;top: 0px;left: 0px;width: 100vw;height: var(--winbows-screen-height);display: flex;align-items: center;justify-content: center;background-color: rgba(0, 0, 0, 0.5);z-index: 99999;font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Oxygen-Sans, Ubuntu, Cantarell, "Helvetica Neue", sans-serif;';
    dialog.style.cssText = 'display: flex;flex-direction: column;align-items: center;justify-content: center;background-color: rgb(255, 255, 255);padding: 2rem 4rem;border-radius: 1.5rem;box-shadow: rgba(0, 0, 0, 0.2) 0px 0px 1rem;max-width: min(600px, -2rem + 100vw);width: 100%;max-height: min(calc(var(--winbows-screen-height) * 80%), calc(var(--winbows-screen-height) - 2rem));overflow: auto;color:#000;';
    title.style.cssText = 'font-size: 175%;font-weight: 600;margin: .5rem 0 1.5rem;';
    title.textContent = options.title;
    for (const [index, paragraph] of options.paragraphs.entries()) {
        const line = document.createElement('div');
        line.textContent = paragraph;
        if (index) line.style.marginTop = '1rem';
        content.append(line);
    }
    const startButton = primaryButton(i18n.t('dialog.continue'), '1.5rem');
    startButton.style.marginBottom = '0.5rem';
    dialog.append(title, content, startButton);
    overlay.append(dialog);
    document.body.append(overlay);

    if (!options.resume) await new Promise<void>(resolve => startButton.addEventListener('click', () => resolve(), { once: true }));
    dialog.replaceChildren();
    dialog.style.padding = '2rem';
    const progress = document.createElement('div');
    const tasks = document.createElement('div');
    progress.className = 'migrate-progress';
    progress.style.flexShrink = '0';
    tasks.className = 'migrate-task';
    if (options.wrapTaskText) dialog.style.justifyContent = 'flex-start';
    dialog.append(progress, tasks);

    const rows = new Map<string, { bar: HTMLDivElement; row: HTMLDivElement; text: HTMLDivElement; task: MigrationTask; progress: number }>();
    for (const task of options.tasks) {
        const bar = document.createElement('div');
        const row = document.createElement('div');
        const text = document.createElement('div');
        bar.className = 'migrate-progress-bar';
        row.className = 'migrate-task-item';
        row.innerHTML = '<div class="migrate-task-icon"><svg class="migrate-loading-spinner" width="16" height="16" viewBox="0 0 16 16"><circle cx="8px" cy="8px" r="7px"></circle></svg></div>';
        text.className = 'migrate-task-item-text';
        if (options.wrapTaskText) {
            text.style.whiteSpace = 'normal';
            text.style.overflowWrap = 'anywhere';
        }
        text.textContent = task.label;
        row.append(text); progress.append(bar); tasks.append(row);
        rows.set(task.key, { bar, row, text, task, progress: 0 });
    }
    let active = options.tasks[0].key;
    const update = (event: MigrationTaskUpdate) => {
        const item = rows.get(event.key);
        if (!item) return;
        active = event.key;
        if (event.text !== undefined) {
            item.text.textContent = event.text;
            item.text.title = event.text;
        }
        if (event.progress !== undefined) {
            item.progress = Math.max(item.progress, Math.min(1, event.progress));
            item.bar.style.setProperty('--migrate-progress-offset', `${-50 + item.progress * 50}%`);
        }
        if (event.failed) {
            for (const element of [item.bar, item.row]) {
                element.classList.remove('fulfilled');
                element.classList.add('rejected');
            }
        }
        if (event.complete) {
            for (const element of [item.bar, item.row]) {
                element.classList.remove('rejected');
                element.classList.add('fulfilled');
            }
        }
    };

    let deferRequested = false;
    while (true) {
        try {
            if (deferRequested && options.deferMigration) {
                await options.deferMigration(update);
                options.onDefer?.(active);
                overlay.remove();
                return;
            }
            await runMigration(update);
            for (const task of options.tasks) {
                if (!rows.get(task.key)!.row.classList.contains('rejected')) update({ key: task.key, complete: true });
            }
            const continueButton = primaryButton(i18n.t('dialog.continue'), '1rem');
            dialog.append(continueButton);
            await new Promise<void>(resolve => continueButton.addEventListener('click', () => {
                if (options.reloadOnContinue) void reload();
                else resolve();
            }, { once: true }));
            overlay.remove();
            return;
        } catch (error) {
            if (!options.isPartialFailure?.(error)) {
                options.onFailure?.(active, error);
                const item = rows.get(active)!;
                const detail = error instanceof Error ? error.message : String(error);
                const text = typeof item.task.failure === 'function' ? item.task.failure(detail) : `${item.task.failure}: ${detail}`;
                update({ key: active, text, failed: true });
            }
            const footer = document.createElement('div');
            const buttons = document.createElement('div');
            const retryBtn = document.createElement('button');
            const downloadBtn = document.createElement('button');
            footer.className = 'migrate-footer';
            buttons.className = 'migrate-buttons';
            retryBtn.className = 'migrate-button';
            retryBtn.textContent = i18n.t('migration.retry');
            downloadBtn.className = 'migrate-debug-link';
            downloadBtn.textContent = i18n.t('error.crash.download');
            downloadBtn.addEventListener('click', () => WinbowsDebugLog.export(`winbows-debug-${Date.now()}.log`));
            footer.append(buttons, downloadBtn);
            dialog.append(footer);

            const action = await new Promise<'retry' | 'defer'>(resolve => {
                if (!deferRequested && (typeof options.allowDefer === 'function' ? options.allowDefer(active, error) : options.allowDefer)) {
                    const laterBtn = document.createElement('button');
                    laterBtn.className = 'migrate-button outline';
                    laterBtn.textContent = options.deferLabel ?? i18n.t('migration.later');
                    laterBtn.addEventListener('click', () => resolve('defer'), { once: true });
                    buttons.append(laterBtn);
                }
                buttons.append(retryBtn);
                retryBtn.addEventListener('click', () => {
                    if (options.retryInPlace) resolve('retry');
                    else void reload();
                }, { once: true });
            });
            if (action === 'defer') {
                if (options.deferMigration) deferRequested = true;
                else {
                    options.onDefer?.(active);
                    overlay.remove();
                    return;
                }
            }
            else deferRequested = false;
            footer.remove();
            if (deferRequested && options.deferMigration) continue;
            for (const row of rows.values()) {
                row.bar.classList.remove('fulfilled', 'rejected');
                row.row.classList.remove('fulfilled', 'rejected');
                row.bar.style.removeProperty('--migrate-progress-offset');
                row.text.textContent = row.task.label;
                row.text.title = row.task.label;
                row.progress = 0;
            }
        }
    }
}
