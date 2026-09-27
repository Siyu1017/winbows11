import { getScheme } from "./shell/shellUtils.js";
import fsUtils from "../fs/path.ts";

export const DEFAULT_APP_ICON = 'C:/Winbows/System32/icons/files/program.ico';

function generateAppSeed(appName, basePath, entryScript) {
    const nAppName = getScheme(appName);
    const nBasePath = fsUtils.normalize(basePath || '');
    const nEntryScript = fsUtils.normalize(entryScript || '');

    if (nAppName) {
        return nBasePath ? `${nAppName}|${nBasePath}` : nAppName;
    }
    if (nBasePath) return nBasePath;
    if (nEntryScript) return nEntryScript;
    return 'tmp-' + Math.random().toString(36).slice(2, 10);
}

function simpleHash(str) {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
        hash = (hash << 5) - hash + str.charCodeAt(i);
        hash |= 0;
    }
    return 'app-' + Math.abs(hash).toString(36);
}

/**
 * Generates a stable identifier for a window/process that isn't backed by a
 * catalog package (e.g. an ad-hoc script), so it can still be grouped under
 * a single taskbar icon.
 */
export function generateAppId(appName, basePath, entryScript) {
    return simpleHash(generateAppSeed(appName, basePath, entryScript));
}

/**
 * Builds the minimal taskbar-icon profile for a window/process that has no
 * corresponding entry in the application catalog.
 */
export function generateAppProfile(appName, basePath, entryScript) {
    return {
        appId: generateAppId(appName, basePath, entryScript),
        type: 'app',
        icon: DEFAULT_APP_ICON,
        basePath,
        entryScript,
        appName
    };
}
