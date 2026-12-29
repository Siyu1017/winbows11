const { SettingItemCollapsible } = await requireAsync('../components/setting.item.collapsible.js');
const { localize } = await requireAsync('../localize.js');

module.exports = function main() {
    const container = document.createElement('div');
    const label = document.createElement('label');
    const select = document.createElement('select');
    const status = document.createElement('div');
    container.className = 'setting-item-group';
    select.className = 'setting-select setting-language-select';
    select.id = 'winbows-display-language';
    label.htmlFor = select.id;
    localize(label, 'language.label');
    status.setAttribute('role', 'status');

    const automatic = document.createElement('option');
    automatic.value = '';
    localize(automatic, 'language.automatic');
    select.append(automatic);
    for (const locale of System.language.supportedLocales) {
        const option = document.createElement('option');
        option.value = locale;
        option.lang = locale;
        option.textContent = new Intl.DisplayNames(locale, { type: 'language' }).of(locale);
        select.append(option);
    }
    select.value = System.language.preference ?? '';
    select.addEventListener('focus', () => {
        select.value = System.language.preference ?? '';
    });
    select.addEventListener('change', () => {
        try {
            System.language.setLocale(select.value || null);
            status.textContent = '';
        } catch (error) {
            console.warn('Unable to save display language', error);
            select.value = System.language.preference ?? '';
            status.textContent = Localization.t('language.saveError');
        }
    });

    const item = SettingItemCollapsible({
        title: 'language.title',
        description: 'language.description'
    }, [[label, '', select]]);
    item.setAttribute('data-collapsed', 'false');
    container.append(item, status);
    return container;
};
