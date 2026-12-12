/**
 * Parse the small, cmd-like command language used by ShellInstance.
 * Operators are only special outside of quotes.  Keeping this separate from
 * command execution preserves argument text and whether it was an operator.
 */
export class CommandParseError extends Error {
    constructor(message) {
        super(message);
        this.name = 'CommandParseError';
    }
}

const OPERATORS = ['2>>', '2>', '>>', '&&', '||', '>', '<', '|', '&', ';'];

/**
 * @param {string} input
 * @returns {{ value: string, operator?: boolean }[]}
 */
function lexCommandLine(input) {
    const tokens = [];
    let token = '';
    let tokenStarted = false;
    let quote = null;

    const pushToken = () => {
        if (tokenStarted) tokens.push({ value: token });
        token = '';
        tokenStarted = false;
    };

    for (let index = 0; index < input.length; index++) {
        const char = input[index];

        const next = input[index + 1];
        if (quote) {
            // Inside quotes, preserve path and regex escapes. A backslash can
            // still quote the active delimiter or another backslash.
            if (char === '\\' && (next === quote || next === '\\')) {
                token += next;
                index++;
            } else if (char === quote) quote = null;
            else token += char;
            tokenStarted = true;
            continue;
        }
        // Support CMD caret escapes and the existing backslash escapes for
        // whitespace, delimiters, and operators outside quotes.
        if ((char === '^' || char === '\\') && next &&
            (/\s/.test(next) || `"'|;&<>^\\`.includes(next))) {
            token += next;
            tokenStarted = true;
            index++;
            continue;
        }
        if (char === '"' || char === "'") {
            quote = char;
            tokenStarted = true;
            continue;
        }
        if (/\s/.test(char)) {
            pushToken();
            continue;
        }

        const operator = OPERATORS.find(candidate =>
            input.startsWith(candidate, index) && (candidate[0] !== '2' || !tokenStarted));
        if (operator) {
            pushToken();
            tokens.push({ value: operator, operator: true });
            index += operator.length - 1;
            continue;
        }
        token += char;
        tokenStarted = true;
    }

    if (quote) throw new CommandParseError(`Unterminated ${quote} quote.`);
    pushToken();
    return tokens;
}

export function tokenizeCommandLine(input) {
    return lexCommandLine(input).map(token => token.value);
}

/**
 * @typedef {{ mode: 'overwrite'|'append', target: string }} OutputRedirect
 * @typedef {{ tokens: string[], redirect: OutputRedirect|null, errorRedirect: OutputRedirect|null, inputRedirect: string|null }} ParsedCommand
 * @typedef {{ commands: ParsedCommand[], connector: null|'&&'|'||'|'&'|';' }} CommandGroup
 */

/**
 * Convert a command line into pipelines. `connector` controls whether the
 * group should run after the preceding group; each group itself is a pipeline.
 *
 * @param {string} input
 * @returns {CommandGroup[]}
 */
export function parseCommandLine(input) {
    const tokens = lexCommandLine(input);
    if (!tokens.length) return [];

    const groups = [];
    let commands = [];
    let command = [];
    let redirect = null;
    let errorRedirect = null;
    let inputRedirect = null;
    let connector = null;

    const finishCommand = () => {
        if (!command[0]) throw new CommandParseError('Expected a command.');
        commands.push({ tokens: command, redirect, errorRedirect, inputRedirect });
        command = [];
        redirect = null;
        errorRedirect = null;
        inputRedirect = null;
    };
    const finishGroup = () => {
        finishCommand();
        groups.push({ commands, connector });
        commands = [];
    };

    for (let index = 0; index < tokens.length; index++) {
        const { value: token, operator } = tokens[index];
        if (!operator) {
            command.push(token);
            continue;
        }
        if (token === '|') {
            finishCommand();
            continue;
        }
        if (token === ';' || token === '&' || token === '&&' || token === '||') {
            finishGroup();
            connector = token;
            continue;
        }
        const target = tokens[++index];
        if (!target?.value || target.operator) {
            throw new CommandParseError(`Expected a file path after ${token}.`);
        }
        const output = { mode: token.endsWith('>>') ? 'append' : 'overwrite', target: target.value };
        if (token === '<') {
            if (inputRedirect) throw new CommandParseError('Only one stdin redirect is supported per command.');
            inputRedirect = target.value;
        } else if (token.startsWith('2')) {
            if (errorRedirect) throw new CommandParseError('Only one stderr redirect is supported per command.');
            errorRedirect = output;
        } else {
            if (redirect) throw new CommandParseError('Only one stdout redirect is supported per command.');
            redirect = output;
        }
    }
    finishGroup();
    return groups;
}

/** Expand cmd-style %NAME% variables without modifying unknown variables. */
export function expandEnvironmentVariables(token, getEnv) {
    return token.replace(/%([^%]+)%/g, (match, name) => {
        const value = getEnv(name) ?? getEnv(String(name).toUpperCase());
        return value === undefined ? match : value;
    });
}
