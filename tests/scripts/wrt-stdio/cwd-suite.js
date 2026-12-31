import ModuleManager from '../../../src/os/moduleManager.js';

export async function testCwd({ system, launcher, fs, check, until, submit, openCMD, terminalText }) {
    const root = 'C:/cwd-audit';
    const folder = root + '/Script Folder';
    const file = folder + '/probe.wrt';
    const output = root + '/result.json';
    const systemCwd = system.shell.getPwd();
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(folder + '/marker.txt', 'script');
    await fs.writeFile(root + '/marker.txt', 'shell');
    await fs.writeFile(folder + '/helper.js', "module.exports = 'module';");
    await fs.writeFile(file, `//! $RTH={"type":"cli","runInBackground":false}
        const cwd = process.cwd();
        const marker = await fs.readFile('marker.txt', 'utf8').catch(error => error.message);
        process.chdir(cwd === '${root}' ? '${folder}' : '${root}');
        const changed = await fs.readFile('marker.txt', 'utf8').catch(error => error.message);
        const helper = await requireAsync('./helper.js').catch(error => error.message);
        await fs.writeFile('${output}', JSON.stringify({ cwd, marker, changed, helper }));
    `);

    async function verify(origin, cwd, marker, changed) {
        const deadline = performance.now() + 8000;
        while (!await fs.exists(output)) {
            check(performance.now() < deadline, origin + ' did not produce a result: ' + system.shell.stderr.toString());
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        const result = JSON.parse(await fs.readFile(output, 'utf8'));
        check(result.cwd === cwd && result.marker === marker && result.changed === changed &&
            result.helper === 'module', origin + ' resolved paths incorrectly: ' + JSON.stringify(result));
        await fs.rm(output);
    }

    const explorer = await system.shell.execCommand(`explorer --path="${folder}"`);
    let window;
    try {
        check(explorer.type === 'gui' && explorer.data, 'File Explorer did not launch as a GUI package');
        const windows = ModuleManager.get('WindowManager');
        const selector = `.explorer-viewer-item[data-path="${file}"]`;
        window = await until(() => windows.all().find(win => win.shadowRoot.querySelector(selector)),
            'File Explorer did not display the script');
        const item = window.shadowRoot.querySelector(selector);
        item.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        await verify('Explorer', folder, 'script', 'shell');
        check(system.shell.getPwd() === systemCwd && system.shell.process.cwd() === systemCwd,
            'Explorer changed the system shell cwd');

        const terminal = await openCMD();
        await until(() => terminalText(terminal).trimEnd().endsWith('C:/>'), 'CMD did not start');
        submit(terminal, 'cd ' + root);
        await until(() => terminalText(terminal).trimEnd().endsWith(root + '>'), 'CMD did not change directory');
        submit(terminal, `"${file}"`);
        await verify('CMD', root, 'shell', 'script');
        await until(() => terminalText(terminal).trimEnd().endsWith(root + '>'), 'Script changed the CMD directory');

        const runtime = await launcher.createFile(file, { cwd: root, shellCwd: folder });
        check((await runtime.main()).exitCode === 0, 'Explicit cwd failed');
        await verify('Explicit cwd', root, 'shell', 'script');

        await system.shell.launchFile(file, { cwd: root, waitForExit: true });
        await verify('Direct launch with cwd', root, 'shell', 'script');
        await testChildren({ launcher, check, root, folder, file, verify });
    } finally {
        window?.close();
        await fs.rm(root, { recursive: true });
    }
}

async function testChildren({ launcher, check, root, folder, file, verify }) {
    const WRT = ModuleManager.get('WRT');
    const parent = launcher.createSource({ code: "return await fs.readFile('marker.txt', 'utf8');", cwd: folder });
    try {
        const { spawn } = await parent.requireAsync('child_process');
        const run = options => {
            const child = spawn(file, options);
            return new Promise(resolve => child.once('close', resolve));
        };
        parent.process.chdir(root);
        const inherited = run();
        parent.process.chdir(folder);
        check(await inherited === 0, 'Inherited child failed');
        await verify('Child at spawn time', root, 'shell', 'script');
        check(parent.process.cwd() === folder, 'Child changed the parent cwd');

        check(await run({ cwd: '..' }) === 0, 'Child with relative cwd failed');
        await verify('Child with explicit cwd', root, 'shell', 'script');
        check(parent.process.cwd() === folder, 'Explicit child cwd changed the parent');

        parent.process.chdir(root);
        const child = new WRT({
            parentProcess: parent.process,
            __filename: file,
            code: 'process.chdir("Script Folder");'
        });
        check(child.process.cwd() === root && child.process.ppid === parent.process.pid,
            'WRT constructor did not inherit the parent context');
        check(await child.requireAsync('./helper.js') === 'module', 'Entry module resolved against the process cwd');
        await child.main();
        check(child.process.cwd() === folder && parent.process.cwd() === root, 'WRT child cwd was shared');

        const overridden = new WRT({
            parentProcess: parent.process,
            __filename: file,
            processOptions: { cwd: 'Script Folder' },
            code: "return await fs.readFile('marker.txt', 'utf8');"
        });
        check((await overridden.main()).evaluation === 'script', 'Relative WRT cwd did not override inheritance');
        check((await parent.main()).evaluation === 'shell', 'Child changed the parent filesystem view');
    } finally {
        parent.kill();
    }
}
