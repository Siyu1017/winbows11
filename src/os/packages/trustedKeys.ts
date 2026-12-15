import type { TrustedPackageKey } from "./types";

export const TRUSTED_PACKAGE_KEYS = Object.freeze({
    "winbows-system-1": Object.freeze({
        role: "system",
        algorithm: "Ed25519",
        publicKeyPem: `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA1m7e2FMQ5l4WMXAJLnMHd9fiUfKcW3iWZMKUKGjIg7Q=
-----END PUBLIC KEY-----`
    })
}) satisfies Readonly<Record<string, TrustedPackageKey>>;
