declare const __BUILD_ID__: string;
declare const __VERSION__: string;
declare const __MODE__: 'development' | 'production';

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
    localBuildId: readLocalBuildId(),
    version: __VERSION__,
    mode: __MODE__,
    startTime: Date.now()
});

export default SystemInformation;
