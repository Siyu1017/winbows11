import { symbols } from "./symbols";
import { functionToCode, safeGetType as getType, isElement, isExpandable, isProxy, safeString as _safeString } from "./utils";
import styles from "./buildPreview.module.css";
import { PREVIEW_DEPTH, PREVIEW_MAX_ARRAY_LENGTH, PREVIEW_MAX_MAP_LENGTH, PREVIEW_MAX_OBJECT_LENGTH, PREVIEW_MAX_SET_LENGTH, PREVIEW_MAX_STRING_LENGTH } from "./constants";
import type { BuildPreviewOptions } from "./types";

export function buildPreview(value: unknown, previewOptions?: BuildPreviewOptions): string {
    if (previewOptions && getType(previewOptions) !== 'Object') {
        throw new Error('options must be an object');
    }
    const options = Object.assign({
        depth: PREVIEW_DEPTH,
        detail: true,
        maxArrayLength: PREVIEW_MAX_ARRAY_LENGTH,
        maxStringLength: PREVIEW_MAX_STRING_LENGTH,
        maxSetLength: PREVIEW_MAX_SET_LENGTH,
        maxMapLength: PREVIEW_MAX_MAP_LENGTH,
        maxObjectLength: PREVIEW_MAX_OBJECT_LENGTH,
        type: 'normal',
        self: null
    }, previewOptions);
    function safeString(text: unknown): string {
        return _safeString(text, options.type !== 'plaintext');
    }
    function wrapText(text: string, type: string): string {
        if (options.type === 'plaintext')
            return `${text}`;
        return `<span class="${styles[type] || styles.generic || ""}">${text}</span>`;
    }
    function safeWrapText(text: unknown, type: string): string {
        return wrapText(safeString(text), type);
    }
    function wrapKey(key: PropertyKey): string {
        return safeWrapText(key, 'preview-key');
    }
    const seen = new WeakSet<object>();
    function traverse(value: unknown, depth: number): string {
        const type = getType(value);
        const isTop = depth == 0;
        const showDetail = options.detail == true && isTop;
        let preview = '';
        if (type === 'Object') {
            if (seen.has(value as object))
                // Circular
                return `{${symbols.ellipsis}}`;
            seen.add(value as object);
        }
        if (depth > options.depth)
            return symbols.ellipsis;
        if (type === 'Array') {
            const array = value as unknown[];
            const len = array.length;
            if (showDetail) {
                const items = [];
                for (let i = 0; i < len && i < options.maxArrayLength; i++) {
                    const descriptor = Object.getOwnPropertyDescriptor(array, String(i));
                    if (!descriptor || descriptor.get) {
                        items.push('(...)');
                        continue;
                    }
                    items.push(traverse(descriptor.value, depth + 1));
                }
                preview = items.join(', ');
                if (len > options.maxArrayLength)
                    preview += ', ' + symbols.ellipsis;
                return wrapText(`${len > 1 ? safeWrapText(`(${len})`, 'desc') : ''} [${preview}]`, 'array');
            }
            return wrapText(`Array(${safeString(len)})`, 'array');
        }
        if (type === 'Object') {
            if (showDetail) {
                const object = value as object;
                const allKeys = Reflect.ownKeys(object);
                const items = [];
                for (const key of allKeys) {
                    if (items.length >= options.maxObjectLength) break;
                    const descriptor = Object.getOwnPropertyDescriptor(object, key);
                    if (!descriptor) continue;
                    const text = 'value' in descriptor ? traverse(descriptor.value, depth + 1) : '(...)';
                    items.push(wrapKey(key) + ': ' + text);
                }
                if (allKeys.length > items.length) items.push(symbols.ellipsis);
                preview = items.join(', ');
                return wrapText(`{${preview}}`, 'object');
            }
            if (depth > 0)
                return wrapText(`{${symbols.ellipsis}}`, 'object');
            return wrapText(`Object`, 'object');
        }
        if (type === 'String') {
            let text = value as string;
            if (text.length > options.maxStringLength) text = text.slice(0, options.maxStringLength) + symbols.ellipsis;
            return isTop ? wrapText(`\"${safeString(text)}\"`, 'string') : wrapText(`\'${safeString(text)}\'`, 'string');
        }
        if (type.includes('Function')) {
            if (showDetail) {
                const fnCode = functionToCode(value);
                const cName = Function.prototype.toString.call(Object.getPrototypeOf(value)?.constructor).toLowerCase() || '';
                const prototype = Object.getOwnPropertyDescriptor(value, 'prototype')?.value;
                const className = Object.getOwnPropertyDescriptor(prototype ?? {}, 'constructor')?.value?.name;
                const isArrow = !prototype && !/^(?:async\s+)?function/.test(fnCode) && fnCode.includes('=>');
                const isAsync = cName.includes('async');
                const isGenerator = cName.includes('generator');
                const isClass = (fnCode || '').trim().startsWith('class');
                if (isClass) {
                    return wrapText(`${wrapText('class', 'keyword')} ${safeString(className)}`, 'function');
                }
                else if (isArrow) {
                    return wrapText(`${isAsync ? wrapText('async', 'keyword') : ''} () => {}`, 'function');
                }
                else {
                    preview += isAsync ? wrapText('async', 'keyword') : '';
                    preview += wrapText(`${isAsync ? ' ' : ''}${symbols.function}`, 'keyword');
                    preview += isGenerator ? wrapText('*', 'keyword') : '';
                    const name = Object.getOwnPropertyDescriptor(value, 'name')?.value;
                    preview += ` ${name && fnCode.match(/function([\s\S]*?)\(.*?\)/)?.[1]?.replace('*', '').trim() ? safeString(name) : ''}()`;
                    return wrapText(preview, 'function');
                }
            }
            else {
                return wrapText(symbols.function, 'function');
            }
        }
        if (isElement(value)) {
            const id = Element.prototype.getAttribute.call(value, "id");
            const classArr = [...value.classList];
            const className = (classArr.length > 0 ? '.' : '') + classArr.join('.');
            return wrapText(`${safeWrapText(value.tagName.toLowerCase(), 'element-tagName')}${safeWrapText(id ? '#' + id : '', 'element-id')}${safeWrapText(className, 'element-className')}`, 'generic');
        }
        if (type === 'Map') {
            const size = Object.getOwnPropertyDescriptor(Map.prototype, "size")!.get!.call(value);
            if (showDetail) {
                const items = [];
                for (const [key, entry] of Map.prototype.entries.call(value as Map<unknown, unknown>)) {
                    if (items.length >= options.maxMapLength) break;
                    items.push(traverse(key, depth + 1) + ' => ' + traverse(entry, depth + 1));
                }
                preview = items.join(', ');
                if (size > options.maxMapLength) {
                    preview += ', ' + symbols.ellipsis;
                }
                return wrapText(`${wrapText(`Map(${safeString(size)})`, 'desc')} {${preview}}`, 'map');
            }
            return wrapText(`Map(${safeString(size)})`, 'map');
        }
        if (type === 'Set') {
            const size = (value as Set<unknown>).size;
            if (showDetail) {
                const items = [];
                for (const entry of Set.prototype.values.call(value as Set<unknown>)) {
                    if (items.length >= options.maxSetLength) break;
                    items.push(traverse(entry, depth + 1));
                }
                preview = items.join(', ');
                if (size > options.maxSetLength) {
                    preview += ', ' + symbols.ellipsis;
                }
                return wrapText(`${wrapText(`Set(${safeString(size)})`, 'desc')} {${preview}}`, 'set');
            }
            return wrapText(`Set(${safeString(size)})`, 'set');
        }
        if (type == 'Error') {
            return wrapText('Error: ' + safeString(Object.getOwnPropertyDescriptor(value, "message")?.value ?? ""), 'error');
        }
        if ([
            'Number', 'Boolean', 'Null', 'Undefined', 'Symbol', 'Date', 'RegExp', 'BigInt'
        ].includes(type)) {
            return wrapText(safeString(value), type.toLowerCase());
        }
        if (!isExpandable(value)) {
            return wrapText(safeString(value), type.toLowerCase());
        }
        else {
            if (isProxy(value)) {
                return safeWrapText(`Proxy(${type})`, type.toLowerCase());
            }
            return safeWrapText(type, type.toLowerCase());
        }
    }
    try {
        return traverse(options.self || value, 0);
    }
    catch (e) {
        const type = getType(options.self || value);
        if (isProxy(value)) {
            return safeWrapText(`Proxy(${type})`, type.toLowerCase());
        }
        return safeWrapText(type, type.toLowerCase());
    }
}
