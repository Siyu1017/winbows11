export const LINK_MAGIC = new Uint8Array([
    0x57,   // W
    0x42,   // B
    0x4c,   // L
    0x4b    // K
]);
export const LINK_VERSION = 1;
export const LinkSlot = {
    TARGET: 0x0001,
    COMMAND: 0x0002,
    NAME: 0x0003,
    ICON: 0x0004
} as const;
export interface LinkIcon {
    path: string;
    index: number;
}
export interface LinkData {
    target?: string;
    command?: string;
    name?: string;
    icon?: LinkIcon;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function encodeTLV(type: number, value: Uint8Array): Uint8Array {
    const result = new Uint8Array(6 + value.length);
    const view = new DataView(result.buffer);
    view.setUint16(0, type, true);
    view.setUint32(2, value.length, true);
    result.set(value, 6);
    return result;
}

function decodeTLV(data: Uint8Array): Array<{ type: number; value: Uint8Array }> {
    const result: Array<{ type: number; value: Uint8Array }> = [];
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    let offset = 0;

    while (offset < data.byteLength) {
        if (offset + 6 > data.byteLength) {
            throw new Error("Invalid WBLK TLV header");
        }

        const type = view.getUint16(offset, true);
        const length = view.getUint32(offset + 2, true);
        offset += 6;

        if (offset + length > data.byteLength) {
            throw new Error("Invalid WBLK TLV length");
        }
        result.push({
            type,
            value: data.slice(offset, offset + length)
        });
        offset += length;
    }

    return result;
}

function encodeIcon(icon: LinkIcon): Uint8Array {
    const path = encoder.encode(icon.path);
    const result = new Uint8Array(4 + path.length);
    const view = new DataView(result.buffer);

    view.setUint32(0, icon.index, true);
    result.set(path, 4);

    return result;
}

function decodeIcon(data: Uint8Array): LinkIcon {
    if (data.length < 4) {
        throw new Error("Invalid WBLK icon");
    }

    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const index = view.getUint32(0, true);
    const path = decoder.decode(data.subarray(4));

    return { path, index };
}

export function encodeLink(link: LinkData): Uint8Array {
    if (!!link.target === !!link.command) {
        throw new Error("A link must have exactly one target or command");
    }

    const records: Uint8Array[] = [];
    if (link.target) {
        records.push(encodeTLV(LinkSlot.TARGET, encoder.encode(link.target)));
    }
    if (link.command) {
        records.push(encodeTLV(LinkSlot.COMMAND, encoder.encode(link.command)));
    }
    if (link.name) {
        records.push(encodeTLV(LinkSlot.NAME, encoder.encode(link.name)));
    }
    if (link.icon) {
        records.push(encodeTLV(LinkSlot.ICON, encodeIcon(link.icon)));
    }

    const payloadSize = records.reduce((size, record) => size + record.length, 0);
    const result = new Uint8Array(6 + payloadSize);
    const view = new DataView(result.buffer);

    result.set(LINK_MAGIC, 0);
    view.setUint16(4, LINK_VERSION, true);

    let offset = 6;
    for (const record of records) {
        result.set(record, offset);
        offset += record.length;
    }

    return result;
}

export function decodeLink(data: Uint8Array): LinkData {
    if (data.length < 6 || !LINK_MAGIC.every((byte, index) => data[index] === byte)) {
        throw new Error("Invalid WBLK file");
    }

    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const version = view.getUint16(4, true);
    if (version !== LINK_VERSION) {
        throw new Error(`Unsupported WBLK version: ${version}`);
    }

    const link: LinkData = {};
    for (const { type, value } of decodeTLV(data.subarray(6))) {
        switch (type) {
            case LinkSlot.TARGET:
                link.target = decoder.decode(value);
                break;

            case LinkSlot.COMMAND:
                link.command = decoder.decode(value);
                break;

            case LinkSlot.NAME:
                link.name = decoder.decode(value);
                break;

            case LinkSlot.ICON:
                link.icon = decodeIcon(value);
                break;
        }
    }

    if (!!link.target === !!link.command) {
        throw new Error("Invalid WBLK target");
    }
    return link;
}

export function isLink(data: Uint8Array): boolean {
    return data.length >= 4 && LINK_MAGIC.every((byte, index) => data[index] === byte);
}
