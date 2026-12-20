/// <reference path="./eventEmitter.d.ts" />
/// <reference path="./stdio.d.ts" />

interface WRTUserAccount {
    readonly id: string;
    readonly username: string;
    readonly displayName: string;
    readonly profilePath: string;
}

interface WRTKnownFolders {
    readonly UserProfile: string;
    readonly Desktop: string;
    readonly Documents: string;
    readonly Downloads: string;
    readonly Pictures: string;
    readonly Music: string;
    readonly Videos: string;
    readonly AppData: string;
    readonly LocalAppData: string;
    readonly Temp: string;
}

declare class Process extends EventEmitter {
    constructor(options?: {
        cwd?: string; name?: string; ppid?: number; type?: 'cli' | 'gui';
        isTTY?: boolean | Partial<Record<'stdin' | 'stdout' | 'stderr', boolean>>;
        user?: WRTUserAccount;
        env?: { [key: string]: string | undefined };
        stdin?: stdio.InputStream; stdout?: stdio.OutputStream; stderr?: stdio.OutputStream;
    });

    readonly pid: number;
    readonly ppid: number;
    readonly alive: boolean;
    readonly state: 'running' | 'stopped' | 'exiting' | 'exited' | 'killed';
    readonly startedAt: number;

    env: { [key: string]: string | undefined; };
    readonly type: 'cli' | 'gui';
    readonly user: WRTUserAccount & {
        /** @deprecated Use profilePath instead. */
        readonly profile: string;
    };
    /** Configured profile directories for this process's account. */
    readonly knownFolders: WRTKnownFolders;
    exitCode: number | null | undefined;
    arch: string;
    version: string;
    argv0: string;
    argv: string[];
    args: { [key: string]: unknown; };
    platform: 'win32';
    title: string;
    name: string;
    execPath: string;
    execArgv: string[];

    stderr: stdio.OutputStream;
    stdin: stdio.InputStream;
    stdout: stdio.OutputStream;

    nextTick(callback: () => void): void;
    exit(code?: number): Promise<void>;
    signal(signal: 'SIGINT' | 'SIGKILL' | 'SIGTERM' | 'SIGSTOP' | 'SIGCONT'): boolean;
    kill(pid: number, signal?: string | number): boolean;
    abort(): void;
    chdir(dir: string): void;
    cwd(): string;
    emitWarning(warning: string | Error, type?: string | any, code?: string, ctor?: Function): void;
    toJSON(): Record<string, unknown>;
}
