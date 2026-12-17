import './explorer.css';
import '../pages/style.css';
import { localize, refreshTranslations } from './localize.js';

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

export function mountExplorerLayout(container, {
    showCreateButton = false,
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
    const createGroup = createElement('div', 'explorer-actionbar-group');
    const quickActions = createElement('div', 'explorer-actionbar-group');
    if (showCreateButton) {
        createGroup.appendChild(createElement('button', 'explorer-actionbar-button create'));
    }
    actionBar.append(createGroup, quickActions);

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

    function updateLabels() {
        search.placeholder = Localization.t('navigation.search');
        for (const [action, button] of Object.entries(navigationButtons)) {
            const label = Localization.t(`navigation.${action}`);
            button.setAttribute('aria-label', label);
            button.title = label;
        }
        refreshTranslations(container);
    }
    updateLabels();
    const stopLocalization = Localization.onChange(updateLabels);

    return {
        canvas, footerPageItems, footerPageSize, footerSelectedItems, navigationButtons, pathField, sidebar, viewerContainer,
        stopLocalization,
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
