/// <reference path="../../internal/stdio.d.ts" />
/// <reference path="../../internal/eventEmitter.d.ts" />

/**
 * Represents a shell instance in WRT
 */
declare class ShellInstance extends EventEmitter {
    constructor(process: Process, options?: { isTTY?: boolean; killOnDispose?: boolean });

    /**
     * Disk (e.g. C:/, D:/, etc.)
     */
    root: string;

    /**
     * Current working directory (without disk letter)
     */
    pwd: string;
    env: { [key: string]: string; };
    stdin: stdio.InputStream;
    stdout: stdio.OutputStream;
    stderr: stdio.OutputStream;
    active: boolean;
    id: string;
    readonly foregroundProcess: Process | null;
    readonly lastExitCode: number;

    write(data: string): void;
    input(promptText: string, type?: string, streams?: { stdin: stdio.InputStream; stdout: stdio.OutputStream }): Promise<string>;
    execCommand(command: string, options?: { waitForExit?: boolean }): Promise<any>;
    /** Open a file with its containing directory as the default working directory. */
    launchFile(filename: string, options?: { cwd?: string; waitForExit?: boolean }): Promise<any>;
    getPwd(): string;
    setCwd(directory: string): void;
    setEnv(key: string, value: string): void;
    unsetEnv(key: string): void;
    getEnv(key: string): string | undefined;
    getAllEnv(): { [key: string]: string; };
    dispose(code?: number): Promise<void>;
}
