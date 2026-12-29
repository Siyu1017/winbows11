import { VFS, VFSCorruptionError } from "../core/vfs";
import { IndexedDBDriver } from "../drivers/IndexedDBDriver";
import { MemoryDriver } from "../drivers/memoryDriver";
import type { Driver } from "../drivers/driver";
import raiseBSOD from "../../errors/raiseBSOD.js";
import { setDiagnosticState, WinbowsDebugLog } from "../../runtime/debugLog.js";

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
        const driver = new IndexedDBDriver(SYSTEM_VOLUME);
        try {
            return await mount(driver, "IndexedDB");
        } catch (error) {
            if (error instanceof VFSCorruptionError) throw error;
            await driver.dispose();
            // Safari private browsing may expose indexedDB but reject open() or
            // transactions. Keep the desktop usable with a session-only volume.
            WinbowsDebugLog.append({ module: 'VFS', level: 'warn', args: [
                { event: 'storage-fallback', from: 'IndexedDB', to: 'Memory' }
            ] });
            const vfs = await mount(new MemoryDriver(SYSTEM_VOLUME), "Memory");
            usingMemoryDriver = true;
            return vfs;
        }
    })().catch(error => { initialization = null; throw error; });
    return initialization;
}

async function mount(driver: Driver, storageDriver: string): Promise<VFS> {
    const started = performance.now();
    const fields = { event: 'storage-mount', driver: storageDriver, persistent: driver.capabilities.persistent };
    let phase = 'initialize-driver';
    let volume: Awaited<ReturnType<VFS['init']>>;
    function report(status: string, error?: unknown) {
        const data = { ...fields, ...volume, phase, status, durationMs: Math.round(performance.now() - started) };
        setDiagnosticState('storage', data);
        WinbowsDebugLog.append({
            module: 'VFS', level: status === 'failed' ? 'error' : 'info',
            args: status === 'failed' ? [data, error] : [data]
        });
    }
    report('started');
    try {
        await driver.init();
        phase = 'initialize-filesystem';
        report('started');
        const vfs = new VFS(driver);
        volume = await vfs.init();
        vfs.addEventListener('fatal', ({ path: error }: { path: VFSCorruptionError }) => {
            setDiagnosticState('storage', { ...fields, phase: 'runtime', status: 'corrupt' });
            raiseBSOD(error, { caller: 'VFS', driver: storageDriver });
        });
        systemDriver = driver;
        report('ready');
        return vfs;
    } catch (error) {
        report('failed', error);
        throw error;
    }
}

export function isUsingMemorySystemVFS(): boolean {
    return usingMemoryDriver;
}

/** Return public volume metadata without exposing the mounted driver. */
export async function enumerateSystemVolumes(): Promise<VolumeInfo[]> {
    const vfs = await initializeSystemVFS();
    if (!systemDriver) return [];
    const capacity = await vfs.getCapacity();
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
