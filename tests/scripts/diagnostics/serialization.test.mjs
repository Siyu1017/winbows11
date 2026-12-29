import assert from 'node:assert/strict';
import test from 'node:test';
import { serializeLogValue } from '../../../src/os/runtime/logSerialization.js';

test('preserves Error details, causes and AggregateError with circular values', () => {
    const cause = Object.assign(new TypeError('nested'), { code: 'EEXAMPLE' });
    const failure = new AggregateError([cause, new DOMException('storage denied', 'SecurityError')], 'failed', { cause });
    failure.context = { failure, big: 1n, nan: NaN, symbol: Symbol(), fn() {} };
    Object.defineProperty(failure, 'operationId', { value: 'example-1' });
    const result = serializeLogValue(failure);
    assert.equal(result.name, 'AggregateError');
    assert.equal(result.message, 'failed');
    assert.match(result.stack, /at TestContext/);
    assert.equal(result.cause.code, 'EEXAMPLE');
    assert.equal(result.errors[0].message, 'nested');
    assert.equal(result.errors[1].name, 'SecurityError');
    assert.equal(result.operationId, 'example-1');
    assert.equal(result.context.failure, '[circular]');
    assert.equal(result.context.big, '[BigInt]');
    assert.equal(result.context.nan, 'NaN');
    assert.equal(result.context.symbol, '[Symbol]');
    assert.equal(result.context.fn, '[Function]');
});

test('bounds strings and properties, handles proxies and avoids getters and toJSON', () => {
    let calls = 0;
    const input = {
        get field() { calls++; throw new Error('getter'); },
        toJSON() { calls++; throw new Error('toJSON'); },
        buffer: new Uint8Array([1, 2, 3]),
        proxy: Proxy.revocable({}, {}).proxy,
        hostile: new Proxy({}, { ownKeys() { throw new Error('ownKeys'); } }),
        text: 'n'.repeat(30_000)
    };
    const result = serializeLogValue(input);
    assert.equal(calls, 0);
    assert.equal(result.field, '[accessor]');
    assert.equal(result.hostile, '[unserializable]');
    assert.equal(result.buffer, '[binary data]');
    assert.ok(result.text.length < 4100);
    assert.equal(serializeLogValue(Object.fromEntries(Array.from({ length: 60 }, (_, index) => [`field${index}`, index])))['[properties]'], '[truncated]');
});

test('redacts credentials, PEM, URLs and user paths while keeping kernel frames', () => {
    const failure = new Error('Request failed: https://user:pass@example.test/path?x=SUPERSECRET');
    failure.stack += '\n    at verify (https://example.test/assets/scripts/kernel.js?cache=SUPERSECRET:14:204)';
    failure.context = {
        sessionToken: 'SUPERSECRET', path: 'C:/User/SUPERSECRET', jwt: 'Bearer SUPERSECRET',
        password: 'SUPERSECRET', nested: 'token=SUPERSECRET',
        privateKeyPem: '-----BEGIN PRIVATE KEY-----\nSUPERSECRET\n-----END PRIVATE KEY-----',
        credentialUrl: 'http://[::1]/sign-in?q=SUPERSECRET'
    };
    const result = serializeLogValue(failure);
    assert.doesNotMatch(JSON.stringify(result), /SUPERSECRET|example\.test/);
    assert.match(result.stack, /kernel\.js:14:204/);
    assert.equal(serializeLogValue(new Error('SUPERSECRET'), { errorMessage: 'Application error' }).message, 'Application error');
});
