const quickAccessData = require('./quickaccess.json');
const { localize } = require('../explorer/localize.js');

module.exports = function main(router) {
    var home = document.createElement('div');
    var quickAccess = document.createElement('div');
    var quickAccessHeader = document.createElement('div');
    var quickAccessItems = document.createElement('div');

    home.className = 'home';
    quickAccess.className = 'quickaccess';
    quickAccessHeader.className = 'quickaccess-header';
    quickAccessItems.className = 'quickaccess-items';

    localize(quickAccessHeader, 'location.quickAccess');
    quickAccessData.forEach(item => {
        var quickAccessItem = document.createElement('div');
        var quickAccessItemIcon = document.createElement('div');
        var quickAccessItemInfo = document.createElement('div');
        var quickAccessItemTitle = document.createElement('div');
        var quickAccessItemLocation = document.createElement('div');

        quickAccessItem.className = 'quickaccess-item';
        quickAccessItemIcon.className = 'quickaccess-item-icon';
        quickAccessItemInfo.className = 'quickaccess-item-info';
        quickAccessItemTitle.className = 'quickaccess-item-title';
        quickAccessItemLocation.className = 'quickaccess-item-location';

        localize(quickAccessItemTitle, item.titleKey);
        localize(quickAccessItemLocation, 'location.thisPC');
        fs.readFile(path.join(__dirname, '../../icons/', item.icon)).then(bytes => URL.createObjectURL(new Blob([bytes]))).then(url => {
            quickAccessItemIcon.style.backgroundImage = `url(${url})`;
        })

        quickAccessItem.addEventListener('click', () => {
            router.push(process.knownFolders[item.folder]);
        })

        quickAccessItems.appendChild(quickAccessItem);
        quickAccessItem.appendChild(quickAccessItemIcon);
        quickAccessItem.appendChild(quickAccessItemInfo);
        quickAccessItemInfo.appendChild(quickAccessItemTitle);
        quickAccessItemInfo.appendChild(quickAccessItemLocation);
    })
    home.appendChild(quickAccess);
    quickAccess.appendChild(quickAccessHeader);
    quickAccess.appendChild(quickAccessItems);
    return home;
}
