export function applyExplorerWindowTheme(browserWindow) {
    function applyTheme(theme) {
        browserWindow.setTheme(theme);
        document.documentElement.classList.toggle('winui-dark', theme === 'dark');
    }

    applyTheme(System.theme.get());
    System.theme.onChange(applyTheme);
    document.body.classList.add('winui', 'winui-no-background');
}
