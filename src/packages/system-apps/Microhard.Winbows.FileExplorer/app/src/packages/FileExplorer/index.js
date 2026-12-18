import { setupTab } from './tab.js';
import { applyExplorerWindowTheme } from '../shared/explorer/layout.js';

applyExplorerWindowTheme(browserWindow);
process.title = Localization.t('app.explorer');

// Use tabview
const tabview = browserWindow.useTabview({
    icon: false
});

// console.log(process.args)

// Create a tab
const tab = new tabview.Tab({
    syncTitle: false
});
setupTab(browserWindow, tab, process.args.path || 'pages://home');

// Handle click event
tabview.on('requestCreateTab', (e) => {
    const tab = new tabview.Tab({
        syncTitle: false
    });
    setupTab(browserWindow, tab);
})
