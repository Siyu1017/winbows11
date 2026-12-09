declare const __BUILD_ID__: string;
declare const __VERSION__: string;
declare const __MODE__: 'development' | 'production';

const SystemInformation = Object.freeze({
    buildId: __BUILD_ID__,
    localBuildId: localStorage.getItem('WINBOWS_BUILD_ID') || 'UNKNOWN',
    version: __VERSION__,
    mode: __MODE__,
    startTime: Date.now()
});

export default SystemInformation;