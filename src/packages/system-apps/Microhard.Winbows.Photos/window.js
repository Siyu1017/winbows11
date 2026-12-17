const style = document.createElement('link');
style.rel = 'stylesheet';
style.type = 'text/css';
style.href = URL.createObjectURL(new Blob([await fs.readFile(path.resolve('./window.css'))]));
document.head.appendChild(style);

function formatBytes(bytes, decimals = 2) {
    if (bytes === 0) return '0 Bytes';

    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB', 'ZB', 'YB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));

    return parseFloat((bytes / Math.pow(k, i)).toFixed(decimals)) + ' ' + sizes[i];
}

function getPosition(element) {
    function offset(el) {
        var rect = el.getBoundingClientRect(),
            scrollLeft = window.pageXOffset || document.documentElement.scrollLeft,
            scrollTop = window.pageYOffset || document.documentElement.scrollTop;
        return { top: rect.top + scrollTop, left: rect.left + scrollLeft }
    }
    return { x: offset(element).left, y: offset(element).top };
}

let photoPath = process.args['path'] || '';

const supportedExtensions = [".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".svg", ".ico"];
const supportedMimeTypes = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'image/bmp': 'bmp',
    'image/svg+xml': 'svg',
    'image/x-icon': 'ico'
};

function mineTypeToExtension(type) {
    if (Object.keys(supportedMimeTypes).hasOwnProperty(type)) {
        return supportedMimeTypes[type];
    }
    return '';
}

const container = document.createElement('div');
const content = document.createElement('div');

container.className = 'container';
content.className = 'content';

document.body.appendChild(container);
container.appendChild(content);

if (!photoPath) {
    await chooseFile();
}

function chooseFile(messageKey, params) {
    content.style = `width: -webkit-fill-available;
    height: -webkit-fill-available;display: flex;align-items: center;
    justify-content: center;flex-direction: column;`
    const message = document.createElement('div');
    const label = document.createElement('div');
    const fileExplorer = document.createElement('span');
    const before = document.createTextNode('');
    const after = document.createTextNode('');
    fileExplorer.style = 'text-decoration: underline;margin: 0 4px;cursor: pointer;';
    label.append(before, fileExplorer, after);
    content.replaceChildren(...(messageKey ? [message, label] : [label]));
    function updateLabels() {
        before.data = Localization.t('photo.chooseBefore');
        fileExplorer.textContent = Localization.t('photo.explorer');
        after.data = Localization.t('photo.chooseAfter');
        if (messageKey) message.textContent = Localization.t(messageKey, params);
    }
    updateLabels();
    const unsubscribe = Localization.onChange(updateLabels);

    return new Promise((resolve, reject) => {
        fileExplorer.addEventListener('click', async function () {
            const items = await Explorer.FilePicker();
            if (!items?.length) return;
            photoPath = items[0];
            unsubscribe();
            content.style = '';
            content.innerHTML = '';
            resolve();
        });
    })
}

function check() {
    return new Promise(async (resolve, reject) => {
        try {
            const buffer = await fs.readFile(photoPath);
            const blob = new Blob([buffer]);
            const photoBlobType = mineTypeToExtension(blob ? blob.type : '');
            const photoExtension = (photoBlobType || path.extname(photoPath)).toLowerCase();
            const photoURL = URL.createObjectURL(blob);
            if (!supportedExtensions.includes(photoExtension)) {
                resolve(chooseFile('photo.unsupported', { extension: photoExtension }));
            } else {
                resolve();
            }
        } catch (e) {
            resolve(chooseFile('photo.notFound', { path: photoPath }));
            console.warn(e);
        }
    })
}

await check();

const buffer = await fs.readFile(photoPath);
const photoBlob = new Blob([buffer]);
const photoBlobType = mineTypeToExtension(photoBlob ? photoBlob.type : '');
const photoExtension = (photoBlobType || path.extname(photoPath)).toLowerCase();
const photoURL = URL.createObjectURL(photoBlob);

var x = 0;
var y = 0;
var tempX = 0;
var tempY = 0;
var scale = 1;
var isDragging = false;
var pointerX = 0;
var pointerY = 0;
var animate = false;

browserWindow.changeTitle(photoPath.split('/').slice(-1)[0]);

const viewer = document.createElement('div');
const viewerCanvas = document.createElement('canvas');
const viewerActionbar = document.createElement('div');
const viewerActionbarInfo = document.createElement('div');
const viewerActionbarInfoResolution = document.createElement('div');
const viewerActionbarInfoSize = document.createElement('div');
const viewerActionbarControls = document.createElement('div');
const viewerActionbarZoomOut = document.createElement('button');
const viewerActionbarZoomInput = document.createElement('input')
const viewerActionbarZoomIn = document.createElement('button');
viewer.className = 'viewer';
viewerCanvas.className = 'viewer-canvas';
viewerActionbar.className = 'viewer-actionbar';
viewerActionbarInfo.className = 'viewer-actionbar-info';
viewerActionbarInfoResolution.className = 'viewer-actionbar-info-resolution';
viewerActionbarInfoSize.className = 'viewer-actionbar-info-size';
viewerActionbarControls.className = 'viewer-actionbar-controls';
viewerActionbarZoomOut.className = 'viewer-actionbar-control-button';
viewerActionbarZoomInput.className = 'viewer-actionbar-control-input';
viewerActionbarZoomIn.className = 'viewer-actionbar-control-button';
content.appendChild(viewer);
viewer.appendChild(viewerCanvas);
viewer.appendChild(viewerActionbar);
viewerActionbar.appendChild(viewerActionbarInfo);
viewerActionbarInfo.appendChild(viewerActionbarInfoResolution);
viewerActionbarInfo.appendChild(viewerActionbarInfoSize);
viewerActionbar.appendChild(viewerActionbarControls);
viewerActionbarControls.appendChild(viewerActionbarZoomOut);
viewerActionbarControls.appendChild(viewerActionbarZoomInput);
viewerActionbarControls.appendChild(viewerActionbarZoomIn);

viewerActionbarInfoResolution.textContent = `0 x 0`;
viewerActionbarInfoSize.textContent = Localization.t('photo.loading');
viewerActionbarZoomInput.value = 100;
viewerActionbarZoomIn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="viewer-actionbar-control-button-icon"><circle cx="11" cy="11" r="8"/><line x1="21" x2="16.65" y1="21" y2="16.65"/><line x1="11" x2="11" y1="8" y2="14"/><line x1="8" x2="14" y1="11" y2="11"/></svg>`;
viewerActionbarZoomOut.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="viewer-actionbar-control-button-icon"><circle cx="11" cy="11" r="8"/><line x1="21" x2="16.65" y1="21" y2="16.65"/><line x1="8" x2="14" y1="11" y2="11"/></svg>`;

const ctx = viewerCanvas.getContext('2d', {
    willReadFrequently: true
});
const events = {
    "start": ["mousedown", "touchstart", "pointerdown"],
    "move": ["mousemove", "touchmove", "pointermove"],
    "end": ["mouseup", "touchend", "pointerup", "blur"]
};

function canvasClarifier(canvas, ctx, width, height) {
    const originalSize = {
        width: (width ? width : canvas.offsetWidth),
        height: (height ? height : canvas.offsetHeight)
    }
    var ratio = window.devicePixelRatio || 1;
    canvas.width = originalSize.width * ratio;
    canvas.height = originalSize.height * ratio;
    ctx.scale(ratio, ratio);
    if (originalSize.width != canvas.offsetWidth || originalSize.height != canvas.offsetHeight) {
        canvas.style.width = originalSize.width + 'px';
        canvas.style.height = originalSize.height + 'px';
    }
}

CanvasRenderingContext2D.prototype.roundRect = function (x, y, width, height, radius, config = {}) {
    this.save();
    this.beginPath();
    this.moveTo(x + radius, y);
    this.lineTo(x + width - radius, y);
    this.quadraticCurveTo(x + width, y, x + width, y + radius);
    this.lineTo(x + width, y + height - radius);
    this.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
    this.lineTo(x + radius, y + height);
    this.quadraticCurveTo(x, y + height, x, y + height - radius);
    this.lineTo(x, y + radius);
    this.quadraticCurveTo(x, y, x + radius, y);
    this.closePath();
    this.fillStyle = config.background || "#fff";
    this.strokeStyle = config.border || "#fff";

    this.stroke();
    if (config.shadow) {
        this.shadowColor = config.shadow[4];
        this.shadowBlur = config.shadow[2];
        this.shadowOffsetX = config.shadow[0];
        this.shadowOffsetY = config.shadow[1];
    }
    this.fill();
    this.restore();
}
CanvasRenderingContext2D.prototype.autoPosition = function (x, y, width, height, margin = 8) {
    var translateX = 0;
    var translateY = 0;
    if (x + width + margin > this.canvas.offsetWidth) {
        translateX = x - (((x - width - margin) > this.canvas.offsetWidth - width - margin ? this.canvas.offsetWidth : x) - width - margin);
    }
    if (x - margin < 0) {
        translateX = x - margin;
    }
    if (y + height + margin > this.canvas.offsetHeight) {
        translateY = y - (((y - height - margin) > this.canvas.offsetHeight - height - margin ? this.canvas.offsetHeight : y) - height - margin);
    }
    if (y - margin < 0) {
        translateY = y - margin;
    }
    this.translate(-translateX, -translateY);
}
CanvasRenderingContext2D.prototype.textBlock = function (text, x, y, padding, radius, config = {}) {
    this.save();
    this.beginPath();
    this.font = `${config.fontSize}px ${config.fontFamily}`;
    this.textBaseline = 'middle';
    const textMetrics = this.measureText(text);
    const width = textMetrics.width;
    const height = textMetrics.actualBoundingBoxAscent + textMetrics.actualBoundingBoxDescent;
    const rectSize = {
        width: width + padding.left + padding.right,
        height: height + padding.top + padding.bottom
    }
    if (config.color) {
        this.fillStyle = config.color;
    }
    if (config.align == 'center') {
        this.autoPosition(x - rectSize.width / 2, y, rectSize.width, rectSize.height, config.margin || 8);
        this.roundRect(x - rectSize.width / 2, y, rectSize.width, rectSize.height, radius, config);
        this.textAlign = 'center';
        this.fillText(text, x, y + (height + padding.top + padding.bottom) / 2);
    } else if (config.align == 'right') {
        this.autoPosition(x - rectSize.width, y, rectSize.width, rectSize.height, config.margin || 8);
        this.roundRect(x - rectSize.width, y, rectSize.width, rectSize.height, radius, config);
        this.fillText(text, x - rectSize.width + padding.left, y + (height + padding.top + padding.bottom) / 2);
    } else {
        this.autoPosition(x, y, rectSize.width, rectSize.height, config.margin || 8);
        this.roundRect(x, y, width + padding.left + padding.right, height + padding.top + padding.bottom, radius, config);
        this.fillText(text, x + padding.left, y + (height + padding.top + padding.bottom) / 2);
    }
    this.restore();
}

function handleStartDragging(e) {
    if (e.type.startsWith('touch')) {
        var touch = e.touches[0] || e.changedTouches[0];
        e.pageX = touch.pageX;
        e.pageY = touch.pageY;
    }
    isDragging = true;
    pointerX = e.pageX;
    pointerY = e.pageY;
    tempX = x;
    tempY = y;
    animate = true;
    render();
}

function handleMoveDragging(e) {
    if (!isDragging) return;
    if (e.type.startsWith('touch')) {
        var touch = e.touches[0] || e.changedTouches[0];
        e.pageX = touch.pageX;
        e.pageY = touch.pageY;
    }
    x = tempX + e.pageX - pointerX;
    y = tempY + e.pageY - pointerY;
}

function handleEndDragging(e) {
    isDragging = false;
    animate = false;
}

events.start.forEach(event => {
    viewerCanvas.addEventListener(event, handleStartDragging);
})
events.move.forEach(event => {
    window.addEventListener(event, handleMoveDragging);
})
events.end.forEach(event => {
    window.addEventListener(event, handleEndDragging);
})

var scaleStages = [0.01, 0.02, 0.04, 0.06, 0.075, 0.08, 0.09, 0.1, 0.14, 0.2, 0.25, 0.28, 0.33, 0.4, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5, 7.5, 10];
function getStage(scale, zoom = 'in') {
    if (zoom == 'in') {
        return scaleStages[scaleStages.findIndex(stage => stage > scale)] || scaleStages[scaleStages.length - 1];
    } else {
        var result = scaleStages[0];
        scaleStages.forEach(stage => {
            if (stage < scale) {
                result = stage;
            }
        })
        return result;
    }
}

viewerCanvas.addEventListener('wheel', function (e) {
    e.preventDefault();
    if (e.type.startsWith('touch')) {
        var touch = e.touches[0] || e.changedTouches[0];
        e.pageX = touch.pageX;
        e.pageY = touch.pageY;
    }

    var canvasPosition = getPosition(viewerCanvas);
    var pointerX = e.pageX - canvasPosition.x;
    var pointerY = e.pageY - canvasPosition.y;

    var ratio = (window.devicePixelRatio || 1);
    var original = scale;
    var diffX = pointerX - x;
    var diffY = pointerY - y;

    if (e.deltaY < 0) {
        // Zoom in
        scale *= 1.1;
    } else {
        // Zoom out
        scale *= 0.9;
    }

    x = x + diffX * (1 - scale / original);
    y = y + diffY * (1 - scale / original);

    viewerActionbarZoomInput.value = ~~(scale * 100);
    render();
});

function getDistance(touches) {
    const [touch1, touch2] = touches;
    const dx = touch2.pageX - touch1.pageX;
    const dy = touch2.pageY - touch1.pageY;
    return Math.sqrt(dx * dx + dy * dy);
}

let initialDistance = 0;
viewerCanvas.addEventListener('touchmove', function (event) {
    if (event.touches.length === 2) {
        const newDistance = getDistance(event.touches);
        if (initialDistance) {
            const scaleFactor = newDistance / initialDistance;
            scale *= scaleFactor;
        }
        initialDistance = newDistance;
        viewerActionbarZoomInput.value = ~~(scale * 100);
        render();
    }
});
viewerCanvas.addEventListener('touchend', function () {
    initialDistance = 0;
});

viewerActionbarZoomIn.addEventListener('click', function () {
    var original = scale;
    var diffX = viewerCanvas.offsetWidth / 2 - x;
    var diffY = viewerCanvas.offsetHeight / 2 - y;
    scale = getStage(scale, 'in');
    x = x + diffX * (1 - scale / original);
    y = y + diffY * (1 - scale / original);
    viewerActionbarZoomInput.value = ~~(scale * 100);
    render();
});

viewerActionbarZoomOut.addEventListener('click', function () {
    var original = scale;
    var diffX = viewerCanvas.offsetWidth / 2 - x;
    var diffY = viewerCanvas.offsetHeight / 2 - y;
    scale = getStage(scale, 'out');
    x = x + diffX * (1 - scale / original);
    y = y + diffY * (1 - scale / original);
    viewerActionbarZoomInput.value = ~~(scale * 100);
    render();
});

viewerActionbarZoomInput.addEventListener('keydown', (e) => {
    if (e.key == 'Enter') {
        var original = scale;
        var diffX = viewerCanvas.offsetWidth / 2 - x;
        var diffY = viewerCanvas.offsetHeight / 2 - y;
        var value = parseFloat(viewerActionbarZoomInput.value) / 100;
        if (value < scaleStages[0]) {
            scale = scaleStages[0];
            viewerActionbarZoomInput.value = ~~(scale * 100);
        } else if (value > scaleStages[scaleStages.length - 1]) {
            scale = scaleStages[scaleStages.length - 1];
            viewerActionbarZoomInput.value = ~~(scale * 100);
        } else {
            scale = value;
        }
        x = x + diffX * (1 - scale / original);
        y = y + diffY * (1 - scale / original);
        render();
    }
})

var image = new Image();
image.src = photoURL;
image.onload = () => {
    x = viewerCanvas.offsetWidth / 2 - image.width / 2;
    y = viewerCanvas.offsetHeight / 2 - image.height / 2;
    viewerActionbarInfoResolution.textContent = `${image.naturalWidth} x ${image.naturalHeight}`;
    viewerActionbarInfoSize.textContent = formatBytes(photoBlob.size);
    render();
    animate = false;

    const resizeObserver = new ResizeObserver((entries) => {
        render();
        animate = false;
    });
    resizeObserver.observe(viewerCanvas);
}

image.onerror = (e) => {
    content.innerHTML = `<div style="
    display: inline-flex;
    width: -webkit-fill-available;
    height: -webkit-fill-available;
    align-items: center;
    justify-content: center;
"></div>`;
    content.firstElementChild.textContent = Localization.t('photo.failed', { path: photoPath });
}

function render() {
    canvasClarifier(viewerCanvas, ctx);
    ctx.drawImage(image, x, y, image.width * scale, image.height * scale);
    if (animate == true) {
        requestAnimationFrame(render);
    } else {
        cancelAnimationFrame(render);
    }
}
