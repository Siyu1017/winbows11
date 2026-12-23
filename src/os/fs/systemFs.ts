import { FS } from './core/vfs';
import { NodeFS } from './nodeFs';
import { enumerateSystemVolumes, initializeSystemVFS, isUsingMemorySystemVFS, SYSTEM_VOLUME } from './internal/systemVFS';
import type { VolumeInfo } from './internal/systemVFS';

let systemFS: NodeFS | null = null;
let initialization: Promise<NodeFS> | null = null;

/** Mount the system volume and return its public Node-style filesystem. */
export function initializeSystemFS(): Promise<NodeFS> {
    if (systemFS) return Promise.resolve(systemFS);
    initialization ??= initializeSystemVFS().then(vfs => {
        systemFS = new NodeFS(new FS(vfs, 'C:/', SYSTEM_VOLUME.id));
        return systemFS;
    }).catch(error => { initialization = null; throw error; });
    return initialization;
}

/** Return the initialized system filesystem without exposing its VFS. */
export function getSystemFS(): NodeFS {
    if (!systemFS) throw new Error('System filesystem has not been initialized');
    return systemFS;
}

export async function enumerateVolumes(): Promise<VolumeInfo[]> {
    await initializeSystemFS();
    return enumerateSystemVolumes();
}

/** True when persistence is unavailable and the current volume is session-only. */
export function isUsingMemorySystemFS(): boolean {
    return isUsingMemorySystemVFS();
}

export type { VolumeInfo };
