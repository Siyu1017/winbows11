document.documentElement.style = `
    width: 360px;
    height: 510px;
`


browserWindow.setSnappable(false);

document.documentElement.classList.add('winui');
document.documentElement.classList.add('winui-no-background');

var style = document.createElement('link');
style.rel = 'stylesheet';
style.type = 'text/css';
style.href = URL.createObjectURL(new Blob([await fs.readFile('./window.css')]));
document.head.appendChild(style);

function renderInfo() {
    const scroll = document.body.querySelector('.info-content')?.scrollTop ?? 0;
    process.title = Localization.t('app.title');
    document.body.innerHTML = `<div style="width:100%;height:100%;display:flex;align-items: center;justify-content: center;"><div class="info-content" style="padding: 1.5rem;overflow: auto;height: 100%;">
<div style="font-weight: 600; margin-bottom: .75rem;font-size: 1.5rem;">${escapeText(Localization.t("safety.title"))}</div>
<p style="margin: 0 0 1.5rem;"><b>${escapeText(Localization.t("safety.warning"))}</b> ${escapeText(Localization.t("safety.details"))}</p>
<div style="
    font-weight: 600;
    font-size: 1.5rem;
    margin-bottom: .75rem;
">${escapeText(Localization.t("welcome.title"))}</div>
<div style="
    margin-block-start: 1em;
    margin-block-end: 1em;
    margin-inline-start: 0px;
    margin-inline-end: 0px;
">${escapeText(Localization.t("welcome.details"))}</div>
<div style="
    font-weight: 600;
    font-size: 1.5rem;
    margin-bottom: .75rem;
">${escapeText(Localization.t("features.title"))}</div>
<ul style=" 
    margin-block-start: 1em;
    margin-block-end: 1em;
    margin-inline-start: 0px;
    margin-inline-end: 0px;
    padding-left: 1.5rem;
">
<li style="margin: .5rem 0;">
    <strong>${escapeText(Localization.t("features.taskbar"))}</strong> ${escapeText(Localization.t("features.taskbarDetails"))}
</li>
<li style="margin: .5rem 0;">
    <strong>${escapeText(Localization.t("features.store"))}</strong> ${escapeText(Localization.t("features.storeDetails"))}
</li>
<li style="margin: .5rem 0;">
    <strong>${escapeText(Localization.t("features.explorer"))}</strong> ${escapeText(Localization.t("features.explorerDetails"))}
</li>
<li style="margin: .5rem 0;">
    <strong>${escapeText(Localization.t("features.desktop"))}</strong> ${escapeText(Localization.t("features.desktopDetails"))}
</li>
<li style="margin: .5rem 0;">
    <strong>${escapeText(Localization.t("features.terminal"))}</strong> ${escapeText(Localization.t("features.terminalDetails"))}
</li>
<li style="margin: .5rem 0;">
    <strong>${escapeText(Localization.t("features.development"))}</strong> ${escapeText(Localization.t("features.developmentDetails"))}
</li>
</ul>
				<div style="
    font-weight: 600;
    font-size: 1.5rem;
    margin-bottom: .75rem;
">${escapeText(Localization.t("project.title"))}</div>
				<div style="
    margin-block-start: 1em;
    margin-inline-start: 0px;
    margin-inline-end: 0px;
">${escapeText(Localization.t("project.details"))}</div>
<div style="
    margin-block-start: 1em;
    margin-inline-start: 0px;
    margin-inline-end: 0px;
    font-weight: bold;
">${escapeText(Localization.t("project.trademarks"))}</div>
<div style="
    margin-block-start: 1em;
    margin-inline-start: 0px;
    margin-inline-end: 0px;
">${escapeText(Localization.t("project.linkBefore"))}<a href="https://github.com/Siyu1017/winbows11" target="_blank"style="
    color: var(--winbows-primary-color);
">GitHub</a>${escapeText(Localization.t("project.linkAfter"))}</div>
			</div>
            </div>`;
    document.body.querySelector('.info-content').scrollTop = scroll;
}

function escapeText(text) {
    return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

renderInfo();
Localization.onChange(renderInfo);

var theme = System.theme.get()
browserWindow.setTheme(theme);
if (theme == 'dark') {
    document.documentElement.classList.add('winui-dark');
    document.documentElement.classList.add('dark');
} else {
    document.documentElement.classList.remove('winui-dark');
    document.documentElement.classList.remove('dark');
}

System.theme.onChange(theme => {
    browserWindow.setTheme(theme);
    if (theme == 'dark') {
        document.documentElement.classList.add('winui-dark');
        document.documentElement.classList.add('dark');
    } else {
        document.documentElement.classList.remove('winui-dark');
        document.documentElement.classList.remove('dark');
    }
})
