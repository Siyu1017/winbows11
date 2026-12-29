import type { NodeFS, Stats } from '../fs/nodeFs';
import type { FileVersionGuard } from '../fs/core/types';
import path from '../fs/path';
import { randomUUID } from '../../shared/crypto/random';
import type { UserAccount } from './userProfile';

export const PROFILE_MIGRATION_ROOT = 'C:/ProgramData/Winbows/UserProfileMigrations';
const IMPORT_RECEIPT = path.join(PROFILE_MIGRATION_ROOT, 'legacy-import.json');

export function versionOf(filename: string, stat: Stats): FileVersionGuard {
    return { path: filename, inode: stat.ino, revision: stat.revision };
}

export function getProfileMigrationDirectory(user: Readonly<UserAccount>, version: number, id: string) {
    return path.join(PROFILE_MIGRATION_ROOT, `account-${encodeURIComponent(user.id)}`, `v${version}-${id}`);
}

/** Missing or malformed records can be reconstructed from actual filesystem contents. */
export async function readMigrationJSON(fs: NodeFS, filename: string): Promise<{ exists: boolean; value: unknown }> {
    let content: string;
    try {
        content = await fs.readFile(filename, { encoding: 'utf8', noatime: true });
    } catch (error) {
        if ((error as { code?: string })?.code === 'ENOENT') return { exists: false, value: null };
        throw error;
    }
    try {
        return { exists: true, value: JSON.parse(content) };
    } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        return { exists: true, value: null };
    }
}

/** Read a record and retain the exact inode version for the next conditional write. */
export async function readVersionedMigrationJSON(fs: NodeFS, filename: string) {
    let stat: Stats;
    try { stat = await fs.stat(filename) as Stats; }
    catch (error) {
        if ((error as { code?: string })?.code === 'ENOENT') return { exists: false, value: null, guard: { path: filename, missing: true } as FileVersionGuard };
        throw error;
    }
    const record = await readMigrationJSON(fs, filename);
    const after = await fs.stat(filename) as Stats;
    if (!record.exists || after.ino !== stat.ino || after.revision !== stat.revision) throw new Error(`Migration record changed while being read: ${filename}`);
    return { ...record, guard: versionOf(filename, stat) };
}

type ImportReceipt = { schemaVersion: 1; id: string; status: 'pending' | 'verified' | 'completed' };

export async function readLegacyImportReceipt(fs: NodeFS) {
    const { exists, value, guard } = await readVersionedMigrationJSON(fs, IMPORT_RECEIPT);
    if (!exists) return { receipt: null, guard };
    const receipt = value as ImportReceipt | null;
    if (!receipt || receipt.schemaVersion !== 1 || typeof receipt.id !== 'string' || !receipt.id ||
        !['pending', 'verified', 'completed'].includes(receipt.status)) throw new Error('Invalid or unsupported legacy import receipt.');
    return { receipt, guard };
}

export async function beginLegacyImport(fs: NodeFS) {
    await fs.mkdir(PROFILE_MIGRATION_ROOT, { recursive: true });
    const { guard } = await readLegacyImportReceipt(fs);
    const receipt: ImportReceipt = { schemaVersion: 1, id: randomUUID(), status: 'pending' };
    await fs.writeFile(IMPORT_RECEIPT, JSON.stringify(receipt), { expectedVersions: [guard] });
    const written = await readLegacyImportReceipt(fs);
    if (written.receipt?.id !== receipt.id || written.receipt.status !== 'pending') throw new Error('Legacy import receipt changed before import.');
    return { id: receipt.id, guard: written.guard };
}

export async function markLegacyImport(fs: NodeFS, id: string, status: 'verified' | 'completed') {
    const { receipt, guard } = await readLegacyImportReceipt(fs);
    if (!receipt || receipt.id !== id) throw new Error('Legacy import receipt changed during import.');
    if (receipt.status === status) return;
    if (receipt.status === 'completed' || (status === 'completed' && receipt.status !== 'verified')) throw new Error('Invalid legacy import state transition.');
    await fs.writeFile(IMPORT_RECEIPT, JSON.stringify({ ...receipt, status }), { expectedVersions: [guard] });
}

/** Only confirmed inactive legacy storage can close an interrupted verified import. */
export async function finishVerifiedLegacyImport(fs: NodeFS) {
    const { receipt } = await readLegacyImportReceipt(fs);
    if (receipt?.status === 'verified') await markLegacyImport(fs, receipt.id, 'completed');
}
