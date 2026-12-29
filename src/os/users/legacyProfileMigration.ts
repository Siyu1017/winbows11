import { sha256 } from '@noble/hashes/sha2.js';
import type { NodeFS, Stats } from '../fs/nodeFs';
import type { InodeTimestamps, FileVersionGuard } from '../fs/core/types';
import path from '../fs/path';
import { getKnownFolders } from './userProfile';
import { readVersionedMigrationJSON, versionOf } from './profileMigrationStorage';
import { withinProfilePath } from './profilePaths';
import type { ProfileMigrationContext, ProfileMigrationEntry, ProfileMigrationPlan } from './profileMigration';

export const LEGACY_PROFILE_ROOT = 'C:/User';

export async function statIfPresent(fs: NodeFS, filename: string): Promise<Stats | null> {
    try {
        return await fs.stat(filename) as Stats;
    } catch (error) {
        if ((error as { code?: string })?.code === 'ENOENT') return null;
        throw error;
    }
}

function timestamps(stat: Stats): InodeTimestamps {
    return { atime: stat.atimeMs, mtime: stat.mtimeMs, ctime: stat.ctimeMs, btime: stat.birthtimeMs };
}

function sameTimestamps(stat: Stats, expected: InodeTimestamps) {
    return stat.atimeMs === expected.atime && stat.mtimeMs === expected.mtime &&
        stat.ctimeMs === expected.ctime && stat.birthtimeMs === expected.btime;
}

export async function equalBytes(left: Uint8Array, right: Uint8Array) {
    if (left.length !== right.length) return false;
    const chunkSize = 1024 * 1024;
    for (let start = 0; start < left.length; start += chunkSize) {
        if (start) await new Promise<void>(resolve => setTimeout(resolve, 0));
        const end = Math.min(start + chunkSize, left.length);
        for (let index = start; index < end; index++) {
            if (left[index] !== right[index]) return false;
        }
    }
    return true;
}

export function conflictName(name: string, index: number, isDirectory: boolean, label = 'legacy') {
    const extension = isDirectory ? '' : path.extname(name);
    const stem = extension ? name.slice(0, -extension.length) : name;
    const suffix = index === 1 ? ` (${label})` : ` (${label} ${index})`;
    return `${stem}${suffix}${extension}`;
}

function checkpointFilename(directory: string, source: string) {
    const key = Array.from(sha256(new TextEncoder().encode(source)), byte => byte.toString(16).padStart(2, '0')).join('');
    return path.join(directory, `${key}.json`);
}

type Destination = { path: string; stat: Stats | null };

type Mapping = { schemaVersion: 1; source: string; destination: string; type: 'file' | 'directory';
    owner: string; mode: 'create' | 'reuse'; inode?: number };

function entryOwner(directory: string, source: string) {
    return checkpointFilename(directory, source);
}

export function candidateIndex(name: string, candidate: string, directory: boolean): number | null {
    if (name === candidate) return 0;
    const extension = directory ? '' : path.extname(name);
    const stem = extension ? name.slice(0, -extension.length) : name;
    if (!candidate.startsWith(stem) || !candidate.endsWith(extension)) return null;
    const suffix = candidate.slice(stem.length, extension ? -extension.length : undefined);
    const match = /^ \(legacy(?: (\d+))?\)$/.exec(suffix);
    if (!match) return null;
    const index = match[1] === undefined ? 1 : Number(match[1]);
    return Number.isSafeInteger(index) && index > 0 && conflictName(name, index, directory) === candidate ? index : null;
}

/** Copy a fixed metadata snapshot, persisting each destination choice before creation. */
export async function migrateLegacyProfile(context: ProfileMigrationContext): Promise<ProfileMigrationPlan> {
    const { fs, sourceRoot, destinationRoot, checkpointDirectory, user, progress, guards } = context;
    const sourceParent = path.dirname(sourceRoot);
    const parentBeforeSnapshot = await fs.stat(sourceParent) as Stats;
    let snapshot: Map<string, Stats>;
    try { snapshot = await fs.snapshotTree(sourceRoot); }
    catch (error) {
        if ((error as { code?: string })?.code !== 'ENOENT') throw error;
        return { outcome: 'source-absent', entries: [], sourceGuards: [{ path: sourceRoot, missing: true }, versionOf(sourceParent, parentBeforeSnapshot)],
            mappingGuards: [], destinationInodes: new Map() };
    }
    const source = snapshot.get(sourceRoot)!;
    if (!source.isDirectory()) throw new Error(`Legacy profile root is not a directory: ${sourceRoot}`);

    const children = new Map<string, string[]>();
    const sourceGuards = [...snapshot].map(([filename, stat]) => {
        if (!withinProfilePath(sourceRoot, filename)) throw new Error(`Invalid profile source path: ${filename}`);
        if (filename !== sourceRoot) {
            const parent = path.dirname(filename);
            if (!snapshot.get(parent)?.isDirectory()) throw new Error(`Invalid profile source hierarchy: ${filename}`);
            const names = children.get(parent) ?? [];
            names.push(path.basename(filename));
            children.set(parent, names);
        }
        return versionOf(filename, stat);
    });

    const entries: ProfileMigrationEntry[] = [];
    let conflicts = 0;
    const reservedDirectories = new Set<string>();
    for (const folder of Object.values(getKnownFolders(user))) {
        for (let current = folder; current.startsWith(`${destinationRoot}/`); current = path.dirname(current)) {
            reservedDirectories.add(current);
        }
    }

    await fs.mkdir(checkpointDirectory, { recursive: true, expectedVersions: guards });
    await fs.mkdir(path.dirname(destinationRoot), { recursive: true, expectedVersions: guards });

    const checkpoints = new Map<string, { filename: string; guard: FileVersionGuard; mapping?: Mapping }>();
    const reservedMappings = new Map<string, string>();
    const claimed = new Set<string>();
    const mappingGuards: FileVersionGuard[] = [];
    const destinationInodes = new Map<string, number>();
    for (const [filename, stat] of snapshot) {
        const recordPath = checkpointFilename(checkpointDirectory, filename);
        const stored = await readVersionedMigrationJSON(fs, recordPath);
        const value = stored.value as Mapping | null;
        if (value && typeof value === 'object' && Object.hasOwn(value, 'schemaVersion') && value.schemaVersion !== 1) {
            throw new Error(`Unsupported profile destination mapping schema: ${recordPath}`);
        }
        const type = stat.isDirectory() ? 'directory' : 'file';
        const index = value && typeof value.destination === 'string' ? candidateIndex(path.basename(filename), path.basename(value.destination), stat.isDirectory()) : null;
        const candidateValid = filename === sourceRoot ? value?.destination === destinationRoot :
            value?.destination !== destinationRoot && index !== null && !(stat.isDirectory() && value?.mode === 'reuse' && index !== 0);
        const mapping = value?.schemaVersion === 1 && value.source === filename && value.type === type &&
            value.owner === entryOwner(checkpointDirectory, filename) && candidateValid && withinProfilePath(destinationRoot, value.destination) &&
            (value.mode === 'create' || (value.mode === 'reuse' && Number.isSafeInteger(value.inode) && value.inode! > 0)) ? value : undefined;
        if (mapping) {
            if (reservedMappings.has(mapping.destination)) throw new Error(`Conflicting migration mappings for ${mapping.destination}`);
            reservedMappings.set(mapping.destination, filename);
        }
        checkpoints.set(filename, { filename: recordPath, guard: stored.guard, mapping });
    }

    function addEntry(sourcePath: string, destination: string, stat: Stats, disposition: ProfileMigrationEntry['disposition'], metadataPreserved: boolean) {
        const conflict = destination !== `${destinationRoot}${sourcePath.slice(sourceRoot.length)}`;
        if (conflict) conflicts++;
        const entry: ProfileMigrationEntry = {
            source: sourcePath, destination, type: stat.isDirectory() ? 'directory' : 'file', disposition,
            conflict, sourceMetadata: { ...timestamps(stat), size: stat.size }, metadataPreserved
        };
        entries.push(entry);
        return entry;
    }

    async function tick() {
        progress('running', entries.length, conflicts);
        if (entries.length % 64 === 0) {
            await new Promise<void>(resolve => setTimeout(resolve, 0));
        }
    }

    async function selectDestination(sourcePath: string, parent: string, name: string, sourceNames: Set<string>, isDirectory: boolean, data?: Uint8Array): Promise<Destination> {
        const owner = entryOwner(checkpointDirectory, sourcePath);
        const root = sourcePath === sourceRoot;
        const previous = checkpoints.get(sourcePath)?.mapping;
        const available = (candidate: string) => !claimed.has(candidate) && (!reservedMappings.has(candidate) || reservedMappings.get(candidate) === sourcePath) &&
            (isDirectory || !reservedDirectories.has(candidate));
        const matches = async (stat: Stats, candidate: string) => isDirectory ? stat.isDirectory() :
            stat.isFile() && stat.size === data!.length && await equalBytes(data!, await fs.readFile(candidate, { noatime: true }));
        if (previous && path.dirname(previous.destination) === parent && available(previous.destination)) {
            const index = candidateIndex(name, path.basename(previous.destination), isDirectory);
            if (index !== null && (!root || index === 0) && (!isDirectory || previous.mode === 'create' || index === 0)) {
                const stat = await statIfPresent(fs, previous.destination);
                if (!stat || ((previous.mode === 'create' ? stat.migrationOwner === owner : stat.ino === previous.inode) &&
                    await matches(stat, previous.destination))) return { path: previous.destination, stat };
            }
        }
        // A missing checkpoint can be reconstructed from the durable creation
        // marker, including when earlier numbered slots have become vacant.
        if (!root) {
            const names = await fs.readdir(parent) as string[];
            const candidates = names.map(candidate => ({ candidate, index: candidateIndex(name, candidate, isDirectory) }))
                .filter(item => item.index !== null).sort((a, b) => a.index! - b.index!);
            for (const { candidate } of candidates) {
                const filename = path.join(parent, candidate);
                if (!available(filename)) continue;
                const stat = await statIfPresent(fs, filename);
                if (stat?.migrationOwner === owner && await matches(stat, filename)) return { path: filename, stat };
            }
        }
        for (let index = 0; ; index++) {
            if (root && index) throw new Error(`Profile destination is not a directory: ${destinationRoot}`);
            const candidateName = index ? conflictName(name, index, isDirectory) : name;
            // Reserve sibling names from the source tree even if those siblings have yet to be copied.
            if (index && sourceNames.has(candidateName)) continue;
            const candidate = path.join(parent, candidateName);
            if (!withinProfilePath(destinationRoot, candidate) || !available(candidate)) continue;
            const existing = await statIfPresent(fs, candidate);
            if (!existing || (isDirectory && index === 0 && existing.isDirectory())) return { path: candidate, stat: existing };
            if (!isDirectory && await matches(existing, candidate)) {
                return { path: candidate, stat: existing };
            }
        }
    }

    async function persistMapping(sourcePath: string, destination: Destination, parent: string, parentInode: number, directory: boolean) {
        const checkpoint = checkpoints.get(sourcePath)!;
        const owner = entryOwner(checkpointDirectory, sourcePath);
        const parentStat = await fs.stat(parent) as Stats;
        if (parentStat.ino !== parentInode || !parentStat.isDirectory()) throw new Error(`Profile destination parent changed: ${parent}`);
        const mapping: Mapping = { schemaVersion: 1, source: sourcePath, destination: destination.path,
            type: directory ? 'directory' : 'file', owner,
            mode: !destination.stat || destination.stat.migrationOwner === owner ? 'create' : 'reuse' };
        if (mapping.mode === 'reuse') mapping.inode = destination.stat!.ino;
        const parentGuard = versionOf(parent, parentStat);
        const destinationGuard: FileVersionGuard = destination.stat ? versionOf(destination.path, destination.stat) : { path: destination.path, missing: true };
        await fs.writeFile(checkpoint.filename, JSON.stringify(mapping), { expectedVersions: [...guards, checkpoint.guard, parentGuard, destinationGuard] });
        const written = await readVersionedMigrationJSON(fs, checkpoint.filename);
        if (JSON.stringify(written.value) !== JSON.stringify(mapping)) throw new Error(`Profile destination mapping changed: ${sourcePath}`);
        mappingGuards.push(written.guard);
        claimed.add(destination.path);
        if (checkpoint.mapping && reservedMappings.get(checkpoint.mapping.destination) === sourcePath) reservedMappings.delete(checkpoint.mapping.destination);
        reservedMappings.set(destination.path, sourcePath);
        return { owner, guards: [...guards, written.guard, parentGuard, destinationGuard] };
    }

    async function copyFile(sourcePath: string, stat: Stats, parent: string, parentInode: number, parentOwner: string | undefined, name: string, sourceNames: Set<string>) {
        const data = await fs.readFile(sourcePath, { noatime: true });
        if (data.length !== stat.size) throw new Error(`Source file size changed during migration: ${sourcePath}`);
        const destination = await selectDestination(sourcePath, parent, name, sourceNames, false, data);
        const mapping = await persistMapping(sourcePath, destination, parent, parentInode, false);
        if (!destination.stat) {
            await fs.createFile(destination.path, data, timestamps(stat), { ...mapping, parentOwner });
        }
        const actual = await fs.stat(destination.path) as Stats;
        if (destination.stat ? actual.ino !== destination.stat.ino : actual.migrationOwner !== mapping.owner) {
            throw new Error(`Profile file ownership changed: ${destination.path}`);
        }
        destinationInodes.set(destination.path, actual.ino);
        addEntry(sourcePath, destination.path, stat, destination.stat ? 'reused' : 'copied', !destination.stat);
        await tick();
    }

    async function copyDirectory(sourcePath: string, sourceStat: Stats, parent: string, parentInode: number, parentOwner: string | undefined, name: string, siblingNames: Set<string>) {
        const sourceTimes = timestamps(sourceStat);
        const destination = await selectDestination(sourcePath, parent, name, siblingNames, true);
        const mapping = await persistMapping(sourcePath, destination, parent, parentInode, true);
        let destinationStat = destination.stat;
        if (!destinationStat) {
            await fs.createDirectory(destination.path, sourceTimes, { ...mapping, parentOwner });
            destinationStat = await fs.stat(destination.path) as Stats;
        }
        const owner = destinationStat.migrationOwner === mapping.owner ? mapping.owner : undefined;
        if (!destination.stat && !owner) throw new Error(`Profile directory ownership could not be verified: ${destination.path}`);
        destinationInodes.set(destination.path, destinationStat.ino);
        const record = addEntry(sourcePath, destination.path, sourceStat, destination.stat ? 'merged' : 'created', false);
        await tick();
        const names = (children.get(sourcePath) ?? []).sort();
        const sourceNames = new Set(names);
        for (const name of names) {
            const child = path.join(sourcePath, name);
            const stat = snapshot.get(child)!;
            if (stat.isDirectory()) {
                await copyDirectory(child, stat, destination.path, destinationStat.ino, owner, name, sourceNames);
            } else if (stat.isFile()) {
                await copyFile(child, stat, destination.path, destinationStat.ino, owner, name, sourceNames);
            } else {
                throw new Error(`Unsupported profile entry: ${child}`);
            }
        }
        const restored = owner ? await fs.setTimestamps(destination.path, sourceTimes, destinationStat.ino, { owner, guards }) : false;
        const finalStat = await fs.stat(destination.path) as Stats;
        if (finalStat.ino !== destinationStat.ino) throw new Error(`Profile directory changed during migration: ${destination.path}`);
        record.metadataPreserved = sameTimestamps(finalStat, sourceTimes);
        if (restored && !record.metadataPreserved) {
            throw new Error(`Profile directory metadata verification failed: ${destination.path}`);
        }
    }

    const rootParent = path.dirname(destinationRoot);
    const rootParentStat = await fs.stat(rootParent) as Stats;
    await copyDirectory(sourceRoot, source, rootParent, rootParentStat.ino, undefined, path.basename(destinationRoot), new Set());
    progress('running', entries.length, conflicts, entries.length);
    return { outcome: 'migrated', entries, sourceGuards, mappingGuards, destinationInodes };
}

/** Verify the entire source tree and every recorded destination independently of the copy attempts. */
export async function verifyLegacyProfile(context: ProfileMigrationContext, plan: ProfileMigrationPlan) {
    const { fs, sourceRoot, progress } = context;
    if (plan.outcome === 'source-absent') {
        progress('verifying', 0, 0, 0);
        if (await statIfPresent(fs, sourceRoot)) throw new Error('Legacy profile appeared during migration. Retry is required.');
        return { ...plan, entries: [], guards: plan.sourceGuards };
    }

    const children = new Map<string, Set<string>>();
    const conflicts = plan.entries.filter(entry => entry.conflict).length;
    for (const entry of plan.entries) {
        const parent = path.dirname(entry.source);
        const names = children.get(parent) ?? new Set<string>();
        names.add(path.basename(entry.source));
        children.set(parent, names);
    }
    const verified: (ProfileMigrationEntry & { verified: true })[] = [];
    const sourceVersions = new Map(plan.sourceGuards.map(guard => [guard.path, guard]));
    const guards = [...plan.sourceGuards, ...plan.mappingGuards];
    progress('verifying', 0, conflicts, plan.entries.length);
    for (const entry of plan.entries) {
        const original = await fs.stat(entry.source) as Stats;
        const destination = await fs.stat(entry.destination) as Stats;
        const expected = sourceVersions.get(entry.source);
        const originalType = original.isDirectory() ? 'directory' : 'file';
        const destinationType = destination.isDirectory() ? 'directory' : 'file';
        if (!expected || 'missing' in expected || original.ino !== expected.inode || original.revision !== expected.revision ||
            originalType !== entry.type || destinationType !== entry.type || destination.ino !== plan.destinationInodes.get(entry.destination) || original.size !== entry.sourceMetadata.size ||
            !sameTimestamps(original, entry.sourceMetadata)) {
            throw new Error(`Profile entry changed during migration: ${entry.source}`);
        }
        guards.push(versionOf(entry.destination, destination));
        if (entry.type === 'directory') {
            const actualNames = await fs.readdir(entry.source) as string[];
            const expectedNames = children.get(entry.source) ?? new Set<string>();
            if (actualNames.length !== expectedNames.size || actualNames.some(name => !expectedNames.has(name))) {
                throw new Error(`Profile directory changed during migration: ${entry.source}`);
            }
        } else {
            const originalData = await fs.readFile(entry.source, { noatime: true });
            const destinationData = await fs.readFile(entry.destination, { noatime: true });
            if (originalData.length !== original.size || destinationData.length !== destination.size || !await equalBytes(originalData, destinationData)) {
                throw new Error(`Profile file verification failed: ${entry.source} -> ${entry.destination}`);
            }
        }
        const metadataPreserved = sameTimestamps(destination, entry.sourceMetadata);
        if (entry.metadataPreserved && !metadataPreserved) {
            throw new Error(`Profile metadata verification failed: ${entry.destination}`);
        }
        verified.push({ ...entry, metadataPreserved, verified: true });
        progress('verifying', verified.length, conflicts, plan.entries.length);
        if (verified.length % 64 === 0) {
            await new Promise<void>(resolve => setTimeout(resolve, 0));
        }
    }
    progress('verifying', verified.length, conflicts, plan.entries.length);
    return { ...plan, entries: verified, guards };
}
