const { Select } = await requireAsync("../../components/ui.select.js");
const { localize } = await requireAsync('../../localize.js');
const { SettingItemCollapsible } = await requireAsync("../../components/setting.item.collapsible.js");

module.exports = function main() {
    var container = document.createElement('div');
    var taskbarAlignment = document.createElement('div');
    var taskbarStyle = document.createElement('div');

    container.className = 'setting-item-group';
    localize(taskbarAlignment, 'taskbar.alignment');
    const styleLabel = document.createElement('span');
    const beta = document.createElement('span');
    beta.className = 'beta';
    localize(styleLabel, 'taskbar.style');
    localize(beta, 'taskbar.beta');
    taskbarStyle.append(styleLabel, beta);

    var taskbarBehaviors = SettingItemCollapsible({
        title: 'taskbar.behaviors',
        description: 'taskbar.description'
    }, [
        [taskbarAlignment, '', Select([
            {
                textKey: 'taskbar.left',
                value: 'left',
                selected: window.document.body.getAttribute('data-taskbar-align') === 'left'
            }, {
                textKey: 'taskbar.center',
                value: 'center',
                selected: window.document.body.getAttribute('data-taskbar-align') !== 'left'
            }
        ], function (e) {
            const value = ['center', 'left'].includes(e.value) ? e.value : 'center';
            window.document.body.setAttribute('data-taskbar-align', value);
            localStorage.setItem('WINBOWS_TASKBAR_ALIGNMENT', value);
        })],
        [taskbarStyle, '', Select([
            {
                textKey: 'taskbar.default',
                value: 'default',
                selected: window.document.body.getAttribute('data-taskbar-style') !== 'floating'
            }, {
                textKey: 'taskbar.floating',
                value: 'floating',
                selected: window.document.body.getAttribute('data-taskbar-style') === 'floating'
            }
        ], function (e) {
            const value = ['default', 'floating'].includes(e.value) ? e.value : 'default';
            window.document.body.setAttribute('data-taskbar-style', value);
            localStorage.setItem('WINBOWS_TASKBAR_STYLE', value);
        })]
    ]);

    container.appendChild(taskbarBehaviors);

    function capitalizeFirstLetter(val) {
        return String(val).charAt(0).toUpperCase() + String(val).slice(1);
    }
    /*
        container.appendChild(Switch({ checked: false }));
        container.appendChild(Checkbox({ checked: true }));
        container.appendChild(Select(
            [
                {
                    text: 'Option 1'
                }, {
                    text: 'Option 2'
                }, {
                    text: 'Option 3'
                }
            ]
        ));
    */
    return container
}
