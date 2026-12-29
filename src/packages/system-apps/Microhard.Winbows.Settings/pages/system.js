const { SettingItem } = await requireAsync('../components/setting.item.js');

var settingItems = [
    {
        icon: 'device-laptop-no-pic',
        title: 'system.display',
        description: 'system.displayDescription',
        href: '/system/display'
    }, {
        icon: 'volume3',
        title: 'system.sound',
        description: 'system.soundDescription',
        href: '/system/sound'
    }, {
        icon: 'ringer',
        title: 'system.notifications',
        description: 'system.notificationsDescription',
        href: '/system/notifications'
    } /*, {
        icon: 'ic_fluent_keyboard_20_regular',
        title: 'Keyboard',
        description: 'Keyboard layout, shortcuts, typing settings',
        href: '/system/keyboard'
    }, {
        icon: 'ic_fluent_mouse_20_regular',
        title: 'Mouse',
        description: 'Mouse pointer, touchpad, gestures',
        href: '/system/mouse'
    }, {
        icon: 'ic_fluent_printer_20_regular',
        title: 'Printers & Scanners',
        description: 'Add or remove printers and scanners',
        href: '/system/printers'
    }*/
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
