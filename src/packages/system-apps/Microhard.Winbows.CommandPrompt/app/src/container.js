import { FitAddon } from '@xterm/addon-fit';
import "xterm/css/xterm.css";
import { connectTerminal, writeHexColor } from './terminalIO.js';

const style = document.createElement('style');
style.innerHTML = `.window-content * {color: #fff;font: 1rem monospace;white-space:pre-wrap;line-height: 1.12;} .window-content,.window-toolbar{background:rgb(18, 18, 18) !important;} *::selection{ background:#fff;color:#000} .xterm { height: inherit;}`;
document.head.appendChild(style);

browserWindow.setTheme('dark');
document.documentElement.classList.add('winui');
document.documentElement.classList.add('winui-no-background');
document.documentElement.classList.add('winui-dark');

document.body.style = `padding: .5rem; padding-right: 0;`;
const container = document.createElement('div');
container.style = `height: 100%;`;
document.body.appendChild(container);

process.title = Localization.t('app.title');

const deleteSequence = /^\x1B\[3(?:;\d+)?~$/;

function isDeleteSequence(data) {
    return deleteSequence.test(data);
}

function displayControlCharacters(value) {
    return value.replace(/[\x00-\x1F\x7F]/g, character => {
        const code = character.charCodeAt(0);
        if (code === 0x7F) return '^?';
        return '^' + String.fromCharCode(code + 64);
    });
}

function displayedLength(value, end = value.length) {
    return displayControlCharacters(value.slice(0, end)).length;
}

const term = new WinUI.Terminal({
    cols: 80,
    rows: 24,
    convertEol: true,
    cursorBlink: true,
    theme: {
        background: 'rgb(18, 18, 18)',
        foreground: '#d4d4d4'
    }
});
const fitAddon = new FitAddon();
const observer = new ResizeObserver(() => {
    fitAddon.fit();
})

term.loadAddon(fitAddon);
term.open(container);
fitAddon.fit();
observer.observe(container);

const shell = new ShellInstance(process, { isTTY: true, killOnDispose: true });
connectTerminal(shell, term, observer);
let completed = false;
let cursor = 0;
let inputBuffer = '';
let promptStdin = null;
shell.on('foreground', () => {
    cursor = 0;
    inputBuffer = '';
    const program = shell.foregroundProcess;
    if (program) browserWindow.changeTitle(program.argv[1]);
});
shell.on('input', ({ stdin }) => {
    cursor = 0;
    inputBuffer = '';
    promptStdin = stdin;
});
shell.once('dispose', code => {
    promptStdin = null;
    process.exit(code);
});

function updateCursor(term, prompt, current, target) {
    const len = prompt.length;
    current += len;
    target += len;
    const cols = term.cols;

    // Zero-based row number
    const currentRow = ~~(current / cols);
    const targetRow = ~~(target / cols);

    const currentCol = current % cols;
    const targetCol = target % cols;

    if (currentRow != targetRow && current != target) {
        let d = currentRow - targetRow;
        if (targetCol == 0) {
            d--;
            //term.write(`\x1b[${targetRow}B\r`);
        }
        if (d > 0) {
            term.write(`\x1b[${d}A`);
        }
    }
    if (currentCol != targetCol) {
        const d = currentCol - targetCol;
        if (d > 0) {
            term.write(`\x1b[${d}D`);
        } else {
            term.write(`\x1b[${-d}C`);
        }
    }
}

function updateCommandInput(orgCursor, cursor, buffer) {
    const toWrite = buffer.slice(orgCursor);
    term.write(displayControlCharacters(toWrite));

    updateCursor(term, '', displayedLength(buffer), displayedLength(buffer, cursor));
    //term.write(`\x1b[${beginningText.length + cursor + 1}G`);
}

function redrawInput(previousBuffer, previousCursor) {
    updateCursor(term, '', displayedLength(previousBuffer, previousCursor), 0);
    term.write('\x1b[0J');
    updateCommandInput(0, cursor, inputBuffer);
}

function handleInput(data, stdin) {
    if (data.length == 0) return;

    switch (data) {
        case '\x1B[A':  // Up ( Disabled )
            return;
        case '\x1B[B':  // Down ( Disabled )
            return;
        case '\x1B[C':  // Right
            if (cursor < inputBuffer.length) {
                const orgCursor = cursor;
                cursor++;
                updateCursor(term, '', displayedLength(inputBuffer, orgCursor), displayedLength(inputBuffer, cursor));
            }
            return;
        case '\x1B[D':  // Left
            if (cursor > 0) {
                const orgCursor = cursor;
                cursor--;
                updateCursor(term, '', displayedLength(inputBuffer, orgCursor), displayedLength(inputBuffer, cursor));
            }
            return;
    }

    if (isDeleteSequence(data)) {
        if (cursor < inputBuffer.length) {
            const previousBuffer = inputBuffer;
            const previousCursor = cursor;
            inputBuffer = inputBuffer.slice(0, cursor) + inputBuffer.slice(cursor + 1);
            redrawInput(previousBuffer, previousCursor);
        }
        return;
    }

    // Enter
    if (data === '\r') {
        stdin.write(promptStdin ? inputBuffer : inputBuffer + '\n');
        promptStdin = null;
        cursor = 0;
        inputBuffer = '';
        term.write('\r');
    } else if (data === '\u007F') {
        // Backspace
        if (inputBuffer.length > 0 && cursor > 0) {
            const previousBuffer = inputBuffer;
            const previousCursor = cursor;
            inputBuffer = inputBuffer.slice(0, cursor - 1 < 0 ? 0 : cursor - 1) + inputBuffer.slice(cursor);
            cursor--;
            redrawInput(previousBuffer, previousCursor);
            return;
        }
    } else {
        // Normal input
        const previousBuffer = inputBuffer;
        const previousCursor = cursor;
        inputBuffer = inputBuffer.slice(0, cursor) + data + inputBuffer.slice(cursor);
        cursor += data.length;
        redrawInput(previousBuffer, previousCursor);
        return;
    }
}

term.attachCustomKeyEventHandler((e) => {
    if (e.ctrlKey && ['v', 'a'].includes(e.key.toLowerCase())) {
        return false;
    }
    return true;
});

term.onKey(async ({ domEvent }) => {
    const e = domEvent;

    if (e.ctrlKey && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        const selection = term.getSelection();
        const foreground = shell.foregroundProcess;
        if (!selection && foreground) {
            writeHexColor(term, '^C', '#ff3232');
            foreground.signal('SIGINT');
        } else {
            await navigator.clipboard.writeText(selection);
        }
        return;
    }

    // Not to handle ctrl+v
});

term.onData(data => {
    if (completed) return process.exit();
    if (data === '\x03') return;
    const stdin = shell.foregroundProcess?.stdin ?? promptStdin;
    if (stdin?.isRaw) return stdin.write(data);
    if (stdin) handleInput(data, stdin);
});

function receiveProgram(pipe) {
    const ipc = IPC.connect(pipe);
    return new Promise((resolve, reject) => {
        const cleanup = () => {
            ipc.off('data', onData);
            ipc.off('close', onClose);
        };
        const onData = ({ data }) => {
            if (data.type !== 'data') return;
            cleanup();
            resolve(data.data);
        };
        const onClose = () => {
            cleanup();
            reject(new Error('The terminal connection closed before the program arrived'));
        };
        ipc.on('data', onData);
        ipc.on('close', onClose);
        ipc.send({ type: 'ready' });
    });
}

if (process.env.pipe) {
    const wrt = await receiveProgram(process.env.pipe);
    await shell.runCLI(wrt);
} else {
    const command = process.env.command || process.args.c || process.args.k;
    if (!command) throw new Error('cmd container requires a command to execute.');
    try {
        await shell.execCommand(command, { waitForExit: true });
    } catch (error) {
        console.error(error);
    }
}

if (shell.active) {
    if (process.env.closeAfterCommand === '1' || process.args.c) {
        process.exit(shell.lastExitCode);
    } else {
        completed = true;
        term.write('\r\r\n' + Localization.t('console.continue'));
    }
}
