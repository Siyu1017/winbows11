const REDACTED = '[redacted]';
const sensitiveKey = /password|passwd|secret|token|credential|(?:private|public)[_-]?key|authorization|cookie|api[_-]?key|^(?:argv|env|body|headers|url|href|source|sourceCode|fileContents|signatureValue|raw|data|path|filename|dirname)$/i;
const url = /\b(?:[a-z][a-z0-9+.-]*:\/\/|blob:|data:)[^\s"'<>]+/gi;
const kernelFrame = /(?:^|\/)((?:\d+\.)?kernel\.js)(?:[?#][^\s)]*?)?(:\d+:\d+)(\)?)$/i;
const standardErrorName = /^(?:Error|EvalError|RangeError|ReferenceError|SyntaxError|TypeError|URIError|AggregateError|DOMException|SecurityError|AbortError|NotFoundError|InvalidStateError|QuotaExceededError|DataError|OperationError|NotSupportedError|TimeoutError)$/;

export function redactLogText(text) {
    return text
        .replace(/-----BEGIN [^-\r\n]+-----[\s\S]*?(?:-----END [^-\r\n]+-----|$)/g, REDACTED)
        .replace(/\b(?:Bearer|Basic)\s+[\w+/=.-]+/gi, REDACTED)
        .replace(/\b(password|passwd|secret|token|credential|authorization|cookie|api[_-]?key|private[_-]?key)["']?\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;&]+)/gi, '$1=' + REDACTED)
        .replace(url, value => {
            const match = kernelFrame.exec(value);
            return match ? match[1] + match[2] + match[3] : '[URL redacted]' + (value.endsWith(')') ? ')' : '');
        })
        .replace(/(['"])[A-Z]:[\\/][^\r\n]*?\1/gi, '$1[path redacted]$1')
        .replace(/\/(?:home|Users)\/[^\s):]+/g, '[path redacted]')
        .replace(/\b[A-Z]:[\\/][^\s)]+/gi, '[path redacted]');
}

function ownValue(object, key) {
    const descriptor = Object.getOwnPropertyDescriptor(object, key);
    if (!descriptor) return undefined;
    return 'value' in descriptor ? descriptor.value : '[accessor]';
}

function errorProperty(error, key) {
    // DOMException uses native prototype getters for these fields.
    if (typeof DOMException !== 'undefined' && error instanceof DOMException && (key === 'name' || key === 'message')) {
        return Object.getOwnPropertyDescriptor(DOMException.prototype, key).get.call(error);
    }
    // Some browsers expose stack as an accessor on a real Error.
    if (key === 'stack' && error instanceof Error) {
        try {
            return error.stack;
        } catch {
            return '[unavailable]';
        }
    }
    for (let object = error, depth = 0; object && depth < 6; depth++, object = Object.getPrototypeOf(object)) {
        if (Object.hasOwn(object, key)) return ownValue(object, key);
    }
}

/**
 * @param {unknown} value
 * @param {{ errorMessage?: string, characterLimit?: number }} options
 */
export function serializeLogValue(value, { errorMessage, characterLimit = 10_000 } = {}) {
    const ancestors = new WeakSet();
    let nodes = 120;
    let characters = characterLimit;

    function string(text) {
        // Bound the input to redaction as well as the serialized result.
        const sanitized = redactLogText(text.slice(0, 12_000));
        const limit = Math.min(characters, 4000);
        const result = sanitized.slice(0, limit);
        characters -= result.length;
        return result + (result.length < sanitized.length || text.length > 12_000 ? '…[truncated]' : '');
    }

    function visit(input, depth) {
        if (--nodes < 0 || characters <= 0 || depth > 7) return '[truncated]';
        if (input === null) return null;
        switch (typeof input) {
            case 'string': return string(input);
            case 'boolean': return input;
            case 'number': return Number.isFinite(input) ? input : String(input);
            case 'bigint': return '[BigInt]';
            case 'undefined': return '[undefined]';
            case 'symbol': return '[Symbol]';
            case 'function': return '[Function]';
        }

        if (ancestors.has(input)) return '[circular]';
        ancestors.add(input);
        try {
            if (ArrayBuffer.isView(input) || input instanceof ArrayBuffer ||
                (typeof Blob !== 'undefined' && input instanceof Blob)) return '[binary data]';
            if (Array.isArray(input)) {
                const length = ownValue(input, 'length');
                const items = [];
                for (let index = 0; index < Math.min(length, 24) && nodes > 0; index++) {
                    items.push(visit(ownValue(input, index), depth + 1));
                }
                if (items.length < length) items.push('[truncated]');
                return items;
            }
            const isError = input instanceof Error ||
                (typeof Error.isError === 'function' && Error.isError(input)) ||
                (typeof DOMException !== 'undefined' && input instanceof DOMException);
            const result = Object.create(null);
            if (isError) {
                const name = errorProperty(input, 'name');
                result.name = typeof name === 'string' && (errorMessage === undefined || standardErrorName.test(name))
                    ? string(name) : 'Error';
                const message = errorMessage ?? errorProperty(input, 'message');
                if (message !== undefined) result.message = visit(message, depth + 1);
                const stack = errorProperty(input, 'stack');
                if (typeof stack === 'string') {
                    result.stack = errorMessage === undefined ? string(stack) :
                        [...stack.slice(0, 12_000).matchAll(/\b(?:\d+\.)?kernel\.js:\d+:\d+\b/g)]
                            .slice(0, 12).map(match => match[0]).join('\n');
                }
                for (const key of ['cause', 'errors']) {
                    if (Object.hasOwn(input, key)) result[key] = visit(ownValue(input, key), depth + 1);
                }
                if (errorMessage !== undefined) return result;
            } else if (errorMessage !== undefined) {
                return { message: errorMessage, thrownType: typeof input };
            } else {
                const prototype = Object.getPrototypeOf(input);
                if (prototype !== null && Object.getPrototypeOf(prototype) !== null) return '[object]';
            }
            const keys = Object.getOwnPropertyNames(input);
            let fields = 0;
            for (const key of keys) {
                if (isError && ['name', 'message', 'stack', 'cause', 'errors'].includes(key)) continue;
                if (++fields > 24 || nodes <= 0) {
                    result['[properties]'] = '[truncated]';
                    break;
                }
                result[string(key.slice(0, 100))] = sensitiveKey.test(key) ? REDACTED : visit(ownValue(input, key), depth + 1);
            }
            return result;
        } catch {
            return '[unserializable]';
        } finally {
            ancestors.delete(input);
        }
    }

    return errorMessage !== undefined && (typeof value !== 'object' || !value)
        ? { message: errorMessage, thrownType: typeof value }
        : visit(value, 0);
}
