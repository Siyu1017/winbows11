const { Link } = await requireAsync('./link.js');
const { localize } = await requireAsync('../localize.js');

function SettingItem(data) {
    const link = data.actions ? null : Link(data.href);
    const settingItem = document.createElement("div");
    const settingItemIcon = document.createElement("div");
    const settingItemDetail = document.createElement("div");
    const settingItemTitle = document.createElement("div");
    const settingItemDescription = document.createElement("div");
    const settingItemOpenIcon = document.createElement("div");

    settingItem.className = "setting-item";
    settingItemIcon.className = "setting-item-icon";
    settingItemDetail.className = "setting-item-detail";
    settingItemTitle.className = "setting-item-title";
    settingItemDescription.className = "setting-item-description";
    settingItemOpenIcon.className = "setting-item-open-icon";

    if (link) link.setAttribute('href', data.href);
    const icon = WinUI.createIcon(data.icon, '1.25rem');
    if (icon) settingItemIcon.appendChild(icon);
    localize(settingItemTitle, data.title, data.params);
    if (data.description) localize(settingItemDescription, data.description);

    if (link) link.appendChild(settingItem);
    settingItem.appendChild(settingItemIcon);
    settingItem.appendChild(settingItemDetail);
    settingItemDetail.appendChild(settingItemTitle);
    settingItemDetail.appendChild(settingItemDescription);

    if (data.classList) {
        settingItem.classList.add(data.classList);
    }

    if (data.actions) {
        settingItemDescription.setAttribute('role', 'status');
        settingItem.appendChild(data.actions);
        return settingItem;
    }

    if (data.openable != false) {
        settingItem.appendChild(settingItemOpenIcon);
    }

    return link;
}

module.exports = { SettingItem }
