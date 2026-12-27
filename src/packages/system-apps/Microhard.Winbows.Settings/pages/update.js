const { SettingItem } = await requireAsync('../components/setting.item.js');
const { localize } = await requireAsync('../localize.js');

function button(key, onClick) {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = 'setting-button';
    localize(element, key);
    element.addEventListener('click', onClick);
    return element;
}

function restart(reinstall) {
    if (!window.confirm(Localization.t(reinstall ? 'update.confirmReinstall' : 'update.confirmUpdate'))) return;
    const url = new URL(location.href);
    const params = url.search.slice(1).split('&').filter(part =>
        part && !['skip-installation', 'bypass-installation', 'reinstall'].includes(part.split('=', 1)[0])
    );
    if (reinstall) params.push('reinstall');
    url.search = params.join('&');
    if (url.href === location.href) location.reload();
    else location.replace(url.href);
}

module.exports = function main() {
    const container = document.createElement('div');
    container.className = 'setting-item-group';

    const update = button('update.apply', () => restart(false));
    const check = button('update.check', checkForUpdates);
    const updateActions = document.createElement('div');
    updateActions.className = 'setting-item-actions';
    updateActions.append(check, update);
    const { version, buildId } = System.information;
    const runtime = SettingItem({
        icon: 'windows-update',
        title: 'update.runtime',
        params: { version, buildId },
        classList: ['no-hover'],
        actions: updateActions
    });
    const updateStatus = runtime.querySelector('.setting-item-description');

    async function checkForUpdates() {
        if (check.disabled) return;
        check.disabled = true;
        update.hidden = true;
        localize(updateStatus, 'update.checking');
        try {
            if (!navigator.onLine) throw new Error('Offline');
            const response = await fetch(`/build-fetch.json?timestamp=${Date.now()}`, { cache: 'no-store' });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const { build_id: remote } = await response.json();
            if (typeof remote !== 'string' || !/^[a-f0-9]{16}$/i.test(remote)) throw new Error('Invalid Build ID');
            update.hidden = remote === buildId;
            localize(updateStatus, update.hidden ? 'update.current' : 'update.available', { buildId: remote });
        } catch {
            localize(updateStatus, navigator.onLine ? 'update.failed' : 'update.offline');
        } finally {
            check.disabled = false;
        }
    }

    const checkResources = button('update.checkResources', async () => {
        if (checkResources.disabled) return;
        checkResources.disabled = true;
        reinstall.disabled = true;
        localize(resourceStatus, 'update.checkingResources');
        try {
            const result = await System.storage.checkSystemResources();
            localize(resourceStatus, result.missing ? 'update.missing' : 'update.present', result);
        } catch {
            localize(resourceStatus, 'update.resourceError');
        } finally {
            checkResources.disabled = false;
            reinstall.disabled = false;
        }
    });
    const reinstall = button('update.reinstall', () => restart(true));
    const resourceActions = document.createElement('div');
    resourceActions.className = 'setting-item-actions';
    resourceActions.append(checkResources, reinstall);
    const resources = SettingItem({
        icon: 'hard-drive',
        title: 'update.resources',
        description: 'update.presenceOnly',
        classList: ['no-hover'],
        actions: resourceActions
    });
    const resourceStatus = resources.querySelector('.setting-item-description');
    container.append(runtime, resources);
    checkForUpdates();
    return container;
};
