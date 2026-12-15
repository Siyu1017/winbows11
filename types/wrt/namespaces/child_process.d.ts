/// <reference path="../internal/process.d.ts" />

/** WRT child processes run WRT scripts; host shells and Node IPC are unavailable. */
declare namespace child_process {
    type Signal = 'SIGINT' | 'SIGKILL' | 'SIGTERM' | 'SIGSTOP' | 'SIGCONT';
    type StdioMode = 'pipe' | 'ignore' | 'inherit';
    interface SpawnOptions {
        cwd?: string;
        env?: Record<string, string | undefined>;
        stdio?: StdioMode | Array<StdioMode | number | null | undefined>;
        shell?: boolean | string;
    }
    type ExecCallback = (error: Error | null, stdout: string, stderr: string) => void;
    class ChildProcess extends EventEmitter {
        connected: boolean;
        signalCode: Signal | null;
        exitCode: number | null;
        killed: boolean;
        pid: number | undefined;
        spawnfile: string | null;
        spawnargs: string[];
        stdin: stdio.InputStream | null;
        stdout: stdio.OutputStream | null;
        stderr: stdio.OutputStream | null;
        kill(signal?: Signal | number): boolean;
    }
    function spawn(file: string, args?: string[], options?: SpawnOptions): ChildProcess;
    function spawn(file: string, options?: SpawnOptions): ChildProcess;
    function fork(modulePath: string, args?: string[], options?: SpawnOptions): ChildProcess;
    function fork(modulePath: string, options?: SpawnOptions): ChildProcess;
    function exec(command: string, callback?: ExecCallback): ChildProcess;
    function exec(command: string, options: SpawnOptions, callback?: ExecCallback): ChildProcess;
    function execFile(file: string, callback?: ExecCallback): ChildProcess;
    function execFile(file: string, options: SpawnOptions, callback?: ExecCallback): ChildProcess;
    function execFile(file: string, args: string[], callback?: ExecCallback): ChildProcess;
    function execFile(file: string, args: string[], options: SpawnOptions, callback?: ExecCallback): ChildProcess;
}
