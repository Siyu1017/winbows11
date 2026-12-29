import type { NodeFS } from '../fs/nodeFs';
import type { InodeTimestamps, FileVersionGuard } from '../fs/core/types';
import path from '../fs/path';
import { randomUUID } from '../../shared/crypto/random';
import { defaultUser, getCurrentUser, getKnownFolders, type UserAccount } from './userProfile';
import { migrateLegacyProfile, verifyLegacyProfile, LEGACY_PROFILE_ROOT, candidateIndex } from './legacyProfileMigration';
import { PROFILE_MIGRATION_ROOT, getProfileMigrationDirectory, readMigrationJSON, readVersionedMigrationJSON, readLegacyImportReceipt } from './profileMigrationStorage';
import { isCanonicalVolumePath, withinProfilePath as within } from './profilePaths';

export interface ProfileMigrationEntry {
    source: string;
    destination: string;
    type: 'file' | 'directory';
    disposition: 'copied' | 'reused' | 'created' | 'merged';
    conflict: boolean;
    sourceMetadata: InodeTimestamps & { size: number };
    metadataPreserved: boolean;
}

export interface ProfileMigrationPlan {
    outcome: 'migrated' | 'source-absent';
    entries: ProfileMigrationEntry[];
    sourceGuards: FileVersionGuard[];
    mappingGuards: FileVersionGuard[];
    destinationInodes: Map<string, number>;
}

interface VerifiedProfileMigration extends ProfileMigrationPlan {
    entries: (ProfileMigrationEntry & { verified: true })[];
    guards: FileVersionGuard[];
}

export type ProfileMigrationStatus = {
    version: number;
    migration: string;
    status: 'running' | 'verifying' | 'completed' | 'already-completed' | 'failed' | 'not-applicable';
    processed?: number;
    total?: number;
    conflicts?: number;
    outcome?: ProfileMigrationPlan['outcome'];
    recovering?: boolean;
};

export interface ProfileMigrationContext {
    fs: NodeFS;
    user: Readonly<UserAccount>;
    sourceRoot: string;
    destinationRoot: string;
    checkpointDirectory: string;
    guards: readonly FileVersionGuard[];
    progress: (phase: 'running' | 'verifying', processed: number, conflicts: number, total?: number) => void;
}

interface ProfileMigration {
    version: number;
    id: string;
    sourceRoot: string;
    appliesTo(user: Readonly<UserAccount>): boolean;
    migrate(context: ProfileMigrationContext): Promise<ProfileMigrationPlan>;
    verify(context: ProfileMigrationContext, plan: ProfileMigrationPlan): Promise<VerifiedProfileMigration>;
}

// Register new, ordered migrations here. Keep released versions immutable.
const migrations: readonly ProfileMigration[] = [
    {
        version: 1,
        id: 'legacy-profile',
        sourceRoot: LEGACY_PROFILE_ROOT,
        appliesTo: user => user.id === defaultUser.id,
        migrate: migrateLegacyProfile,
        verify: verifyLegacyProfile
    }
];

export const PROFILE_RECORD_SCHEMA_VERSION = 1;

type MigrationIdentity = {
    schemaVersion: number;
    version: number;
    migration: string;
    accountId: string;
    sourceRoot: string;
    destinationRoot: string;
};

type SchemaUpgrade = (record: Record<string, unknown>) => Record<string, unknown>;
// The execution version is independent of the on-disk schema. Register each
// explicitly supported old schema conversion here when the schema evolves.
const recordSchemaUpgrades: ReadonlyMap<number, SchemaUpgrade> = new Map();

export function upgradeProfileRecordSchema(value: unknown, current = PROFILE_RECORD_SCHEMA_VERSION,
    upgrades = recordSchemaUpgrades): unknown {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'schemaVersion')) return value;
    let record = value as Record<string, unknown>;
    while (record.schemaVersion !== current) {
        const version = record.schemaVersion;
        const upgrade = typeof version === 'number' && Number.isSafeInteger(version) && version < current ? upgrades.get(version) : undefined;
        if (!upgrade) throw new Error(`Unsupported profile migration record schema: ${String(version)}`);
        const next = upgrade(record);
        if (next.schemaVersion !== (version as number) + 1) throw new Error('Invalid profile migration schema upgrade.');
        record = next;
    }
    return record;
}

function isCompleted(value: unknown, identity: MigrationIdentity): value is MigrationIdentity & { outcome: ProfileMigrationPlan['outcome']; entries: VerifiedProfileMigration['entries'] } & {
    status: 'completed'; completedAt: number; legacyImportId?: string | null;
} {
    if (!value || typeof value !== 'object') return false;
    const record = value as Record<string, unknown>;
    if (Object.entries(identity).some(([key, expected]) => record[key] !== expected) ||
        record.status !== 'completed' || typeof record.completedAt !== 'number' || !Number.isFinite(record.completedAt) || record.completedAt < 0 ||
        typeof record.startedAt !== 'number' || !Number.isFinite(record.startedAt) || record.startedAt < 0 ||
        (record.elapsedMs !== undefined && (typeof record.elapsedMs !== 'number' || !Number.isFinite(record.elapsedMs) || record.elapsedMs < 0)) ||
        (record.legacyImportId != null && (typeof record.legacyImportId !== 'string' || !record.legacyImportId)) ||
        !Array.isArray(record.entries) || record.entryCount !== record.entries.length || !Number.isSafeInteger(record.entryCount)) return false;
    const files = record.entries.filter(entry => entry?.type === 'file').length;
    if ((record.fileCount !== undefined && record.fileCount !== files) ||
        (record.directoryCount !== undefined && record.directoryCount !== record.entries.length - files)) return false;
    // Historical schema-1 records have only entryCount. Current records include
    // both per-type counts and the import lifecycle identity.
    if (Object.hasOwn(record, 'legacyImportId') && (record.fileCount !== files ||
        record.directoryCount !== record.entries.length - files || typeof record.elapsedMs !== 'number')) return false;
    if (record.outcome === 'source-absent') return record.entries.length === 0;
    if (record.outcome !== 'migrated') return false;
    const sources = new Map<string, ProfileMigrationEntry>();
    const destinations = new Set<string>();
    for (const entry of record.entries) {
        if (!entry || entry.verified !== true || !within(identity.sourceRoot, entry.source) ||
            !within(identity.destinationRoot, entry.destination) || sources.has(entry.source) || destinations.has(entry.destination) ||
            (entry.type !== 'file' && entry.type !== 'directory') ||
            !(entry.type === 'file' ? ['copied', 'reused'] : ['created', 'merged']).includes(entry.disposition) ||
            typeof entry.metadataPreserved !== 'boolean' || typeof entry.conflict !== 'boolean' ||
            entry.conflict !== (entry.destination !== `${identity.destinationRoot}${entry.source.slice(identity.sourceRoot.length)}`) ||
            !entry.sourceMetadata || !Number.isSafeInteger(entry.sourceMetadata.size) || entry.sourceMetadata.size < 0 ||
            (entry.type === 'directory' && entry.sourceMetadata.size !== 0) ||
            !['atime', 'mtime', 'ctime', 'btime'].every(key => Number.isFinite(entry.sourceMetadata[key]) && entry.sourceMetadata[key] >= 0)) {
            return false;
        }
        sources.set(entry.source, entry);
        destinations.add(entry.destination);
    }
    const root = sources.get(identity.sourceRoot);
    if (!root || root.type !== 'directory' || root.destination !== identity.destinationRoot) return false;
    for (const entry of sources.values()) {
        if (entry === root) continue;
        const parent = sources.get(path.dirname(entry.source));
        if (!parent || parent.type !== 'directory' || path.dirname(entry.destination) !== parent.destination ||
            candidateIndex(path.basename(entry.source), path.basename(entry.destination), entry.type === 'directory') === null) return false;
    }
    return true;
}

async function executeMigrations(fs: NodeFS, user: Readonly<UserAccount>, onStatus: (status: ProfileMigrationStatus) => void) {
    let previousVersion = 0;
    for (const migration of migrations) {
        if (!Number.isSafeInteger(migration.version) || migration.version <= previousVersion) {
            throw new Error('Profile migrations must be registered in increasing version order.');
        }
        previousVersion = migration.version;
        const report = (status: Omit<ProfileMigrationStatus, 'version' | 'migration'>) =>
            onStatus({ version: migration.version, migration: migration.id, ...status });
        if (!migration.appliesTo(user)) {
            report({ status: 'not-applicable' });
            continue;
        }
        const destinationRoot = getKnownFolders(user).UserProfile;
        const sourceRoot = migration.sourceRoot;
        if (!isCanonicalVolumePath(user.profilePath) || !isCanonicalVolumePath(destinationRoot) || within(sourceRoot, destinationRoot) || within(destinationRoot, sourceRoot) ||
            within(PROFILE_MIGRATION_ROOT, destinationRoot) || within(destinationRoot, PROFILE_MIGRATION_ROOT)) {
            throw new Error('Profile migration source, destination and migration storage must be separate directories.');
        }
        const directory = getProfileMigrationDirectory(user, migration.version, migration.id);
        const filename = path.join(directory, 'record.json');
        const identity: MigrationIdentity = {
            schemaVersion: PROFILE_RECORD_SCHEMA_VERSION, version: migration.version, migration: migration.id, accountId: user.id, sourceRoot, destinationRoot
        };
        let runningGuard: FileVersionGuard | undefined;
        const startedAt = Date.now();
        const started = performance.now();
        let processed = 0;
        let conflicts = 0;
        try {
            const previous = await readVersionedMigrationJSON(fs, filename);
            const decoded = upgradeProfileRecordSchema(previous.value);
            const importState = await readLegacyImportReceipt(fs);
            if (importState.receipt && importState.receipt.status !== 'completed') throw new Error('Legacy storage import is not complete. Profile migration must wait.');
            const legacyImportId = importState.receipt?.id ?? null;
            if (isCompleted(decoded, identity) && (decoded.legacyImportId ?? null) === legacyImportId) {
                if (decoded !== previous.value) await fs.writeFile(filename, JSON.stringify(decoded), { expectedVersions: [previous.guard, importState.guard] });
                report({ status: 'already-completed', outcome: decoded.outcome });
                continue;
            }
            await fs.mkdir(directory, { recursive: true });
            const runId = randomUUID();
            await fs.writeFile(filename, JSON.stringify({ ...identity, legacyImportId, status: 'running', startedAt, runId }),
                { expectedVersions: [previous.guard, importState.guard] });
            const running = await readVersionedMigrationJSON(fs, filename);
            if ((running.value as { runId?: string } | null)?.runId !== runId) throw new Error('Profile migration was claimed by another runtime.');
            runningGuard = running.guard;
            report({ status: 'running', processed, conflicts, recovering: previous.exists });
            let publishedPhase: ProfileMigrationStatus['status'] = 'running';
            const context: ProfileMigrationContext = {
                fs, user, sourceRoot, destinationRoot, checkpointDirectory: path.join(directory, 'directories'),
                guards: [runningGuard, importState.guard],
                progress: (phase, count, conflictCount, total) => {
                    processed = count;
                    conflicts = conflictCount;
                    if (phase !== publishedPhase || count % 64 === 0 || total === count) {
                        publishedPhase = phase;
                        report({ status: phase, processed, conflicts, total });
                    }
                }
            };
            const plan = await migration.migrate(context);
            const verified = await migration.verify(context, plan);
            const fileCount = verified.entries.filter(entry => entry.type === 'file').length;
            const record = { ...identity, legacyImportId, outcome: verified.outcome, entries: verified.entries, status: 'completed', startedAt,
                completedAt: Date.now(), elapsedMs: performance.now() - started, entryCount: verified.entries.length, fileCount, directoryCount: verified.entries.length - fileCount };
            if (!isCompleted(record, identity)) throw new Error('Profile migration did not produce a complete verified record.');
            // All source and destination inode versions, the importer receipt,
            // and the execution claim are checked in the record-write transaction.
            await fs.writeFile(filename, JSON.stringify(record), { expectedVersions: [...context.guards, ...verified.guards] });
            const persisted = await readMigrationJSON(fs, filename);
            if (!isCompleted(persisted.value, identity) || JSON.stringify(persisted.value) !== JSON.stringify(record)) {
                throw new Error('Profile migration completion record could not be verified.');
            }
            report({ status: 'completed', outcome: verified.outcome, processed: verified.entries.length, conflicts });
        } catch (error) {
            report({ status: 'failed', processed, conflicts });
            // Record failed attempts only after the migration record location was established.
            if (runningGuard) {
                try {
                    await fs.writeFile(filename, JSON.stringify({ ...identity, status: 'failed', startedAt, processed, conflicts,
                        error: error instanceof Error ? error.message : String(error) }), { expectedVersions: [runningGuard] });
                } catch (recordError) {
                    if ((recordError as { code?: string })?.code === 'EBUSY') throw error;
                    throw new AggregateError([error, recordError], 'Profile migration failed and its failure record could not be saved.');
                }
            }
            throw error;
        }
    }
}

let queue: Promise<unknown> = Promise.resolve();

/** Serialize profile migrations within this runtime and, where supported, across browser tabs. */
export function withProfileMigrationLock(run: () => Promise<void>) {
    const task = queue.then(async () => {
        if (globalThis.navigator?.locks) await navigator.locks.request('winbows-user-profile-migration', run);
        else await run();
    });
    queue = task.catch(() => undefined);
    return task;
}

export function runProfileMigrations(fs: NodeFS, user: Readonly<UserAccount> = getCurrentUser(), onStatus: (status: ProfileMigrationStatus) => void = () => {}) {
    return withProfileMigrationLock(() => executeMigrations(fs, user, onStatus));
}
