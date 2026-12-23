async function waitFor(predicate, description) {
    const deadline = performance.now() + 8000;
    while (performance.now() < deadline) {
        const found = predicate();
        if (found) return found;
        await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error(`Timed out waiting for ${description}`);
}

export async function testBundledUI(system, windows) {
    await waitFor(() => document.querySelector('.lock-screen-signin-button')?.textContent === '登入', 'Chinese sign-in');
    document.querySelector('.lock-screen-signin-button').click();

    async function app(command, selector) {
        void system.shell.execCommand(command);
        return waitFor(() => windows.all().find(win => win.shadowRoot.querySelector(selector)), command);
    }

    const settings = await app('settings --path=/time', '#winbows-display-language');
    const explorer = await app('explorer', '.explorer-pathstrip-search');
    const store = await app('store', '.store-header h1');
    const notepad = await app('notepad', 'textarea.simple-editor');
    const select = settings.shadowRoot.querySelector('#winbows-display-language');
    const path = explorer.shadowRoot.querySelector('.explorer-pathstrip-path-text');
    const unsaved = notepad.shadowRoot.querySelector('textarea.simple-editor');
    const draftPath = `${system.knownFolders.UserProfile}/Draft folder`;
    path.value = draftPath;
    unsaved.value = 'Unsaved draft';
    unsaved.dispatchEvent(new Event('input'));

    function changeLocale(locale) {
        select.value = locale;
        select.dispatchEvent(new Event('change', { bubbles: true }));
    }

    for (const [locale, search, library, menu, navigation] of [
        ['en-US', 'Search...', 'Library', 'File', 'Home'],
        ['zh-TW', '搜尋…', '媒體櫃', '檔案', '首頁']
    ]) {
        changeLocale(locale);
        await waitFor(() => document.documentElement.lang === locale &&
            explorer.shadowRoot.querySelector('.explorer-pathstrip-search')?.placeholder === search &&
            explorer.shadowRoot.querySelector('.explorer-sidebar-item-header')?.textContent === navigation &&
            store.shadowRoot.querySelector('h1')?.textContent === library &&
            notepad.shadowRoot.querySelector('.menubar-item')?.textContent === menu,
        `${locale} in Settings, File Explorer, Store and Notepad`);
        if (path.value !== draftPath || unsaved.value !== 'Unsaved draft' ||
            ![settings, explorer, store, notepad].every(win => windows.get(win.id) === win)) {
            throw new Error('A locale change replaced a window or discarded input');
        }
    }
}
