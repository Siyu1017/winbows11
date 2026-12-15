const { SettingItem } = await requireAsync('../components/setting.item.js');

var settingItems = [
    {
        icon: 'photo',
        title: 'Background',
        description: 'Choose a desktop background image',
        href: '/personalization/background'
    }, {
        icon: 'color',
        title: 'Themes',
        description: 'Choose light or dark mode',
        href: '/personalization/themes'
    }, {
        icon: 'sip-redock',
        title: 'Taskbar',
        description: 'Taskbar behaviors, system pins',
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
