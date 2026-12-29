// Dedicated release catalog trust root. The corresponding private key is kept outside Git.
export const OFFICIAL_SYSTEM_CATALOG_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAcnxmyrJOuZmqmQN2L6iCSKZfd6Kl8AEeOlMEEEAfGEI=
-----END PUBLIC KEY-----`;
// Forks replace this value with their own public PEM. Keep the official pin intact.
export const SYSTEM_CATALOG_PUBLIC_KEY = OFFICIAL_SYSTEM_CATALOG_PUBLIC_KEY;
