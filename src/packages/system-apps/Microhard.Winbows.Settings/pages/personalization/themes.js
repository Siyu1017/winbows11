const { localize } = await requireAsync('../../localize.js');
const themes = [
    ['light', 'theme.light', 'theme.lightDescription'],
    ['dark', 'theme.dark', 'theme.darkDescription']
];

module.exports = function main() {
    const container = document.createElement('div');
    const title = document.createElement('div');
    const description = document.createElement('div');
    const choices = document.createElement('div');
    container.className = 'personalization-section';
    title.className = 'personalization-section-title';
    description.className = 'personalization-section-description';
    choices.className = 'personalization-choice-grid';
    localize(title, 'theme.choose');
    localize(description, 'theme.description');

    themes.forEach(([value, label, detail]) => {
        const button = document.createElement('button');
        const preview = document.createElement('span');
        const text = document.createElement('span');
        button.type = 'button';
        button.className = 'personalization-choice';
        preview.className = `personalization-choice-preview personalization-theme-preview ${value === 'dark' ? 'dark' : ''}`;
        text.className = 'personalization-choice-label';
        localize(text, label);
        localize(button, detail, undefined, 'title');
        if (System.theme.get() === value) button.classList.add('selected');
        button.addEventListener('click', () => {
            System.theme.set(value);
            choices.querySelectorAll('.personalization-choice.selected').forEach(choice => choice.classList.remove('selected'));
            button.classList.add('selected');
        });
        button.append(preview, text);
        choices.appendChild(button);
    });
    container.append(title, description, choices);
    return container;
};
