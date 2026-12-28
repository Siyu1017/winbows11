import './explorer.css';
import '../pages/style.css';
import { localize, refreshTranslations } from './localize.js';
import { setSizeText } from './file-system.js';

function createElement(tag, className) {
    const element = document.createElement(tag);
    element.className = className;
    return element;
}

export function applyExplorerWindowTheme(browserWindow) {
    function applyTheme(theme) {
        browserWindow.setTheme(theme);
        document.documentElement.classList.toggle('winui-dark', theme === 'dark');
    }

    applyTheme(System.theme.get());
    System.theme.onChange(applyTheme);
    document.body.classList.add('winui', 'winui-no-background');
}

function observeCommandBar(bar, commands, more, details) {
    const groups = [...bar.children];
    const moreGroup = more.parentElement;
    const label = details.querySelector('[data-explorer-text]');
    let widths;
    let available = 0;
    let visibleCount = -1;
    let compact = false;

    function measure() {
        // Measure the complete row once, including its actual gaps and separators.
        for (const group of groups) group.hidden = false;
        for (const { button } of commands) button.hidden = false;
        label.hidden = false;
        moreGroup.classList.remove('first-visible');
        // Use layout pixels even while the window is animating with a transform.
        const width = element => parseFloat(getComputedStyle(element).width);
        const gap = parseFloat(getComputedStyle(bar).columnGap);
        const separator = gap + width(moreGroup) - width(more);
        const prefix = [];
        let used = 0;
        let previousGroup;
        for (const { button } of commands) {
            const group = button.parentElement;
            if (previousGroup) used += group === previousGroup ? gap : separator;
            used += width(button);
            prefix.push(used);
            previousGroup = group;
        }
        const tail = width(more) + gap + width(details.parentElement);
        const labelWidth = width(label) + parseFloat(getComputedStyle(details).columnGap);
        widths = { prefix, tail, separator, labelWidth };
        visibleCount = -1;
    }

    function fit() {
        if (!available) return;
        if (!widths) measure();
        const { prefix, tail, separator, labelWidth } = widths;
        const hideLabel = prefix.at(-1) + separator + tail > available;
        const remaining = available - tail - separator + (hideLabel ? labelWidth : 0);
        let count = prefix.length;
        while (count && prefix[count - 1] > remaining) count--;
        if (count === visibleCount && compact === hideLabel) return;
        visibleCount = count;
        compact = hideLabel;
        label.hidden = hideLabel;
        commands.forEach(({ button }, index) => { button.hidden = index >= count; });
        for (const group of groups) group.hidden = !group.querySelector('button:not([hidden])');
        moreGroup.classList.toggle('first-visible', !count);
    }

    const observer = new ResizeObserver(([entry]) => {
        available = entry.contentRect.width;
        fit();
    });
    observer.observe(bar);
    return {
        refresh() {
            widths = null;
            fit();
        },
        disconnect: () => observer.disconnect()
    };
}

export function mountExplorerLayout(container, {
    showCommandBar = false,
    showPageInfo = true,
    footerActions = []
} = {}) {
    const navigationButtons = {
        back: createElement('button', 'explorer-pathstrip-action back'),
        next: createElement('button', 'explorer-pathstrip-action next'),
        up: createElement('button', 'explorer-pathstrip-action up'),
        refresh: createElement('button', 'explorer-pathstrip-action refresh')
    };
    const pathStrip = createElement('div', 'explorer-pathstrip');
    const pathActions = createElement('div', 'explorer-pathstrip-actions');
    const pathContainer = createElement('div', 'explorer-pathstrip-path');
    const pathField = createElement('input', 'explorer-pathstrip-path-text');
    const search = createElement('input', 'explorer-pathstrip-search');
    pathActions.append(...Object.values(navigationButtons));
    pathContainer.appendChild(pathField);
    pathStrip.append(pathActions, pathContainer, search);

    const actionBar = createElement('div', 'explorer-actionbar');
    let newButton;
    let sortButton;
    let viewButton;
    let filterButton;
    let detailsButton;
    const iconButtons = {};
    const commands = [];
    if (showCommandBar) {
        const groups = [
            [['new', 'add', true]],
            [['cut'], ['copy'], ['paste'], ['rename'], ['delete']],
            [['sort', 'sort', true], ['view', 'bulleted-list', true], ['filter', 'filter', true]],
            [['more']],
            [['details', 'side-panel-open']]
        ];
        for (const groupCommands of groups) {
            const group = createElement('div', 'explorer-actionbar-group');
            for (const [name, icon = name, dropdown] of groupCommands) {
                const button = createElement('button', `explorer-actionbar-button ${name}`);
                button.type = 'button';
                button.append(WinUI.createIcon(icon, name === 'new' ? 10 : 16));
                if (dropdown || name === 'details') {
                    const label = document.createElement('span');
                    localize(label, `command.${name}`);
                    button.append(label);
                } else {
                    iconButtons[name] = button;
                }
                if (name === 'new') newButton = button;
                if (name === 'sort') sortButton = button;
                if (name === 'view') viewButton = button;
                if (name === 'filter') filterButton = button;
                if (name !== 'more' && name !== 'details') commands.push({ name, icon, button });
                if (name === 'details') {
                    detailsButton = button;
                    button.disabled = true;
                    button.setAttribute('aria-pressed', 'false');
                }
                if (['new', 'cut', 'copy', 'paste', 'rename', 'delete', 'sort', 'view', 'filter', 'more'].includes(name)) button.disabled = true;
                if (dropdown) button.append(WinUI.createIcon('chevron-down-small', 10));
                group.append(button);
            }
            actionBar.append(group);
        }
    }

    const content = createElement('div', 'explorer-content');
    const sidebar = createElement('div', 'explorer-sidebar');
    const viewerContainer = createElement('div', 'explorer-viewer-container');
    const canvas = document.createElement('canvas');
    content.append(sidebar, viewerContainer);

    const footer = createElement('div', 'explorer-footer');
    const footerLeft = createElement('div', 'explorer-footer-left');
    const footerRight = createElement('div', 'explorer-footer-right');
    const footerPageItems = showPageInfo ? createElement('div', 'explorer-footer-page-items') : null;
    const footerPageSize = showPageInfo ? createElement('div', 'explorer-footer-page-size') : null;
    const footerSelectedItems = createElement('div', 'explorer-footer-selected-items');
    if (showPageInfo) {
        footerLeft.append(footerPageItems, footerPageSize);
    }
    footerLeft.append(footerSelectedItems);
    if (footerActions.length) {
        const buttonGroup = createElement('div', 'explorer-footer-button-group');
        for (const { id, label, onClick } of footerActions) {
            const button = createElement('button', `explorer-footer-button ${id}`);
            localize(button, label);
            button.addEventListener('click', onClick);
            buttonGroup.appendChild(button);
        }
        footerRight.appendChild(buttonGroup);
    }
    footer.append(footerLeft, footerRight);
    container.append(pathStrip, actionBar, content, footer);
    const overflow = showCommandBar && observeCommandBar(actionBar, commands, iconButtons.more, detailsButton);

    function updateLabels() {
        search.placeholder = Localization.t('navigation.search');
        for (const [action, button] of Object.entries(navigationButtons)) {
            const label = Localization.t(`navigation.${action}`);
            button.setAttribute('aria-label', label);
            button.title = label;
        }
        for (const [name, button] of Object.entries(iconButtons)) {
            button.title = Localization.t(`command.${name}`);
            button.setAttribute('aria-label', button.title);
        }
        refreshTranslations(container);
        if (detailsButton) {
            detailsButton.title = Localization.t('command.details');
            detailsButton.setAttribute('aria-label', detailsButton.title);
            overflow.refresh();
        }
        for (const element of container.querySelectorAll('[data-byte-count]')) {
            setSizeText(element, Number(element.dataset.byteCount), element.dataset.totalBytes);
        }
    }
    updateLabels();
    const stopLabels = Localization.onChange(updateLabels);

    return {
        canvas, newButton, sortButton, viewButton, filterButton, detailsButton,
        cutButton: iconButtons.cut, copyButton: iconButtons.copy, pasteButton: iconButtons.paste,
        deleteButton: iconButtons.delete, renameButton: iconButtons.rename, moreButton: iconButtons.more,
        footerPageItems, footerPageSize, footerSelectedItems, navigationButtons, pathField, sidebar, viewerContainer,
        getOverflow: () => commands.filter(({ button }) => button.hidden),
        stopLocalization() {
            overflow?.disconnect();
            stopLabels();
        },
        setPath(pagePath) {
            pathField.value = pagePath;
        },
        showPage(pagePath, pageContent) {
            if (pagePath.startsWith('pages://')) {
                viewerContainer.replaceChildren(pageContent);
            } else {
                viewerContainer.replaceChildren(pageContent, canvas);
            }
            refreshTranslations(viewerContainer);
        }
    };
}
