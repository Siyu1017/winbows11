import { startWinbows } from "../../../src/os/startup/boot.js";
import ModuleManager from "../../../src/os/moduleManager.js";
import { processes } from "../../../src/os/kernel/wrt/ProcessManager.ts";
import { testShell } from "./shell-suite.js";
import { testCwd } from "./cwd-suite.js";
import { stat } from "../../../src/os/runtime/systemState.js";

const CMD = 'Microhard.Winbows.CommandPrompt';
const FIXTURE = 'C:/stdio-fixture.wrt';
const BACKGROUND = 'C:/stdio-background.wrt';

function check(condition, message) {
    if (!condition) throw new Error(message);
}

async function until(predicate, message) {
    const deadline = performance.now() + 8000;
    while (performance.now() < deadline) {
        const result = predicate();
        if (result) return result;
        await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error(message);
}

function terminalText(terminal) {
    const buffer = terminal.buffer.active;
    return Array.from({ length: buffer.length }, (_, index) =>
        buffer.getLine(index)?.translateToString(true)).join('\n');
}

function submit(terminal, line) {
    terminal.input(line, true);
    terminal.input('\r', true);
}

function program(label) {
    return processes.list().find(process =>
        process.alive && process.argv[1] === FIXTURE && process.argv[2] === label);
}

async function test() {
    const startup = startWinbows();
    check(startup === startWinbows(), 'Duplicate startup calls did not share initialization');
    await startup;
    const system = ModuleManager.get('System');
    const launcher = ModuleManager.get('WRTLauncher');
    const fs = ModuleManager.get('fs');
    check(system && launcher && fs, 'Winbows did not finish booting');
    const manager = ModuleManager.get('PackageManager');
    if (new URLSearchParams(location.search).has('policy-smoke')) {
        const verified = await manager.requireTrustedSystemPackage(CMD);
        return { version: verified.version, archiveSha256: verified.archiveSha256, optionalRemoved: !await manager.has('Microhard.Winbows.Edge') };
    }
    const WRT = ModuleManager.get('WRT');
    const tasks = ModuleManager.get('tasklist');
    const available = stat.get('Kernel.WRT.available');
    const processCount = processes.list().length;
    const taskCount = [...tasks.list()].length;
    let rejection;
    let runtime;
    try {
        stat.set('Kernel.WRT.available', false);
        runtime = new WRT({ code: '' });
    } catch (error) {
        rejection = error;
    } finally {
        stat.set('Kernel.WRT.available', available);
        runtime?.kill();
    }
    check(rejection?.code === 'ERR_WRT_UNAVAILABLE', 'Expected WRT to reject construction while unavailable');
    check(processes.list().length === processCount, 'Rejected WRT changed the process list');
    check([...tasks.list()].length === taskCount, 'Rejected WRT changed the tasklist');

    window.removeOptionalPackageForTest = () => manager.uninstall('Microhard.Winbows.Edge');
    const terminals = [];
    const Terminal = system.WinUI.Terminal;
    system.WinUI.Terminal = class extends Terminal {
        constructor(...args) {
            super(...args);
            terminals.push(this);
        }
    };
    const applications = [];
    const openCMD = async (...argv) => {
        const index = terminals.length;
        const { runtime } = await launcher.createPackage(CMD, { argv });
        applications.push(runtime);
        void runtime.main();
        return until(() => terminals[index], 'CMD did not open');
    };

    try {
        const body = `
            const label = process.argv[2];
            process.stdout.write('out-' + label + '\\n');
            process.stderr.write('err-' + label + '\\n');
            const line = await new Promise(resolve => process.stdin.once('data', resolve));
            process.stdout.write('input-' + label + '-' + line);
        `;
        await fs.writeFile(FIXTURE, '//! $RTH={"type":"cli","runInBackground":false}\n' + body);
        await fs.writeFile(BACKGROUND, '//! $RTH={"type":"cli","runInBackground":true}\n' + body);
        const a = await openCMD();
        await until(() => terminalText(a).includes('C:/>'), 'CMD A has no prompt');
        const b = await openCMD();
        await until(() => terminalText(b).includes('C:/>'), 'CMD B has no prompt');

        submit(a, BACKGROUND + ' background');
        await until(() => terminalText(a).includes('err-background'), 'Background stderr did not arrive');
        await until(() => terminalText(a).match(/C:\/>/g)?.length >= 2, 'Background command blocked CMD');
        const background = processes.list().find(process => process.argv[2] === 'background');
        submit(a, FIXTURE + ' alpha');
        submit(b, FIXTURE + ' beta');
        await until(() => terminalText(a).includes('err-alpha') && terminalText(b).includes('err-beta'),
            'Foreground output was not displayed in both windows');
        check(terminalText(a).includes('out-alpha') && terminalText(b).includes('out-beta'),
            'Initial stdout was lost');
        check(!terminalText(a).includes('err-beta') && !/err-alpha|err-background/.test(terminalText(b)),
            'Output crossed CMD windows');

        const foreground = program('alpha');
        check(foreground.stdin !== background.stdin && foreground.stdout !== background.stdout &&
            foreground.stderr !== background.stderr, 'Programs share endpoints');
        submit(a, 'left');
        await until(() => terminalText(a).includes('input-alpha-left'), 'CMD A did not route input to alpha');
        check(program('beta')?.alive && background.alive, 'Input reached a different process');
        check(!foreground.stdin.write('stale') && !foreground.stdout.write('stale') &&
            !foreground.stderr.write('stale'), 'An exited process still accepts stdio');
        submit(b, 'right');
        await until(() => terminalText(b).includes('input-beta-right'), 'CMD B did not route input to beta');
        background.stdin.write('explicit\n');
        await until(() => terminalText(a).includes('input-background-explicit'), 'Background output lost its route');
        a.input('\r', true);

        for (let index = 0; index < 4; index++) {
            const label = 'repeat-' + index;
            // Use a fresh line after each foreground process exits.
            await until(() => terminalText(a).trimEnd().endsWith('C:/>'), 'CMD did not return to its prompt');
            submit(a, FIXTURE + ' ' + label);
            await until(() => terminalText(a).includes('err-' + label), 'Repeated launch did not start');
            submit(a, 'again');
            await until(() => terminalText(a).includes('input-' + label + '-again'), 'Repeated stdin did not arrive');
            check(terminalText(a).split('out-' + label).length === 2, 'Repeated launch duplicated stdout');
        }

        await until(() => terminalText(a).trimEnd().endsWith('C:/>'), 'CMD did not reset after repeated launches');
        submit(a, FIXTURE + ' detached');
        const detached = await until(() => program('detached'), 'Detach fixture did not start');
        await until(() => terminalText(a).includes('err-detached'), 'Detach fixture did not connect to CMD');
        check(detached.stdout._list('data').length === 1 && detached.stderr._list('data').length === 1,
            'The detaching process does not have a single output route');
        const aWindow = applications[0].__Module_WApplication_Windows__[0];
        aWindow.close();
        await until(() => !a.element?.isConnected, 'CMD A was not disposed');
        check(detached.alive, 'Closing interactive CMD terminated its foreground process');
        check(detached.stdout._list('data').length === 0 && detached.stderr._list('data').length === 0,
            'Closing CMD left process output subscriptions behind');
        detached.stdin.write('after-close\n');
        await until(() => !detached.alive, 'Detached process lost its local stdin');
        check(detached.stdout.toString().includes('input-detached-after-close'), 'Detached process lost local stdout');
        check(!terminalText(b).includes('detached'), 'Detached output reached the other CMD');

        const systemOutput = system.shell.stdout.toString();
        const dedicatedIndex = terminals.length;
        const [handoffA, handoffB] = await Promise.all([
            system.shell.execCommand(FIXTURE + ' dedicated-a'),
            system.shell.execCommand(FIXTURE + ' dedicated-b')
        ]);
        const dedicatedA = await until(() => terminals.slice(dedicatedIndex)
            .find(terminal => terminalText(terminal).includes('err-dedicated-a')), 'Missing dedicated CMD A');
        const dedicatedB = await until(() => terminals.slice(dedicatedIndex)
            .find(terminal => terminalText(terminal).includes('err-dedicated-b')), 'Missing dedicated CMD B');
        check(dedicatedA !== dedicatedB && !terminalText(dedicatedA).includes('out-dedicated-b') &&
            !terminalText(dedicatedB).includes('out-dedicated-a'), 'Dedicated CMD windows share output');
        check(system.shell.stdout.toString() === systemOutput, 'Dedicated CMD output reached System.shell');
        submit(dedicatedA, 'dedicated-input');
        await until(() => terminalText(dedicatedA).includes('input-dedicated-a-dedicated-input'),
            'Dedicated CMD did not forward input');
        check(handoffB.data.process.alive && !handoffA.data.process.alive, 'Dedicated input reached another process');
        await until(() => terminalText(dedicatedA).includes('Press any key'), 'Dedicated CMD did not finish');
        dedicatedA.input('x', true);
        await until(() => !dedicatedA.element?.isConnected, 'Finished dedicated CMD did not close');
        check(handoffB.data.process.alive, 'Closing one dedicated CMD terminated the other program');
        const dedicatedWindow = processes.list().find(process =>
            process.alive && process.argv[1]?.endsWith('/app/dist/container.js') && process.env.pipe);
        check(dedicatedWindow, 'The second dedicated CMD has no window process');
        await dedicatedWindow.exit();
        check(!handoffB.data.process.alive, 'Closing a dedicated CMD left its program running');
        applications[1].__Module_WApplication_Windows__[0].close();
        await until(() => terminals.every(terminal => !terminal.element?.isConnected),
            'A CMD window remained open during the headless tests');

        const childFile = 'C:/stdio-child.wrt';
        await fs.writeFile(childFile, `
            process.stdout.write('child-out');
            process.stderr.write('child-err');
            process.stdin.setRawMode?.(true);
            if (!process.stdin.readableEnded) {
                process.stdout.write(await new Promise(resolve => process.stdin.once('data', resolve)));
            }
        `);
        const parent = launcher.createSource({ code: '' });
        const { spawn } = await parent.requireAsync('child_process');
        for (const mode of ['pipe', 'inherit', 'ignore']) {
            const child = spawn(childFile, { stdio: mode });
            const closed = new Promise(resolve => child.once('close', resolve));
            child.once('spawn', () => {
                if (mode === 'pipe') child.stdin.write('pipe-input');
                if (mode === 'inherit') parent.process.stdin.write('inherited-input');
            });
            check(await closed === 0, 'Child failed in ' + mode + ' mode');
            check(child.stdin !== parent.process.stdin && child.stdout !== parent.process.stdout &&
                child.stderr !== parent.process.stderr, 'Child uses parent endpoints directly');
            check(child.stdout.toString() === 'child-out' + ({
                pipe: 'pipe-input', inherit: 'inherited-input', ignore: ''
            })[mode], 'Unexpected child stdout in ' + mode + ' mode');
            check(child.stderr.toString() === 'child-err' && !child.stdout.write('stale'),
                'Child stderr or stream cleanup failed');
        }
        check(parent.process.stdout.toString() === 'child-outinherited-input' &&
            parent.process.stderr.toString() === 'child-err' && parent.process.stdin.isPaused(),
            'Explicit inheritance did not route or clean up channels correctly');
        await parent.process.exit();

        await testEnvironment({ launcher, fs, check, until });

        const ttyParent = launcher.createSource({ code: '', terminal: { stdin: true } });
        const ttyChild = (await ttyParent.requireAsync('child_process')).spawn(childFile, { stdio: 'inherit' });
        const ttyChildClosed = new Promise(resolve => ttyChild.once('close', resolve));
        await until(() => ttyParent.process.stdin.isRaw, 'An inherited child could not request raw terminal input');
        ttyParent.process.stdin.write('raw-key');
        check(await ttyChildClosed === 0 && ttyParent.process.stdin.isRaw === false,
            'Closing an inherited child left the parent in raw mode');
        await ttyParent.process.exit();

        const direct = launcher.createSource({ code: "process.stdout.write('headless'); process.stderr.write('diagnostic');" });
        const terminalCount = terminals.length;
        check((await direct.main()).exitCode === 0 && direct.process.stdout.toString() === 'headless' &&
            direct.process.stderr.toString() === 'diagnostic' && terminals.length === terminalCount,
            'Direct CLI execution depends on a terminal');

        await fs.writeFile('C:/stdio-producer.wrt', `
            await new Promise(resolve => setTimeout(resolve, 10));
            process.stdout.write('piped-data');
            process.stderr.write('pipe-diagnostic');
        `);
        await fs.writeFile('C:/stdio-consumer.wrt', `
            process.stdout.write('received-' + process.stdin.read());
        `);
        await system.shell.execCommand('C:/stdio-producer.wrt | C:/stdio-consumer.wrt > C:/stdio-pipe.txt');
        check(await fs.readFile('C:/stdio-pipe.txt', 'utf8') === 'received-piped-data' &&
            system.shell.stderr.toString().includes('pipe-diagnostic'),
            'Existing shell pipe or redirect did not preserve the configured destinations');

        await fs.writeFile('C:/stdio-count.wrt', `
            const marker = 'C:/stdio-count.txt';
            const count = await fs.exists(marker) ? Number(await fs.readFile(marker, 'utf8')) : 0;
            await fs.writeFile(marker, String(count + 1));
        `);
        const runOnce = await openCMD('/c', 'C:/stdio-count.wrt');
        await until(() => !runOnce.element?.isConnected, 'CMD /c did not close');
        check(await fs.readFile('C:/stdio-count.txt', 'utf8') === '1', 'CMD /c ran its program more than once');
        const commandWindow = await openCMD('/c', 'echo cmd-chain > C:/cmd-chain.txt & exit 23');
        const commandApp = applications.at(-1);
        await until(() => !commandApp.alive, 'CMD /c did not publish its exit status');
        check(!commandWindow.element?.isConnected && commandApp.process.exitCode === 23 &&
            await fs.readFile('C:/cmd-chain.txt', 'utf8') === 'cmd-chain\n',
            'CMD /c lost its command string or exit status');

        const keepOpenIndex = terminals.length;
        const keepOpen = await system.shell.execCommand('cmd /k "echo startup-one & echo startup-two"');
        const keepOpenTerminal = await until(() => terminals[keepOpenIndex], 'CMD /k did not open');
        await until(() => terminalText(keepOpenTerminal).includes('startup-one\nstartup-two'),
            'CMD /k did not execute its startup chain');
        check(keepOpenTerminal.element?.isConnected, 'CMD /k closed after its startup command');
        submit(keepOpenTerminal, 'exit');
        await keepOpen.data;

        await testShell({ system, launcher, fs, check });
        await testCwd({ system, launcher, fs, check, until, submit, openCMD, terminalText });
    } finally {
        system.WinUI.Terminal = Terminal;
        for (const application of applications) application.kill();
    }
}

try {
    const summary = await test();
    window.wrtStdioResult = { passed: true, ...summary };
} catch (error) {
    window.wrtStdioResult = { passed: false, error: error.stack || String(error) };
}

async function testEnvironment({ launcher, fs, check, until }) {
    const WRT = ModuleManager.get('WRT');
    const file = 'C:/environment-snapshot.wrt';
    const code = `
        const env = process.env;
        process.stdout.write(JSON.stringify({
            added: 'WRT_ADDED' in env,
            changed: env.WRT_CHANGED,
            removed: env.WRT_REMOVED,
            override: env.WRT_OVERRIDE,
            masked: env.WRT_MASKED === undefined,
            ppid: process.ppid,
            profile: process.user.profile
        }));
        env.WRT_CHANGED = 'child';
        delete env.WRT_SHARED;
        env.WRT_CHILD = 'child';
    `;
    await fs.writeFile(file, code);
    const parent = launcher.createSource({ code: '' });
    try {
        const { spawn } = await parent.requireAsync('child_process');
        for (const mode of ['direct', 'spawn', 'window']) {
            const env = parent.process.env;
            delete env.WRT_ADDED;
            Object.assign(env, {
                WRT_CHANGED: 'before', WRT_REMOVED: 'before', WRT_SHARED: 'parent',
                WRT_OVERRIDE: 'parent', WRT_MASKED: 'parent'
            });
            const overrides = { WRT_OVERRIDE: 'override', WRT_MASKED: undefined };
            let child;
            let finished;
            if (mode === 'direct') {
                child = new WRT({ code, parentProcess: parent.process, processOptions: { env: overrides } });
                finished = child.main().then(result => result.exitCode);
            } else if (mode === 'spawn') {
                child = spawn(file, { env: overrides });
                finished = new Promise((resolve, reject) => {
                    child.once('error', reject);
                    child.once('close', resolve);
                });
            } else {
                child = new parent.apis.WApplication.BrowserWindow({}, { env: overrides });
                finished = child.load(file);
            }

            // The file-backed runtime has not finished loading at this point.
            env.WRT_ADDED = 'late';
            env.WRT_CHANGED = 'late';
            delete env.WRT_REMOVED;
            overrides.WRT_OVERRIDE = 'late';

            const exitCode = await finished;
            if (mode === 'window') {
                await until(() => child.wrt.process.env.WRT_CHILD === 'child', 'Window environment script did not finish');
                child.close();
            } else {
                check(exitCode === 0, mode + ' environment child failed');
            }
            const output = mode === 'spawn' ? child.stdout : (child.wrt ?? child).process.stdout;
            const result = JSON.parse(output.toString());
            check(result.ppid === parent.process.pid && result.profile === parent.process.user.profile,
                mode + ' lost its parent identity or user context');
            check(!result.added && result.changed === 'before' && result.removed === 'before' &&
                result.override === 'override' && result.masked, mode + ' environment leaked: ' + JSON.stringify(result));
            check(env.WRT_CHANGED === 'late' && env.WRT_SHARED === 'parent' && !('WRT_CHILD' in env),
                mode + ' child modified its parent environment');
        }
    } finally {
        await parent.process.exit();
        await fs.rm(file);
    }
}
