export function hexToRgb(hex) {
    const rgb = parseInt(hex.replace('#', ''), 16);
    return [(rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255];
}

export function writeHexColor(term, text, hex) {
    const [r, g, b] = hexToRgb(hex);
    term.write(`\x1b[38;2;${r};${g};${b}m${text}\x1b[0m`);
}

export function connectTerminal(shell, term, observer, onClear) {
    shell.stdout.on('data', text => term.write(text));
    shell.stderr.on('data', text => writeHexColor(term, text, '#ff796d'));
    shell.stdout.on('clear', () => {
        term.clear();
        onClear?.();
    });

    const resize = ({ cols, rows }) => {
        shell.stdout.resize(cols, rows);
        shell.stderr.resize(cols, rows);
    };
    resize(term);
    term.onResize(resize);
    shell.once('dispose', () => {
        observer.disconnect();
        term.dispose();
    });
}
