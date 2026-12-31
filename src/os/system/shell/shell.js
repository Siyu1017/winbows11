import minimist from "minimist";
import fsUtils from "../../fs/path.ts";
import { getSystemFS } from "../../fs/systemFs.ts";
import { commandRegistry } from "./commandRegistry.js";
import stdio, { connectInput, connectOutput } from "../../lib/stdio.ts";
import { EventEmitter, randomID } from "../../../shared/utils.ts";
import { generateEnv } from "../../kernel/wrt/process.ts";
import { resolveWRTPath } from "../../kernel/wrt/wrtFileSource.ts";
import ModuleManager from "../../moduleManager.js";
import { COMMAND_PROMPT_PACKAGE_NAME } from "../../packages/requiredSystemPackages.ts";
import { CommandParseError, expandEnvironmentVariables, parseCommandLine } from './commandParser.js';
import { findExecutablePaths, resolveShellPath } from './shellUtils.js';

const _queue = new WeakMap();
const _queueRunning = new WeakMap();
const MAX_CAPTURE = 16 * 1024 * 1024;
const MAX_BATCH_DEPTH = 32;

export class ShellInstance extends EventEmitter {
    #foreground = null;
    #disconnect = new Set();

    constructor(process, {
        isTTY = false,
        killOnDispose = false
    } = {}) {
        super();

        // Initialize queue
        _queue.set(this, []);
        _queueRunning.set(this, false);

        const initialCwd = fsUtils.normalize(process.cwd());
        const { disk, path } = fsUtils.parsePath(initialCwd);

        this.process = process;
        this.root = (disk || 'C').toUpperCase() + ':/';
        this.pwd = fsUtils.toDirFormat(path);
        this.env = Object.assign(Object.create(null), process.env);
        this.isTTY = isTTY != false;
        this.killOnDispose = killOnDispose;
        const StreamInput = this.isTTY ? stdio.tty.InputStream : stdio.InputStream;
        const StreamOutput = this.isTTY ? stdio.tty.OutputStream : stdio.OutputStream;
        this.stdin = new StreamInput();
        this.stdout = new StreamOutput();
        this.stderr = new StreamOutput();
        this.stdinBuffer = '';
        this.active = true;
        this.lastExitCode = 0;
        this.fs = getSystemFS().fork(initialCwd);
        this.id = randomID(24);
        this.reservedEnvKeys = new Set(Object.keys(generateEnv(process.user)).map(key => key.toUpperCase()));
        this.reservedEnvKeys.delete('PATH');
        this.reservedEnvKeys.add('PWD');
        this.reservedEnvKeys.add('ERRORLEVEL');

        const onExit = code => this.dispose(code);
        this.process.on('exit', onExit);
        this.#disconnect.add(() => this.process.off('exit', onExit));

        // Define pwd
        Object.defineProperty(this.env, 'pwd', {
            get: () => this.getPwd(),
            set: (fullPath) => {
                this.setCwd(fullPath);
            },
            enumerable: true,
            configurable: true
        });

        this.stdout.on('clear', () => this._emit('clear'));
    }

    get foregroundProcess() {
        return this.#foreground?.alive ? this.#foreground : null;
    }

    /** Start the CLI handed to a dedicated terminal window. */
    runCLI(wrt) {
        return this.#runProgram(wrt, this, true).finished;
    }

    #runProgram(wrt, { stdin, stdout, stderr }, foreground) {
        const process = wrt.process;
        if (!this.active || !process.alive || (foreground && this.#foreground)) {
            throw new Error('Unable to start the program in this shell');
        }

        const disconnect = [
            connectOutput(process.stdout, stdout),
            connectOutput(process.stderr, stderr)
        ];
        // Terminal input belongs to the foreground command. A later pipeline
        // stage has its own finite input regardless of its foreground status.
        if (foreground || (wrt.type === 'cli' && stdin !== this.stdin)) {
            disconnect.push(connectInput(stdin, process.stdin));
        }

        let finish;
        const finished = new Promise(resolve => { finish = resolve; });
        const detach = (code = null) => {
            this.#disconnect.delete(onDispose);
            process.off('exit', detach);
            disconnect.forEach(close => close());
            if (this.#foreground === process) {
                this.#foreground = null;
                this._emit('foreground');
            }
            finish(code);
        };
        const onDispose = () => {
            detach();
            if (this.killOnDispose && wrt.type === 'cli') wrt.kill();
        };
        this.#disconnect.add(onDispose);
        process.on('exit', detach);
        if (foreground) {
            this.#foreground = process;
            this._emit('foreground');
        }
        const evaluation = Promise.resolve().then(() => {
            if (process.alive) return wrt.main();
        }).catch(error => {
            process.stderr.write(`${error.message || error}\n`);
            return process.exit(1);
        });
        return { finished, evaluation };
    }

    async #openTerminal(wrt, wrtLauncher) {
        const { runtime: cmdWRT } = await wrtLauncher.createPackage(COMMAND_PROMPT_PACKAGE_NAME, {
            user: wrt.process.user,
            ppid: this.process.pid
        });
        if (!this.active || !wrt.process.alive) {
            cmdWRT.kill();
            throw new Error('Unable to open a terminal for this program');
        }
        const pipeName = 'system://shell-service/' + randomID(64);
        const ipc = ModuleManager.get('System').processAPIs.IPC.listen(pipeName);
        let closed = false;
        const close = () => {
            if (closed) return;
            closed = true;
            this.#disconnect.delete(cancel);
            cmdWRT.process.off('exit', cancel);
            wrt.process.off('exit', close);
            ipc.off('data', ready);
            ipc.close();
        };
        const cancel = () => {
            close();
            wrt.kill();
        };
        const ready = event => {
            if (event.data?.type !== 'ready') return;
            try {
                ipc.send({ type: 'data', data: wrt }, event.clientId);
            } catch (error) {
                cancel();
                throw error;
            }
            close();
        };
        this.#disconnect.add(cancel);
        cmdWRT.process.on('exit', cancel);
        wrt.process.on('exit', close);
        ipc.on('data', ready);
        cmdWRT.process.env.pipe = pipeName;
        void cmdWRT.main();
    }

    #waitForExit(process) {
        if (!this.active) return Promise.resolve(null);
        if (process.state === 'exited' || process.state === 'killed') return Promise.resolve(process.exitCode);
        return new Promise(resolve => {
            const onExit = code => {
                process.off('exit', onExit);
                this.#disconnect.delete(cancel);
                resolve(code);
            };
            const cancel = () => onExit(null);
            this.#disconnect.add(cancel);
            process.on('exit', onExit);
        });
    }

    input(promptText, type = 'normal', { stdin, stdout } = this) {
        (stdin === this.stdin ? this.stdout : stdout).write(promptText);
        return new Promise((resolve, reject) => {
            const cleanup = () => {
                stdin.off('data', onData);
                stdin.off('close', onClose);
                stdin.off('end', onEnd);
            };
            const onData = data => {
                cleanup();
                stdin.pause();
                resolve(data);
            };
            const onClose = () => {
                cleanup();
                reject(new Error('Shell input is closed'));
            };
            const onEnd = () => {
                cleanup();
                resolve('');
            };
            stdin.on('close', onClose);
            stdin.on('end', onEnd);
            stdin.on('data', onData);
            if (stdin.destroyed) return onClose();
            if (stdin.readableEnded) return onEnd();
            // Buffered input may have answered during subscription.
            if (stdin.isPaused()) return;
            this._emit('input', {
                promptText,
                type,
                stdin
            });
        })
    }

    write(input) {
        this.stdinBuffer += input;
        if (input.includes('\n')) {
            const lines = this.stdinBuffer.split('\n');
            this.stdinBuffer = lines.pop();
            for (const line of lines) {
                void this.execCommand(line.replace(/\r$/, '')).catch(() => {});
            }
        }
    }

    getPwd() {
        return fsUtils.normalize(this.root + this.pwd);
    }

    /** Keep the prompt, process, and process-scoped FS view on one cwd. */
    setCwd(directory) {
        const fullPath = fsUtils.normalize(directory);
        const { disk, path } = fsUtils.parsePath(fullPath);
        this.root = (disk || 'C').toUpperCase() + ':/';
        this.pwd = fsUtils.toDirFormat(path);
        this.fs.setCwd(this.getPwd());
        this.process.chdir(this.getPwd());
    }

    async execCommand(command, { waitForExit = false } = {}) {
        if (!this.active) return Promise.reject(new Error('Shell is not active'));
        if (command.trim() === '') return;
        return new Promise((resolve, reject) => {
            _queue.get(this).push({ command, resolve, reject, waitForExit });
            this.processQueue();
        });
    }

    /** Open a selected file literally, without command expansion or changing the session. */
    async launchFile(filename, { cwd, waitForExit = false } = {}) {
        if (!this.active) throw new Error('Shell is not active');
        const wrtLauncher = ModuleManager.get('WRTLauncher');
        const options = this.#launchOptions(this, [], true);
        const file = resolveWRTPath(filename, options.shellCwd);
        options.cwd = cwd === undefined ? fsUtils.dirname(file) : resolveWRTPath(cwd, options.shellCwd);
        options.shellEnv.pwd = options.cwd;
        const wrt = await wrtLauncher.createFile(file, options);
        return this.#launchRuntime(wrt, this, wrtLauncher, { allowTerminal: true, waitForExit });
    }

    async launchPackage(name, argv = []) {
        if (!this.active) throw new Error('Shell is not active');
        const wrtLauncher = ModuleManager.get('WRTLauncher');
        const { runtime } = await wrtLauncher.createPackage(name, this.#launchOptions(this, argv, true));
        return this.#launchRuntime(runtime, this, wrtLauncher, { allowTerminal: true });
    }

    async processQueue() {
        if (_queueRunning.get(this)) return;
        _queueRunning.set(this, true);

        while (_queue.get(this).length > 0) {
            const { command, resolve, reject, waitForExit } = _queue.get(this).shift();
            try {
                const { result } = await this.#executeLine(command, waitForExit);
                if (result instanceof Error) throw result;
                resolve(result);
            } catch (err) {
                if (err instanceof CommandParseError) this.lastExitCode = 2;
                const message = err.reported ? null : err instanceof CommandParseError
                    ? `Invalid command syntax: ${err.message}\n`
                    : `${err.message || err}\n`;
                if (message) this.stderr.write(message);
                reject(err);
            }
        }

        _queueRunning.set(this, false);
    }

    async #executeLine(command, waitForExit, streams = this, batchDepth = 0) {
        const groups = parseCommandLine(command);
        let outcome = { result: undefined, exitCode: 0 };
        // Conditional execution needs a real exit status even for a CLI that
        // would ordinarily start asynchronously in a noninteractive shell.
        const wait = waitForExit || groups.some(group => group.connector === '&&' || group.connector === '||');
        for (const group of groups) {
            if (!this.active) break;
            if ((group.connector === '&&' && outcome.exitCode !== 0) ||
                (group.connector === '||' && outcome.exitCode === 0)) continue;
            outcome = await this.executePipeline(group.commands, wait, streams, batchDepth);
            this.lastExitCode = outcome.exitCode;
        }
        return outcome;
    }

    #expand(token) {
        const expanded = expandEnvironmentVariables(token, name => this.getEnv(name));
        if (this.getEnv('CMD_DELAYED_EXPANSION') !== '1') return expanded;
        return expanded.replace(/!([^!]+)!/g, (match, name) => this.getEnv(name) ?? match);
    }

    #stageShell(streams) {
        return new Proxy(this, {
            get: (target, property) => {
                if (Object.hasOwn(streams, property)) return streams[property];
                if (property === 'input') return (prompt, type) => target.input(prompt, type, streams);
                const value = Reflect.get(target, property, target);
                return typeof value === 'function' ? value.bind(target) : value;
            },
            set: (target, property, value) => Reflect.set(target, property, value, target)
        });
    }

    async #redirectOutput(redirect, files) {
        const path = resolveShellPath(this, this.#expand(redirect.target));
        let stream = files.get(path);
        if (!stream) {
            stream = new stdio.OutputStream({ maxBuffer: MAX_CAPTURE });
            files.set(path, stream);
        }
        // Open redirects before execution. Append-mode opens preserve any
        // existing content, and stdout/stderr aimed at one file keep order.
        if (redirect.mode === 'overwrite') await this.fs.writeFile(path, '');
        else await this.fs.appendFile(path, '');
        return stream;
    }

    /** Execute one or more commands connected with `|`. */
    async executePipeline(commands, waitForExit, destination = this, batchDepth = 0) {
        let input = '';
        let result;
        let exitCode = 0;

        for (let index = 0; index < commands.length; index++) {
            const isLast = index === commands.length - 1;
            const command = commands[index];
            const hasRedirect = Boolean(command.redirect || command.inputRedirect || command.errorRedirect);
            const pipedOutput = !isLast && !command.redirect
                ? new stdio.OutputStream({ maxBuffer: MAX_CAPTURE })
                : null;
            const files = new Map();
            const streams = { stdin: destination.stdin, stdout: pipedOutput ?? destination.stdout, stderr: destination.stderr };
            let finiteInput;
            try {
                if (!this.active) throw new Error('Shell is not active');
                if (command.inputRedirect || index > 0) {
                    const content = command.inputRedirect
                        ? await this.fs.readFile(resolveShellPath(this, this.#expand(command.inputRedirect)), 'utf8')
                        : input;
                    finiteInput = new stdio.InputStream();
                    finiteInput.end(content || undefined);
                    streams.stdin = finiteInput;
                }
                if (command.redirect) streams.stdout = await this.#redirectOutput(command.redirect, files);
                if (command.errorRedirect) streams.stderr = await this.#redirectOutput(command.errorRedirect, files);

                try {
                    result = await this.executeStage(command.tokens, this.#stageShell(streams), {
                        waitForExit: waitForExit || commands.length > 1 || hasRedirect,
                        allowTerminal: commands.length === 1 && !hasRedirect &&
                            destination.stdin === this.stdin && destination.stdout === this.stdout &&
                            destination.stderr === this.stderr,
                        batchDepth
                    });
                } catch (error) {
                    result = error instanceof Error ? error : new Error(String(error));
                    if (!result.reported) {
                        const prefix = result instanceof CommandParseError ? 'Invalid command syntax: ' : '';
                        streams.stderr.write(prefix + result.message + '\n');
                        result.reported = true;
                    }
                }
                const status = result?.__shellPipelineStatus;
                exitCode = status?.exitCode ??
                    (result === false || result instanceof Error || status?.succeeded === false ? 1 : 0);
                if (exitCode !== 0 && commands.length > 1 && !status?.silentFailure) {
                    streams.stderr.write(`Pipeline stage ${index + 1} failed: ${command.tokens.join(' ')}\n`);
                }
                for (const [path, output] of files) {
                    if (output.isTruncated) throw new Error(`Redirection output exceeded the capture limit: ${path}`);
                    const content = output.toString();
                    if (content) await this.fs.appendFile(path, content);
                }
                if (pipedOutput?.isTruncated) throw new Error('Pipeline output exceeded the capture limit.');
                if (!this.active || (exitCode !== 0 && !status?.continuePipeline)) break;
                input = pipedOutput?.toString() ?? '';
            } catch (error) {
                result = error instanceof Error ? error : new Error(String(error));
                destination.stderr.write(result.message + '\n');
                result.reported = true;
                exitCode = 1;
                break;
            } finally {
                finiteInput?.destroy();
                pipedOutput?.destroy();
                for (const output of files.values()) output.destroy();
            }
        }
        return { result, exitCode, succeeded: exitCode === 0 };
    }

    /** Execute one already-tokenized command against the supplied streams. */
    async executeStage(tokens, shell, { waitForExit = false, allowTerminal = true, batchDepth = 0 } = {}) {
        const start = performance.now();
        const [cmdName, ...programArgv] = tokens.map(token => this.#expand(token));
        const commandInfo = commandRegistry.get(cmdName.toLowerCase());
        const handler = commandInfo?.handler;

        if (handler) {
            if (programArgv.length === 1 && programArgv[0] === '/?') {
                shell.stdout.write(`${commandInfo.description}\n\n${commandInfo.usage}\n`);
                for (const [option, description] of Object.entries(commandInfo.options)) {
                    shell.stdout.write(`  ${option}${description ? `  ${description}` : ''}\n`);
                }
                return true;
            }
            const flags = minimist([cmdName, ...programArgv], { string: ['_'] });
            const args = commandInfo.literalArguments ? programArgv : flags._.slice(1);
            const result = await handler({ args, flags }, shell);
            if (shell.getEnv("SHOW_EXEC_TIME") == "1" && shell.active != false) {
                shell.stdout.write(`Command executed in ${(performance.now() - start).toFixed(2)}ms\n`);
            }
            return result;
        }

        const wrtLauncher = ModuleManager.get('WRTLauncher');
        if (!wrtLauncher) throw new Error('WRTLauncher is not registered');
        const applicationCatalog = ModuleManager.get('ApplicationCatalog');
        const launchOptions = this.#launchOptions(shell, programArgv, allowTerminal);
        const explicitFile = /[\\/:]|\.(wrt|wbsf|js)$/i.test(cmdName);
        const app = explicitFile ? null : applicationCatalog?.resolveCommand(cmdName);
        const [path] = app ? [] : await findExecutablePaths(shell, cmdName);
        if (!app && !path) {
            throw new Error(`'${cmdName}' is not recognized as an internal or external command, operable program or batch file.`);
        }
        if (path?.toLowerCase().endsWith('.wbsf')) {
            if (batchDepth >= MAX_BATCH_DEPTH) throw new Error('Batch nesting limit exceeded.');
            const code = await shell.fs.readFile(path, 'utf8');
            let exitCode = 0;
            for (const line of code.split(/\r?\n/)) {
                if (!this.active) break;
                if (!line.trim()) continue;
                const outcome = await this.#executeLine(line, true, shell, batchDepth + 1);
                if (outcome.result instanceof Error) throw outcome.result;
                exitCode = outcome.exitCode;
            }
            return { __shellPipelineStatus: { exitCode } };
        }
        const wrt = app
            ? (await wrtLauncher.createPackage(app.packageName, launchOptions)).runtime
            : await wrtLauncher.createFile(path, launchOptions);

        return this.#launchRuntime(wrt, shell, wrtLauncher, { allowTerminal, waitForExit, start });
    }

    #launchOptions(shell, argv, allowTerminal) {
        return {
            argv,
            shellCwd: shell.getPwd(),
            shellEnv: shell.getAllEnv(),
            user: this.process.user,
            ppid: this.process.pid,
            terminal: this.isTTY ? {
                stdin: Boolean(shell.stdin.isTTY),
                stdout: Boolean(shell.stdout.isTTY),
                stderr: Boolean(shell.stderr.isTTY)
            } : allowTerminal ? 'auto' : undefined
        };
    }

    async #launchRuntime(wrt, shell, wrtLauncher, { allowTerminal, waitForExit = false, start = performance.now() }) {
        try {
            const isCLI = wrt.type === 'cli';
            const foreground = isCLI && !wrt.runInBackground;
            let data = wrt;
            let exitCode;
            if (foreground && !this.isTTY && allowTerminal) {
                await this.#openTerminal(wrt, wrtLauncher);
                if (waitForExit) exitCode = (await this.#waitForExit(wrt.process)) ?? 1;
            } else {
                const run = this.#runProgram(wrt, shell, foreground && shell.stdin === this.stdin);
                if (!isCLI) data = run.evaluation;
                if (isCLI && (foreground || waitForExit)) {
                    exitCode = (await run.finished) ?? 1;
                }
            }
            if (shell.getEnv("SHOW_EXEC_TIME") == "1" && shell.active != false) {
                shell.stdout.write(`Execution completed, took ${(performance.now() - start).toFixed(2)}ms\n`);
            }
            const status = exitCode === undefined ? undefined : { exitCode, succeeded: exitCode === 0 };
            return { type: wrt.type, data, __shellPipelineStatus: status };
        } catch (error) {
            wrt.kill();
            throw error;
        }
    }

    #envKey(key) {
        if (Object.hasOwn(this.env, key)) return key;
        const normalized = key.toUpperCase();
        return Object.keys(this.env).find(name => name.toUpperCase() === normalized) ?? key;
    }

    setEnv(key, value) {
        if (this.reservedEnvKeys.has(key.toUpperCase())) {
            throw new Error(`Cannot modify reserved variable: ${key}`);
        }
        this.env[this.#envKey(key)] = value;
    }

    unsetEnv(key) {
        if (this.reservedEnvKeys.has(key.toUpperCase())) {
            throw new Error(`Cannot delete reserved variable: ${key}`);
        }
        delete this.env[this.#envKey(key)];
    }

    /**
     * Get the environment variable by key
     * @param {string} key 
     * @returns {string|undefined}
     */
    getEnv(key) {
        if (key.toUpperCase() === 'ERRORLEVEL') return String(this.lastExitCode);
        const value = this.env[this.#envKey(key)];
        return value != null ? String(value) : undefined;
    }

    getAllEnv() {
        return { ...this.env };
    }

    async dispose(exitCode) {
        if (!this.active) return;
        exitCode = exitCode || 0;
        this.lastExitCode = exitCode;
        this.active = false;
        for (const close of this.#disconnect) close();
        this.#disconnect.clear();
        for (const { reject } of _queue.get(this).splice(0)) reject(new Error('Shell is not active'));

        this.stderr.destroy();
        this.stdin.destroy();
        this.stdout.destroy();

        this._emit('dispose', exitCode);
        this._clearListeners();
    }
}
