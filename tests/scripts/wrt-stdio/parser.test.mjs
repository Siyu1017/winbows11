import assert from 'node:assert/strict';
import test from 'node:test';
import { CommandParseError, parseCommandLine, tokenizeCommandLine } from '../../../src/os/system/shell/commandParser.js';

test('literal arguments keep quoted and escaped operators, empty strings and Windows paths', () => {
    const [group] = parseCommandLine(String.raw`echo "|" '&&' ^& ^< \> "" 001 "C:\Program Files\demo" "a^&b" "\<word\>"`);
    assert.deepEqual(group.commands[0].tokens, ['echo', '|', '&&', '&', '<', '>', '', '001',
        'C:\\Program Files\\demo', 'a^&b', '\\<word\\>']);
    assert.deepEqual(tokenizeCommandLine('echo "a b"'), ['echo', 'a b']);
});

test('groups, pipelines, and three separate redirect channels are parsed independently', () => {
    const groups = parseCommandLine('type <"in file" 2>>"err file" | sort >out & echo next; echo ok && echo yes || echo no');
    assert.deepEqual(groups.map(group => group.connector), [null, '&', ';', '&&', '||']);
    assert.deepEqual(groups[0].commands, [{
        tokens: ['type'], inputRedirect: 'in file', redirect: null,
        errorRedirect: { target: 'err file', mode: 'append' }
    }, {
        tokens: ['sort'], inputRedirect: null, errorRedirect: null,
        redirect: { target: 'out', mode: 'overwrite' }
    }]);
    assert.deepEqual(parseCommandLine('echo hi > ">"')[0].commands[0].redirect,
        { mode: 'overwrite', target: '>' });
    assert.deepEqual(parseCommandLine('echo x2>out')[0].commands[0].tokens, ['echo', 'x2']);
});

test('syntax errors are rejected before execution', () => {
    for (const line of ['echo "unfinished', 'echo x &', 'echo x | | sort', 'echo x >',
        'type < ""', 'echo x > | sort', 'echo x > a > b', 'type < a < b', 'echo 2>a 2>b', '""']) {
        assert.throws(() => parseCommandLine(line), CommandParseError, line);
    }
});
