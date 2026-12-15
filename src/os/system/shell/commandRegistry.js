import fsUtils from "../../fs/path.ts";
import { capitalizeFirstLetter } from "../../../shared/utils.ts";
import { findExecutablePaths, formatTwoColumns, parseURI, resolveShellPath, terminalTable } from "./shellUtils.js";
import SystemInformation from "../../runtime/systemInformation.ts";
import ModuleManager from "../../moduleManager.js";
import { processes } from "../../kernel/wrt/process.ts";
import { viewport } from "../../ui/viewport.js";
import { stat } from "../../runtime/systemState.js";

const INTERNAL_COMMAND_PREFIX = 'internal:';
const INTERNAL_CATEGORY = '@internal';

function resolveShellDirectory(shell, input) {
    return fsUtils.toDirFormat(resolveShellPath(shell, input));
}

async function resolveDestination(shell, input, source) {
    const destination = resolveShellPath(shell, input);
    if (await shell.fs.exists(destination) && (await shell.fs.stat(destination)).isDirectory()) {
        return fsUtils.resolve(destination, fsUtils.basename(source));
    }
    return destination;
}

function readStdin(shell) {
    let content = '';
    let chunk;
    while ((chunk = shell.stdin.read()) !== null) content += String(chunk);
    return content;
}

async function readTextFile(shell, input) {
    const path = resolveShellPath(shell, input);
    if (!await shell.fs.exists(path)) throw new Error(`File not found: ${input}`);
    if ((await shell.fs.stat(path)).isDirectory()) throw new Error(`Path is a directory: ${input}`);
    return shell.fs.readFile(path, 'utf-8');
}

function searchStatus(matches) {
    return {
        __shellPipelineStatus: {
            succeeded: matches > 0,
            continuePipeline: true,
            silentFailure: matches === 0
        }
    };
}

function reportedFailure() {
    return {
        __shellPipelineStatus: {
            succeeded: false,
            continuePipeline: false,
            silentFailure: true
        }
    };
}

function splitLines(content) {
    return content.split(/\r?\n/).filter((line, index, lines) => line || index < lines.length - 1);
}

function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function wildcardToRegExp(value) {
    return value.split('').map(character => {
        if (character === '*') return '.*';
        if (character === '?') return '.';
        return escapeRegExp(character);
    }).join('');
}

/**
 * @callback CommandHandler
 * @param {{ args: any[], flags: any }} param0
 * @param {ShellInstance} shell
 * @returns {void}
 */

/**
 * @typedef {Object} CommandConfig
 * @property {string} description
 * @property {string} usage
 * @property {Object} options
 * @property {string} category
 * @property {boolean} [literalArguments]
 * @property {CommandHandler} handler
 */

class CommandRegistry {
    constructor() {
        this.commands = new Map();
        this.categories = new Map([
            ['general', {
                title: 'General commands'
            }]
        ]);
    }

    /**
     * Register command
     * @param {string|string[]} name 
     * @param {CommandConfig} config
     */
    register(name, config = {}) {
        if (Array.isArray(name)) {
            name.forEach(n => {
                this.commands.set(n, {
                    description: config.description ?? '',
                    usage: config.usage ?? n,
                    options: config.options ?? {},
                    category: config.category ?? 'general',
                    literalArguments: config.literalArguments ?? false,
                    handler: config.handler ?? (() => true)
                });
            })
        } else {
            this.commands.set(name, {
                description: config.description ?? '',
                usage: config.usage ?? name,
                options: config.options ?? {},
                category: config.category ?? 'general',
                literalArguments: config.literalArguments ?? false,
                handler: config.handler ?? (() => true)
            });
        }
    }

    /**
     * @param {string} category 
     * @param {Object} config 
     */
    addCategory(category, config = {}) {
        if (this.categories.has(category)) {
            throw new Error(`Category ${category} already exists.`);
        }
        this.categories.set(category, {
            title: capitalizeFirstLetter(config.title ?? category)
        });
    }

    deregister(name) {
        this.commands.delete(name);
    }

    list() {
        return this.commands.keys();
    }

    get(name) {
        return this.commands.get(name);
    }

    has(name) {
        return this.commands.has(name);
    }
}

const commandRegistry = new CommandRegistry();

commandRegistry.addCategory('built-in', {
    title: 'Built-in commands'
})
commandRegistry.addCategory('file', { title: 'File commands' });
commandRegistry.addCategory('text', { title: 'Text commands' });
commandRegistry.addCategory('system', { title: 'System commands' });

//=========== File and directory operations ===========//

// Change directory
commandRegistry.register(['cd', 'chdir'], {
    description: 'Displays the name of the current directory or changes the current directory.',
    usage: 'cd|chdir [path]',
    options: {
        '[path]': 'Changes to this directory. Use .. for the parent directory.'
    },
    category: 'built-in',
    handler: async ({ args }, shell) => {
        const target = args[0];
        if (!target) {
            shell.stdout.write(shell.getPwd() + '\n');
            return true;
        }

        try {
            const dir = resolveShellPath(shell, target);
            if (!await shell.fs.exists(dir)) throw new Error(`Directory not found: ${target}`);
            if (!(await shell.fs.stat(dir)).isDirectory()) throw new Error(`Not a directory: ${target}`);
            shell.setCwd(dir);
            return true;
        } catch (error) {
            shell.stderr.write(error.message + '\n');
            return false;
        }
    }
});

// List directory
commandRegistry.register('dir', {
    description: 'Displays a list of a directory\'s files and subdirectories.',
    usage: 'dir [path] [/a[:d|-d]] [/o[:n|-n]] [/s] [/b]',
    options: {
        '/a[:d|-d]': 'Lists all entries, only directories, or only files. Other Windows attributes are not modeled by the VFS.',
        '/o[:n|-n]': 'Sorts by name; -n reverses the order.',
        '/s': 'Lists entries in the selected directory and all subdirectories.',
        '/b': 'Displays bare paths. With /s, each line is a full path.'
    },
    category: 'built-in',
    handler: async ({ args }, shell) => {
        const attributeArg = args.find(arg => /^\/a(?::)?-?d$/i.test(arg) || /^\/a$/i.test(arg));
        const sortArg = args.find(arg => /^\/o(?::)?-?n$/i.test(arg));
        const displaySubdir = args.some(arg => /^\/s$/i.test(arg));
        const displayMinimally = args.some(arg => /^\/b$/i.test(arg));
        const directoriesOnly = /^\/a(?::)?d$/i.test(attributeArg || '');
        const filesOnly = /^\/a(?::)?-d$/i.test(attributeArg || '');
        const reverseNameOrder = /^\/o(?::)?-n$/i.test(sortArg || '');
        const target = args.find(arg => !/^\/(?:a(?::)?-?d?|o(?::)?-?n?|s|b)$/i.test(arg)) || '.';

        let directory;
        let namePattern;
        try {
            const path = resolveShellPath(shell, target);
            const name = fsUtils.basename(path);
            if (/[*?]/.test(name)) {
                namePattern = new RegExp(`^${wildcardToRegExp(name)}$`, 'i');
                directory = fsUtils.dirname(path);
            } else {
                if (!await shell.fs.exists(path)) throw new Error(`Path not found: ${target}`);
                if ((await shell.fs.stat(path)).isDirectory()) directory = path;
                else {
                    namePattern = new RegExp(`^${escapeRegExp(name)}$`, 'i');
                    directory = fsUtils.dirname(path);
                }
            }
        } catch (error) {
            shell.stderr.write(error.message + '\n');
            return false;
        }
        // Stream entries as they are discovered.  Collecting a recursive
        // `readdir()` result first makes `dir C:/ /s` appear frozen until the
        // whole disk has been traversed.
        let matched = false;
        const printDirectory = async (currentDirectory) => {
            const entries = await shell.fs.readdir(currentDirectory);
            entries.sort((left, right) => reverseNameOrder ? right.localeCompare(left) : left.localeCompare(right));
            for (const name of entries) {
                const path = fsUtils.resolve(currentDirectory, name);
                // A stat is still required for recursive traversal; avoid it
                // for a non-recursive bare listing.
                const stat = displaySubdir || !displayMinimally || directoriesOnly || filesOnly
                    ? await shell.fs.stat(path)
                    : null;

                if ((namePattern && !namePattern.test(name)) ||
                    (directoriesOnly && !stat.isDirectory()) || (filesOnly && stat.isDirectory())) {
                    if (displaySubdir && stat.isDirectory()) await printDirectory(path);
                    continue;
                }
                matched = true;

                if (displayMinimally) {
                    shell.stdout.write((displaySubdir ? path : name) + '\n');
                } else {
                    const date = stat.mtime;
                    let dateString = '';
                    if (isNaN(date)) {
                        dateString = 'Invalid date';
                    } else {
                        const day = date.format("yyyy/MM/dd");
                        const time = (date.format("hh") < 13 ? date.format("hh:mm") : new Date(date.getTime() - 12 * 1000 * 60 * 60).format("hh:mm")) + (date.format("hh") < 12 ? ' AM' : ' PM');
                        dateString = day + ' ' + time;
                    }
                    shell.stdout.write(dateString + '\t' + (stat.isDirectory() ? '<DIR>\t\t' : '\t' + stat.size + '\t') + name + '\n');
                }

                if (displaySubdir && stat.isDirectory()) {
                    await printDirectory(path);
                }
            }
        };

        await printDirectory(directory);
        if (namePattern && !matched) {
            shell.stderr.write(`File not found: ${target}\n`);
            return false;
        }
        return true;
    }
})

// Make directory
commandRegistry.register(['md', 'mkdir'], {
    description: 'Creates a directory or subdirectory.',
    usage: 'md|mkdir <path>',
    options: {
        '<path>': 'Specifies the name and location of the new directory. The maximum length of any single path is determined by the file system. This is a required parameter.'
    },
    category: 'built-in',
    handler: async ({ args }, shell) => {
        const dirname = args[0];
        if (!dirname) {
            shell.stderr.write('Usage: md|mkdir <path>\n');
            return false;
        }

        try {
            await shell.fs.mkdir(resolveShellPath(shell, dirname), { recursive: true });
            return true;
        } catch (e) {
            shell.stderr.write(e.message + '\n');
            return false;
        }
    }
})

// Remove directory
commandRegistry.register(['rd', 'rmdir'], {
    description: 'Deletes a directory.',
    usage: 'rd|rmdir <path> [/s [/q]]',
    options: {
        '<path>': 'Specifies the location and the name of the directory that you want to delete.',
        '/s': 'Deletes a directory tree (the specified directory and all its subdirectories, including all files).',
        '/q': 'Specifies quiet mode. Does not prompt for confirmation when deleting a directory tree. The /q parameter works only if /s is also specified. CAUTION: When you run in quiet mode, the entire directory tree is deleted without confirmation. Make sure that important files are moved or backed up before using the /q command-line option.'
    },
    category: 'built-in',
    handler: async ({ args }, shell) => {
        const [dirname, ...options] = args;
        if (!dirname || options.some(option => !/^\/[sq]$/i.test(option))) {
            shell.stderr.write('Usage: rd|rmdir <path> [/s [/q]]\n');
            return false;
        }

        try {
            const dir = resolveShellPath(shell, dirname);
            const cwd = shell.getPwd().toUpperCase();
            if (dir === shell.root || cwd === dir.toUpperCase() || cwd.startsWith(dir.toUpperCase() + '/')) {
                throw new Error(`Cannot remove the current directory or one of its parents: ${dir}`);
            }
            if (!(await shell.fs.stat(dir)).isDirectory()) throw new Error(`Not a directory: ${dirname}`);
            const recursive = options.some(option => /^\/s$/i.test(option));
            const quiet = options.some(option => /^\/q$/i.test(option));
            if (recursive && !quiet && !/^y(?:es)?$/i.test((await shell.input(
                `Confirm to remove the directory ${dir} (y/n)?`
            )).trim())) {
                shell.stderr.write('Operation cancelled by user.\n');
                return false;
            }
            await shell.fs.rmdir(dir, { recursive });
            shell.stdout.write('Directory removed successfully\n');
            return true;
        } catch (e) {
            shell.stderr.write(e.message + '\n');
            return false;
        }
    }
})

// Remove file
commandRegistry.register(['del', 'erase'], {
    description: 'Deletes a file.',
    usage: 'del|erase <path> [/p] [/q]',
    options: {
        '<path>': 'Specifies the file to delete.',
        '/p': 'Prompts for confirmation before deleting the specified file.',
        '/q': 'Specifies quiet mode. You are not prompted for delete confirmation.'
    },
    category: 'built-in',
    handler: async ({ args }, shell) => {
        const [path, ...options] = args;
        if (!path || options.some(option => !/^\/[pq]$/i.test(option))) {
            shell.stderr.write('Usage: del|erase <path> [/p] [/q]\n');
            return false;
        }

        try {
            const resolvedPath = resolveShellPath(shell, path);
            if ((await shell.fs.stat(resolvedPath)).isDirectory()) throw new Error('Access is denied. Use rd or rmdir to delete a directory.');
            const prompt = options.some(option => /^\/p$/i.test(option)) && !options.some(option => /^\/q$/i.test(option));
            if (prompt && !/^y(?:es)?$/i.test((await shell.input('Are you sure (y/n)?')).trim())) return false;
            await shell.fs.rm(resolvedPath);
            shell.stdout.write('Removed successfully\n');
        } catch (e) {
            shell.stderr.write(`Could not delete ${path}: ${e.message}\n`);
            return false;
        }

        return true;
    }
})

commandRegistry.register(['copy', 'cp'], {
    description: 'Copies a file to another location.',
    usage: 'copy <source> <destination>',
    category: 'file',
    handler: async ({ args }, shell) => {
        if (args.length !== 2) {
            shell.stderr.write('Usage: copy <source> <destination>\n');
            return false;
        }
        try {
            const source = resolveShellPath(shell, args[0]);
            const destination = await resolveDestination(shell, args[1], source);
            if (!await shell.fs.exists(source) || (await shell.fs.stat(source)).isDirectory()) {
                throw new Error(`File not found: ${args[0]}`);
            }
            if (source === destination) throw new Error('Cannot copy a file onto itself.');
            await shell.fs.copyFile(source, destination);
            shell.stdout.write('        1 file(s) copied.\n');
            return true;
        } catch (error) {
            shell.stderr.write(error.message + '\n');
            return false;
        }
    }
});

commandRegistry.register(['move', 'mv'], {
    description: 'Moves a file or directory to another location.',
    usage: 'move <source> <destination>',
    category: 'file',
    handler: async ({ args }, shell) => {
        if (args.length !== 2) {
            shell.stderr.write('Usage: move <source> <destination>\n');
            return false;
        }
        try {
            const source = resolveShellPath(shell, args[0]);
            const destination = await resolveDestination(shell, args[1], source);
            if (!await shell.fs.exists(source)) throw new Error(`Path not found: ${args[0]}`);
            if (source === shell.root || destination.startsWith(fsUtils.toDirFormat(source))) {
                throw new Error('Cannot move a directory into itself.');
            }
            await shell.fs.rename(source, destination);
            shell.stdout.write('        1 item(s) moved.\n');
            return true;
        } catch (error) {
            shell.stderr.write(error.message + '\n');
            return false;
        }
    }
});

commandRegistry.register(['ren', 'rename'], {
    description: 'Renames a file or directory.',
    usage: 'ren <path> <new-name>',
    category: 'file',
    handler: async ({ args }, shell) => {
        if (args.length !== 2 || !args[1] || /^[.]{1,2}$/.test(args[1]) || /[\\/:]/.test(args[1])) {
            shell.stderr.write('Usage: ren <path> <new-name>\n');
            return false;
        }
        try {
            const source = resolveShellPath(shell, args[0]);
            const destination = fsUtils.resolve(fsUtils.dirname(source), args[1]);
            if (!await shell.fs.exists(source)) throw new Error(`Path not found: ${args[0]}`);
            await shell.fs.rename(source, destination);
            return true;
        } catch (error) {
            shell.stderr.write(error.message + '\n');
            return false;
        }
    }
});

commandRegistry.register(['type', 'cat'], {
    description: 'Displays the contents of one or more text files.',
    usage: 'type|cat [file...]',
    category: 'text',
    handler: async ({ args }, shell) => {
        if (!args.length) {
            if (shell.stdin.readableEnded) {
                shell.stdout.write(readStdin(shell));
                return true;
            }
            shell.stderr.write('Usage: type|cat <file> [file...]\n');
            return false;
        }
        try {
            for (const file of args) {
                shell.stdout.write(await readTextFile(shell, file));
            }
            return true;
        } catch (error) {
            shell.stderr.write(error.message + '\n');
            return false;
        }
    }
});

commandRegistry.register('touch', {
    description: 'Creates an empty file or updates a file timestamp.',
    usage: 'touch <file>',
    category: 'file',
    handler: async ({ args }, shell) => {
        if (args.length !== 1) {
            shell.stderr.write('Usage: touch <file>\n');
            return false;
        }
        try {
            const path = resolveShellPath(shell, args[0]);
            if (await shell.fs.exists(path) && (await shell.fs.stat(path)).isDirectory()) throw new Error(`Path is a directory: ${args[0]}`);
            const content = await shell.fs.exists(path) ? await shell.fs.readFile(path) : new Uint8Array();
            await shell.fs.writeFile(path, content);
            return true;
        } catch (error) {
            shell.stderr.write(error.message + '\n');
            return false;
        }
    }
});

commandRegistry.register('tree', {
    description: 'Graphically displays the directory structure.',
    usage: 'tree [path] [/f] [/a]',
    options: {
        '/f': 'Displays file names in addition to directories.',
        '/a': 'Uses ASCII tree characters instead of extended characters.'
    },
    category: 'file',
    handler: async ({ args }, shell) => {
        try {
            const includeFiles = args.some(arg => /^\/f$/i.test(arg));
            const ascii = args.some(arg => /^\/a$/i.test(arg));
            const target = args.find(arg => !/^\/[fa]$/i.test(arg)) || '.';
            const root = resolveShellDirectory(shell, target);
            if (!await shell.fs.exists(root) || !(await shell.fs.stat(root)).isDirectory()) throw new Error(`Directory not found: ${target}`);

            const characters = ascii
                ? { branch: '+-', last: '\\-', vertical: '|  ', space: '   ' }
                : { branch: '├─', last: '└─', vertical: '│  ', space: '   ' };
            const displayRoot = root === shell.root
                ? `${shell.root.slice(0, -1)}.`
                : root.replaceAll('/', '\\').replace(/\\$/, '');
            let renderedEntries = 0;

            shell.stdout.write('Folder PATH listing\n');
            shell.stdout.write(`${displayRoot}\n`);

            const listEntries = async directory => {
                const names = await shell.fs.readdir(directory);
                const entries = await Promise.all(names.map(async name => {
                    const path = fsUtils.resolve(directory, name);
                    return { name, path, stat: await shell.fs.stat(path) };
                }));
                return entries
                    .filter(entry => includeFiles || entry.stat.isDirectory())
                    .sort((left, right) => {
                        if (left.stat.isDirectory() !== right.stat.isDirectory()) return left.stat.isDirectory() ? -1 : 1;
                        return left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: 'base' });
                    });
            };

            const renderDirectory = async (directory, prefix = '') => {
                const entries = await listEntries(directory);
                for (let index = 0; index < entries.length; index++) {
                    const entry = entries[index];
                    const isLast = index === entries.length - 1;
                    shell.stdout.write(`${prefix}${isLast ? characters.last : characters.branch}${entry.name}\n`);
                    renderedEntries++;
                    if (renderedEntries % 64 === 0) await new Promise(resolve => setTimeout(resolve, 0));
                    if (entry.stat.isDirectory()) {
                        await renderDirectory(entry.path, prefix + (isLast ? characters.space : characters.vertical));
                    }
                }
            };

            const initialEntries = await listEntries(root);
            if (initialEntries.length === 0) shell.stdout.write('No subfolders exist\n');
            else {
                for (let index = 0; index < initialEntries.length; index++) {
                    const entry = initialEntries[index];
                    const isLast = index === initialEntries.length - 1;
                    shell.stdout.write(`${isLast ? characters.last : characters.branch}${entry.name}\n`);
                    renderedEntries++;
                    if (renderedEntries % 64 === 0) await new Promise(resolve => setTimeout(resolve, 0));
                    if (entry.stat.isDirectory()) {
                        await renderDirectory(entry.path, isLast ? characters.space : characters.vertical);
                    }
                }
            }
            return true;
        } catch (error) {
            shell.stderr.write(error.message + '\n');
            return false;
        }
    }
});

//=========== System info and management ===========//

commandRegistry.register('tasklist', {
    description: 'Displays a list of currently running processes on the local computer.',
    usage: 'tasklist',
    category: 'built-in',
    handler: (_, shell) => {
        const table = terminalTable(shell.stdout, [{
            size: 25,
            text: 'Image Name'
        }, {
            size: 8,
            text: 'PID',
            align: 'right'
        }, {
            size: 16,
            text: 'Session Name'
        }, {
            size: 16,
            text: 'Runtime ID'
        }]);

        const tasklist = ModuleManager.get('tasklist');
        tasklist.list().forEach(k => {
            try {
                const task = tasklist.get(k);
                table.row([{ text: fsUtils.basename(task.__filename || '') }, { text: String(task.process.pid) }, { text: task.title }, { text: k }]);
            } catch (e) {
                console.error(e);
            }
        })

        shell.stdout.write('\r\n');

        return true;
    }
})

commandRegistry.register('shutdown', {
    description: 'Closes the local Winbows session, or reloads it with /r.',
    usage: 'shutdown [/r]',
    options: {
        '/r': 'Restarts the computer after shutdown.'
    },
    category: 'built-in',
    handler: async ({ args }, shell) => {
        if (args.includes('/r')) {
            location.reload();
            return;
        }

        setTimeout(() => {
            stat.set('Kernel.WRT.available', false);
            const tasklist = ModuleManager.get('tasklist');
            tasklist.list().forEach(k => {
                tasklist.get(k)?.kill();
            })
            viewport.root.innerHTML = '';
        })
    }
})

commandRegistry.register('taskkill', {
    description: 'Terminates Winbows processes by process ID or image name.',
    usage: 'taskkill {/pid <processID> | /im <imagename>} [/f]',
    options: {
        '/pid <processID>': 'Specifies the process ID of the process to be terminated.',
        '/im <imagename>': 'Specifies an image name. The * wildcard is supported.',
        '/f': 'Forces termination (the only supported termination mode).'
    },
    category: 'built-in',
    handler: ({ args }, shell) => {
        const selector = args.findIndex(arg => /^\/(?:pid|im)$/i.test(arg));
        const value = selector >= 0 ? args[selector + 1] : undefined;
        const byPid = /^\/pid$/i.test(args[selector]);
        if (!value || (byPid && !/^\d+$/.test(value))) {
            shell.stderr.write('Usage: taskkill {/pid <processID> | /im <imagename>} [/f]\n');
            return false;
        }
        const pattern = byPid ? null : new RegExp(`^${value.split('*').map(escapeRegExp).join('.*')}$`, 'i');
        const candidates = byPid
            ? [processes.get(Number(value))].filter(Boolean)
            : processes.list().filter(process => {
                const image = fsUtils.basename(process.name || process.argv0 || '');
                return pattern.test(image);
            });
        const terminated = candidates.filter(process => processes.kill(process.pid, 'SIGKILL'));
        if (!terminated.length) {
            shell.stderr.write(`ERROR: The process '${value}' was not found.\n`);
            return false;
        }
        for (const process of terminated) {
            shell.stdout.write(`SUCCESS: Process with PID ${process.pid} has been terminated.\n`);
        }
        return true;
    }
})

commandRegistry.register('start', {
    description: 'Opens a URI with its registered Winbows app.',
    usage: 'start <URI> [--new-window]',
    options: {
        '<URI>': 'Specifies the URI to open.',
        '--new-window': 'Opens an HTTP or HTTPS URI in the browser.'
    },
    category: 'built-in',
    handler: async ({ flags, args }, shell) => {
        const uri = parseURI(args[0] ?? '');
        if (!uri.scheme) {
            shell.stderr.write(`Invalid URI: ${args[0]}\n`);
            return false;
        }

        if (['http', 'https'].includes(uri.scheme) && flags['new-window']) {
            window.open(args[0], '_blank');
            return true;
        }

        const applicationCatalog = ModuleManager.get("ApplicationCatalog");
        const app = applicationCatalog.resolveProtocol(uri.scheme);
        if (!app) {
            shell.stderr.write(`Can not find scheme: ${uri.scheme}.\n`);
            return false;
        }

        try {
            const wrtLauncher = ModuleManager.get("WRTLauncher");
            const { runtime } = await wrtLauncher.createPackage(app.packageName, {
                argv: [`--path="${uri.path}"`]
            });
            runtime.main();
            return true;
        } catch (e) {
            shell.stderr.write(e.message + '\n');
            return false;
        }
    }
})

// Set env variable
commandRegistry.register('set', {
    description: 'Displays or sets environment variables in this shell.',
    usage: 'set [name[=value]]',
    options: {
        '<name>': 'Specifies the env variable name to set.',
        '<value>': 'Specifies the value to set.'
    },
    category: 'built-in',
    literalArguments: true,
    handler: ({ args }, shell) => {
        if (!args[0]?.includes('=')) {
            const prefix = args.join(' ').toUpperCase();
            const matches = Object.entries(shell.getAllEnv()).filter(([key]) => key.toUpperCase().startsWith(prefix));
            for (const [key, value] of matches) shell.stdout.write(`${key}=${value}\n`);
            if (matches.length) return true;
            shell.stderr.write(`Environment variable not found: ${args.join(' ')}\n`);
            return false;
        }
        try {
            const assignments = [];
            for (const arg of args) {
                const match = /^([^=\s]+)=(.*)$/s.exec(arg);
                if (match) assignments.push([match[1], match[2]]);
                else if (assignments.length) assignments.at(-1)[1] += ' ' + arg;
                else throw new Error('Usage: set [name[=value]]');
            }
            for (const [key, value] of assignments) shell.setEnv(key, value);
            return true;
        } catch (e) {
            shell.stderr.write(e.message + '\n');
            return false;
        }
    }
});

commandRegistry.register('path', {
    description: 'Displays or sets the executable search path.',
    usage: 'path ["directory[;directory...]"]',
    category: 'built-in',
    literalArguments: true,
    handler: ({ args }, shell) => {
        if (args.length) shell.setEnv('PATH', args.join(' '));
        else shell.stdout.write(`PATH=${shell.getEnv('PATH') ?? ''}\n`);
        return true;
    }
});

// Unset env variable
commandRegistry.register('unset', {
    description: 'Unset an env variable.',
    usage: 'unset <name>',
    options: {
        '<name>': 'Specifies the env variable name to unset.'
    },
    category: 'built-in',
    handler: ({ args, flag }, shell) => {
        if (args.length !== 1) {
            shell.stderr.write('Usage: unset <name>\n');
            return false;
        }
        try {
            shell.unsetEnv(args[0]);
            return true;
        } catch (e) {
            shell.stderr.write(e.message + '\n');
            return false;
        }
    }
})

// List env keys
commandRegistry.register('env', {
    description: 'List all environtment variables.',
    usage: 'env',
    category: 'built-in',
    handler: (_, shell) => {
        const env = shell.getAllEnv();
        for (const [key, val] of Object.entries(env)) {
            shell.stdout.write(`${key}=${val}\n`);
        }
        return true;
    }
});

// Clear screen
commandRegistry.register('cls', {
    description: 'Clears the screen.',
    usage: 'cls',
    category: 'built-in',
    handler: (_, shell) => {
        shell.stdout.clear?.();
        return true;
    }
})

// Print Working Directory
commandRegistry.register('pwd', {
    description: 'Print the working directory.',
    usage: 'pwd',
    category: 'built-in',
    handler: (_, shell) => {
        let pwd = fsUtils.normalize(shell.root + shell.pwd);
        if (/^[a-zA-Z]:$/i.test(pwd)) {
            pwd += '/';
        }
        shell.stdout.write(pwd + '\n');
        return true;
    }
})

// Print Winbows Version
commandRegistry.register('ver', {
    description: 'Print Winbows version.',
    usage: 'ver',
    category: 'built-in',
    handler: (_, shell) => {
        shell.stdout.write(`Winbows11 [Version ${SystemInformation.version}]\n`);
        return true;
    }
})

// Exit shell
commandRegistry.register('exit', {
    description: 'Exit the shell.',
    usage: 'exit [code]',
    options: {
        '[code]': 'Specifies the exit code.'
    },
    category: 'built-in',
    handler: ({ args }, shell) => {
        const exitCode = Number(args[0] ?? 0);
        if (args.length > 1 || (args.length && !/^[+-]?\d+$/.test(args[0])) || !Number.isSafeInteger(exitCode)) {
            shell.stderr.write('Usage: exit [code]\n');
            return false;
        }
        shell.dispose(exitCode);
        return { __shellPipelineStatus: { exitCode } };
    }
})

//==== Text processing and file operation assistance ====//

// Set title
commandRegistry.register('title', {
    description: 'Creates a title for the Command Prompt window.',
    usage: 'title [<string>]',
    options: {
        '<string>': 'Specifies the text to appear as the title of the Command Prompt window.'
    },
    category: 'built-in',
    literalArguments: true,
    handler: ({ args }, shell) => {
        shell.process.title = args.join(' ');
        return true;
    }
})

// Echo
commandRegistry.register('echo', {
    description: 'Displays a message.',
    usage: 'echo [<message>]',
    options: {
        '<message>': 'Specifies the message to display.'
    },
    category: 'built-in',
    literalArguments: true,
    handler: ({ args, flag }, shell) => {
        if (args.length === 0) {
            shell.stdout.write('\n');
            return true;
        }
        shell.stdout.write(args.join(' ') + '\n');
        return true;
    }
})

commandRegistry.register('more', {
    description: 'Displays text from a file or pipeline input.',
    usage: 'more [file]',
    category: 'text',
    handler: async ({ args }, shell) => {
        try {
            const content = args.length ? await readTextFile(shell, args[0]) : readStdin(shell);
            if (!content && !args.length) return true;
            shell.stdout.write(content);
            if (content && !content.endsWith('\n')) shell.stdout.write('\n');
            return true;
        } catch (error) {
            shell.stderr.write(error.message + '\n');
            return false;
        }
    }
});

commandRegistry.register('sort', {
    description: 'Sorts lines from a file or pipeline input.',
    usage: 'sort [/r] [file]',
    category: 'text',
    handler: async ({ args }, shell) => {
        try {
            const reverse = args.some(arg => /^\/r$/i.test(arg));
            const file = args.find(arg => !/^\/r$/i.test(arg));
            const content = file ? await readTextFile(shell, file) : readStdin(shell);
            const lines = content.split(/\r?\n/).filter((line, index, all) => line || index < all.length - 1);
            lines.sort((a, b) => a.localeCompare(b));
            if (reverse) lines.reverse();
            shell.stdout.write(lines.join('\n') + (lines.length ? '\n' : ''));
            return true;
        } catch (error) {
            shell.stderr.write(error.message + '\n');
            return false;
        }
    }
});

commandRegistry.register('find', {
    description: 'Searches for a literal text string in a file or pipeline input.',
    usage: 'find [/v] [/c] [/n] [/i] <string> [file...]',
    options: {
        '/v': 'Displays lines that do not contain the string.',
        '/c': 'Displays only the number of matching lines.',
        '/n': 'Displays line numbers with matching lines.',
        '/i': 'Performs a case-insensitive search.'
    },
    category: 'text',
    literalArguments: true,
    handler: async ({ args }, shell) => {
        const ignoreCase = args.some(arg => /^\/i$/i.test(arg));
        const showLineNumbers = args.some(arg => /^\/n$/i.test(arg));
        const invert = args.some(arg => /^\/v$/i.test(arg));
        const countOnly = args.some(arg => /^\/c$/i.test(arg));
        const values = args.filter(arg => !/^\/[vcni]$/i.test(arg));
        if (!values.length) {
            shell.stderr.write('Usage: find [/v] [/c] [/n] [/i] <string> [file...]\n');
            return reportedFailure();
        }
        try {
            const [needle, ...files] = values;
            const matchNeedle = ignoreCase ? needle.toLocaleLowerCase() : needle;
            let count = 0;
            const inputs = files.length
                ? await Promise.all(files.map(async file => ({ file, content: await readTextFile(shell, file) })))
                : [{ file: null, content: readStdin(shell) }];
            for (const input of inputs) {
                let inputCount = 0;
                splitLines(input.content).forEach((line, index) => {
                    const subject = ignoreCase ? line.toLocaleLowerCase() : line;
                    const matched = subject.includes(matchNeedle);
                    if (invert ? !matched : matched) {
                        if (!countOnly) shell.stdout.write((showLineNumbers ? `${index + 1}:` : '') + line + '\n');
                        inputCount++;
                        count++;
                    }
                });
                if (countOnly) shell.stdout.write(`---------- ${input.file || 'STDIN'}: ${inputCount}\n`);
            }
            return searchStatus(count);
        } catch (error) {
            shell.stderr.write(error.message + '\n');
            return reportedFailure();
        }
    }
});

commandRegistry.register('findstr', {
    description: 'Searches for text or wildcard patterns in a file or pipeline input.',
    usage: 'findstr [/b] [/e] [/l | /r] [/i] [/x] [/v] [/n] [/m] [/o] <pattern> [file...]',
    options: {
        '<pattern>': 'Searches text by default; * matches any sequence and ? matches one character.',
        '/b': 'Matches only at the beginning of a line.',
        '/e': 'Matches only at the end of a line.',
        '/l': 'Treats the pattern literally.',
        '/r': 'Treats the pattern as a regular expression.',
        '/i': 'Performs a case-insensitive search.',
        '/x': 'Matches the entire line.',
        '/v': 'Displays lines that do not match.',
        '/n': 'Displays line numbers.',
        '/m': 'Displays only file names containing a match.',
        '/o': 'Displays the character offset of each match.',
        '/c:<string>': 'Uses the specified text as one literal search string.'
    },
    category: 'text',
    literalArguments: true,
    handler: async ({ args }, shell) => {
        const optionPattern = /^\/(?:b|e|l|r|i|x|v|n|m|o)$/i;
        const literalToken = args.find(arg => /^\/c:/i.test(arg));
        const values = args.filter(arg => !optionPattern.test(arg) && arg !== literalToken);
        const needle = literalToken ? literalToken.slice(3) : values.shift();
        if (needle === undefined) {
            shell.stderr.write('Usage: findstr [/b] [/e] [/l | /r] [/i] [/x] [/v] [/n] [/m] [/o] <pattern> [file...]\n');
            return reportedFailure();
        }
        const literal = !!literalToken || args.some(arg => /^\/l$/i.test(arg));
        const regularExpression = !literal && args.some(arg => /^\/r$/i.test(arg));
        const exact = args.some(arg => /^\/x$/i.test(arg));
        const beginning = args.some(arg => /^\/b$/i.test(arg));
        const ending = args.some(arg => /^\/e$/i.test(arg));
        const invert = args.some(arg => /^\/v$/i.test(arg));
        const showLineNumbers = args.some(arg => /^\/n$/i.test(arg));
        const filenamesOnly = args.some(arg => /^\/m$/i.test(arg));
        const showOffset = args.some(arg => /^\/o$/i.test(arg));
        const flags = args.some(arg => /^\/i$/i.test(arg)) ? 'i' : '';
        const hasWildcard = !literal && !regularExpression && /[*?]/.test(needle);
        let expression = regularExpression
            ? needle.replaceAll('\\<', '\\b').replaceAll('\\>', '\\b')
            : hasWildcard ? wildcardToRegExp(needle) : escapeRegExp(needle);
        if (exact || hasWildcard) expression = `^(?:${expression})$`;
        else expression = `${beginning ? '^' : ''}(?:${expression})${ending ? '$' : ''}`;

        try {
            const regex = new RegExp(expression, flags);
            const files = values;
            const inputs = files.length
                ? await Promise.all(files.map(async file => ({ file, content: await readTextFile(shell, file) })))
                : [{ file: null, content: readStdin(shell) }];
            let count = 0;
            for (const input of inputs) {
                let fileMatched = false;
                splitLines(input.content).forEach((line, index) => {
                    const match = regex.exec(line);
                    const matched = match !== null;
                    if (invert ? !matched : matched) {
                        count++;
                        fileMatched = true;
                        if (!filenamesOnly) {
                            const prefix = `${showLineNumbers ? `${index + 1}:` : ''}${showOffset ? `${match?.index ?? 0}:` : ''}`;
                            shell.stdout.write(prefix + line + '\n');
                        }
                    }
                });
                if (filenamesOnly && fileMatched && input.file) shell.stdout.write(input.file + '\n');
            }
            return searchStatus(count);
        } catch (error) {
            if (error instanceof SyntaxError) shell.stderr.write(`FINDSTR: Invalid regular expression: ${error.message}\n`);
            else shell.stderr.write(error.message + '\n');
            return reportedFailure();
        }
    }
});

commandRegistry.register('fc', {
    description: 'Compares the contents of two text files.',
    usage: 'fc <file1> <file2>',
    category: 'text',
    handler: async ({ args }, shell) => {
        if (args.length !== 2) {
            shell.stderr.write('Usage: fc <file1> <file2>\n');
            return false;
        }
        try {
            const [left, right] = await Promise.all(args.map(file => readTextFile(shell, file)));
            if (left === right) {
                shell.stdout.write('FC: no differences encountered\n');
                return true;
            }
            const leftLines = left.split(/\r?\n/);
            const rightLines = right.split(/\r?\n/);
            const length = Math.max(leftLines.length, rightLines.length);
            for (let index = 0; index < length; index++) {
                if (leftLines[index] !== rightLines[index]) {
                    shell.stdout.write(`***** ${args[0]}\n${leftLines[index] ?? ''}\n`);
                    shell.stdout.write(`***** ${args[1]}\n${rightLines[index] ?? ''}\n`);
                }
            }
            return false;
        } catch (error) {
            shell.stderr.write(error.message + '\n');
            return false;
        }
    }
});

commandRegistry.register('where', {
    description: 'Locates built-ins, registered apps, or executables in the current directory and PATH.',
    usage: 'where <name>',
    category: 'file',
    handler: async ({ args }, shell) => {
        if (args.length !== 1) {
            shell.stderr.write('Usage: where <name>\n');
            return false;
        }
        const name = args[0].toLowerCase();
        const matches = new Set();
        if (commandRegistry.has(name)) matches.add(`${name} (built-in command)`);

        const applicationCatalog = ModuleManager.get("ApplicationCatalog");
        const app = applicationCatalog?.resolveCommand(args[0]);
        if (app) {
            matches.add(app.entryPath);
        }

        if (/[*?]/.test(name)) {
            const path = resolveShellPath(shell, args[0]);
            const directory = fsUtils.dirname(path);
            const pattern = new RegExp(`^${wildcardToRegExp(fsUtils.basename(path))}$`, 'i');
            for (const entry of await shell.fs.readdir(directory)) {
                if (pattern.test(entry)) matches.add(fsUtils.resolve(directory, entry));
            }
        } else {
            for (const path of await findExecutablePaths(shell, args[0])) matches.add(path);
            const path = resolveShellPath(shell, args[0]);
            if (await shell.fs.exists(path)) matches.add(path);
        }
        if (!matches.size) {
            shell.stderr.write(`INFO: Could not find files for the given pattern(s).\n`);
            return false;
        }
        shell.stdout.write([...matches].join('\n') + '\n');
        return true;
    }
});

commandRegistry.register('pause', {
    description: 'Pauses execution until Enter is pressed.',
    usage: 'pause',
    category: 'built-in',
    handler: async (_, shell) => {
        await shell.input('Press Enter to continue...', 'normal');
        shell.stdout.write('\n');
        return true;
    }
});

commandRegistry.register('hostname', {
    description: 'Displays the system host name.',
    usage: 'hostname',
    category: 'system',
    handler: (_, shell) => {
        shell.stdout.write((shell.getEnv('COMPUTERNAME') || 'WINBOWS11') + '\n');
        return true;
    }
});

commandRegistry.register('whoami', {
    description: 'Displays the current user name.',
    usage: 'whoami',
    category: 'system',
    handler: (_, shell) => {
        shell.stdout.write((shell.getEnv('USERNAME') || shell.getEnv('USER') || 'User') + '\n');
        return true;
    }
});

commandRegistry.register('date', {
    description: 'Displays the current date.',
    usage: 'date',
    category: 'system',
    handler: (_, shell) => {
        shell.stdout.write(new Date().toLocaleDateString() + '\n');
        return true;
    }
});

commandRegistry.register('time', {
    description: 'Displays the current time.',
    usage: 'time',
    category: 'system',
    handler: (_, shell) => {
        shell.stdout.write(new Date().toLocaleTimeString() + '\n');
        return true;
    }
});

commandRegistry.register('systeminfo', {
    description: 'Displays basic Winbows system information.',
    usage: 'systeminfo',
    category: 'system',
    handler: (_, shell) => {
        shell.stdout.write(`Host Name: ${shell.getEnv('COMPUTERNAME') || 'WINBOWS11'}\n`);
        shell.stdout.write(`OS Name: Winbows11\n`);
        shell.stdout.write(`OS Version: ${SystemInformation.version}\n`);
        shell.stdout.write(`Current Directory: ${shell.getPwd()}\n`);
        return true;
    }
});

// Help
commandRegistry.register('help', {
    description: 'Displays a list of the available commands or detailed help information on a specified command. If used without parameters, help lists and briefly describes every system command.',
    usage: 'help [<command>]',
    options: {
        '<command>': 'Specifies the command for which to display detailed help information.'
    },
    category: 'built-in',
    handler: ({ args, flag }, shell) => {
        if (args.length !== 0) {
            const cmd = commandRegistry.get(args[0].toLowerCase());
            if (cmd) {
                shell.stdout.write(cmd.description + '\n\n');
                shell.stdout.write(cmd.usage + '\n');
                if (cmd.options && Object.keys(cmd.options).length > 0) {
                    shell.stdout.write('\n');
                    for (const [key, val] of Object.entries(cmd.options)) {
                        shell.stdout.write('  ' + formatTwoColumns(key, val, 12) + '\n');
                    }
                }
                return true;
            } else {
                shell.stderr.write(`Command not found: ${args[0]}\n`);
                return false;
            }
        }

        shell.stdout.write('For more information on a specific command, type HELP command-name');

        const categories = commandRegistry.categories.keys();
        for (const category of categories) {
            if (category === INTERNAL_CATEGORY) continue;
            shell.stdout.write(`\n\n${commandRegistry.categories.get(category).title}`);
            for (const cmd of commandRegistry.commands.keys()) {
                if (commandRegistry.commands.get(cmd).category === category) {
                    shell.stdout.write('\n' + formatTwoColumns(cmd, commandRegistry.commands.get(cmd).description));
                }
            }
        }

        shell.stdout.write('\n');

        return true;
    }
})

//==================== Easter Egg =======================//
commandRegistry.addCategory('easter-egg', {
    title: 'Easter eggs'
})

commandRegistry.register('nothing', {
    description: 'Nothing beats a jet2 holiday!',
    usage: 'nothing',
    category: 'easter-egg',
    handler: async (_, shell) => {
        const parts = [
            { text: 'Nothing ', duration: 100 },
            { text: 'Beats ', duration: 100 },
            { text: 'A ', duration: 100 },
            { text: 'Jet2 ', duration: 100 },
            { text: 'Holiday!\n', duration: 100 },
            { text: 'And ', duration: 100 },
            { text: 'Right ', duration: 100 },
            { text: 'Now ', duration: 100 },
            { text: 'You ', duration: 100 },
            { text: 'Can ', duration: 100 },
            { text: 'Save ', duration: 100 },
            { text: '£50 ', duration: 100 },
            { text: 'Per ', duration: 100 },
            { text: 'Person!\n', duration: 100 },
            { text: 'That’s ', duration: 100 },
            { text: '£200 ', duration: 100 },
            { text: 'Off ', duration: 100 },
            { text: 'For ', duration: 100 },
            { text: 'A ', duration: 100 },
            { text: 'Family ', duration: 100 },
            { text: 'Of ', duration: 100 },
            { text: '4!\n', duration: 100 }
        ];

        for (let i = 0; i < parts.length; i++) {
            shell.stdout.write(parts[i].text);
            await (function () {
                return new Promise(r => setTimeout(r, parts[i].duration));
            })();
        }

        return true;
    }
})

// ============== Internal commands ============== //
commandRegistry.addCategory(INTERNAL_CATEGORY, {
    title: ''
})

commandRegistry.register(`${INTERNAL_COMMAND_PREFIX}animation-speed`, {
    description: 'Set animation speed. (For development use only)',
    usage: `${INTERNAL_COMMAND_PREFIX}animation-speed <multiplier>`,
    options: {
        '<multiplier>': 'Specifies the animation speed multiplier.'
    },
    category: INTERNAL_CATEGORY,
    handler: ({ args }, shell) => {
        const multiplier = Number(args[0]);
        if (isNaN(multiplier)) {
            shell.stderr.write(`Usage: ${INTERNAL_COMMAND_PREFIX}animation-speed <multiplier>\n`);
            return false;
        }

        const animateProfiles = ModuleManager.get('BrowserWindow.internal.animationProfiles');
        for (const k of Object.keys(animateProfiles)) {
            animateProfiles[k].duration = animateProfiles[k].base * multiplier;
        }

        return true;
    }
})

commandRegistry.register(`${INTERNAL_COMMAND_PREFIX}wipe-data`, {
    description: 'Wipe all user data. (For development use only)',
    usage: `${INTERNAL_COMMAND_PREFIX}wipe-data`,
    category: INTERNAL_CATEGORY,
    handler: async ({ args }, shell) => {
        await shell.fs.rm("C:/", {
            recursive: true,
            force: true
        });

        return true;
    }
})

export { commandRegistry };
