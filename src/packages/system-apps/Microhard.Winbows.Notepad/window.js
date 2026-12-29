var theme = System.theme.get()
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

var style = document.createElement('link');
style.rel = 'stylesheet';
style.type = 'text/css';
fs.readFile(path.resolve('./window.css')).then(bytes => URL.createObjectURL(new Blob([bytes]))).then(url => {
    style.href = url;
});
document.head.appendChild(style);

var tabview = browserWindow.useTabview();
var tab = new tabview.Tab({
    icon: false
});
setupPage(tab, process.args.path);

document.body.classList.add('winui');

tabview.on('requestCreateTab', (e) => {
    var tab = new tabview.Tab({
        active: e.active || true,
        icon: false
    });
    setupPage(tab);
})

function randomID(count, chars) {
    var chars = chars || 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789',
        result = '',
        length = chars.length;
    for (let i = 0; i < count; i++) {
        result += chars.charAt(Math.floor(Math.random() * length));
    }
    return result;
};

function getPosition(element) {
    function offset(el) {
        var rect = el.getBoundingClientRect(),
            scrollLeft = window.pageXOffset || document.documentElement.scrollLeft,
            scrollTop = window.pageYOffset || document.documentElement.scrollTop;
        return { top: rect.top + scrollTop, left: rect.left + scrollLeft }
    }
    return { x: offset(element).left, y: offset(element).top };
}

// Simple editor
function createEditor(target) {
    var editor = document.createElement('div');
    var textarea = document.createElement('textarea');
    editor.contentEditable = true;
    editor.className = 'simple-editor';
    target.appendChild(editor);

    var lines = [];

    createLine();

    function createLine() {
        var line = document.createElement('div');
        line.textContent = '';
        line.className = 'simple-editor-line';
        editor.appendChild(line);
        lines.push(line);
        return line;
    }

    editor.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            var line = createLine();
            placeCaretAtEnd(line);
            syncContent();
            scrollToCursor();
        }
        triggerEvent('change', e);
    });

    editor.addEventListener('input', (e) => {
        e.preventDefault();
        syncContent();
        scrollToCursor();
        triggerEvent('change', e);
    });

    function syncContent() {
        var content = '';
        lines.forEach((line, index) => {
            content += line.textContent;
            if (index < lines.length - 1) {
                content += '\n';
            }
        });
        textarea.value = content;
        var contentLines = content.endsWith('\n') ? content.split('\n').push('') : content.split('\n');

        if (contentLines.length < lines.length) {
            while (lines.length > contentLines.length) {
                lines.pop().remove();
            }
        } else if (contentLines.length > lines.length) {
            while (lines.length < contentLines.length) {
                createLine();
            }
        }

        for (var i = 0; i < contentLines.length; i++) {
            lines[i].textContent = contentLines[i];
        }
    }

    editor.addEventListener('paste', (e) => {
        e.preventDefault();
        var text = (e.clipboardData || window.clipboardData).getData('text/plain');
        document.execCommand('insertText', false, text);
        syncContent();
        scrollToCursor();
        triggerEvent('change', e);
    });

    editor.addEventListener('dragover', (e) => {
        e.preventDefault();
    });

    editor.addEventListener('drop', (e) => {
        e.preventDefault();
        var text = (e.dataTransfer.getData('text/plain') || '');
        document.execCommand('insertText', false, text);
        syncContent();
        scrollToCursor();
    });

    var listeners = {};

    function triggerEvent(event, detail) {
        if (listeners[event]) {
            listeners[event].forEach(listener => listener(detail));
        }
    }

    function on(event, callback) {
        if (!listeners[event]) {
            listeners[event] = [];
        }
        listeners[event].push(callback);
    }

    function placeCaretAtEnd(el) {
        el.focus();
        var range = document.createRange();
        range.selectNodeContents(el);
        range.collapse(false);
        var selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
    }

    function getValue() {
        return textarea.value;
    }

    function setValue(value) {
        textarea.value = value;
        var contentLines = value.endsWith('\n') ? value.split('\n').push('') : value.split('\n');
        if (contentLines.length < lines.length) {
            while (lines.length > contentLines.length) {
                lines.pop().remove();
            }
        } else if (contentLines.length > lines.length) {
            while (lines.length < contentLines.length) {
                createLine();
            }
        }
        for (var i = 0; i < contentLines.length; i++) {
            lines[i].textContent = contentLines[i];
        }
    }

    function scrollToCursor() {
        // TODO
    }

    return { editor, getValue, setValue, on };
}

function createEditor(target) {
    var editor = document.createElement('textarea');
    editor.className = 'simple-editor';
    target.appendChild(editor);

    editor.addEventListener('keydown', (e) => {
        triggerEvent('change', e);
    });

    editor.addEventListener('input', (e) => {
        triggerEvent('change', e);
    });

    editor.addEventListener('paste', (e) => {
        triggerEvent('change', e);
    });

    editor.addEventListener('drop', (e) => {
        triggerEvent('change', e);
    });

    var listeners = {};

    function triggerEvent(event, detail) {
        if (listeners[event]) {
            listeners[event].forEach(listener => listener(detail));
        }
    }

    function on(event, callback) {
        if (!listeners[event]) {
            listeners[event] = [];
        }
        listeners[event].push(callback);
    }

    function getValue() {
        return editor.value;
    }

    function setValue(value) {
        editor.value = value;
    }

    return { editor, getValue, setValue, on };
}

async function setupPage(tab, file) {
    tab.changeTitle(Localization.t('tab.untitled'));

    var container = tab.getContainer();
    var menubar = document.createElement('div');
    var menubarItems = document.createElement('div');
    var editorContainer = document.createElement('div');

    menubar.className = 'menubar';
    menubarItems.className = 'menubar-items';
    editorContainer.className = 'editor';

    container.appendChild(menubar);
    container.appendChild(editorContainer);
    menubar.appendChild(menubarItems);

    var filePath = file || '';
    var fileContent = '';
    var editor = createEditor(editorContainer);

    if (filePath != '') {
        await fs.readFile(filePath, 'utf-8').then(res => {
            fileContent = res;
            editor.setValue(fileContent);
            tab.changeTitle(path.basename(filePath));
        })
    }

    function updateTabTitle() {
        const label = filePath ? path.basename(filePath) : Localization.t('tab.untitled');
        tab.changeTitle((fileContent !== editor.getValue() ? '● ' : '') + label);
    }
    editor.on('change', updateTabTitle);

    var menuItems = [{
        get text() { return Localization.t('menu.file'); },
        menu: [
            {
                get text() { return Localization.t('menu.new'); },
                action: () => {
                    // Clear content
                    fileContent = '';
                    filePath = '';
                    editor.setValue(fileContent);
                    tab.changeTitle(Localization.t('tab.untitled'));
                }
            }, {
                get text() { return Localization.t('menu.open'); },
                action: async () => {
                    const items = await Explorer.FilePicker();
                    filePath = items[0];
                    if (!filePath) return;

                    await fs.readFile(filePath, 'utf-8').then(content => {
                        fileContent = content;
                        editor.setValue(fileContent);
                        tab.changeTitle(path.basename(filePath));
                    })

                    // Pipe.on('data', async (e) => {
                    //     if (e.data.type == 'confirm') {
                    //         filePath = e.data.items[0];
                    //         await path.readFile(filePath).then(async res => {
                    //             return res.text()
                    //         }).then(content => {
                    //             fileContent = content;
                    //             editor.setValue(fileContent);
                    //             tab.changeTitle(path.basename(filePath));
                    //         })
                    //     }
                    // })
                }
            }, {
                get text() { return Localization.t('menu.save'); },
                action: async () => {
                    if (filePath != '') {
                        fs.writeFile(filePath, new Blob([editor.getValue()], {
                            type: 'text/plain;charset=utf-8'
                        })).then(() => {
                            tab.changeTitle(filePath != '' ? path.basename(filePath) : Localization.t('tab.untitled'));
                        })
                    } else {
                        //const pipeName = '__notepad__filesaver__' + randomID(256);
                        //const Pipe = IPC.listen(pipeName);
                        //await System.shell.execCommand(`C:/Winbows/SystemApps/Microhard.Winbows.FileExplorer/saveFile.wrt --pipe=${pipeName}`);

                        //Pipe.on('data', (e) => {
                        //    if (e.data.type == 'confirm') {
                        //        filePath = e.data.items[0];
                        //        fs.writeFile(filePath, new Blob([editor.getValue()], {
                        //            type: 'text/plain;charset=utf-8'
                        //        })).then(() => {
                        //            tab.changeTitle(filePath != '' ? path.basename(filePath) : 'Untitled');
                        //        })
                        //    }
                        //})
                    }
                }

            }, {
                get text() { return Localization.t('menu.saveAs'); },
                action: async () => {
                    //const pipeName = '__notepad__filesaver__' + randomID(256);
                    //const Pipe = IPC.listen(pipeName);
                    //await System.shell.execCommand(`C:/Winbows/SystemApps/Microhard.Winbows.FileExplorer/saveFile.wrt --pipe=${pipeName}`);

                    //Pipe.on('data', (e) => {
                    //    if (e.data.type == 'confirm') {

                    //    }
                    //})
                }
            }, {
                type: 'separator'
            }, {
                get text() { return Localization.t('menu.exit'); },
                action: () => { tab.close() }
            }
        ]
    }, {
        get text() { return Localization.t('menu.edit'); },
        menu: [
            {
                get text() { return Localization.t('menu.undo'); },
                accelerator: 'CmdOrCtrl+Z',
                role: 'undo'
            }, {
                get text() { return Localization.t('menu.redo'); },
                accelerator: 'Shift+CmdOrCtrl+Z',
                role: 'redo'
            }, {
                type: 'separator'
            }, {
                get text() { return Localization.t('menu.cut'); },
                accelerator: 'CmdOrCtrl+X',
                role: 'cut'
            }, {
                get text() { return Localization.t('menu.copy'); },
                accelerator: 'CmdOrCtrl+C',
                role: 'copy'
            }, {
                get text() { return Localization.t('menu.paste'); },
                accelerator: 'CmdOrCtrl+V',
                role: 'paste'
            }, {
                get text() { return Localization.t('menu.selectAll'); },
                accelerator: 'CmdOrCtrl+A',
                role: 'selectall'
            }
        ]
    }, {
        get text() { return Localization.t('menu.view'); },
        menu: [
            {
                get text() { return Localization.t('menu.font'); },
                action: () => {

                }
            }
        ]
    }];

    var pointerdown = false;

    const updateMenuLabels = [];
    menuItems.forEach(item => {
        const menu = WinUI.contextMenu(item.menu, {
            // showIcon: false
        })
        const menubarItem = document.createElement('div');
        menubarItem.className = 'menubar-item';
        menubarItem.textContent = item.text;
        updateMenuLabels.push(() => {
            menubarItem.textContent = item.text;
            hide();
        });
        menubarItem.addEventListener('click', () => {
            pointerdown = true;
            show();
        })
        function show() {
            menu.setItems(item.menu);
            menubarItem.classList.add('active');
            const position = getPosition(menubarItem);
            menu.open(position.x, position.y + menubarItem.offsetHeight + 4, 'left-top');
        }
        function hide() {
            menu.close();
            menubarItem.classList.remove('active');
        }
        new Array("mousedown", "touchstart", "pointerdown").forEach(event => {
            window.addEventListener(event, (e) => {
                if (menu.container.contains(e.target)) return;
                pointerdown = false;
                hide();
            })
        })
        menu.on('select', () => {
            hide();
        })
        menubarItems.appendChild(menubarItem);
    })
    const unsubscribe = Localization.onChange(() => {
        updateTabTitle();
        updateMenuLabels.forEach(update => update());
    });
    tab.on('close', unsubscribe);
}
