import { icons, columns, rows } from "./generated/system-icons.js";
import iconCSS from "./icons.css?raw";

const sprite = new URL("./generated/system-icons.png", import.meta.url);
const iconStyles = new CSSStyleSheet();
// Keep the inline atlas on the shared rule so each icon avoids resolving a large CSS variable.
iconStyles.replaceSync(`.system-icon { mask-image: url("${sprite.href}"); }\n${iconCSS}`);

export function adoptSystemIconStyles(root: Document | ShadowRoot) {
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, iconStyles];
}

adoptSystemIconStyles(document);

const legacyIconNames = new Map<string, keyof typeof icons>([
    ["status-dual-sim2vpn", "status-dual-sim2-vpn"],
    ["status-dual-sim1vpn", "status-dual-sim1-vpn"],
    ["unfavorite", "unfavorite-star-solid"],
    ["printer3d", "printer3-d"],
    ["key12on", "key12-on"],
    ["keyboard-brightness", "keyboard-brightness-high"],
    ["keyboard-lower-brightness", "keyboard-brightness-low"],
    ["mini-expand2mirrored", "mini-expand2-mirrored"],
    ["mini-contract2mirrored", "mini-contract2-mirrored"],
    ["keyboard12key", "keyboard12-key"],
]);

export function createIcon(name: string, size: number | string = 16): HTMLSpanElement | null {
    const iconName = legacyIconNames.get(name) ?? name;
    if (!Object.hasOwn(icons, iconName)) return null;

    const [x, y] = icons[iconName as keyof typeof icons];
    const el = document.createElement("span");

    el.className = "system-icon";
    el.style.setProperty("--x", String(x));
    el.style.setProperty("--y", String(y));
    el.style.setProperty("--columns", String(columns));
    el.style.setProperty("--rows", String(rows));
    el.style.setProperty("--size", typeof size === "number" ? `${size}px` : size);

    return el;
}

export const iconList = Object.freeze(Object.keys(icons));
