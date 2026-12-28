//! $RTH={"type":"gui"}

process.title = Localization.t('transfer.title');

import { applyExplorerWindowTheme } from '../shared/explorer/theme';
import './index.css';

applyExplorerWindowTheme(browserWindow);

let lastTime = Date.now();
const internal = process.env.internal === 'true';

let state = {
    title: null,
    current: null,
    processed: 0,
    total: 0
};

const channel = IPC.connect(process.env.pipe);
channel.on('data', (e) => {
    const dt = e.data;
    if (dt.type === 'update') {
        state = dt.data;
        lastTime = Date.now();
        update();
    } else if (dt.type === 'conflict' && internal) {
        showConflict(dt.data);
    }
})

const titleElement = document.createElement('div');
const percentElement = document.createElement('div');
const progressElement = document.createElement('div');
const progressBar = document.createElement('div');
const progressBarPeg = document.createElement('div');
const infoElement = document.createElement('div');
const nameElement = document.createElement('div');
const timeElement = document.createElement('div');
const lastElement = document.createElement('div');

titleElement.className = 'title';
percentElement.className = 'percent';
progressElement.className = 'progress';
progressBar.className = 'progress-bar';
progressBarPeg.className = 'progress-bar-peg';
infoElement.className = 'info';

nameElement.style = "overflow: hidden;white-space: nowrap;text-overflow: ellipsis;";
timeElement.style = "overflow: hidden;white-space: nowrap;text-overflow: ellipsis;";
lastElement.style = "overflow: hidden;white-space: nowrap;text-overflow: ellipsis;";

progressElement.appendChild(progressBar);
progressBar.appendChild(progressBarPeg);

infoElement.appendChild(nameElement);
infoElement.appendChild(timeElement);
infoElement.appendChild(lastElement);

document.body.appendChild(titleElement);
document.body.appendChild(percentElement);
document.body.appendChild(progressElement);
document.body.appendChild(infoElement);
document.body.classList.add('winui');

function showConflict({ name, canReplace, source, destination, sourceIsFolder, destinationIsFolder }) {
    const panel = document.createElement('div');
    panel.className = 'conflict';
    panel.tabIndex = -1;
    panel.setAttribute('role', 'dialog');
    const heading = document.createElement('div');
    heading.className = 'conflict-heading';
    const filename = document.createElement('div');
    filename.className = 'conflict-name';
    const actions = document.createElement('div');
    actions.className = 'conflict-actions';
    const choices = [
        ['replace', 'check-mark', sourceIsFolder ? 'mergeFolders' : 'replaceFile', true],
        ['skip', 'undo', sourceIsFolder ? 'skipFolder' : 'skipFile'],
        ['keepBoth', 'copy', sourceIsFolder ? 'keepBothFolders' : 'keepBothFiles']
    ];
    const labels = [];
    for (const [choice, iconName, key, focused] of choices) {
        const button = document.createElement('button');
        button.type = 'button';
        button.disabled = choice === 'replace' && !canReplace;
        const icon = WinUI.createIcon(iconName, 18);
        icon.setAttribute('aria-hidden', 'true');
        const label = document.createElement('span');
        labels.push({ label, key });
        button.append(icon, label);
        button.addEventListener('click', () => {
            stopTranslations();
            panel.remove();
            browserWindow.changeTitle(Localization.t('transfer.title'));
            channel.send({ type: 'choice', choice });
        });
        actions.append(button);
        focused && focused === true && button.focus();
    }

    function translateConflict() {
        const title = Localization.t('transfer.conflictTitle');
        browserWindow.changeTitle(title);
        panel.setAttribute('aria-label', title);
        const operation = state.operation === 'cut' ? 'moving' : 'copying';
        const count = state.total === 1 ? 'One' : 'Many';
        const summary = Localization.t('transfer.' + operation + count, { count: state.total });
        heading.replaceChildren();
        for (const part of summary.split(/(\{\{source\}\}|\{\{destination\}\})/)) {
            if (part === '{{source}}' || part === '{{destination}}') {
                const folder = document.createElement('span');
                folder.textContent = folder.title = part === '{{source}}' ? source : destination;
                heading.append(folder);
            } else {
                heading.append(part);
            }
        }
        const message = Localization.t(destinationIsFolder ? 'transfer.folderConflict' : 'transfer.fileConflict');
        const [prefix, suffix] = message.split('{{name}}');
        const file = document.createElement('span');
        file.textContent = name;
        filename.replaceChildren(prefix, file, suffix);
        filename.title = filename.textContent;
        for (const { label, key } of labels) label.textContent = Localization.t('transfer.' + key);
        if (!canReplace) actions.firstElementChild.title = Localization.t('transfer.unsafe');
    }

    const stopTranslations = Localization.onChange(translateConflict);
    translateConflict();
    panel.append(heading, filename, actions);
    document.body.append(panel);
    panel.focus({ preventScroll: true });
}

function updateItems() {
    const percent = state.total ? Math.floor(state.processed / state.total * 100) : 0;
    percentElement.textContent = Localization.t('transfer.percent', { percent });
    progressBar.style.width = percent + '%';
    titleElement.textContent = state.operation
        ? Localization.t(state.operation === 'cut' ? 'transfer.moving' : 'transfer.copying', { count: state.total })
        : state.title ?? Localization.t('transfer.loading');
    nameElement.textContent = Localization.t('transfer.name', { name: state.current ?? Localization.t('transfer.unknown') });
    lastElement.textContent = Localization.t('transfer.remainingItems', { count: state.total - state.processed });
}

function updateTime() {
    if (internal) return;
    timeElement.textContent = Localization.t('transfer.remainingTime', { time: predictTime() });
}

function predictTime() {
    const avarageTime = (Date.now() - lastTime) / state.processed / 1000;
    const lastItems = state.total - state.processed;
    const seconds = ~~(avarageTime * lastItems);
    if (state.processed == 0) {
        return Localization.t('transfer.calculating');
    } else if (seconds < 60) {
        return Localization.t('transfer.seconds', { count: seconds });
    } else if (seconds < 60 * 60) {
        return Localization.t('transfer.minutesAndSeconds', { minutes: Math.floor(seconds / 60), seconds: seconds % 60 });
    } else if (seconds < 60 * 60 * 24) {
        return Localization.t('transfer.hours', { count: Math.floor(seconds / 3600) });
    } else {
        return Localization.t('transfer.overDay');
    }
}

updateTime();
updateItems();

const intervalId = internal ? null : setInterval(update, 1000);
Localization.onChange(() => {
    if (!document.body.querySelector('.conflict')) process.title = Localization.t('transfer.title');
    updateTime();
    updateItems();
});

function update() {
    updateTime();
    updateItems();

    if (!internal && state.processed == state.total && state.total != 0) {
        clearInterval(intervalId);
        process.exit(0);
    }
}

if (internal) channel.send({ type: 'ready' });
