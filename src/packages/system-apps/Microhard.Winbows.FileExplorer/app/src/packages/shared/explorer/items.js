import { appPath, folderIcon, getImageURL, iconRoot, removePath } from './file-system.js';

function createItemElements(filePath) {
    const item = document.createElement('div');
    const itemIcon = document.createElement('div');
    const itemName = document.createElement('div');
    item.className = 'explorer-viewer-item';
    item.dataset.path = filePath;
    itemIcon.className = 'explorer-viewer-item-icon';
    itemName.className = 'explorer-viewer-item-name';
    item.append(itemIcon, itemName);
    return { item, itemIcon, itemName };
}

async function setItemIcon(itemIcon, iconPath) {
    const url = await getImageURL(iconPath);
    itemIcon.style.backgroundImage = `url(${url})`;
}

async function setFileIcon(itemIcon, filePath, mimeType) {
    try {
        await setItemIcon(itemIcon, System.fileIcons.getIcon(filePath));
    } catch (error) {
        console.error(error);
        await setItemIcon(itemIcon, `${iconRoot}/files/generic.ico`).catch(console.error);
        return;
    }
    if (mimeType.startsWith('image/')) {
        await setItemIcon(itemIcon, filePath).catch(console.error);
    }
}

function openItemMenu(event, entries) {
    const menu = WinUI.contextMenu(entries);
    event.preventDefault();
    const pointer = event.touches?.[0] || event.changedTouches?.[0] || event;
    menu.container.style.setProperty('--contextmenu-bg', 'var(--winbows-taskbar-bg)');
    menu.container.style.setProperty('--contextmenu-backdrop-filter', 'saturate(3) blur(20px)');
    menu.open(pointer.pageX, pointer.pageY, 'left-top');
    for (const type of ['mousedown', 'touchstart', 'pointerdown']) {
        window.addEventListener(type, event => {
            if (!menu.container.contains(event.target)) menu.close();
        });
    }
}

function deleteMenuItem(action) {
    return { icon: 'delete', className: 'delete', text: Localization.t('menu.delete'), action };
}

function removeItem(item) {
    return removePath(item.dataset.path).then(() => item.remove()).catch(error => {
        console.error(error);
    });
}

function chooseViewer(filePath) {
    return System.shell.execCommand(`${appPath('./bin/FileViewerChooser.wrt')} --path="${filePath}"`);
}

function openFile(filePath) {
    const defaultViewer = System.fileViewers.getDefaultViewer(filePath);
    if (defaultViewer != null) {
        System.shell.execCommand(`"${defaultViewer.script}" --path="${filePath}"`);
    } else {
        chooseViewer(filePath);
    }
}

async function runAsApplication(filePath) {
    if (path.extname(filePath) === '.wrt') {
        return System.shell.execCommand(`"${filePath}"`);
    }
    const tmp = path.join(process.knownFolders.Temp, `${crypto.randomUUID()}.wrt`);
    const file = await fs.readFile(filePath, 'utf-8');
    await fs.mkdir(process.knownFolders.Temp, { recursive: true });
    await fs.writeFile(tmp, file);
    await System.shell.execCommand(`"${tmp}"`);
    setTimeout(() => fs.rm(tmp), 1000);
}

const fontExtensions = ['.ttf', '.otf', '.woff', '.woff2', '.eot'];

function fileTypeAction(filePath, mimeType) {
    const extension = path.extname(filePath);
    if (mimeType.startsWith('image/')) {
        return {
            className: 'set-as-background',
            icon: 'photo',
            text: Localization.t('menu.background'),
            action: async () => {
                await Explorer.backgroundImage.set(filePath);
            }
        };
    }
    if (mimeType.includes('javascript') || extension === '.wrt') {
        return {
            className: 'run-as-an-app',
            icon: 'window-snipping',
            text: Localization.t('menu.runApp'),
            action: () => runAsApplication(filePath)
        };
    }
    if (extension === '.wbsf') {
        return {
            icon: 'window-snipping',
            text: Localization.t('menu.run'),
            action: async () => {
                const script = await fs.readFile(filePath, 'utf-8');
                script.split('\n').filter(line => line.trim().length > 0).forEach(line => {
                    System.shell.execCommand(line.trim());
                });
            }
        };
    }
    if (fontExtensions.includes(extension)) {
        return {
            className: 'set-as-default-font',
            icon: 'font',
            text: Localization.t('menu.font'),
            action: async () => {
                try {
                    const fontName = 'WINBOWS_FONT_' + [...Array(12)].map(() => Math.floor(Math.random() * 16).toString(16)).join('');
                    const fontURL = URL.createObjectURL(new Blob([await fs.readFile(filePath)]));
                    const font = new FontFace(fontName, `url(${fontURL})`);
                    await font.load();
                    window.document.fonts.add(font);
                    window.document.body.style.setProperty('--winbows-font-default', fontName);
                } catch (error) {
                    if (window.modes.debug) console.error('Failed to load font', error);
                }
            }
        };
    }
}

function commonItemActions(item, copyIcon, onDelete) {
    const filePath = item.dataset.path;
    return [{
        className: 'copy-as-path',
        icon: copyIcon,
        text: Localization.t('menu.copyPath'),
        action: async () => {
            try {
                await navigator.clipboard.writeText(filePath);
            } catch (error) {
                console.error('Failed to copy:', error);
            }
        }
    }, {
        className: 'properties',
        icon: 'info',
        text: Localization.t('menu.properties'),
        action: () => System.shell.execCommand(`${appPath('./bin/Properties.wrt')} --entry="${filePath}"`)
    }, deleteMenuItem(onDelete)];
}

export function createDirectoryItemRenderer({ navigate, getSelected, setSelected, selectOnClick = false }) {
    function bindItem(item, open, menuEntries) {
        const filePath = item.dataset.path;
        item.addEventListener('click', () => {
            if (!selectOnClick) {
                open();
                return;
            }
            const selected = getSelected();
            const deselect = selected.length === 1 && selected[0] === filePath;
            item.parentElement.querySelectorAll('.explorer-viewer-item.active').forEach(active => {
                active.classList.remove('active');
            });
            item.classList.toggle('active', !deselect);
            setSelected(deselect ? [] : [filePath]);
        });

        item.addEventListener('contextmenu', event => {
            const selected = getSelected();
            if (selected.length > 1) {
                const selectedItems = [...item.parentElement.querySelectorAll('.explorer-viewer-item.active')];
                openItemMenu(event, [deleteMenuItem(() => {
                    for (const selectedItem of selectedItems) {
                        selectedItem.classList.remove('active');
                        void removeItem(selectedItem);
                    }
                    setSelected([]);
                })]);
                return;
            }
            const listing = item.parentElement;
            openItemMenu(event, menuEntries(async () => {
                await removeItem(item);
                if (listing.isConnected && !item.parentElement && getSelected().includes(filePath)) {
                    setSelected([]);
                }
            }));
        });
    }

    function createFolderItem(parent, details, folderPath) {
        const { item, itemIcon, itemName } = createItemElements(folderPath);
        itemName.textContent = details.name;
        void setItemIcon(itemIcon, folderIcon).catch(console.error);
        const openFolder = () => navigate(folderPath);
        bindItem(item, openFolder, onDelete => [{
            className: 'open',
            text: Localization.t('menu.open'),
            icon: 'open-in-new-window',
            action: () => System.shell.execCommand(`explorer --path="${folderPath}"`)
        }, ...commonItemActions(item, 'path', onDelete)]);
        if (selectOnClick) {
            item.addEventListener('dblclick', () => {
                setSelected([]);
                openFolder();
            });
        }
        parent.appendChild(item);
    }

    async function createFileItem(parent, details, filePath) {
        const { item, itemIcon, itemName } = createItemElements(filePath);
        const extension = path.extname(filePath);
        itemName.textContent = details.name;

        let shortcut;
        if (extension === '.link') {
            try {
                if (await System.Link.isLink(filePath)) {
                    shortcut = await System.Link.open(filePath);
                    itemName.textContent = shortcut.name;
                    await setItemIcon(itemIcon, shortcut.icon.path);
                    itemIcon.classList.add('shortcut');
                    void getImageURL(`${iconRoot}/emblems/shortcut.ico`).then(url => {
                        itemIcon.style.setProperty('--shortcut-icon', `url(${url})`);
                    }).catch(console.error);
                }
            } catch (error) {
                console.error(`Failed to load shortcut ${filePath}:`, error);
                shortcut = undefined;
                itemName.textContent = details.name;
            }
        }
        if (!shortcut) {
            void setFileIcon(itemIcon, filePath, details.type);
        }

        bindItem(item, () => {
            if (shortcut) {
                System.shell.execCommand(shortcut.command);
            } else if (extension === '.wrt') {
                System.shell.execCommand(`"${filePath}"`);
            } else {
                openFile(filePath);
            }
        }, onDelete => {
            const entries = [{
                className: 'open',
                text: Localization.t('menu.open'),
                icon: 'open-in-new-window',
                action: () => openFile(filePath)
            }, {
                icon: 'open-with',
                className: 'open-with',
                text: Localization.t('menu.openWith'),
                action: () => chooseViewer(filePath)
            }, ...commonItemActions(item, 'copy', onDelete)];
            const action = fileTypeAction(filePath, details.type);
            if (action) entries.push({ type: 'separator' }, action);
            return entries;
        });
        parent.appendChild(item);
    }

    return { createFolderItem, createFileItem };
}
