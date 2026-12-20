import type { NodeFS, Stats } from '../fs/nodeFs';
import type { InodeTimestamps, FileVersionGuard } from '../fs/core/types';
import path from '../fs/path';
import { getKnownFolders } from './userProfile';
import { LEGACY_PROFILE_ROOT, conflictName, equalBytes, statIfPresent } from './legacyProfileMigration';
import { isCanonicalVolumePath, withinProfilePath } from './profilePaths';
import { beginLegacyImport, markLegacyImport } from './profileMigrationStorage';

export interface LegacyStorageRecord {
    source: string;
    lookupKey?: string;
    path: string;
    isDirectory: boolean;
    isFile: boolean;
    entry: { createdTime?: number; changeTime?: number; lastModifiedTime?: number; length?: number };
}

function profileRoots() {
    return [LEGACY_PROFILE_ROOT, getKnownFolders().UserProfile];
}

export function isProfileRecord(record: LegacyStorageRecord) {
    return profileRoots().some(root => withinProfilePath(root, record.path));
}

export function affectsLegacyProfile(records: LegacyStorageRecord[]) {
    return records.some(record => withinProfilePath(LEGACY_PROFILE_ROOT, record.path));
}

export function validateLegacyStorageRecords(records: LegacyStorageRecord[], profileOnly = false) {
    for (const record of records) {
        if (!record || !isCanonicalVolumePath(record.path) || !record.path.startsWith('C:/') || record.path === 'C:/' ||
            typeof record.isFile !== 'boolean' || typeof record.isDirectory !== 'boolean' || record.isFile === record.isDirectory ||
            (record.source !== record.path && !(record.isDirectory && record.source === `${record.path}/`)) ||
            (record.lookupKey !== undefined && record.lookupKey !== record.source && record.lookupKey !== `${record.source}\0persisted-index`) ||
            !record.entry || typeof record.entry !== 'object' || Array.isArray(record.entry) ||
            (profileOnly && !isProfileRecord(record))) throw new Error(`Invalid or unsupported legacy path record: ${record?.source}`);
        if (profileRoots().includes(record.path) && !record.isDirectory) throw new Error(`Legacy profile root is not a directory: ${record.source}`);
        if (record.entry.length !== undefined && (!Number.isSafeInteger(record.entry.length) || record.entry.length < 0)) {
            throw new Error(`Invalid legacy entry length: ${record.source}`);
        }
    }
}

function legacyTimestamps(entry: LegacyStorageRecord['entry']): InodeTimestamps | undefined {
    const { createdTime, changeTime, lastModifiedTime } = entry;
    if (createdTime == null || changeTime == null || lastModifiedTime == null ||
        ![createdTime, changeTime, lastModifiedTime].every(time => Number.isFinite(time) && time >= 0)) return undefined;
    // The previous storage format did not track access time.
    return { btime: createdTime, ctime: changeTime, mtime: lastModifiedTime, atime: lastModifiedTime };
}

export interface ImportedLegacyRecord {
    record: LegacyStorageRecord;
    destination: string;
}

/** Safely import profile data from the previous storage format. */
export async function importLegacyProfileRecords(target: NodeFS, records: LegacyStorageRecord[], read: (source: string) => Promise<Uint8Array>, progress: () => void) {
    validateLegacyStorageRecords(records, true);
    const importState = affectsLegacyProfile(records) ? await beginLegacyImport(target) : undefined;
    const imported = await importLegacyStorageRecords(target, records, read, progress, importState);
    await verifyLegacyStorageRecords(target, imported, read);
    if (importState) {
        await markLegacyImport(target, importState.id, 'verified');
        await markLegacyImport(target, importState.id, 'completed');
    }
    return imported;
}

/** Import all indexed legacy files, keeping both versions of every collision. */
export async function importLegacyStorageRecords(target: NodeFS, records: LegacyStorageRecord[], read: (source: string) => Promise<Uint8Array>, progress: () => void,
    importState?: { id: string; guard: FileVersionGuard }): Promise<ImportedLegacyRecord[]> {
    validateLegacyStorageRecords(records);
    const directories = new Map<string, string>();
    const imported: ImportedLegacyRecord[] = [];
    const siblingNames = new Map<string, Set<string>>();
    const createdDirectories: { path: string; inode: number; timestamps: InodeTimestamps; owner?: string }[] = [];
    const guards = importState ? [importState.guard] : undefined;
    const owners = new Map<string, string>();
    const roots = profileRoots();
    const folders = getKnownFolders();
    const reserved = new Set(Object.values(folders));
    reserved.add(path.dirname(folders.AppData));
    for (const record of records) {
        const parent = path.dirname(record.path);
        const names = siblingNames.get(parent) ?? new Set<string>();
        names.add(path.basename(record.path));
        siblingNames.set(parent, names);
    }
    // Explicit directories must be imported before descendants and before duplicate name/file records.
    const ordered = [...records].sort((a, b) => a.path.split('/').length - b.path.split('/').length ||
        Number(b.isDirectory) - Number(a.isDirectory) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    for (const [position, record] of ordered.entries()) {
        const root = roots.includes(record.path);
        const sourceParent = path.dirname(record.path);
        const parent = directories.get(sourceParent) ?? sourceParent;
        await target.mkdir(parent, { recursive: true, expectedVersions: guards });
        const data = record.isFile ? await read(record.lookupKey ?? record.source) : undefined;
        if (data && typeof record.entry.length === 'number' && record.entry.length !== data.length) {
            throw new Error(`Legacy profile file has an inconsistent length: ${record.source}`);
        }
        const name = path.basename(record.path);
        const times = legacyTimestamps(record.entry);
        for (let index = 0; ; index++) {
            if (root && index) throw new Error(`Profile root conflicts with an existing file: ${record.path}`);
            const candidateName = index ? conflictName(name, index, record.isDirectory, 'legacy storage') : name;
            if (index && siblingNames.get(sourceParent)?.has(candidateName)) continue;
            const destination = path.join(parent, candidateName);
            const intendedRoot = roots.find(root => withinProfilePath(root, record.path)) ?? 'C:/';
            if (!withinProfilePath(intendedRoot, destination) || path.dirname(destination) !== parent) throw new Error(`Legacy destination escaped its root: ${destination}`);
            const migration = importState && { owner: `legacy-import:${importState.id}:${record.source}`, parentOwner: owners.get(parent), guards };
            if (record.isFile && reserved.has(destination)) continue;
            const existing = await statIfPresent(target, destination);
            if (record.isDirectory) {
                if (existing && !existing.isDirectory()) continue;
                if (!existing) {
                    try {
                        if (times) {
                            await target.createDirectory(destination, times, migration);
                            const stat = await target.stat(destination) as Stats;
                            createdDirectories.push({ path: destination, inode: stat.ino, timestamps: times, owner: migration?.owner });
                        } else if (migration) {
                            const now = Date.now();
                            await target.createDirectory(destination, { atime: now, mtime: now, ctime: now, btime: now }, migration);
                        } else await target.mkdir(destination);
                        if (migration) owners.set(destination, migration.owner);
                    } catch (error) {
                        if ((error as { code?: string })?.code !== 'EEXIST') throw error;
                        index--; // Reevaluate the candidate created by another writer.
                        continue;
                    }
                }
                if (!(await target.stat(destination) as Stats).isDirectory()) throw new Error(`Legacy directory verification failed: ${destination}`);
                directories.set(record.path, destination);
            } else {
                if (existing && (!existing.isFile() || existing.size !== data!.length ||
                    !await equalBytes(data!, await target.readFile(destination, { noatime: true })))) continue;
                if (!existing) {
                    try {
                        await target.createFile(destination, data!, times, migration);
                    } catch (error) {
                        if ((error as { code?: string })?.code !== 'EEXIST') throw error;
                        index--;
                        continue;
                    }
                }
                const verified = await target.readFile(destination, { noatime: true });
                if (!await equalBytes(data!, verified) || (await target.stat(destination) as Stats).size !== data!.length) {
                    throw new Error(`Legacy profile import verification failed: ${record.source}`);
                }
            }
            imported.push({ record, destination });
            break;
        }
        progress();
        if ((position + 1) % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
    for (const directory of createdDirectories.reverse()) {
        await target.setTimestamps(directory.path, directory.timestamps, directory.inode, directory.owner ? { owner: directory.owner, guards } : undefined);
    }
    return imported;
}

export async function verifyLegacyStorageRecords(target: NodeFS, imported: ImportedLegacyRecord[], read: (source: string) => Promise<Uint8Array>) {
    for (const { record, destination } of imported) {
        const stat = await target.stat(destination) as Stats;
        if (record.isDirectory) {
            if (!stat.isDirectory()) throw new Error(`Legacy directory verification failed: ${destination}`);
        } else {
            const data = await read(record.lookupKey ?? record.source);
            if (!stat.isFile() || stat.size !== data.length || !await equalBytes(data, await target.readFile(destination, { noatime: true }))) {
                throw new Error(`Legacy file verification failed: ${record.source}`);
            }
        }
    }
}

