import { viewport } from "../ui/viewport.js";
import SystemInformation from "../runtime/systemInformation.ts";
import { safeEscape, getStackTrace, randomID } from "../../shared/utils.ts";
import ModuleManager from "../moduleManager.js";

let crashed = false;
let logger;

function fatal(...args) {
    logger ? logger.fatal(...args) : console.error(...args);
}

function warn(...args) {
    logger ? logger.warn(...args) : console.warn(...args);
}

function info(...args) {
    logger ? logger.info(...args) : console.info(...args);
}

function error(...args) {
    logger ? logger.error(...args) : console.error(...args);
}

export default function raiseBSOD(e) {
    try {
        if (crashed == true) return;
        crashed = true;

        if (!logger) {
            const Logger = ModuleManager.get('Logger');
            if (Logger) logger = new Logger({ module: 'BSOD' });
        }
        const WinbowsDebugLog = ModuleManager.get(`WinbowsDebugLog`);
        const stacktrace = getStackTrace();
        const message = [
            'System Information:',
            `Build ID: ${SystemInformation.buildId}`,
            `Local Build ID: ${SystemInformation.localBuildId}`,
            `Winbows Version: ${SystemInformation.version}`,
            `Mode: ${SystemInformation.mode}`,
            e ? `\nError Message: ${e.message || String(e)}` : ''
        ].join('\n');
        const reportBody = `${message}\n\nStacktrace:\n${stacktrace.join('\n')}`.slice(0, 8000);
        const reportURL = `https://github.com/Siyu1017/winbows11/issues/new?${new URLSearchParams({ title: 'Kernel Error', body: reportBody })}`;

        // console.clear();
        if (e) {
            fatal('[Crash]', e);
        }
        warn('We will restart for you in 10 seconds.');
        info(`System Information:\nBuild ID: ${SystemInformation.buildId}\nLocal Build ID: ${SystemInformation.localBuildId}\nWinbows Version: ${SystemInformation.version}`);
        info(`Report a bug: ${reportURL}`);

        const bsodEl = document.createElement('div');
        const containerEl = document.createElement('div');
        const headerEl = document.createElement('h1');
        const contentEl = document.createElement('div');
        const messageEl = document.createElement('div');
        const stacktraceEl = document.createElement('div');
        const reportEl = document.createElement('a');
        const downloadEl = document.createElement('button');

        bsodEl.className = 'bsod';
        containerEl.className = 'bsod-container';
        headerEl.textContent = ':(';
        contentEl.textContent = 'Your PC ran into a problem and needs to restart. We will restart for you in 10 seconds.';
        messageEl.textContent = message;
        stacktraceEl.textContent = Array.isArray(stacktrace) ? stacktrace.filter(t => typeof t === 'string').join('\n') : '';
        reportEl.href = reportURL;
        reportEl.target = '_blank';
        reportEl.textContent = 'Report a bug';
        reportEl.rel = 'noopener noreferrer';
        downloadEl.textContent = 'Download debug log';
        downloadEl.addEventListener('click', (e) => {
            const t = Date.now();
            WinbowsDebugLog?.export(`winbows-debug-${t}.log`);
        });

        headerEl.style = "font-size: 6rem;margin: 0 0 2rem;font-weight: 300;";
        contentEl.style = "font-size:1.375rem;";
        messageEl.style = "font-size:1.125rem;padding-top:1rem;white-space:pre-wrap;overflow:hidden;word-break:break-word;word-wrap: break-word;";
        reportEl.style = "margin-top: 2rem;color: rgb(0, 103, 192);padding: .5rem 1rem;background: #fff;border-radius: 0.5rem;font-size: 1rem;text-decoration: none;cursor: pointer;user-select: none;-webkit-user-drag: none;outline: 0px;border: 0;font-family: inherit;font-weight: 600;max-width: 16rem;width: fit-content;display: block;white-space: nowrap;overflow: hidden;text-overflow: ellipsis;";
        downloadEl.style = "margin-top: 2rem;color: rgb(0, 103, 192);padding: .5rem 1rem;background: #fff;border-radius: 0.5rem;font-size: 1rem;text-decoration: none;cursor: pointer;user-select: none;-webkit-user-drag: none;outline: 0px;border: 0;font-family: inherit;font-weight: 600;max-width: 16rem;width: fit-content;display: block;white-space: nowrap;overflow: hidden;text-overflow: ellipsis;";

        viewport.root.innerHTML = '';
        viewport.root.appendChild(bsodEl);
        bsodEl.appendChild(containerEl);
        containerEl.appendChild(headerEl);
        containerEl.appendChild(contentEl);
        containerEl.appendChild(messageEl);
        containerEl.appendChild(stacktraceEl);
        containerEl.appendChild(reportEl);
        containerEl.appendChild(downloadEl);

        /*
        viewport.root.innerHTML = `<div class="bsod"><div class="bsod-container"><h1 style="font-size: 6rem;margin: 0 0 2rem;font-weight: 300;">:(</h1><div style="font-size:1.375rem">Your PC ran into a problem and needs to restart. We will restart for you in 10 seconds.</div><div style="font-size:1.125rem;padding-top:1rem;white-space:pre-wrap;">${message}\n\nStacktrace: \n${stacktrace.map(t => {
            if (typeof t != 'string') return '';
            return safeEscape(t);
        }).join('\n')}</div><a href="${reportURL}" target="_blank" style="margin-top: 2rem;color: rgb(0, 103, 192);padding: .5rem 1rem;background: #fff;border-radius: 0.5rem;font-size: 1rem;text-decoration: none;cursor: pointer;user-select: none;-webkit-user-drag: none;outline: 0px;border: 0;font-family: inherit;font-weight: 600;max-width: 12rem;width: fit-content;display: block;">Report a bug</a></div>`;*/
    } catch (e) {
        error(e);
    }

    setTimeout(() => { location.reload() }, 10000);
}
