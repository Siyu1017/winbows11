export function localize(element, key, params) {
    element.dataset.explorerText = key;
    if (params) element.dataset.explorerParams = JSON.stringify(params);
    else delete element.dataset.explorerParams;
    element.textContent = Localization.t(key, params);
}

export function refreshTranslations(root) {
    for (const element of root.querySelectorAll('[data-explorer-text]')) {
        const params = element.dataset.explorerParams;
        element.textContent = Localization.t(element.dataset.explorerText, params ? JSON.parse(params) : undefined);
    }
}
