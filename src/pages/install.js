import { IDBFS } from "../shared/fs.js";
import { initializeSystemFS } from "../os/fs/systemFs.ts";
import pathUtils from "../os/fs/path.ts";
import { resolveBundledProfilePath } from "../os/users/userProfile.ts";
import i18n, { initializeLocalization } from "../os/i18n/i18n.ts";

initializeLocalization();
const fs = new IDBFS();

var index = 0;
var name = '';
var downloadedSize = 0;

const installEl = document.createElement('div');
const installWindow = document.createElement('div');
const installPercent = document.createElement('div');
const installProgress = document.createElement('div');
const installProgressBar = document.createElement('div');
const installProgressBarPeg = document.createElement('div');
const installInfo = document.createElement('div');
const installDetails = document.createElement('div');
const installDetailInstalleds = document.createElement('div');
installEl.className = 'install winui';
installWindow.className = 'install-window';
installPercent.className = 'install-percent';
installProgress.className = 'install-progress';
installProgressBar.className = 'install-progress-bar';
installProgressBarPeg.className = 'install-progress-bar-peg';
installInfo.className = 'install-info';
installDetails.className = 'install-details';
installDetailInstalleds.className = 'install-detail-installeds';
document.body.appendChild(installEl);
installEl.appendChild(installWindow);
installWindow.appendChild(installPercent);
installWindow.appendChild(installProgress);
installProgress.appendChild(installProgressBar);
installProgressBar.appendChild(installProgressBarPeg);
installWindow.appendChild(installInfo);
installWindow.appendChild(installDetails);
installDetails.appendChild(installDetailInstalleds);

async function provisionFile(path) {
    const profileTarget = resolveBundledProfilePath(path);
    function removeStringInRange(str, start, end) {
        return str.substring(0, start) + str.substring(end);
    }

    return new Promise((resolve, reject) => {
        fetch(`./${removeStringInRange(path, 0, path.split(':/').length > 1 ? (path.split(':/')[0].length + 2) : 0)}?timestamp=${new Date().getTime()}`).then(response => {
            if (response.ok) {
                return response.blob();
            } else {
                throw new Error(`Failed to fetch file: ${path}`);
            }
        }).then(async content => {
            var blob = content;
            if (profileTarget) {
                const systemFS = await initializeSystemFS();
                // Skip files already present in either storage format.
                if (!fs.exists(profileTarget) && !fs.exists(profileTarget + '/') && !await systemFS.exists(profileTarget)) {
                    await systemFS.mkdir(pathUtils.dirname(profileTarget), { recursive: true });
                    if (!await systemFS.exists(profileTarget)) {
                        await systemFS.writeFile(profileTarget, blob);
                    }
                }
            } else {
                await fs.writeFile(path, blob);
            }
            downloadedSize += blob.size;
            return resolve();
        }).catch(async err => {
            console.log(`Failed to fetch file: ${path}`, err);
            installWindow.style.alignItems = 'center';
            installWindow.style.justifyContent = 'center';
            installWindow.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" style="width:5rem;height:5rem;" viewBox="0 0 24 24" fill="none" stroke="#E69264" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"></path><path d="M12 9v4"></path><path d="M12 17h.01"></path></svg><div style= "max-width: 60%;word-break: break-all;font-weight: 600;font-size: 1.25rem;margin-top: 1rem;"></div> <div style="font-size: .875rem;color: #454545;margin: .375rem;"></div><br><a href="./" style="color: #fff;margin-bottom: .5rem;padding: .75rem 1.25rem;background: #0067c0;border-radius: .5rem;text-decoration: none;cursor: pointer;user-select:none; -webkit-user-select:none;-webkit-user-drag:none;"></a>`;
            const [headline, hint] = installWindow.querySelectorAll('div');
            headline.textContent = i18n.t('install.fileError', { name });
            hint.textContent = i18n.t('install.networkHint');
            installWindow.querySelector('a').textContent = i18n.t('install.restart');
            return reject(err);
        })
    })
}

try {
    fetch(`./build.json?timestamp=${new Date().getTime()}`).then(res => {
        return res.json();
    }).then(async data => {
        // Clear configs
        localStorage.removeItem('WINBOWS_SYSTEM_FV_VIEWERS');
        localStorage.removeItem('WINBOWS_SYSTEM_FV_DEFAULT_VIEWERS');
        localStorage.removeItem('WINBOWS_SYSTEM_FV_REGISTERED_VIEWERS');

        var startTime = Date.now();

        var installed = [];

        const nameElement = document.createElement('div');
        const timeElement = document.createElement('div');
        const lastElement = document.createElement('div');

        const files = data.table;
        const build_id = data.build_id;
        const size = data.size;

        console.log('Whole size: ' + formatBytes(size).replaceAll('(', '').replaceAll(')', ''));

        nameElement.textContent = i18n.t('install.name', { name: i18n.t('install.unknown') });
        timeElement.textContent = i18n.t('install.remainingTime', { time: i18n.t('install.unknown') });
        lastElement.textContent = i18n.t('install.remainingItems', { count: i18n.t('install.unknown'), size: '' });

        installInfo.appendChild(nameElement);
        installInfo.appendChild(timeElement);
        installInfo.appendChild(lastElement);

        function predictTime() {
            if (installed.length == 0) {
                return i18n.t('install.calculating');
            }
            const now = Date.now();
            const ds = (now - startTime) / 1000;
            const bytesPerSecond = downloadedSize / ds;
            const seconds = ~~((size - downloadedSize) / bytesPerSecond);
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

        function updateItem() {
            installPercent.textContent = i18n.t('install.percent', { percent: ~~((index / (files.length - 1)) * 100) });
            installProgressBar.style.width = (index / (files.length - 1)) * 100 + '%';
            nameElement.textContent = i18n.t('install.name', { name });

            let remainingSize = size - downloadedSize;
            if (remainingSize < 0) {
                remainingSize = 0;
            }
            lastElement.textContent = i18n.t('install.remainingItems', { count: files.length - index - 1, size: formatBytes(remainingSize) });
        }
        function updateTime() {
            updateItem();
            timeElement.textContent = i18n.t('install.remainingTime', { time: predictTime() });
        }
        function update() {
            updateTime();
        }
        setInterval(update, 1000);
        update();
        for (let i in files) {
            index = i;
            try {
                name = files[i].split('/').slice(-1)
            } catch (e) {
                name = files[i]
            }
            updateItem();
            await provisionFile(files[i]).then(() => {
                var file = document.createElement('div');
                file.className = 'install-detail-installed';
                file.innerHTML = `<span>${files[i].replaceAll("<", "&lt;").replaceAll(">", "&gt;")}</span>`;
                installDetailInstalleds.appendChild(file);
                installDetails.scrollTop = installDetailInstalleds.scrollHeight;
                installed.push(files[i]);

                console.log(formatBytes(downloadedSize).replaceAll('(', '').replaceAll(')', ''));

                if (installed.length == files.length) {
                    localStorage.setItem('WINBOWS_BUILD_ID', build_id);
                    update();
                    location.href = './';
                }
            });
        }
    })
} catch (e) { resolve(); }
