import { getKnownFolders, type UserAccount } from './userProfile';

export function generateEnv(user: Readonly<UserAccount>) {
    const folders = getKnownFolders(user);
    const systemRoot = 'C:/Winbows';
    return {
        OS: 'Winbows_NT',
        SystemDrive: 'C:',
        SystemRoot: systemRoot,
        windir: systemRoot,
        ProgramData: 'C:/ProgramData',
        USERNAME: user.username,
        USERPROFILE: folders.UserProfile,
        HOMEDRIVE: folders.UserProfile.slice(0, 2),
        HOMEPATH: folders.UserProfile.slice(2),
        APPDATA: folders.AppData,
        LOCALAPPDATA: folders.LocalAppData,
        TEMP: folders.Temp,
        TMP: folders.Temp,
        PATH: [`${systemRoot}/System32`, systemRoot].join(';'),
        PATHEXT: ['.WRT', '.WBSF'].join(';')
    };
}

export type ProcessEnvironment = ReturnType<typeof generateEnv>;
