const { router } = await requireAsync("./_router.js");
const { sidebar } = await requireAsync('./components/sidebar.js');
const titles = await requireAsync('./meta.js');
const { localize, refresh } = await requireAsync('./localize.js');

var theme = System.theme.get();
browserWindow.setTheme(theme);
if (theme == 'dark') {
    document.documentElement.classList.add('winui-dark');
    document.documentElement.style = `background: rgb(36 36 36 / 90%);-webkit-backdrop-filter: blur(240px) saturate(2);backdrop-filter: blur(240px) saturate(2);`
} else {
    document.documentElement.classList.remove('winui-dark');
    document.documentElement.style = `background: rgb(249 249 249 / 94%);-webkit-backdrop-filter: blur(120px) saturate(2);backdrop-filter: blur(120px) saturate(2);`;
}

System.theme.onChange(theme => {
    browserWindow.setTheme(theme);
    if (theme == 'dark') {
        document.documentElement.classList.add('winui-dark');
    } else {
        document.documentElement.classList.remove('winui-dark');
    }
})

const loadingContainer = document.createElement('div');

const styles = ['./window.css', './styles/sidebar.css', './styles/setting.item.css', './styles/ui.css', './styles/index.css'];

const promises = [];
for (let i in styles) {
    promises.push(new Promise(async (resolve, reject) => {
        let style = document.createElement('link');
        style.rel = 'stylesheet';
        style.type = 'text/css';
        style.href = URL.createObjectURL(new Blob([await fs.readFile(styles[i])]));
        document.head.appendChild(style);
        resolve();
    }))
}
await Promise.allSettled(promises).then(() => {
    loadingContainer.remove();
    document.documentElement.style = '';
})

const pageContents = {};
const navbar = document.createElement('div');
const backButton = document.createElement('div');
const loadingSpinner = document.createElementNS("http://www.w3.org/2000/svg", "svg");

navbar.className = 'window-toolbar-navbar';
loadingSpinner.setAttribute('class', 'loading-spinner');
loadingSpinner.setAttribute('width', 48);
loadingSpinner.setAttribute('height', 48);
loadingSpinner.setAttribute('viewBox', "0 0 16 16");
loadingSpinner.innerHTML = '<circle cx="8px" cy="8px" r="7px"></circle>';
backButton.className = 'back-button';
backButton.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round" class="back-button-icon"><path d="m12 19-7-7 7-7"/><path d="M19 12H5"/></svg>`
backButton.addEventListener('click', () => {
    router.back();
})

document.querySelector('.window-toolbar-info').replaceChild(navbar, document.querySelector('.window-toolbar-icon'));
navbar.appendChild(backButton);

document.documentElement.classList.add('winui');
document.documentElement.classList.add('winui-no-background');
browserWindow.setImmovable(backButton);

const appSidebar = document.createElement('div');
const appPage = document.createElement('div');
appSidebar.className = 'app-sidebar';
appPage.className = 'app-page';
document.body.appendChild(appSidebar);
document.body.appendChild(appPage);

const pageTitle = document.createElement('div');
const pageContainer = document.createElement('div');
pageTitle.className = 'app-page-title';
pageContainer.className = 'app-page-container';
appPage.appendChild(pageTitle);
appPage.appendChild(pageContainer);

function capitalizeFirstLetter(val) {
    return String(val).charAt(0).toUpperCase() + String(val).slice(1);
}

let visiblePath;
function refreshTitle() {
    if (!visiblePath) return;
    const title = titles[visiblePath] ? Localization.t(titles[visiblePath]) : capitalizeFirstLetter(visiblePath.split('/').at(-1));
    pageTitle.textContent = title;
    browserWindow.changeTitle(Localization.t('app.pageTitle', { page: title }));
}
Localization.onChange(() => {
    refresh(document.body);
    refreshTitle();
    const languageSelect = document.querySelector('#winbows-display-language');
    if (languageSelect) languageSelect.value = System.language.preference ?? '';
});

router.on('change', async (e) => {
    const path = e.path.split('?', 1)[0];
    //const pageItem = Object.values(pageListItems).filter(item => item.path === path);
    //if (pageItem.length == 0) return;
    if (path == '/') {
        return router.replace('/home');
    }
    let page;
    if (pageContents[path]) {
        page = pageContents[path]() || document.createElement('div');
    } else {
        if (navbar.contains(backButton)) {
            navbar.replaceChild(loadingSpinner, backButton);
        }
        try {
            const module = await requireAsync(`./pages/` + path + '.js');
            pageContents[path] = module;
            page = pageContents[path]() || document.createElement('div');
        } catch (e) {
            console.error(e);
            const el = document.createElement('div');
            localize(el, 'app.notFound');
            page = el;
            /*
            if (path != '/404') {
                return router.replace('/_404');
            } else {
                var el = document.createElement('div');
                el.innerHTML = 'Not found!';
                page = el;
            }
                */
        }
        if (router.getCurrentRoute().split('?', 1)[0] !== path) {
            return;
        }
    }

    visiblePath = path;
    refreshTitle();

    pageContainer.replaceChildren(...[page]);
    if (navbar.contains(loadingSpinner)) {
        navbar.replaceChild(backButton, loadingSpinner);
    }
})

if (process.args['path']) {
    router.push(process.args['path']);
} else {
    router.push('/home');
}

const sidebarElement = sidebar();
appSidebar.appendChild(sidebarElement);

// const sidebarBytes = await fs.readFile(path.resolve('./components/sidebar.js'));

// const app = browserWindow.useFrameWork('pages@latest');
// const router = app.useRouter(path.resolve('./pages'));

// router.on('change', async (page, details) => {
//     app.render([path.resolve('./components/sidebar.js'), page]);
// })

// app.listen(3000, () => {
//     router.push('/home');
// })
