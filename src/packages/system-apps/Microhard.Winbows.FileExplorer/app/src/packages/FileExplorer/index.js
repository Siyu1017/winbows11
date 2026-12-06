import { setupTab } from './tab.js';
import '../shared/explorer.css';
import '../shared/pages/style.css';

let theme = System.theme.get();
browserWindow.setTheme(theme);
if (theme == 'dark') {
    document.documentElement.classList.add('winui-dark');
} else {
    document.documentElement.classList.remove('winui-dark');
}

System.theme.onChange(theme => {
    browserWindow.setTheme(theme);
    if (theme == 'dark') {
        document.documentElement.classList.add('winui-dark');
    } else {
        document.documentElement.classList.remove('winui-dark');
    }
})

document.body.classList.add('winui');
document.body.classList.add('winui-no-background');

process.title = 'File Explorer';

// const styles = ['./window.css', './pages/style.css'];
// const appRoot = 'C:/Winbows/SystemApps/Microhard.Winbows.FileExplorer';

// const promises = [];
// for (let i in styles) {
//     promises.push(new Promise(async (resolve, reject) => {
//         let style = document.createElement('link');
//         style.rel = 'stylesheet';
//         style.type = 'text/css';
//         style.href = URL.createObjectURL(new Blob([await fs.readFile(path.resolve(appRoot, styles[i]))]));
//         document.head.appendChild(style);
//         resolve();
//     }))
// }
// await Promise.allSettled(promises);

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
