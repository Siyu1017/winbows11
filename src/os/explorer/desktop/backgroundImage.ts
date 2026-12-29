import { getSystemFS } from "../../fs/systemFs";
import { createFileURL } from "../../fs/fileUrl";
import ModuleManager from "../../moduleManager.js";
import { viewport } from "../../ui/viewport.js";
import { getImageTheme } from "../../../shared/utils";
import { desktopEl } from "./init";

import type { NodeFS } from "../../fs/nodeFs";
import type { ExplorerSystem } from "../types";

let fs: NodeFS | undefined;
function getFs() { return fs ??= getSystemFS(); }
const { screenElement } = viewport;

// Bg
const background = document.createElement('div');
const backgroundImage = document.createElement('div');
background.className = 'background';
backgroundImage.className = 'background-image';
screenElement.appendChild(background);
background.appendChild(backgroundImage);

const canvas = document.createElement('canvas');
const ctx = canvas.getContext("2d");

function compressImage(img: HTMLImageElement): string {
    if (!ctx) throw new Error('Canvas context unavailable');
    const targetWidth = Math.max(window.innerWidth / 20, 80);
    const scale = targetWidth / img.width;
    const targetHeight = img.height * scale;

    canvas.width = targetWidth;
    canvas.height = targetHeight;
    ctx.drawImage(img, 0, 0, targetWidth, targetHeight);
    canvas.style.imageRendering = 'pixelated';
    return canvas.toDataURL('image/jpeg', 0.7);
}

let currentBackgroundImage: string | undefined;
function get(): string | undefined {
    return currentBackgroundImage;
}

async function set(image = ''): Promise<void> {
    if (!image || image === currentBackgroundImage) return;
    const fs = getFs();
    if (!await fs.exists(image)) {
        await fs.readFile(image).catch(err => {
            image = 'C:/Winbows/Web/Wallpaper/img0.jpg';
            console.warn(err);
        });
    }
    const url = await createFileURL(fs, image);
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error(`Unable to load background image: ${image}`));
        img.src = url;
    });

    try {
        const micaURL = compressImage(img);
        document.documentElement.style.setProperty('--winbows-mica', `url(${micaURL})`);
    } catch (error) {
        document.documentElement.style.setProperty('--winbows-mica', `url(${url})`);
        console.error(error);
    }

    const System = ModuleManager.get('System') as ExplorerSystem;
    const theme = getImageTheme(img);
    desktopEl.classList.remove('winui-light', 'winui-dark');
    desktopEl.classList.add(`winui-${theme}`);
    System.theme.set(theme);
    backgroundImage.style.backgroundImage = `url(${url})`;
    currentBackgroundImage = image;
    localStorage.setItem('WINBOWS_BACKGROUND_IMAGE', image);
}

export default {
    get,
    set,
    backgroundEl: background,
    backgroundImageEl: backgroundImage
}
