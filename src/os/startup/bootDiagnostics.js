import { WinbowsDebugLog, setDiagnosticState } from '../runtime/debugLog.js';

let stage = null;

export function currentBootStage() {
    return stage;
}

export async function bootStage(name, run) {
    const start = performance.now();
    stage = name;
    setDiagnosticState('boot', { stage, status: 'started' });
    const record = (status, error) => {
        const details = { event: 'boot-stage', stage: name, status };
        if (status !== 'started') details.durationMs = Math.round(performance.now() - start);
        WinbowsDebugLog.append({
            module: 'Boot', level: status === 'failed' ? 'error' : 'info',
            args: status === 'failed' ? [details, error] : [details]
        });
        setDiagnosticState('boot', details);
    };
    record('started');
    try {
        const result = await run();
        record('completed');
        stage = null;
        return result;
    } catch (error) {
        record('failed', error);
        throw error;
    }
}
