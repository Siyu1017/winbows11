import i18n from "../i18n/i18n.ts";
import SystemInformation from "../runtime/systemInformation.ts";
import { WinbowsDebugLog, getFailureContext } from "../runtime/debugLog.js";
import { serializeLogValue } from "../runtime/logSerialization.js";
import { currentBootStage } from "../startup/bootDiagnostics.js";

let crashed = false;
export default async function raiseBSOD(error, context = {}) {
    if (crashed) return;
    crashed = true;
    const origin = {
        event: 'system-crash',
        bootStage: currentBootStage(),
        operationContext: getFailureContext(error),
        ...context
    };
    WinbowsDebugLog.append({ module: 'BSOD', level: 'fatal', args: [origin, error] });
    try {
        const diagnostic = serializeLogValue(error);
        const stacktrace = typeof diagnostic?.stack === 'string' ? diagnostic.stack : '';
        const errorMessage = diagnostic?.message ?? (typeof diagnostic === 'string' ? diagnostic : 'Unknown error');
        const message = [
            'System Information:',
            `Build ID: ${SystemInformation.buildId}`,
            `Local Build ID: ${SystemInformation.localBuildId}`,
            `Winbows Version: ${SystemInformation.version}`,
            `Mode: ${SystemInformation.mode}`,
            origin.bootStage ? `Boot Stage: ${origin.bootStage}` : '',
            origin.operationContext?.operationId ? `Operation ID: ${origin.operationContext.operationId}` : '',
            `\nError Message: ${errorMessage}`
        ].filter(Boolean).join('\n');
        const browserInformation = [
            'Browser Information:',
            `User Agent: ${navigator.userAgent}`,
            `Platform: ${navigator.platform}`,
            `Vendor: ${navigator.vendor}`,
            `Origin: ${location.origin}`,
            `Secure Context: ${window.isSecureContext}`
        ].join('\n');

        const reportBody = `${message}\n\n${browserInformation}\n\nStacktrace:\n${stacktrace}`.slice(0, 8000);
        const reportURL = `https://github.com/Siyu1017/winbows11/issues/new?${new URLSearchParams({ title: 'Kernel Error', body: reportBody })}`;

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
        contentEl.textContent = i18n.t(context.manualRetry ? 'error.crash.manualRetry' : 'error.crash.restart');
        messageEl.textContent = message;
        stacktraceEl.textContent = stacktrace;
        reportEl.href = reportURL;
        reportEl.target = '_blank';
        reportEl.textContent = i18n.t('error.crash.report');
        reportEl.rel = 'noopener noreferrer';
        downloadEl.textContent = i18n.t('error.crash.download');
        downloadEl.addEventListener('click', () => {
            const t = Date.now();
            WinbowsDebugLog.export(`winbows-debug-${t}.log`);
        });

        headerEl.style = "font-size: 6rem;margin: 0 0 2rem;font-weight: 300;";
        contentEl.style = "font-size:1.375rem;";
        messageEl.style = "font-size:1.125rem;padding-top:1rem;white-space:pre-wrap;overflow:hidden;word-break:break-word;word-wrap: break-word;";
        stacktraceEl.style = "white-space:pre-wrap;";
        reportEl.style = "margin-top: 2rem;color: rgb(0, 103, 192);padding: .5rem 1rem;background: #fff;border-radius: 0.5rem;font-size: 1rem;text-decoration: none;cursor: pointer;user-select: none;-webkit-user-drag: none;outline: 0px;border: 0;font-family: inherit;font-weight: 600;max-width: 16rem;width: fit-content;display: block;white-space: nowrap;overflow: hidden;text-overflow: ellipsis;";
        downloadEl.style = "margin-top: 2rem;color: rgb(0, 103, 192);padding: .5rem 1rem;background: #fff;border-radius: 0.5rem;font-size: 1rem;text-decoration: none;cursor: pointer;user-select: none;-webkit-user-drag: none;outline: 0px;border: 0;font-family: inherit;font-weight: 600;max-width: 16rem;width: fit-content;display: block;white-space: nowrap;overflow: hidden;text-overflow: ellipsis;";

        const { viewport } = await import(/* webpackMode: "eager" */ "../ui/viewport.js");
        viewport.root.innerHTML = '';
        viewport.root.appendChild(bsodEl);
        bsodEl.appendChild(containerEl);
        containerEl.appendChild(headerEl);
        containerEl.appendChild(contentEl);
        containerEl.appendChild(messageEl);
        containerEl.appendChild(stacktraceEl);
        containerEl.appendChild(reportEl);
        containerEl.appendChild(downloadEl);
        if (context.manualRetry) {
            const retry = document.createElement('button');
            retry.textContent = i18n.t('error.crash.retryStartup');
            retry.style.cssText = downloadEl.style.cssText;
            retry.addEventListener('click', () => location.reload(), { once: true });
            containerEl.appendChild(retry);
        }

    } catch (renderError) {
        WinbowsDebugLog.append({ module: 'BSOD', level: 'error', args: ['Crash screen could not render', renderError] });
    }

    if (!context.manualRetry) setTimeout(() => { location.reload() }, 10000);
}
