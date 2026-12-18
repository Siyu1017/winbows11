const path = await requireAsync('node:path');
const { createThumbnail } = await requireAsync('../../utils.js');
const { localize } = await requireAsync('../../localize.js');

const backgrounds = [
    ['img0.jpg', 'Bloom'], ['img19.jpg', 'Bloom (dark)'], ['img20.jpg', 'Glow1'], ['img21.jpg', 'Glow2'],
    ['img22.jpg', 'Glow3'], ['img23.jpg', 'Glow4'], ['img24.jpg', 'Sunrise1'], ['img28.jpg', 'Sunrise2'],
    ['img29.jpg', 'Sunrise3'], ['img30.jpg', 'Sunrise4'], ['img31.jpg', 'Sunrise5'], ['img32.jpg', 'Flow1'],
    ['img33.jpg', 'Flow2'], ['img34.jpg', 'Flow3'], ['img35.jpg', 'Flow4']
];

module.exports = function main() {
    const container = document.createElement('div');
    const title = document.createElement('div');
    const description = document.createElement('div');
    const choices = document.createElement('div');
    const currentBackground = Explorer.backgroundImage.get();
    container.className = 'personalization-section';
    title.className = 'personalization-section-title';
    description.className = 'personalization-section-description';
    choices.className = 'personalization-choice-grid';
    localize(title, 'background.choose');
    localize(description, 'background.description');

    backgrounds.forEach(async ([fileName, label]) => {
        const imagePath = path.join('C:/Winbows/Web/Wallpaper', fileName);
        const button = document.createElement('button');
        const preview = document.createElement('span');
        const text = document.createElement('span');
        button.type = 'button';
        button.className = 'personalization-choice';
        preview.className = 'personalization-choice-preview';
        text.className = 'personalization-choice-label';
        text.innerText = label;
        localize(button, 'background.use', { label }, 'title');
        if (currentBackground === imagePath) button.classList.add('selected');
        fs.exists(imagePath).then(async exists => {
            if (!exists) {
                try {
                    await fetch(`/${imagePath.replace(/^c:\//i, '')}`).then(res => res.blob()).then(async blob => {
                        await fs.mkdir(path.dirname(imagePath), { recursive: true });
                        await fs.writeFile(imagePath, blob);
                    })
                } catch (e) {
                    console.error(e instanceof Error ? e.message : String(e));
                }
            }
            fs.readFile(imagePath).then(async buffer => {
                const t = await createThumbnail(new Blob([buffer]));
                const url = URL.createObjectURL(t.blob);
                preview.style.backgroundImage = `url(${url})`;
            });
        })
        button.addEventListener('click', async () => {
            if (button.classList.contains('selected')) return;
            button.disabled = true;
            try {
                await Explorer.backgroundImage.set(imagePath);
                choices.querySelectorAll('.personalization-choice.selected').forEach(choice => choice.classList.remove('selected'));
                button.classList.add('selected');
            } finally { button.disabled = false; }
        });
        button.append(preview, text);
        choices.appendChild(button);
    });
    container.append(title, description, choices);
    return container;
};
