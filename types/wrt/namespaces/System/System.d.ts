/// <reference path="./ShellInstance.d.ts" />

interface CommandConfig {
    description: string;
    usage: string;
    options: { [key: string]: string };
    category: string;
    handler: (
        param0: {
            args: string[],
            flags: { [key: string]: string | number | boolean }
        },
        shell: ShellInstance
    ) => void;
}

declare namespace System {
    /** The signed-in account and its configured profile directories. */
    const user: WRTUserAccount;
    const knownFolders: WRTKnownFolders;

    namespace language {
        const locale: string;
        const preference: string | null;
        const supportedLocales: readonly string[];
        /** Use null to follow the browser's language preferences. */
        function setLocale(locale: string | null): void;
    }

    namespace pins {
        type Target = 'taskbar' | 'start';
        function isPinned(packageName: string, target: Target): boolean;
        function pin(packageName: string, target: Target): void;
        function unpin(packageName: string, target: Target): void;
    }

    namespace store {
        interface App {
            name: string;
            displayName: string;
            packageType: 'system' | 'application' | null;
            iconUrl: string | null;
            installedVersion: string | null;
            availableVersion: string | null;
            updateAvailable: boolean;
            canOpen: boolean;
            canOpenFolder: boolean;
            canUninstall: boolean;
        }

        interface Progress {
            stage: 'metadata' | 'download' | 'verify' | 'extract' | 'write' | 'commit' | 'complete';
            progress: number;
            packageName?: string;
            detail?: string;
        }

        /** Revoke blob icon URLs when they are no longer displayed. */
        function list(): Promise<{ apps: App[]; catalogError: string | null }>;
        function install(name: string, onProgress?: (progress: Progress) => void): Promise<void>;
        function update(name: string, onProgress?: (progress: Progress) => void): Promise<void>;
        function uninstall(name: string): Promise<void>;
        function open(name: string): Promise<void>;
        function openFolder(name: string): Promise<void>;
    }

    namespace storage {
        type VolumeInfo = {
            id: string; mountPath: string; label: string; storeName: string;
            persistent: boolean; writable: boolean; capacity?: { used: number; total?: number };
        };
        function enumerateVolumes(): Promise<VolumeInfo[]>;
        /** Check file presence and type for the running build's bundled system resources. */
        function checkSystemResources(): Promise<{ expected: number; present: number; missing: number }>;
    }

    namespace commandRegistry {
        function register(commandName: string, config: CommandConfig): void;
        function deregister(commandName: string): void;
        function addCategory(categoryName: string, config: {
            title: string
        }): void;
        function list(): string[];
        function get(commandName: string): CommandConfig | null;
        function has(commandName: string): boolean;
    }

    namespace fileIcons {
        function getIcon(extension: string): string;
        function register(extension: string, iconPath: string): void;
    }

    namespace fileViewers {
        function isRegistered(viewerName: string): boolean;
        function updateViewer(viewerName: string, prop: string, value: any): void;
        function registerViewer(viewerName: string, title: string, viewerScriptPath: string, supportedExtensions: string[]): void;
        function deregisterViewer(viewerName: string): void;
        function setDefaultViewer(extension: string, viewerName: string): void;
        function unsetDefaultViewer(extension: string, viewerName: string): void;
        function getDefaultViewer(extension: string): string | null;
        function getViewers(extension: string): string[];
    }

    namespace information {
        const buildId: string;
        const localBuildId: string;
        const version: string;
        const mode: 'development' | 'production';
    }

    namespace rom {
        function list(): string[];
        function exists(fileName: string): boolean;
        function write(fileName: string, data: string): void;
        function read(fileName: string): string;
        function rm(fileName: string): void;
    }

    const shell: ShellInstance;
    const WinUI: typeof globalThis.WinUI;

    namespace theme {
        function set(themeName: string): void;
        function get(): string;
        function onChange(listener: (newTheme: string) => void): void;
    }
}

// System APIs, but global APIs: appRegistry, ShellInstance, WinUI, tasklist, WApplication
// System: commandRegistry, fileIcons, fileViewers, information, rom, shell, theme
