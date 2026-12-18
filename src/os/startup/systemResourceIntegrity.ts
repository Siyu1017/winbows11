import { codes } from "../../shared/events";
import type { NodeFS } from "../fs/nodeFs";
import path from "../fs/path";

const CRITICAL_SYSTEM_RESOURCES: string[] = [];

const STARTUP_SYSTEM_RESOURCES = [
    "C:/Winbows/System32/icons/applications/start.ico",
    "C:/Winbows/System32/icons/applications/start2.ico",
    "C:/Winbows/System32/icons/applications/taskview.ico",
    "C:/Winbows/System32/icons/applications/taskview2.ico",
    "C:/Winbows/System32/icons/controls/close.png",
    "C:/Winbows/System32/icons/controls/minimize.png",
    "C:/Winbows/System32/icons/controls/maxmin.png",
    "C:/Winbows/System32/icons/controls/maximize.png",
    "C:/Winbows/System32/icons/emblems/shortcut.ico",
    "C:/Winbows/System32/icons/files/executable.ico",
    "C:/Winbows/System32/icons/files/font.ico",
    "C:/Winbows/System32/icons/files/generic.ico",
    "C:/Winbows/System32/icons/files/image.ico",
    "C:/Winbows/System32/icons/files/program.ico",
    "C:/Winbows/System32/icons/folders/folder.ico",
    "C:/Winbows/System32/icons/author.ico",
    "C:/Winbows/System32/icons/github.png",
    "C:/Winbows/System32/icons/user.png",
    "C:/Winbows/Web/Screen/img100.jpg",
    "C:/Winbows/Web/Wallpaper/img0.jpg"
];

interface Logger {
    info(message: string): void;
    error(message: string, error?: unknown): void;
}

export interface SystemResourceProgress {
    completed: number;
    total: number;
}

export interface SystemResourceIntegrityOptions {
    fs: NodeFS;
    logger: Logger;
    forceRestoreCriticalResources: boolean;
    onProgress?: (progress: SystemResourceProgress) => void;
}

function resourceUrl(resourcePath: string): string {
    return `/${resourcePath.replace(/^c:\//i, "")}`;
}

async function restoreBundledResource(fs: NodeFS, resourcePath: string): Promise<void> {
    const response = await fetch(resourceUrl(resourcePath));
    if (!response.ok) {
        throw new Error(`Failed to restore ${resourceUrl(resourcePath)}: HTTP ${response.status}`);
    }

    await fs.mkdir(path.dirname(resourcePath), { recursive: true });
    await fs.writeFile(resourcePath, await response.blob());
}

function recordCorruptedInstallation(): void {
    localStorage.removeItem("WINBOWS_BUILD_ID");

    let events: unknown[] = [];
    try {
        const parsed: unknown = JSON.parse(localStorage.getItem("WINBOWS_EVENTS") || "[]");
        if (Array.isArray(parsed)) {
            events = parsed;
        }
    } catch {
        // Corrupt crash history should not prevent recording the current failure.
    }

    events.push({
        evt: "CRASH",
        code: codes.CORRUPTED_INSTALLATION,
        msg: "A corrupted Windows installation has been detected",
        ts: Date.now()
    });
    localStorage.setItem("WINBOWS_EVENTS", JSON.stringify(events));
}

/** Ensure startup resources exist, restoring bundled copies when possible. */
export async function ensureSystemResources({
    fs,
    logger,
    forceRestoreCriticalResources,
    onProgress
}: SystemResourceIntegrityOptions): Promise<void> {
    for (const resourcePath of CRITICAL_SYSTEM_RESOURCES) {
        if (await fs.exists(resourcePath) && !forceRestoreCriticalResources) {
            continue;
        }

        try {
            await restoreBundledResource(fs, resourcePath);
            logger.info(`Critical system resource ${resourcePath} was restored.`);
        } catch (error) {
            try {
                recordCorruptedInstallation();
            } catch (recordError) {
                logger.error("Could not record the installation failure", recordError);
            }
            throw new Error(`Critical system resource could not be restored: ${resourceUrl(resourcePath)}`, { cause: error });
        }
    }

    for (let index = 0; index < STARTUP_SYSTEM_RESOURCES.length; index++) {
        const resourcePath = STARTUP_SYSTEM_RESOURCES[index];
        if (!await fs.exists(resourcePath)) {
            try {
                await restoreBundledResource(fs, resourcePath);
                logger.info(`System resource ${resourcePath} was restored.`);
            } catch (error) {
                logger.error(`Could not restore system resource ${resourceUrl(resourcePath)}`, error);
            }
        }

        onProgress?.({
            completed: index + 1,
            total: STARTUP_SYSTEM_RESOURCES.length
        });
    }
}
