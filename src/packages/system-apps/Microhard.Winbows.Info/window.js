document.documentElement.style = `
    width: 360px;
    height: 510px;
`

process.title = 'Info';

browserWindow.setSnappable(false);

document.documentElement.classList.add('winui');
document.documentElement.classList.add('winui-no-background');

var style = document.createElement('link');
style.rel = 'stylesheet';
style.type = 'text/css';
style.href = URL.createObjectURL(new Blob([await fs.readFile('./window.css')]));
document.head.appendChild(style);

document.body.innerHTML = `<div style="width:100%;height:100%;display:flex;align-items: center;justify-content: center;"><div style="padding: 1.5rem;overflow: auto;height: 100%;">
<div style="font-weight: 600; margin-bottom: .75rem;font-size: 1.5rem;">Stay safe</div>
<p style="margin: 0 0 1.5rem;"><b>Do not run WRT scripts from unknown or untrusted sources, or execute commands you do not understand in Command Prompt or any other terminal.</b> Scripts and commands can modify or delete your Winbows11 files and data. Check the source and understand what they do before running them.</p>
<div style="
    font-weight: 600;
    font-size: 1.5rem;
    margin-bottom: .75rem;
">Welcome</div>
<div style="
    margin-block-start: 1em;
    margin-block-end: 1em;
    margin-inline-start: 0px;
    margin-inline-end: 0px;
">Winbows11 is a Windows 11-inspired desktop environment that runs in your browser. Run apps, manage files, and use a command-line Shell, all powered by its own Winbows Runtime (WRT).</div>
<div style="
    font-weight: 600;
    font-size: 1.5rem;
    margin-bottom: .75rem;
">Explore Winbows11</div>
<ul style=" 
    margin-block-start: 1em;
    margin-block-end: 1em;
    margin-inline-start: 0px;
    margin-inline-end: 0px;
    padding-left: 1.5rem;
">
<li style="margin: .5rem 0;">
    <strong>Taskbar.</strong> Open Settings &rsaquo; Personalization &rsaquo; Taskbar to choose Default or Floating and align icons to the left or center. Drag app icons to reorder them.
</li>
<li style="margin: .5rem 0;">
    <strong>Microhard Store.</strong> Browse and install signed apps. In the Library, launch, update, or uninstall apps, open their installation folders, and pin apps to the taskbar or Start menu.
</li>
<li style="margin: .5rem 0;">
    <strong>File Explorer.</strong> Open folders in separate tabs and manage files that stay in your browser between sessions.
</li>
<li style="margin: .5rem 0;">
    <strong>Desktop and windows.</strong> Change your wallpaper and theme in Settings, snap windows side by side, and switch between open apps with Task View.
</li>
<li style="margin: .5rem 0;">
    <strong>Command Prompt.</strong> Run Shell commands and WRT programs, connect commands with pipelines, and redirect input, output, or errors.
</li>
<li style="margin: .5rem 0;">
    <strong>WRT and Developer Tools.</strong> Build apps with WRT APIs and SDK examples, and inspect running processes, storage, and network activity.
</li>
</ul>
				<div style="
    font-weight: 600;
    font-size: 1.5rem;
    margin-bottom: .75rem;
">About this project</div>
				<div style="
    margin-block-start: 1em;
    margin-inline-start: 0px;
    margin-inline-end: 0px;
">Winbows11 is independently developed and is not affiliated with Microsoft. It is still under active development, and application features and browser compatibility may vary.</div>
<div style="
    margin-block-start: 1em;
    margin-inline-start: 0px;
    margin-inline-end: 0px;
    font-weight: bold;
">Microsoft, Windows and other demonstration products included in this project are trademarks of the Microsoft Corporation.</div>
<div style="
    margin-block-start: 1em;
    margin-inline-start: 0px;
    margin-inline-end: 0px;
">Learn more on <a href="https://github.com/Siyu1017/winbows11" target="_blank"style="
    color: var(--winbows-primary-color);
">GitHub</a>.</div>
			</div>
            </div>`;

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
