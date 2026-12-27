import pathUtils from "../fs/path.ts";
import { VFSCorruptionError } from "../fs/core/vfs.ts";
import { resolveBundledProfilePath } from "../users/userProfile.ts";
import { isCanonicalVolumePath } from "../users/profilePaths.ts";
import i18n from "../i18n/i18n.ts";
import installCSS from "./install.css?raw";

async function download(path) {
    const response = await fetch(`/${path}?timestamp=${Date.now()}`);
    if (!response.ok) throw new Error(`Failed to fetch ${path}: HTTP ${response.status}`);
    return response;
}

async function provisionFile(fs, path) {
    const profileTarget = resolveBundledProfilePath(path);
    const target = profileTarget ?? path;
    const response = await download(path.slice(3));
    const blob = await response.blob();

    if (!profileTarget || !await fs.exists(target)) {
        await fs.mkdir(pathUtils.dirname(target), { recursive: true });
        if (profileTarget) {
            // Exclusive creation keeps an existing profile file safe even if it appeared during download.
            try {
                await fs.createFile(target, new Uint8Array(await blob.arrayBuffer()));
            } catch (error) {
                if (error.code !== 'EEXIST') throw error;
            }
        } else {
            await fs.writeFile(target, blob);
        }
    }
    return blob.size;
}

function showError(installWindow, name, storageReady) {
    installWindow.style.alignItems = 'center';
    installWindow.style.justifyContent = 'center';
    installWindow.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" style="width:5rem;height:5rem;" viewBox="0 0 24 24" fill="none" stroke="#E69264" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"></path><path d="M12 9v4"></path><path d="M12 17h.01"></path></svg><div style= "max-width: 60%;word-break: break-all;font-weight: 600;font-size: 1.25rem;margin-top: 1rem;"></div> <div style="font-size: .875rem;color: #454545;margin: .375rem;"></div><br><button type="button" style="font: inherit;border: 0;color: #fff;margin-bottom: .5rem;padding: .75rem 1.25rem;background: #0067c0;border-radius: .5rem;text-decoration: none;cursor: pointer;user-select:none; -webkit-user-select:none;-webkit-user-drag:none;"></button>`;
    const [headline, hint] = installWindow.querySelectorAll('div');
    if (storageReady) {
        headline.textContent = i18n.t('install.fileError', { name });
        hint.textContent = i18n.t('install.networkHint');
    } else {
        headline.textContent = i18n.t('install.storageUnavailable');
    }
    const retry = installWindow.querySelector('button');
    const proceed = retry.cloneNode();
    retry.textContent = i18n.t('migration.retry');
    proceed.textContent = i18n.t('dialog.continue');
    if (!storageReady) retry.remove();
    installWindow.appendChild(proceed);

    return new Promise(resolve => {
        installWindow.onclick = event => {
            if (event.target !== retry && event.target !== proceed) return;
            installWindow.onclick = null;
            resolve(event.target === retry);
        };
    });
}

async function installOnce(fs, installWindow) {
    const installPercent = document.createElement('div');
    const installProgress = document.createElement('div');
    const installProgressBar = document.createElement('div');
    const installProgressBarPeg = document.createElement('div');
    const installInfo = document.createElement('div');
    const installDetails = document.createElement('div');
    const installDetailInstalleds = document.createElement('div');
    installPercent.className = 'install-percent';
    installProgress.className = 'install-progress';
    installProgressBar.className = 'install-progress-bar';
    installProgressBarPeg.className = 'install-progress-bar-peg';
    installInfo.className = 'install-info';
    installDetails.className = 'install-details';
    installDetailInstalleds.className = 'install-detail-installeds';
    installWindow.replaceChildren();
    installWindow.appendChild(installPercent);
    installWindow.appendChild(installProgress);
    installProgress.appendChild(installProgressBar);
    installProgressBar.appendChild(installProgressBarPeg);
    installWindow.appendChild(installInfo);
    installWindow.appendChild(installDetails);
    installDetails.appendChild(installDetailInstalleds);

    const nameElement = document.createElement('div');
    const timeElement = document.createElement('div');
    const lastElement = document.createElement('div');

    nameElement.textContent = i18n.t('install.name', { name: i18n.t('install.unknown') });
    timeElement.textContent = i18n.t('install.remainingTime', { time: i18n.t('install.unknown') });
    lastElement.textContent = i18n.t('install.remainingItems', { count: i18n.t('install.unknown'), size: '' });

    installInfo.appendChild(nameElement);
    installInfo.appendChild(timeElement);
    installInfo.appendChild(lastElement);

    const response = await download('build.json');
    const { table: files, build_id, size } = await response.json();
    if (build_id !== __BUILD_ID__ || !Array.isArray(files) || !files.length || new Set(files).size !== files.length ||
        !Number.isSafeInteger(size) || size <= 0 || !files.every(path =>
            isCanonicalVolumePath(path) && (path.startsWith('C:/Winbows/') || path.startsWith('C:/User/')))) {
        throw new Error('Invalid installation resource table or Build ID');
    }

    const startTime = Date.now();
    let index = 0;
    let downloadedSize = 0;

    function predictTime() {
        if (downloadedSize === 0) {
            return i18n.t('install.calculating');
        }
        const elapsed = (Date.now() - startTime) / 1000;
        const seconds = Math.floor((size - downloadedSize) * elapsed / downloadedSize);
        if (seconds < 0) {
            return i18n.t('install.seconds', { count: 0 });
        } else if (seconds < 60) {
            return i18n.t('install.seconds', { count: seconds });
        } else if (seconds < 60 * 60) {
            return i18n.t('install.minutesAndSeconds', { minutes: Math.floor(seconds / 60), seconds: seconds % 60 });
        } else if (seconds < 60 * 60 * 24) {
            return i18n.t('install.hours', { count: Math.floor(seconds / 3600) });
        } else {
            return i18n.t('install.overDay');
        }
    }

    function formatBytes(bytes, decimals = 2) {
        if (bytes <= 0 || !bytes) return '';

        const k = 1024;
        const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB', 'ZB', 'YB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));

        return '(' + parseFloat((bytes / Math.pow(k, i)).toFixed(decimals)) + ' ' + sizes[i] + ')';
    }

    function update() {
        const percent = index / files.length * 100;
        installPercent.textContent = i18n.t('install.percent', { percent: Math.floor(percent) });
        installProgressBar.style.width = percent + '%';
        const name = files[Math.min(index, files.length - 1)].split('/').pop();
        nameElement.textContent = i18n.t('install.name', { name });
        nameElement.dataset.name = name;
        lastElement.textContent = i18n.t('install.remainingItems', { count: files.length - index, size: formatBytes(size - downloadedSize) });
        timeElement.textContent = i18n.t('install.remainingTime', { time: predictTime() });
    }

    const timer = setInterval(update, 1000);
    try {
        update();
        for (const path of files) {
            downloadedSize += await provisionFile(fs, path);
            const file = document.createElement('div');
            file.className = 'install-detail-installed';
            const label = document.createElement('span');
            label.textContent = path;
            file.appendChild(label);
            installDetailInstalleds.appendChild(file);
            installDetails.scrollTop = installDetailInstalleds.scrollHeight;
            index++;
            update();
        }
        if (downloadedSize !== size) throw new Error('Installation resource size mismatch');
        localStorage.removeItem('WINBOWS_SYSTEM_FV_VIEWERS');
        localStorage.removeItem('WINBOWS_SYSTEM_FV_DEFAULT_VIEWERS');
        localStorage.removeItem('WINBOWS_SYSTEM_FV_REGISTERED_VIEWERS');
        localStorage.setItem('WINBOWS_BUILD_ID', build_id);
    } finally {
        clearInterval(timer);
    }
}

export async function installSystemResources(fs, logger, storageReady) {
    const style = document.createElement('style');
    style.textContent = installCSS;
    const installEl = document.createElement('div');
    const installWindow = document.createElement('div');
    installEl.className = 'install winui';
    installWindow.className = 'install-window';
    installEl.appendChild(installWindow);
    document.head.appendChild(style);
    document.body.appendChild(installEl);

    try {
        while (true) {
            installWindow.style.cssText = '';
            try {
                if (!storageReady) throw new Error('Persistent, migrated storage is required for full installation');
                await installOnce(fs, installWindow);
                return;
            } catch (error) {
                if (error instanceof VFSCorruptionError || !await fs.exists('C:/')) throw error;
                logger.warn('Full resource installation failed', error);
                const name = installWindow.querySelector('.install-info div')?.dataset.name ?? 'build.json';
                if (!await showError(installWindow, name, storageReady)) return;
            }
        }
    } finally {
        installEl.remove();
        style.remove();
    }
}
