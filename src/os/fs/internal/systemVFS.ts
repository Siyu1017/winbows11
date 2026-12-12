import { VFS, VFSCorruptionError } from "../core/vfs";
import { IndexedDBDriver } from "../drivers/IndexedDBDriver";
import { MemoryDriver } from "../drivers/memoryDriver";
import type { Driver } from "../drivers/driver";
import raiseBSOD from "../../errors/raiseBSOD.js";

/** The boot volume is configured here; no other filesystem layer selects C:. */
export const SYSTEM_VOLUME = Object.freeze({ id: 'C', storeName: 'volume_C' });
let initialization: Promise<VFS> | null = null;
let systemDriver: Driver | null = null;
let usingMemoryDriver = false;

export type VolumeInfo = {
    id: string;
    mountPath: string;
    label: string;
    storeName: string;
    persistent: boolean;
    writable: boolean;
    capacity?: { used: number; total?: number };
};

/** Mount the internal C: volume. Migration policy is owned by boot, not VFS. */
export function initializeSystemVFS(): Promise<VFS> {
    initialization ??= (async () => {
        let driver: Driver;
        try {
            driver = new IndexedDBDriver(SYSTEM_VOLUME);
            await driver.init();
            const indexedDBVFS = new VFS(driver);
            indexedDBVFS.addEventListener('fatal', event => reportFilesystemCorruption(event?.path || event));
            await indexedDBVFS.init();
            systemDriver = driver;
            return indexedDBVFS;
        } catch (error) {
            if (error instanceof VFSCorruptionError) throw error;
            // Safari private browsing may expose indexedDB but reject open() or
            // transactions. Keep the desktop usable with a session-only volume.
            console.warn('IndexedDB is unavailable; using an in-memory filesystem for this session.', error);
            driver = new MemoryDriver(SYSTEM_VOLUME);
            await driver.init();
            usingMemoryDriver = true;
        }
        systemDriver = driver;
        const memoryVFS = new VFS(driver);
        memoryVFS.addEventListener('fatal', event => reportFilesystemCorruption(event?.path || event));
        await memoryVFS.init();
        return memoryVFS;
    })();
    return initialization;
}

function reportFilesystemCorruption(error: VFSCorruptionError): void {
    raiseBSOD(error);
}

export function isUsingMemorySystemVFS(): boolean {
    return usingMemoryDriver;
}

/** Return public volume metadata without exposing the mounted driver. */
export async function enumerateSystemVolumes(): Promise<VolumeInfo[]> {
    await initializeSystemVFS();
    if (!systemDriver) return [];
    const capacity = await systemDriver.getCapacity?.();
    return [{
        id: systemDriver.id,
        mountPath: `${systemDriver.id}:/`,
        label: systemDriver.volume.label || `Local Disk (${systemDriver.id}:)`,
        storeName: SYSTEM_VOLUME.storeName,
        persistent: systemDriver.capabilities.persistent,
        writable: systemDriver.capabilities.writable,
        capacity
    }];
}
