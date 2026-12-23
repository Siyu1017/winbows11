export const PACKAGE_SCHEMA_VERSION = 1;
export const PACKAGE_INDEX_SCHEMA_VERSION = 1;

export const SYSTEM_PACKAGE_PREFIX = "Microhard.Winbows.";
export const STORE_PACKAGE_NAME = "Microhard.Winbows.MicrohardStore";
export const FILE_EXPLORER_PACKAGE_NAME = "Microhard.Winbows.FileExplorer";
export const COMMAND_PROMPT_PACKAGE_NAME = "Microhard.Winbows.CommandPrompt";
export const REQUIRED_SYSTEM_PACKAGE_NAMES = Object.freeze([
    STORE_PACKAGE_NAME,
    FILE_EXPLORER_PACKAGE_NAME,
    COMMAND_PROMPT_PACKAGE_NAME
]);

export const PACKAGE_NAME_RE = /^[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z][A-Za-z0-9_-]*){0,2}$/;

/** Namespace classification only. Official release authorization requires the signed catalog. */
export function isSystemPackage(name) {
    return typeof name === "string" && name.startsWith(SYSTEM_PACKAGE_PREFIX) && PACKAGE_NAME_RE.test(name);
}

export const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
export const SHA256_RE = /^[a-f0-9]{64}$/;
export const COMMAND_RE = /^[a-z][a-z0-9_-]*$/;
export const PROTOCOL_RE = /^[a-z][a-z0-9+.-]*$/;
const FILE_EXTENSION_RE = /^\.[a-z0-9][a-z0-9._+-]*$/;

export const PACKAGE_TYPES = new Set([
    "gui-app",
    "cli-app"
]);
