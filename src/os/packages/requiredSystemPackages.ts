import { REQUIRED_SYSTEM_PACKAGE_NAMES } from "../../shared/packages/constants";
export { FILE_EXPLORER_PACKAGE_NAME, COMMAND_PROMPT_PACKAGE_NAME } from "../../shared/packages/constants";

export function isRequiredSystemPackage(name: string): boolean {
    return REQUIRED_SYSTEM_PACKAGE_NAMES.includes(name);
}
