import type { TrustedPackageKey } from "./types";
import { SYSTEM_PACKAGE_KEY_ID, SYSTEM_PACKAGE_PUBLIC_KEY } from "../../shared/packages/system-key.js";

export const TRUSTED_PACKAGE_KEYS = Object.freeze({
    [SYSTEM_PACKAGE_KEY_ID]: Object.freeze({
        role: "system",
        algorithm: "Ed25519",
        publicKeyPem: SYSTEM_PACKAGE_PUBLIC_KEY
    })
}) satisfies Readonly<Record<string, TrustedPackageKey>>;
