import { getJsonFromURL } from '../shared/utils.ts';
import rom from '../os/storage/rom.js';
import i18n, { initializeLocalization } from '../os/i18n/i18n.ts';

initializeLocalization();
console.log(`winbows11 v${__VERSION__}`);

// Hardware-manager client. The Service Worker owns the actual hardware state;
// this thin API deliberately tolerates the first page load, where no controller
// exists yet.
if ('serviceWorker' in navigator) {
    const listeners = new Map();
    const hardwareState = { NIC: true };
    let registration;

    const emit = (eventName, value) => {
        for (const listener of listeners.get(eventName) || []) {
            try { listener(value); } catch (error) { console.error(`[HMGR] listener failed for ${eventName}`, error); }
        }
    };

    const send = async (message) => {
        const worker = navigator.serviceWorker.controller || registration?.active || await navigator.serviceWorker.ready.then(reg => reg.active);
        if (!worker) return false;
        worker.postMessage(message);
        return true;
    };

    window.HMGR = {
        get state() { return { ...hardwareState }; },
        on(eventName, callback) {
            if (typeof callback !== 'function') throw new TypeError('HMGR listener must be a function');
            if (!listeners.has(eventName)) listeners.set(eventName, new Set());
            listeners.get(eventName).add(callback);
            return () => window.HMGR.off(eventName, callback);
        },
        off(eventName, callback) {
            listeners.get(eventName)?.delete(callback);
        },
        emit,
        async setHardware(name, enabled) {
            if (typeof name !== 'string') throw new TypeError('Hardware name must be a string');
            return send({ type: 'HMGR:SET_HARDWARE', value: { hardware: name.toUpperCase(), enabled: Boolean(enabled) } });
        },
        enable(name) { return this.setHardware(name, true); },
        disable(name) { return this.setHardware(name, false); },
        getState() { return send({ type: 'HMGR:GET_STATE' }); }
    };

    navigator.serviceWorker.addEventListener('message', event => {
        const message = event.data;
        if (!message || typeof message.type !== 'string') return;
        if (message.type === 'HMGR:STATE' && message.value && typeof message.value === 'object') {
            Object.assign(hardwareState, message.value);
        }
        emit(message.type, message.value);
    });

    navigator.serviceWorker.register('/hmgr.js', { updateViaCache: 'none', scope: './' })
        .then(async reg => {
            registration = reg;
            // The taskbar does not currently persist Wi-Fi state. Reset NIC on a
            // new page load so an old worker state cannot trap the user offline.
            await window.HMGR.setHardware('NIC', true);
            await window.HMGR.getState();
        })
        .catch(error => console.error('[HMGR] registration failed:', error));
} else {
    window.HMGR = {
        get state() {
            console.warn('HMGR is not available in the current environment.');
            return {};
        },
        on(eventName, callback) {
            console.warn('HMGR is not available in the current environment.');
            return () => window.HMGR.off(eventName, callback);
        },
        off(eventName, callback) {
            console.warn('HMGR is not available in the current environment.');
        },
        emit() {
            console.warn('HMGR is not available in the current environment.');
        },
        async setHardware(name, enabled) {
            console.warn('HMGR is not available in the current environment.');
            return false;
        },
        enable(name) {
            console.warn('HMGR is not available in the current environment.');
            return false;
        },
        disable(name) {
            console.warn('HMGR is not available in the current environment.');
            return false;
        },
        getState() {
            console.warn('HMGR is not available in the current environment.');
        }
    };
}

Date.prototype.format = function (fmt) { var o = { "M+": this.getMonth() + 1, "d+": this.getDate(), "h+": this.getHours(), "m+": this.getMinutes(), "s+": this.getSeconds(), "q+": Math.floor((this.getMonth() + 3) / 3), "S": this.getMilliseconds() }; if (/(y+)/.test(fmt)) { fmt = fmt.replace(RegExp.$1, (this.getFullYear() + "").substr(4 - RegExp.$1.length)); } for (var k in o) { if (new RegExp("(" + k + ")").test(fmt)) { fmt = fmt.replace(RegExp.$1, (RegExp.$1.length == 1) ? (o[k]) : (("00" + o[k]).substr(("" + o[k]).length))); } } return fmt; }

// Screen size to css variable
function updateScreenSize() {
    document.querySelector(':root').style.setProperty('--winbows-screen-width', window.innerWidth + 'px');
    document.querySelector(':root').style.setProperty('--winbows-screen-height', window.innerHeight + 'px');
}
window.addEventListener('resize', updateScreenSize);
window.addEventListener('load', updateScreenSize);

function isAppleDeviceType() {
    const ua = navigator.userAgent;
    const isTouch = 'ontouchend' in document;

    if (/iPhone/.test(ua)) {
        return true;    // iPhone
    }
    if (/iPad/.test(ua)) {
        return true;    // iPad
    }
    if (/Macintosh/.test(ua) && isTouch) {
        return true;    // iPad
    }
    return /Macintosh/.test(ua);
}

// Modes
const URLParams = getJsonFromURL();
const reinstall = URLParams.reinstall === true || URLParams.reinstall === '1';
if (reinstall) {
    // Consume the request before boot, including on an interrupted installation.
    // Keep bare flags such as ?dev intact instead of serializing them as dev=.
    const url = new URL(location.href);
    url.search = url.search.slice(1).split('&').filter(part =>
        !['reinstall', 'skip-installation', 'bypass-installation'].includes(part.split('=', 1)[0])
    ).join('&');
    history.replaceState(history.state, '', url);
}
window.modes = {};
Object.defineProperty(window.modes, 'debug', {
    value: (URLParams['dev'] || URLParams['develop'] || URLParams['logs'] || URLParams['output']) ? true : false,
    writable: false,
    configurable: false
});
Object.defineProperty(window.modes, 'dev', {
    value: (URLParams['dev'] || URLParams['develop'] || URLParams['embed']) ? true : false,
    writable: false,
    configurable: false
})

// Entry function
!(async function Start() {
    // Warning window for apple devices
    if (isAppleDeviceType() === true) {
        await (async function ShowDeviceWarning() {
            return new Promise(resolve => {
                var warning = document.createElement("div");
                var warningWindow = document.createElement("div");
                var warningIcon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
                var warningTitle = document.createElement("div");
                var warningDescription = document.createElement("div");
                var warningContinue = document.createElement("button");

                warning.style = "position:fixed;top:0;left:0;width:100vw;height:var(--winbows-screen-height);display:flex;align-items:center;justify-content:center;background-color:rgba(0,0,0,.5);z-index:999999999999";
                warningWindow.style = "display: flex;flex-direction: column;align-items: center;justify-content: center;background-color: rgb(255, 255, 255);padding: 2rem;border-radius: 1.5rem;box-shadow: rgba(0, 0, 0, 0.2) 0px 0px 1rem;max-width: min(600px,calc(100vw - 2rem));width: 100%;max-height: min(calc(var(--winbows-screen-height)*80%), calc(var(--winbows-screen-height) - 2rem));overflow: auto;";

                warningIcon.style = "width:5rem;height:5rem;";
                warningIcon.setAttribute("viewBox", "0 0 24 24");
                warningIcon.setAttribute("fill", "none");
                warningIcon.setAttribute("stroke", "#E69264");
                warningIcon.setAttribute("stroke-width", "2");
                warningIcon.setAttribute("stroke-linecap", "round");
                warningIcon.setAttribute("stroke-linejoin", "round");
                warningIcon.innerHTML = '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"></path><path d="M12 9v4"></path><path d="M12 17h.01"></path>';

                warningTitle.style = "max-width: 80%;word-break: auto-phrase;font-weight: 600;font-size: 1.25rem;margin-top: 1rem;";
                warningTitle.textContent = i18n.t('browser.apple.title');
                warningDescription.style = "font-size: .875rem;color: #454545;margin: .375rem;";
                warningDescription.textContent = i18n.t('browser.apple.description');

                warningContinue.style = "color: rgb(255, 255, 255);margin-bottom: 0.5rem;padding: 0.75rem 1.25rem;background: rgb(0, 103, 192);border-radius: 0.5rem;font-size:.925rem;text-decoration: none;cursor: pointer;user-select: none;-webkit-user-drag: none;outline: 0;border: 0;margin-top: 1rem;";
                warningContinue.textContent = i18n.t('browser.apple.continue');

                warningContinue.addEventListener("click", () => {
                    warning.remove();
                    resolve();
                });

                warning.appendChild(warningWindow);
                warningWindow.appendChild(warningIcon);
                warningWindow.appendChild(warningTitle);
                warningWindow.appendChild(warningDescription);
                warningWindow.appendChild(warningContinue);
                document.body.appendChild(warning);
            })
        })();
    }

    // const DIRECTORIES = localStorage.getItem('WINBOWS_DIRECTORIES') || true;
    window.needsUpdate = false;
    const localBuildId = localStorage.getItem('WINBOWS_BUILD_ID');
    const scriptEl = document.createElement('script');
    let usingROM = false;

    let showed = false;
    function showErrorWindow(e) {
        if (showed == true) return;
        showed = true;
        const error = document.createElement('div');
        const errorWindow = document.createElement('div');
        const errorHeader = document.createElement('div');
        const errorContent = document.createElement('div');
        const errorFooter = document.createElement('div');
        const errorCloseButton = document.createElement('button');

        errorHeader.textContent = i18n.t('browser.loadError');
        errorContent.textContent = e.message;
        errorCloseButton.textContent = i18n.t('browserwindow.toolbarcontextmenu.close');

        error.style = 'position: fixed;top: 0px;left: 0px;width: 100vw;height: var(--winbows-screen-height);display: flex;align-items: center;justify-content: center;background-color: rgba(0, 0, 0, 0.5);z-index: 999999999999;font-family: -apple-system, BlinkMacSystemFont, &quot;Segoe UI&quot;, Roboto, Oxygen-Sans, Ubuntu, Cantarell, &quot;Helvetica Neue&quot;, sans-serif;color:#000;';
        errorWindow.style = 'display: flex;flex-direction: column;align-items: center;justify-content: center;background-color: rgb(255, 255, 255);padding: 2rem 4rem;border-radius: 1.5rem;box-shadow: rgba(0, 0, 0, 0.2) 0px 0px 1rem;max-width: min(600px, -2rem + 100vw);width: 100%;max-height: min(calc(var(--winbows-screen-height) * 80%), calc(var(--winbows-screen-height) - 2rem));overflow: auto;';
        errorHeader.style = 'font-size: 175%;font-weight: 600;margin: .5rem 0 1.5rem;';
        errorFooter.style = 'display: flex;gap: .5rem;';
        errorCloseButton.style = 'color: rgb(255, 255, 255);margin-bottom: 0.5rem;padding: 0.625rem 1.25rem;background: rgb(0, 103, 192);border-radius: 0.5rem;font-size: 1rem;text-decoration: none;cursor: pointer;user-select: none;-webkit-user-drag: none;outline: 0px;border: 1px solid rgb(0, 103, 192);margin-top: 1.5rem;font-family: inherit;font-weight: 600;min-width: 8rem;';

        error.appendChild(errorWindow);
        errorWindow.appendChild(errorHeader);
        errorWindow.appendChild(errorContent);
        errorWindow.appendChild(errorFooter);
        errorFooter.appendChild(errorCloseButton);
        document.body.appendChild(error);

        errorCloseButton.addEventListener('click', () => {
            error.remove();
        })
    }

    scriptEl.onerror = showErrorWindow;
    if (reinstall) window.installSystemResources = true;

    if (!navigator.onLine) {
        if (rom.exists('KERNEL.js')) {
            scriptEl.textContent = rom.read('KERNEL.js') + '\n//# sourceURL=kernel.js';
            try {
                document.head.appendChild(scriptEl);
            } catch (e) {
                showErrorWindow(e);
            }
        } else {
            console.error('Failed to read KERNEL.js from ROM.');
        }
    } else {
        function showInstallConfirmation() {
            document.body.style.backgroundImage = 'linear-gradient(transparent, transparent)'
            document.body.style.transition = 'background-image .2s ease-in-out';

            function formatBytes(bytes, decimals = 2) {
                if (bytes === 0) return '0Bytes';
                const k = 1024;
                const dm = decimals < 0 ? 0 : decimals;
                const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB', 'ZB', 'YB'];

                const i = Math.floor(Math.log(bytes) / Math.log(k));
                return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + sizes[i];
            }

            var buildSize = formatBytes(__BUILD_SIZE__, 0);
            var predictedInstallationTime = i18n.t('install.minutes', {
                count: Math.ceil((__BUILD_SIZE__ / 1024 / 1024) / ((navigator.connection?.downlink || 2) / 4) / 60)
            });

            var confirm = document.createElement('div');
            var confirmWindow = document.createElement('div');
            var confirmSymbol = document.createElement('div');
            var confirmContent = document.createElement('div');
            var confirmTitle = document.createElement('div');
            var confirmDescription = document.createElement('div');
            var confirmTip = document.createElement('div');
            var confirmButtons = document.createElement('div');
            var confirmCancel = document.createElement('button');
            var confirmInstall = document.createElement('button');

            confirm.className = 'confirm';
            confirmWindow.className = 'confirm-window';
            confirmSymbol.className = 'confirm-symbol';
            confirmContent.className = 'confirm-content';
            confirmTitle.className = 'confirm-title';
            confirmDescription.className = 'confirm-description';
            confirmTip.className = 'confirm-tip';
            confirmButtons.className = 'confirm-buttons';
            confirmCancel.className = 'confirm-button outline';
            confirmInstall.className = 'confirm-button';

            document.body.appendChild(confirm);
            confirm.appendChild(confirmWindow);
            confirmWindow.appendChild(confirmSymbol);
            confirmWindow.appendChild(confirmContent);
            confirmContent.appendChild(confirmTitle);
            confirmContent.appendChild(confirmDescription);
            confirmContent.appendChild(confirmTip);
            confirmContent.appendChild(confirmButtons);
            confirmButtons.appendChild(confirmCancel);
            confirmButtons.appendChild(confirmInstall);

            confirmTitle.textContent = i18n.t('install.title');
            const overview = document.createElement('div');
            const onlineOption = document.createElement('div');
            const indexedDBLink = document.createElement('a');
            const estimates = { '{{size}}': buildSize, '{{duration}}': predictedInstallationTime };
            for (const part of i18n.t('install.description').split(/(\{\{size\}\}|\{\{duration\}\})/)) {
                if (Object.hasOwn(estimates, part)) {
                    const estimate = document.createElement('span');
                    estimate.className = 'confirm-highlighted-text';
                    estimate.textContent = estimates[part];
                    overview.append(estimate);
                } else {
                    overview.append(part);
                }
            }
            onlineOption.textContent = i18n.t('install.onlineOption');
            confirmDescription.append(overview, document.createElement('br'), onlineOption);
            indexedDBLink.href = 'https://developer.mozilla.org/docs/Web/API/IndexedDB_API/Using_IndexedDB';
            indexedDBLink.target = '_blank';
            indexedDBLink.rel = 'noopener';
            indexedDBLink.className = 'confirm-learn-link';
            indexedDBLink.textContent = 'Indexed DB';
            const [before, after] = i18n.t('install.tip').split('{{link}}');
            confirmTip.append(before, indexedDBLink, after ?? '');
            confirmCancel.textContent = i18n.t('install.refuse');
            confirmInstall.textContent = i18n.t('install.action');
            confirmSymbol.innerHTML = '<div class="confirm-symbol-bg"><svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="confirm-symbol-arrow"><path d="M15 6v10h4l-7 7-7-7h4V6h6z"/></svg></div>';

            document.body.style.backgroundPosition = 'center';
            document.body.style.backgroundSize = 'cover';
            document.body.style.backgroundRepeat = 'no-repeat';
            document.body.style.backgroundImage = 'url(data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEAAAAAAAD/4gHYSUNDX1BST0ZJTEUAAQEAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADb/2wBDACgcHiMeGSgjISMtKygwPGRBPDc3PHtYXUlkkYCZlo+AjIqgtObDoKrarYqMyP/L2u71////m8H////6/+b9//j/2wBDASstLTw1PHZBQXb4pYyl+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj4+Pj/wAARCABDAGwDASIAAhEBAxEB/8QAGgAAAgMBAQAAAAAAAAAAAAAAAAECAwQFBv/EACYQAAICAgEDBQADAQAAAAAAAAABAhEDIQQSMVETMkFhcQUiM5H/xAAYAQADAQEAAAAAAAAAAAAAAAAAAgMBBP/EAB0RAQEBAQEBAQADAAAAAAAAAAABAhExIUEDEjL/2gAMAwEAAhEDEQA/ALxgMdMDBIkkAKh0NIdAEaCiGTMlqO2USlOQ8xaS7kaRGRTyQdqRoxZFlj4a7oNYs+tmpTAkyIhiBDBADGkA0ANIekrYm1GNsyZMspSWhs5uma1xdk5UYe1WReWUo3JpIp9C9yevCFlaS9jaXxZaZz+JXVolnjHUdkPWUnT0Q9eK7Qj/AMIyrI4uCq3TKckH9TnOmvN0y3DPpzqvl0Z8rSlrsnZPiXk5EF99TE1flhpP11GhMkxM5lERDBAEhoRJGNVZ8nTFxStlKlHptot5EdKSr7MmTLGK8nRiTiO+9PLyPhdjK5dTbi2pLdBLLGTqUEl5QoxrkdK2U7J42TizLDqmunV9xTmoR6Y9l8kck3FPy3RT1WLdcbM99OUr/C/i8mPH6modU3832MrdukTUJV4+2Tv0/jqY+fCbqcen7s06atbRwkmn3TX0dHgZG04PstoW5nOxnWsBgIYxiGjAw55ym99jHPbOlyMD3OCvyjnZV8o6s2WfEeWX6syceDxWpJS8WKlGUZLxTK5zb6Wm15LHvGNB9V543dfGzOk2rekaZS1Flcpxbuotk9yenzaUFS0tvsWrDq8kq/SEG+/Ul+EcslLSb+2w+SC9tKUenJ/V2vKOj/HwdPI1rsirh8T1oqc7UF2Xk6SSikkqSJ3X5DcIAARpjQAYEkcznRUc0klVqwAp/H6zXjG/Yv0uX+YAXynpVL2tfpXi332ACX/R/wASy+wrW5JfFgAm/W58eiilGCSVJIGAEmkAAaH/2Q==)';

            const choice = new Promise(resolve => {
                let clicked = false;
                function choose(install) {
                    if (clicked) return;
                    clicked = true;
                    confirmCancel.disabled = confirmInstall.disabled = true;
                    if (!install || !scriptEl.textContent) {
                        const button = install ? confirmInstall : confirmCancel;
                        button.classList.add('loading');
                        button.innerHTML = '<svg class="winbows-loading-spinner" width="48" height="48" viewBox="0 0 16 16"><circle cx="8px" cy="8px" r="7px"></circle></svg>';
                    }
                    resolve(install);
                }
                confirmCancel.addEventListener('click', () => choose(false));
                confirmInstall.addEventListener('click', () => choose(true));
            });
            return { confirm, choice };
        }

        const flags = getJsonFromURL();
        const confirmation = !reinstall && localBuildId != __BUILD_ID__ &&
            !flags['skip-installation'] && !flags['bypass-installation']
            ? showInstallConfirmation() : null;

        const downloading = confirmation ? null : document.createElement('div');
        if (downloading) {
            downloading.style = 'position:fixed;inset:0;display:flex;align-items:center;justify-content:center;background:#000;color:#fff;font-size:16px;';
            downloading.textContent = i18n.t('browser.starting');
            document.body.appendChild(downloading);
        }

        try {
            const req = await fetch(`/assets/scripts/kernel.js?timestamp=${new Date().getTime()}`);
            if (!req.ok) throw new Error(`Kernel download failed: HTTP ${req.status}`);
            const kernelContent = await req.text();
            downloading?.remove();
            rom.write('KERNEL.js', kernelContent);
            scriptEl.textContent = kernelContent + '\n//# sourceURL=kernel.js';
        } catch (e) {
            downloading?.remove();
            showErrorWindow(e);
            if (confirmation) {
                confirmation.confirm.remove();
                document.body.style.background = '';
                document.body.style.transition = '';
            }

            if (rom.exists('KERNEL.js')) {
                scriptEl.textContent = rom.read('KERNEL.js');
                usingROM = true;
            } else {
                console.error('Failed to read KERNEL.js from ROM.');
            }
        }

        console.log(__BUILD_ID__)
        if (localBuildId != __BUILD_ID__) {
            // needs to update
            window.needsUpdate = true;

            if (getJsonFromURL()['bypass-installation']) {
                localStorage.setItem('WINBOWS_BUILD_ID', __BUILD_ID__);
                location.reload();
                return;
            }
        }

        if (!scriptEl.textContent) return;
        if (confirmation && !usingROM && await confirmation.choice) {
            window.installSystemResources = true;
            confirmation.confirm.remove();
            document.body.style.background = '#000';
            document.body.style.transition = '';
        }

        try {
            document.head.appendChild(scriptEl);
        } catch (e) {
            showErrorWindow(e);
        }
    }
})();

// Welcome message
console.log(`%cWelcome to Winbows11\n%cGithub: Siyu1017/winbows11`, 'font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Oxygen-Sans, Ubuntu, Cantarell, "Helvetica Neue", sans-serif;background-image: linear-gradient(to right, rgba(71, 202, 250, 255), rgba(3, 124, 213, 255));-webkit-text-fill-color: #0000;background-clip: text;-webkit-background-clip: text;font-weight: 500;font-size: 4rem;', 'background:rgb(24,24,24);color:#fff;border-radius:.5rem;padding: .5rem 1rem;font-size: 1rem;display: inline-block;font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Oxygen-Sans, Ubuntu, Cantarell, "Helvetica Neue", sans-serif;');
