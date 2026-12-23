import { processes } from '../../../src/os/kernel/wrt/ProcessManager.ts';

const ROOT = 'C:/shell-audit';

export async function testShell({ system, launcher, fs, check }) {
    await fs.mkdir(ROOT);
    const owner = launcher.createSource({ code: '', cwd: ROOT });
    const peer = launcher.createSource({ code: '', cwd: ROOT });
    const shell = new system.ShellInstance(owner.process);
    const second = new system.ShellInstance(peer.process);
    const read = file => fs.readFile(ROOT + '/' + file, 'utf8');

    const run = async (line, { code = 0, stdout, stderr, reject = false } = {}) => {
        shell.stdout.clear();
        shell.stderr.clear();
        let failed = false;
        try {
            await shell.execCommand(line);
        } catch {
            failed = true;
        }
        const out = shell.stdout.toString();
        const err = shell.stderr.toString();
        check(failed === reject && shell.lastExitCode === code,
            `${line} returned ${shell.lastExitCode} (rejected: ${failed})\n${err}`);
        if (typeof stdout === 'string') check(out === stdout, `${line} stdout: ${JSON.stringify(out)}`);
        if (stdout instanceof RegExp) check(stdout.test(out), `${line} stdout: ${JSON.stringify(out)}`);
        if (stderr instanceof RegExp) check(stderr.test(err), `${line} stderr: ${JSON.stringify(err)}`);
        return out;
    };

    try {
        await run('echo Hello World', { stdout: 'Hello World\n' });
        await run('echo "Hello  World" 001 "" --literal', { stdout: 'Hello  World 001  --literal\n' });
        await run(String.raw`echo "|" "&&" ^& \> "a^&b" "path\to"`, { stdout: '| && & > a^&b path\\to\n' });
        await run('echo Hello && echo World & echo Third; echo Fourth || echo skipped',
            { stdout: 'Hello\nWorld\nThird\nFourth\n' });
        await run('echo should-not-run > malformed.txt &&', { code: 2, reject: true, stderr: /Invalid command syntax/ });
        check(!await fs.exists(ROOT + '/malformed.txt'), 'Malformed chain had side effects');
        await run('cd missing && echo skipped || echo failed-%ERRORLEVEL%', { stdout: 'failed-1\n' });
        await run('unknown-audit || echo recovered', { stdout: 'recovered\n', stderr: /not recognized/ });
        await run('unknown-audit', { code: 1, reject: true, stderr: /not recognized/ });

        await run('set MiXeD=one=two');
        await run('set mixed', { stdout: 'MiXeD=one=two\n' });
        await run('echo %MIXED% %unknown%', { stdout: 'one=two %unknown%\n' });
        await run('set MIXED=next value & echo %mixed%', { stdout: 'next value\n' });
        await run('set CMD_DELAYED_EXPANSION=1 & echo !mixed!', { stdout: 'next value\n' });
        await run('set workdir=inside & echo text > !WORKDIR!.txt');
        check(await read('inside.txt') === 'text\n', 'Delayed expansion in redirect failed');
        await run('unset mixed & echo %mixed%', { stdout: '%mixed%\n' });
        await run('set systemroot=replacement', { code: 1, stderr: /reserved variable/ });
        check(second.getEnv('workdir') === undefined && second.getPwd() === ROOT, 'Shell state crossed sessions');

        await run('mkdir "Nested Folder/sub" & cd "Nested Folder" & chdir sub & pwd',
            { stdout: ROOT + '/Nested Folder/sub\n' });
        check(owner.process.cwd() === ROOT + '/Nested Folder/sub', 'Owner cwd did not follow the shell');
        await run('cd .. & cd .. & mkdir store');
        await run('echo alpha > "file one.txt" & echo beta >> "file one.txt" & type "file one.txt"',
            { stdout: 'alpha\nbeta\n' });
        await run('copy "file one.txt" store & ren "store/file one.txt" renamed.txt & move store/renamed.txt "Nested Folder"');
        check(await read('Nested Folder/renamed.txt') === 'alpha\nbeta\n', 'File transfers changed content');
        await run('move "Nested Folder" "Nested Folder/sub"', { code: 1, stderr: /into itself/ });
        await run('ren "Nested Folder" ..', { code: 1, stderr: /Usage/ });
        await run('touch "Nested Folder/sub/leaf.txt" & dir "Nested Folder/*.txt" /b /s /a:-d',
            { stdout: /renamed\.txt[\s\S]*sub\/leaf\.txt/ });
        await run('dir "Nested Folder/renamed.txt"', { stdout: /renamed\.txt/ });
        await run('tree "Nested Folder" /a /f', { stdout: /Folder PATH listing[\s\S]*leaf\.txt/ });
        await run('rd "Nested Folder/renamed.txt"', { code: 1, stderr: /Not a directory/ });
        await fs.writeFile(ROOT + '/deny.txt', 'maybe');
        await run('del "Nested Folder/renamed.txt" /p < deny.txt', { code: 1 });
        check(await fs.exists(ROOT + '/Nested Folder/renamed.txt'), 'A negative answer allowed deletion');
        await run('erase "Nested Folder/renamed.txt" & rmdir store & rd "Nested Folder" /s /q');
        check(!await fs.exists(ROOT + '/Nested Folder') && !await fs.exists(ROOT + '/store'),
            'File or directory removal did not finish');

        await fs.writeFile(ROOT + '/raw.txt', 'Beta\nalpha');
        await run('type < raw.txt > roundtrip.txt');
        check(await read('roundtrip.txt') === 'Beta\nalpha', 'Redirected type changed the input bytes');
        await run('sort /r /shell-audit/raw.txt | more', { stdout: 'Beta\nalpha\n' });
        await run('sort < raw.txt | find /i /n ALPHA', { stdout: '1:alpha\n' });
        await run('echo Hello | findstr Hello', { stdout: 'Hello\n' });
        await run(String.raw`findstr /r "\<alpha\>" < raw.txt`, { stdout: 'alpha\n' });
        await run('echo Hello | findstr goodbye && echo skipped || echo missing-%ERRORLEVEL%', { stdout: 'missing-1\n' });
        await run('echo left | sort < raw.txt', { stdout: 'alpha\nBeta\n' });
        await run('echo redirected > only.txt | more', { stdout: '' });
        await run('fc raw.txt roundtrip.txt', { stdout: /no differences/ });
        await run('fc raw.txt only.txt || echo files-differ', { stdout: /files-differ/ });

        await run('type missing.txt > empty-out.txt 2> errors.txt', { code: 1, stderr: /^$/ });
        await run('unknown-audit 2>>errors.txt', { code: 1, reject: true, stderr: /^$/ });
        check(await read('empty-out.txt') === '' && /File not found[\s\S]*not recognized/.test(await read('errors.txt')),
            'stderr overwrite or append leaked across channels');
        await Promise.all([
            shell.execCommand('echo first >> shared.txt'),
            second.execCommand('echo second >> shared.txt')
        ]);
        check((await read('shared.txt')).trim().split('\n').sort().join(',') === 'first,second',
            'Concurrent append lost a command output');

        await run('mkdir bin & set SAMPLE=retained & path "C:/missing;C:/shell-audit/bin"');
        await fs.writeFile(ROOT + '/bin/inspect.wrt', `
            process.stdout.write(JSON.stringify({
                cwd: process.cwd(), argv: process.argv.slice(2),
                env: process.env.SAMPLE, ppid: process.ppid
            }));
            process.stderr.write('diagnostic');
            await process.exit(17);
        `);
        await run('where inspect', { stdout: ROOT + '/bin/inspect.wrt\n' });
        await run('where "*.txt"', { stdout: /raw\.txt/ });
        await run('where echo', { stdout: /built-in command/ });
        await run('inspect "" 001 --flag > external.out 2> external.err && echo skipped || echo code-%ERRORLEVEL%',
            { stdout: 'code-17\n' });
        const context = JSON.parse(await read('external.out'));
        check(context.cwd === ROOT && context.env === 'retained' && context.ppid === owner.process.pid &&
            JSON.stringify(context.argv) === '["","001","--flag"]' && await read('external.err') === 'diagnostic',
            'External program did not inherit shell context and separate output streams');
        await run('inspect > combined.txt 2>>combined.txt', { code: 17 });
        check((await read('combined.txt')).endsWith('}diagnostic'), 'Combined file dropped or reordered a channel');
        await run('inspect && echo skipped || echo waited-%ERRORLEVEL%', { stdout: /waited-17/ });
        const direct = launcher.createSource({ code: 'await process.exit(19);' });
        check((await direct.main()).exitCode === 19, 'WRT main returned a synthetic exit code');

        await fs.writeFile(ROOT + '/eof.wrt', `
            let input = '';
            process.stdin.on('data', chunk => input += chunk);
            await new Promise(resolve => process.stdin.once('end', resolve));
            process.stdout.write(input || '<eof>');
        `);
        await run('eof < raw.txt', { stdout: 'Beta\nalpha' });
        await run('eof < empty-out.txt', { stdout: '<eof>' });
        await run('echo piped | eof', { stdout: 'piped\n' });
        await fs.writeFile(ROOT + '/throws.wrt', "throw new Error('runtime diagnostic');");
        await run('throws 2> runtime.err', { code: 1 });
        check(await read('runtime.err') === 'runtime diagnostic\n', 'A WRT failure bypassed stderr redirection');

        await fs.writeFile(ROOT + '/script.wbsf', 'echo batch-once\r\nset BATCH=yes\r\necho %BATCH%\r\n');
        await run('script.wbsf > batch.txt');
        check(await read('batch.txt') === 'batch-once\nyes\n' && shell.getEnv('BATCH') === 'yes',
            'Batch commands did not use their invoking shell and routes');

        await run('help DIR', { stdout: /Lists|Displays/ });
        await run('ver & hostname & whoami & date & time & systeminfo & env', { stdout: /Winbows11[\s\S]*OS Name: Winbows11/ });
        await run('title Audit 001 --text');
        check(owner.title === 'Audit 001 --text', 'title lost literal arguments');
        await run('echo before & cls & echo after', { stdout: 'after\n' });
        shell.once('input', ({ stdin }) => stdin.write('\r'));
        await run('pause & echo resumed', { stdout: /Press Enter[\s\S]*resumed/ });
        await run('start', { code: 1, stderr: /Invalid URI/ });
        await run('taskkill /pid invalid', { code: 1, stderr: /Usage/ });
        await fs.writeFile(ROOT + '/audit-wait.wrt', `
            process.stdout.write('waiting');
            await new Promise(resolve => process.stdin.once('data', resolve));
        `);
        const running = await second.execCommand('audit-wait');
        const program = running.data.process;
        await run('tasklist', { stdout: /audit-wait\.wrt/ });
        const exited = new Promise(resolve => program.once('exit', resolve));
        await run(`taskkill /pid ${program.pid} /f`, { stdout: /terminated/ });
        check(await exited === 137 && !program.stdin.write('stale') && !program.stdout.write('stale') &&
            !processes.get(program.pid), 'taskkill left active streams or an incorrect exit code');
        const byName = await second.execCommand('audit-wait');
        const exitedByName = new Promise(resolve => byName.data.process.once('exit', resolve));
        await run('taskkill /im audit-wa*.wrt', { stdout: /terminated/ });
        check(await exitedByName === 137, 'Wildcard image selector did not terminate the expected process');

        await run('exit invalid', { code: 1, stderr: /Usage/ });
        await run('exit 9 & echo skipped > skipped.txt', { code: 9 });
        check(!shell.active && second.active && !await fs.exists(ROOT + '/skipped.txt'), 'exit changed the wrong session');
    } finally {
        await owner.process.exit();
        await peer.process.exit();
    }
}
