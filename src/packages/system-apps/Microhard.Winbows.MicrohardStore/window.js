process.title = 'Microhard Store';

const style = document.createElement('style');
style.textContent = await fs.readFile('./window.css', 'utf-8');
document.head.appendChild(style);
document.documentElement.classList.add('winui', 'winui-no-background');

function applyTheme(theme) {
    browserWindow.setTheme(theme);
    document.documentElement.classList.toggle('winui-dark', theme === 'dark');
}

applyTheme(System.theme.get());
System.theme.onChange(applyTheme);

const store = System.store;
const progressLabels = {
    metadata: 'Reading package details…',
    download: 'Downloading…',
    verify: 'Verifying…',
    extract: 'Extracting…',
    write: 'Installing files…',
    commit: 'Finalizing…'
};

function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
}

function button(text, action, kind = 'normal') {
    const control = element('button', `package-button ${kind}`, text);
    control.type = 'button';
    control.addEventListener('click', action);
    return control;
}

const header = element('header', 'store-header');
const heading = element('h1', '', 'Library');
const refreshButton = button('Check for updates', () => run(refreshButton, refresh, 'Checking…'), 'primary');
header.append(heading, refreshButton);

const operationStatus = element('div', 'store-status');
operationStatus.setAttribute('role', 'status');
const catalogStatus = element('div', 'store-status');
catalogStatus.setAttribute('role', 'status');
const lists = element('div', 'store-lists');
document.body.append(header, operationStatus, catalogStatus, lists);

let apps = [];
let busy = false;
let storeClosed = false;

function releaseIcons(entries) {
    for (const app of entries) {
        if (app.iconUrl?.startsWith('blob:')) URL.revokeObjectURL(app.iconUrl);
    }
}

process.on('exit', () => {
    storeClosed = true;
    releaseIcons(apps);
});

async function run(control, action, pending, success) {
    if (busy) return;
    busy = true;
    const label = control.textContent;
    const controls = [...header.querySelectorAll('button:enabled'), ...lists.querySelectorAll('button:enabled')];
    controls.forEach(button => { button.disabled = true; });
    control.textContent = pending;
    operationStatus.textContent = '';
    try {
        await action(progress => {
            const label = progressLabels[progress.stage];
            if (label) control.textContent = label;
        });
        operationStatus.textContent = success || '';
    } catch (error) {
        operationStatus.textContent = error instanceof Error ? error.message : String(error);
    } finally {
        busy = false;
        control.textContent = label;
        controls.forEach(button => { button.disabled = false; });
    }
}

function getPosition(element) {
    function offset(el) {
        var rect = el.getBoundingClientRect(),
            scrollLeft = window.pageXOffset || document.documentElement.scrollLeft,
            scrollTop = window.pageYOffset || document.documentElement.scrollTop;
        return { top: rect.top + scrollTop, left: rect.left + scrollLeft }
    }
    return { x: offset(element).left, y: offset(element).top };
}

function createAppItem(app) {
    const item = element('li', 'package-item');
    const icon = element('span', 'package-item-icon', app.displayName.slice(0, 1));
    icon.setAttribute('aria-hidden', 'true');
    if (app.iconUrl) {
        const image = element('img');
        image.alt = '';
        image.addEventListener('load', () => icon.replaceChildren(image), { once: true });
        image.src = app.iconUrl;
    }

    const info = element('div', 'package-item-info');
    const name = element('h3', 'package-item-name', app.displayName);
    const version = app.installedVersion ?? app.availableVersion;
    const details = [`Version ${version}`];
    if (app.packageType === 'system') {
        details.push(app.installedVersion && !app.canUninstall ? 'Required system app' : 'System app');
    }
    if (app.updateAvailable) {
        details.push(app.availableVersion === app.installedVersion ? 'Update available' : `Version ${app.availableVersion} available`);
    }
    info.append(name, element('div', 'package-item-details', details.join(' · ')));

    const actions = element('div', 'package-actions');
    function action(text, callback, pending, success, kind) {
        const control = button(text, () => run(control, callback, pending, success), kind);
        actions.append(control);
        return control;
    }

    if (!app.installedVersion) {
        action('Install', async progress => {
            await store.install(app.name, progress);
            await refresh();
        }, 'Installing…', `${app.displayName} installed.`, 'primary');
    } else {
        if (app.updateAvailable) {
            action('Update', async progress => {
                await store.update(app.name, progress);
                await refresh();
                if (app.name === 'Microhard.Winbows.MicrohardStore') {
                    System.shell.execCommand(path.join(__dirname, './RelaunchHelper.wrt'));
                }
            }, 'Updating…', `${app.displayName} updated. Reopen the app to use the update.`, 'primary');
        } else {
            const open = action('Open', () => store.open(app.name), 'Opening…');
            open.disabled = !app.canOpen;
        }

        const menuTrigger = button('', (e) => {
            function pinMenuItem(target, label) {
                const pinned = System.pins.isPinned(app.name, target);
                return {
                    className: `${pinned ? 'unpin' : 'pin'}-${target}`,
                    icon: pinned ? 'unpin' : 'pin',
                    text: pinned ? `Unpin from ${label}` : `Pin to ${label}`,
                    disabled: !pinned && !app.canOpen,
                    action: () => {
                        try {
                            if (pinned) System.pins.unpin(app.name, target);
                            else System.pins.pin(app.name, target);
                            operationStatus.textContent = pinned
                                ? `${app.displayName} unpinned from ${label}.`
                                : `${app.displayName} pinned to ${label}.`;
                        } catch (error) {
                            operationStatus.textContent = error instanceof Error ? error.message : String(error);
                        }
                    }
                };
            }

            const items = [
                pinMenuItem('taskbar', 'Taskbar'),
                pinMenuItem('start', 'Start'),
                {
                    className: "open-folder",
                    icon: "folder-open",
                    text: "Open folder",
                    disabled: !app.canOpenFolder,
                    action: () => {
                        store.openFolder(app.name);
                    }
                }
            ];
            if (app.canUninstall) {
                items.push({ type: 'separator' }, {
                    className: "uninstall",
                    icon: "delete",
                    text: "Uninstall",
                    action: () => run(menuTrigger, async () => {
                        await store.uninstall(app.name);
                        await refresh();
                    }, 'Uninstalling…', `${app.displayName} uninstalled.`)
                });
            }

            const menu = WinUI.contextMenu(items)
            e.preventDefault();
            e.stopPropagation();

            const position = getPosition(menuTrigger);
            let x = position.x + menuTrigger.offsetWidth;
            let y = position.y + menuTrigger.offsetHeight + 8;
            const menuEl = menu.container;

            if (x < 0) {
                x = Math.max(0, position.x);
            }
            if (y < 0) {
                y = 0;
            }

            menuEl.style.setProperty('--contextmenu-bg', 'var(--winbows-taskbar-bg)');
            menuEl.style.setProperty('--contextmenu-backdrop-filter', 'saturate(3) blur(20px)');
            menuEl.style.visibility = 'none';
            menu.open(x, y, 'left-top');

            const menuHeight = menuEl.offsetHeight;
            if (y + menuHeight > window.innerHeight) {
                y = position.y - 8 - menuHeight;
                menuEl.style.top = `${y}px`;
            }
            menuEl.style.left = `${x - menuEl.offsetWidth}px`;
            menuEl.style.visibility = 'visible';

            function listener(e) {
                if (menuEl.contains(e.target)) return;
                menu.close();
                window.removeEventListener("pointerdown", listener);
            }
            window.addEventListener("pointerdown", listener);
        }, 'menu');
        menuTrigger.setAttribute('aria-label', `More options for ${app.displayName}`);
        actions.append(menuTrigger);
    }
    item.append(icon, info, actions);
    return item;
}

function section(title, entries, empty) {
    const container = element('section', 'package-section');
    container.append(element('h2', '', title));
    if (entries.length) {
        const list = element('ul', 'package-list');
        list.append(...entries.map(createAppItem));
        container.append(list);
    } else if (empty) {
        container.append(element('p', 'store-status', empty));
    }
    return container;
}

async function refresh() {
    const result = await store.list();
    if (storeClosed) {
        releaseIcons(result.apps);
        return;
    }
    const previousApps = apps;
    apps = result.apps.sort((a, b) => Number(b.updateAvailable) - Number(a.updateAvailable) || a.displayName.localeCompare(b.displayName));
    catalogStatus.textContent = result.catalogError ? `The Store catalog is unavailable. ${result.catalogError}` : '';
    lists.replaceChildren(
        section('Installed apps', apps.filter(app => app.installedVersion), 'No apps installed.'),
        section('Available apps', apps.filter(app => !app.installedVersion), result.catalogError ? '' : 'No apps available.')
    );
    releaseIcons(previousApps);
}

await run(refreshButton, refresh, 'Loading…');
