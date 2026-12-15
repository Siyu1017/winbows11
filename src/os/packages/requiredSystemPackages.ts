import { STORE_PACKAGE_NAME } from "../../shared/packages/constants";

export const FILE_EXPLORER_PACKAGE_NAME = "Microhard.Winbows.FileExplorer";
export const COMMAND_PROMPT_PACKAGE_NAME = "Microhard.Winbows.CommandPrompt";

const requiredPackages = new Set([
    STORE_PACKAGE_NAME,
    FILE_EXPLORER_PACKAGE_NAME,
    COMMAND_PROMPT_PACKAGE_NAME
]);

export function isRequiredSystemPackage(name: string): boolean {
    return requiredPackages.has(name);
}
