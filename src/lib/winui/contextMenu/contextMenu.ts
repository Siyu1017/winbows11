import { createIcon } from '../../../os/ui/icons/index';
import { viewport } from '../../../os/ui/viewport.js';
import './contextMenu.css';

export type ContextMenuItem = {
    type: 'separator';
} | {
    type: 'label';
    text: string;
} | {
    type?: 'item';
    className?: string;
    icon?: string;
    action?: () => void;
    disabled?: boolean;
    submenu?: readonly ContextMenuItem[];
    selected?: boolean;
    text: string;
};

export type ContextMenuConfig = {
    showIcon?: boolean;
};

type MenuPosition = `${'left' | 'right'}-${'top' | 'bottom'}`;
type SelectListener = (detail: Record<string, never>) => void;

function contextMenu(items: readonly ContextMenuItem[], config: ContextMenuConfig = {}) {
    let createdContainer = false;
    const container = document.createElement('div');
    const listeners: Record<'select', SelectListener[]> = { select: [] };
    container.className = 'winui-contextmenu-container';

    function generateMenu(target: HTMLElement, entries: readonly ContextMenuItem[]): HTMLDivElement {
        const menuLayer = document.createElement('div');
        const menuList = document.createElement('div');
        menuLayer.className = 'winui-contextmenu-menu-layer';
        menuList.className = 'winui-contextmenu-menu';
        target.appendChild(menuLayer);
        menuLayer.appendChild(menuList);

        for (const item of entries) {
            const itemElement = document.createElement('div');
            menuList.appendChild(itemElement);

            if (item.type === 'separator') {
                itemElement.className = 'winui-contextmenu-menu-separator';
                continue;
            }

            const itemText = document.createElement('div');
            itemText.className = 'winui-contextmenu-menu-text';
            itemText.innerText = item.text;

            if (item.type === 'label') {
                itemElement.className = 'winui-contextmenu-menu-label';
                itemElement.appendChild(itemText);
                continue;
            }

            itemElement.className = 'winui-contextmenu-menu-item';
            itemElement.classList.toggle('disabled', item.disabled === true);
            itemElement.classList.toggle('selected', item.selected === true);

            if (config.showIcon !== false) {
                const itemIcon = document.createElement('div');
                itemIcon.className = 'winui-contextmenu-menu-icon';
                if (item.icon) {
                    const icon = createIcon(item.icon, 'var(--contextmenu-icon-size)');
                    if (icon) {
                        itemIcon.appendChild(icon);
                    } else {
                        itemIcon.style.backgroundImage = `url(${JSON.stringify(item.icon)})`;
                    }
                }
                itemElement.appendChild(itemIcon);
            }
            itemElement.appendChild(itemText);

            const submenuItems = item.submenu;
            if (submenuItems) {
                const itemExpand = document.createElement('div');
                const itemSubmenu = document.createElement('div');
                itemExpand.className = 'winui-contextmenu-menu-expand';
                itemSubmenu.className = 'winui-contextmenu-submenu';
                const arrow = createIcon('chevron-right', 'var(--contextmenu-expand-size)');
                if (arrow) {
                    itemExpand.appendChild(arrow);
                }
                itemElement.append(itemExpand, itemSubmenu);

                let submenu: HTMLDivElement | null = null;
                let focused = false;
                let pointerOver = false;

                const openSubmenu = () => {
                    if (submenu) return;
                    itemElement.classList.add('active');
                    submenu = generateMenu(itemSubmenu, submenuItems);
                };

                itemElement.addEventListener('pointerover', () => {
                    if (item.disabled === true) return;
                    pointerOver = true;
                    openSubmenu();
                });

                itemElement.addEventListener('pointerout', () => {
                    if (item.disabled === true) return;
                    pointerOver = false;
                    setTimeout(() => {
                        if (pointerOver || focused || !submenu) return;
                        submenu.remove();
                        submenu = null;
                        itemElement.classList.remove('active');
                    }, 200);
                });

                itemElement.addEventListener('click', () => {
                    if (item.disabled === true) return;
                    focused = true;
                    openSubmenu();
                });
            } else {
                itemElement.addEventListener('click', () => {
                    if (item.disabled === true) return;
                    item.action?.();
                    const detail = {};
                    listeners.select.forEach(listener => listener(detail));
                    close();
                });
            }
        }

        return menuLayer;
    }

    function open(horizontal: number, vertical: number, fixed: MenuPosition = 'left-top') {
        if (fixed.includes('right')) {
            container.style.right = horizontal + 'px';
        } else {
            container.style.left = horizontal + 'px';
        }
        if (fixed.includes('bottom')) {
            container.style.bottom = vertical + 'px';
        } else {
            container.style.top = vertical + 'px';
        }
        container.style.zIndex = '1';
        if (!createdContainer) {
            viewport.root.appendChild(container);
            generateMenu(container, items);
        }
        createdContainer = true;
    }

    function close() {
        createdContainer = false;
        container.remove();
        container.replaceChildren();
        container.style.zIndex = '-1';
    }

    function setItems(value: readonly ContextMenuItem[]) {
        items = value;
    }

    function on(event: 'select', listener: SelectListener) {
        listeners[event]?.push(listener);
    }

    return { open, close, setItems, on, container };
}

export default contextMenu;
