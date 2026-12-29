import type i18n from "../i18n/i18n";
import type { Process } from "../kernel/wrt/process";
import type WApplicationAPI from "../system/WApplication/WApplication.js";
import type { BrowserWindow } from "../system/WApplication/browserWindow.js";
import type { ShellInstance } from "../system/shell/shell.js";
import type fileViewers from "../system/fileViewer.js";
import type fileIcons from "../system/fileIcon.js";

export type OnLocaleChange = (listener: Parameters<typeof i18n.onChange>[0]) => void;
export type WApplicationContext = ReturnType<typeof WApplicationAPI.register>;
export type ExplorerContext = { process: Process; WApplication: WApplicationContext };

export interface ExplorerSystem {
    shell: ShellInstance;
    ShellInstance: typeof ShellInstance;
    theme: { get(): string; set(theme: string): void; onChange(listener: (theme: string) => void): void };
    fileIcons: typeof fileIcons;
    fileViewers: typeof fileViewers;
    processAPIs: { IPC: { listen(name: string): ExplorerPipe } };
}

export interface ExplorerPipe {
    on(event: string, listener: Function): void;
    send(data: unknown, targetClientId?: string): void;
    close(): void;
}

export interface ExplorerWindowManager {
    all(): BrowserWindow[];
}

export interface SystemIcon {
    iconEl: HTMLDivElement;
    on(event: string, handler: () => void): void;
    close(winId?: string | null, passive?: boolean): void;
}
