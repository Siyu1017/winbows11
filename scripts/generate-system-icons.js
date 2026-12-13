import * as cheerio from "cheerio";
import sharp from "sharp";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const URL = "https://learn.microsoft.com/en-us/windows/apps/design/iconography/segoe-fluent-icons-font";
const CELL_SIZE = 32;
const COLUMNS = 32;
const CONCURRENCY = 40;

function toKebabCase(str) {
    return str.replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
        .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
        .replace(/[^a-zA-Z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .toLowerCase();
}

async function request(url) {
    const response = await fetch(url);
    if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${url}`);
    }
    return response;
}

// Parse icon tables
const html = await (await request(URL)).text();
const $ = cheerio.load(html);
const entries = new Map();

$("table tbody tr").each((_, row) => {
    const cells = $(row).find("td");
    if (cells.length !== 3) return;

    const src = cells.eq(0).find("img").attr("src");
    const code = cells.eq(1).text().trim().toLowerCase();
    const description = cells.eq(2).text().trim();

    if (!src || !/^[0-9a-f]{4}$/i.test(code) || !description) return;

    entries.set(code, {
        code,
        name: toKebabCase(description),
        url: new globalThis.URL(src, URL).href
    });
});

const items = [...entries.values()].sort((a, b) => parseInt(a.code, 16) - parseInt(b.code, 16));

if (!items.length) throw new Error("No icons found");

const ROWS = Math.ceil(items.length / COLUMNS);
const icons = Object.create(null);
const images = [];

console.log(`Found ${items.length} icons`);
console.log(`Atlas: ${COLUMNS * CELL_SIZE}x${ROWS * CELL_SIZE}`);

// Download and process icons
async function processIcon(item, index) {
    const x = index % COLUMNS;
    const y = Math.floor(index / COLUMNS);

    const response = await request(item.url);
    const buffer = Buffer.from(await response.arrayBuffer());

    // Convert black-on-white glyphs to transparent alpha masks
    const alpha = await sharp(buffer).flatten({ background: "#ffffff" }).resize(CELL_SIZE, CELL_SIZE, {
        fit: "contain",
        background: "#ffffff"
    }).greyscale().negate().toColourspace("b-w").raw().toBuffer();

    const input = await sharp({
        create: {
            width: CELL_SIZE,
            height: CELL_SIZE,
            channels: 3,
            background: "#000000"
        }
    }).joinChannel(alpha, {
        raw: {
            width: CELL_SIZE,
            height: CELL_SIZE,
            channels: 1
        }
    }).png().toBuffer();

    return {
        input,
        left: x * CELL_SIZE,
        top: y * CELL_SIZE
    };
}

for (let i = 0; i < items.length; i += CONCURRENCY) {
    const batch = items.slice(i, i + CONCURRENCY);
    images.push(...await Promise.all(
        batch.map((item, j) => processIcon(item, i + j))
    ));
    console.log(`${Math.min(i + CONCURRENCY, items.length)}/${items.length}`);
}

// Generate coordinate mapping
items.forEach((item, index) => {
    let name = item.name;

    if (Object.hasOwn(icons, name)) {
        console.warn(`Duplicate name: ${name} (${item.code})`);
        name += `-${item.code}`;
    }

    icons[name] = [index % COLUMNS, Math.floor(index / COLUMNS)];
});

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const targetDir = path.resolve(scriptDir, "../src/os/ui/icons/generated");

await fs.mkdir(targetDir, { recursive: true });

// Generate sprite
await sharp({
    create: {
        width: COLUMNS * CELL_SIZE,
        height: ROWS * CELL_SIZE,
        channels: 4,
        background: "#00000000"
    }
}).composite(images).png().toFile(path.join(targetDir, "system-icons.png"));

// Generate JS mapping
const mapping = Object.entries(icons).map(([name, pos]) => `    "${name}": [${pos.join(", ")}]`).join(",\n");

await fs.writeFile(path.join(targetDir, "system-icons.js"), `\
export const columns = ${COLUMNS};
export const rows = ${ROWS};

export const icons = {
${mapping}
};
`);

console.log("Done");
