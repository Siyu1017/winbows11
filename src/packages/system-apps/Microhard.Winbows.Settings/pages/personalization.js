const { SettingItem } = await requireAsync('../components/setting.item.js');

var settingItems = [
    {
        icon: 'photo',
        title: 'page.background',
        description: 'personalization.backgroundDescription',
        href: '/personalization/background'
    }, {
        icon: 'color',
        title: 'page.themes',
        description: 'personalization.themesDescription',
        href: '/personalization/themes'
    }, {
        icon: 'sip-redock',
        title: 'page.taskbar',
        description: 'personalization.taskbarDescription',
        href: '/personalization/taskbar'
    }
]

module.exports = function main() {
    var container = document.createElement('div');
    container.className = 'setting-item-group';
    for (let i in settingItems) {
        container.appendChild(SettingItem({
            icon: settingItems[i].icon,
            title: settingItems[i].title,
            description: settingItems[i].description,
            href: settingItems[i].href
        }))
    }
    return container;
}
