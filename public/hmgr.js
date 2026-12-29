// Winbows hardware manager service worker.
// NIC emulation deliberately applies only to application traffic. Boot,
// navigation, and worker assets must remain reachable so a disabled Wi-Fi
// toggle can never prevent the OS from starting again.

const hardware = { NIC: true };
const SYSTEM_PATHS = new Set([
    '/', '/index.html', '/favicon.ico', '/hmgr.js',
    '/build.json', '/build-fetch.json', '/install.html',
    '/404.html'
]);

function getPathname(url) {
    const scopePath = new URL(self.registration.scope).pathname;
    const pathname = new URL(url).pathname;
    if (!pathname.startsWith(scopePath)) return pathname;
    return '/' + pathname.slice(scopePath.length).replace(/^\/+/, '');
}

function isSystemRequest(request) {
    const url = new URL(request.url);
    if (url.origin !== self.location.origin) return false;
    if (request.mode === 'navigate') return true;

    const path = getPathname(url);
    return SYSTEM_PATHS.has(path)
        || path.startsWith('/assets/')
        || path.startsWith('/Winbows/System/styles/');
}

async function broadcast(type, value) {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    clients.forEach(client => client.postMessage({ type, value }));
}

async function postMessage(clientId, type, value) {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    clients.forEach(client => client.id === clientId && client.postMessage({ type, value }));
}

async function requestDetails(request, clientId) {
    return {
        id: crypto.randomUUID(),
        url: request.url,
        method: request.method,
        destination: request.destination,
        headers: [...request.headers],
        clientId,
        body: await request.clone().arrayBuffer()
    };
}

async function replyState(port) {
    const state = { ...hardware };
    if (port) port.postMessage({ type: 'HMGR:STATE', value: state });
    await broadcast('HMGR:STATE', state);
}

self.addEventListener('install', event => {
    event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', event => {
    event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', event => {
    const { request, clientId } = event;

    event.respondWith((async () => {
        const details = await requestDetails(request, clientId);
        event.waitUntil(postMessage(clientId, 'NIC:REQUEST:SENT', details));

        // Never emulate an offline NIC for OS boot/navigation resources.
        if (isSystemRequest(request) || hardware.NIC) {
            try {
                const response = await fetch(request);
                postMessage(clientId, 'NIC:REQUEST:RECEIVED', {
                    ...details,
                    statusCode: response.status,
                    statusText: response.statusText,
                    ok: response.ok,
                    responseHeaders: [...response.headers],
                    response: await response.clone().arrayBuffer()
                });
                return response;
            } catch (error) {
                postMessage(clientId, 'NIC:REQUEST:RECEIVED', {
                    ...details,
                    statusCode: 0,
                    statusText: error instanceof Error ? error.message : 'Network error',
                    ok: false,
                    responseHeaders: [],
                    response: null
                });
                throw error;
            }
        }

        event.waitUntil(broadcast('NIC:REQUEST:RECEIVED', {
            ...details,
            statusCode: 0,
            statusText: 'NIC is disabled',
            ok: false,
            responseHeaders: [],
            response: null
        }));
        return Response.error();
    })());
});

self.addEventListener('message', event => {
    const message = event.data;
    if (!message || typeof message.type !== 'string') return;

    if (message.type === 'HMGR:SET_HARDWARE') {
        const { hardware: name, enabled } = message.value || {};
        if (typeof name === 'string' && name.toUpperCase() in hardware && typeof enabled === 'boolean') {
            hardware[name.toUpperCase()] = enabled;
        }
        event.waitUntil(replyState(event.ports[0]));
        return;
    }

    if (message.type === 'HMGR:GET_STATE') {
        event.waitUntil(replyState(event.ports[0]));
        return;
    }

    // Temporary compatibility with pages still using the original protocol.
    if ((message.type === 'ENABLE' || message.type === 'DISABLE') && typeof message.value === 'string') {
        const name = message.value.toUpperCase();
        if (name in hardware) hardware[name] = message.type === 'ENABLE';
        event.waitUntil(replyState(event.ports[0]));
    }
});
