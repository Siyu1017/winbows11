//! $RTH={"type":"gui"}

process.title = Localization.t('transfer.title');

import './index.css';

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

function showConflict({ name, canReplace }) {
    const panel = document.createElement('div');
    panel.className = 'conflict';
    const heading = document.createElement('div');
    heading.className = 'conflict-heading';
    heading.append(WinUI.createIcon('copy', 20), Localization.t('transfer.conflict'));
    const filename = document.createElement('div');
    filename.className = 'conflict-name';
    filename.textContent = filename.title = name;
    const message = document.createElement('div');
    message.textContent = Localization.t(canReplace ? 'transfer.choose' : 'transfer.unsafe');
    const actions = document.createElement('div');
    actions.className = 'conflict-actions';
    for (const choice of ['replace', 'skip', 'keepBoth']) {
        const button = document.createElement('button');
        button.type = 'button';
        button.disabled = choice === 'replace' && !canReplace;
        button.textContent = Localization.t('transfer.' + choice);
        button.addEventListener('click', () => {
            panel.remove();
            channel.send({ type: 'choice', choice });
        });
        actions.append(button);
    }
    panel.append(heading, filename, message, actions);
    document.body.append(panel);
    actions.lastElementChild.focus();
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
    process.title = Localization.t('transfer.title');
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
