declare const __BUILD_ID__: string;
declare const __VERSION__: string;
declare const __MODE__: 'development' | 'production';
declare const __CATALOG_RELEASE_SEQUENCE__: number | null;
declare const __CATALOG_FINGERPRINT__: string | null;
declare const __CATALOG_SHA256__: string | null;
declare const __WINBOWS_SYSTEM_KEY_FINGERPRINT__: string;
declare const __WINBOWS_CATALOG_KEY_FINGERPRINT__: string;

function readLocalBuildId(): string {
    try {
        const id = globalThis.localStorage.getItem('WINBOWS_BUILD_ID');
        return id && /^[a-f0-9]{16}$/i.test(id) ? id : 'UNKNOWN';
    } catch {
        return 'UNKNOWN';
    }
}

const SystemInformation = Object.freeze({
    buildId: __BUILD_ID__,
    catalogReleaseSequence: __CATALOG_RELEASE_SEQUENCE__,
    catalogFingerprint: __CATALOG_FINGERPRINT__,
    catalogSha256: __CATALOG_SHA256__,
    systemKeyFingerprint: __WINBOWS_SYSTEM_KEY_FINGERPRINT__,
    catalogKeyFingerprint: __WINBOWS_CATALOG_KEY_FINGERPRINT__,
    get localBuildId() { return readLocalBuildId(); },
    version: __VERSION__,
    mode: __MODE__,
    startTime: Date.now()
});

export default SystemInformation;
