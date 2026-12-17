const bindings = new WeakMap();

function render(element) {
    for (const [attribute, key, params] of bindings.get(element)) {
        const text = Localization.t(key, params);
        if (attribute) element.setAttribute(attribute, text);
        else element.textContent = text;
    }
}

function localize(element, key, params, attribute) {
    const entries = (bindings.get(element) ?? []).filter(entry => entry[0] !== attribute);
    bindings.set(element, [...entries, [attribute, key, params]]);
    element.dataset.settingsTranslation = '';
    render(element);
}

function refresh(root) {
    root.querySelectorAll('[data-settings-translation]').forEach(render);
}

module.exports = { localize, refresh };
