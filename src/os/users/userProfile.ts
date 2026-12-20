import path from '../fs/path';
import type { NodeFS } from '../fs/nodeFs';
import { isCanonicalVolumePath, withinProfilePath } from './profilePaths';

export interface UserAccount {
    readonly id: string;
    username: string;
    displayName: string;
    readonly profilePath: string;
}

export const defaultUser: Readonly<UserAccount> = Object.freeze({
    id: '151d930a-20c1-4c23-93e2-f5896cb4ab77',
    username: 'Admin',
    displayName: 'Admin',
    profilePath: 'C:/Users/Admin'
});

/** Winbows currently has one signed-in account. */
export function getCurrentUser(): Readonly<UserAccount> {
    return defaultUser;
}

export function getKnownFolders(user: Readonly<UserAccount> = getCurrentUser()) {
    const profile = path.normalize(user.profilePath);
    if (!/^[A-Z]:\/.+/.test(profile)) {
        throw new TypeError(`Invalid user profile path: ${user.profilePath}`);
    }

    const localAppData = path.join(profile, 'AppData/Local');
    return Object.freeze({
        UserProfile: profile,
        Desktop: path.join(profile, 'Desktop'),
        Documents: path.join(profile, 'Documents'),
        Downloads: path.join(profile, 'Downloads'),
        Pictures: path.join(profile, 'Pictures'),
        Music: path.join(profile, 'Music'),
        Videos: path.join(profile, 'Videos'),
        AppData: path.join(profile, 'AppData/Roaming'),
        LocalAppData: localAppData,
        Temp: path.join(localAppData, 'Temp')
    });
}

export type KnownFolders = ReturnType<typeof getKnownFolders>;

/** Prepare the profile before starting the kernel, without changing existing files. */
export async function initializeUserProfile(fs: Pick<NodeFS, 'mkdir'>, user: Readonly<UserAccount> = getCurrentUser()) {
    const folders = getKnownFolders(user);
    // Creating the leaves recursively also creates the profile and AppData parents.
    for (const directory of [folders.Desktop, folders.Documents, folders.Downloads,
        folders.Pictures, folders.Music, folders.Videos, folders.AppData, folders.Temp]) {
        await fs.mkdir(directory, { recursive: true });
    }
}

/** public/User contains installation resources, whose destination is the configured profile. */
export function resolveBundledProfilePath(resourcePath: string, user: Readonly<UserAccount> = getCurrentUser()): string | null {
    const prefix = 'C:/User/';
    if (!resourcePath.startsWith(prefix)) return null;
    const relative = resourcePath.slice(prefix.length);
    if (!relative || !isCanonicalVolumePath(resourcePath)) {
        throw new TypeError(`Invalid bundled profile resource: ${resourcePath}`);
    }
    const root = getKnownFolders(user).UserProfile;
    const destination = path.join(root, relative);
    if (!withinProfilePath(root, destination)) throw new TypeError(`Invalid bundled profile destination: ${resourcePath}`);
    return destination;
}
