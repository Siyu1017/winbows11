function getPosition(element) {
    const rect = element.getBoundingClientRect();
    return {
        x: rect.left + (window.pageXOffset || document.documentElement.scrollLeft),
        y: rect.top + (window.pageYOffset || document.documentElement.scrollTop)
    };
}

export function bindMarqueeSelection(viewerContainer, canvas, onSelect, { keepSelectionOnItemPress = false } = {}) {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    Object.assign(canvas.style, {
        position: 'absolute',
        left: '0',
        top: '0',
        pointerEvents: 'none',
        width: '100%',
        height: '100%'
    });
    viewerContainer.appendChild(canvas);

    let start = null;
    let pointer = null;

    function render() {
        const width = canvas.offsetWidth;
        const height = canvas.offsetHeight;
        const ratio = window.devicePixelRatio || 1;
        canvas.width = width * ratio;
        canvas.height = height * ratio;
        ctx.scale(ratio, ratio);
        if (width !== canvas.offsetWidth || height !== canvas.offsetHeight) {
            canvas.style.width = width + 'px';
            canvas.style.height = height + 'px';
        }

        if (!start) return;
        const viewer = viewerContainer.querySelector('.explorer-item-viewer');
        if (!viewer) return;
        const position = getPosition(canvas);
        const x = start.x - position.x;
        const y = start.y - position.y - viewer.scrollTop;
        const selectionWidth = pointer.x - start.x;
        const selectionHeight = pointer.y - start.y;
        ctx.save();
        ctx.fillStyle = '#298de547';
        ctx.strokeStyle = '#298de5';
        ctx.lineWidth = .75;
        ctx.fillRect(x, y, selectionWidth, selectionHeight);
        ctx.strokeRect(x, y, selectionWidth, selectionHeight);
        ctx.restore();
    }

    function pointerPosition(event, viewer) {
        const source = event.touches?.[0] || event.changedTouches?.[0] || event;
        return { x: source.pageX, y: source.pageY + viewer.scrollTop };
    }

    function selectionStart(event) {
        if (event.button === 2) return;
        const viewer = viewerContainer.querySelector('.explorer-item-viewer');
        if (!viewer) return;

        start = pointer = pointerPosition(event, viewer);
        if (keepSelectionOnItemPress && event.target?.closest('.explorer-viewer-item')) return;
        onSelect([]);
        viewer.querySelectorAll('.explorer-viewer-item.active').forEach(item => {
            item.classList.remove('active');
        });
    }

    function selectionMove(event) {
        if (!start) return;
        const viewer = viewerContainer.querySelector('.explorer-item-viewer');
        if (!viewer) return;

        document.getSelection().removeAllRanges();
        pointer = pointerPosition(event, viewer);
        render();

        const left = Math.min(start.x, pointer.x);
        const right = Math.max(start.x, pointer.x);
        const top = Math.min(start.y, pointer.y);
        const bottom = Math.max(start.y, pointer.y);
        const selected = [];
        for (const item of viewer.querySelectorAll('.explorer-viewer-item')) {
            const position = getPosition(item);
            const itemTop = position.y + viewer.scrollTop;
            const overlaps = position.x <= right && position.x + item.offsetWidth >= left
                && itemTop <= bottom && itemTop + item.offsetHeight >= top;
            item.classList.toggle('active', overlaps);
            if (overlaps) selected.push(item.dataset.path);
        }
        onSelect(selected);
    }

    function selectionEnd() {
        start = null;
        render();
    }

    for (const event of ['mousedown', 'touchstart', 'pointerdown']) {
        viewerContainer.addEventListener(event, selectionStart);
    }
    for (const event of ['mousemove', 'touchmove', 'pointermove']) {
        window.addEventListener(event, selectionMove);
    }
    for (const event of ['mouseup', 'touchend', 'pointerup', 'blur']) {
        window.addEventListener(event, selectionEnd);
    }
    new ResizeObserver(render).observe(viewerContainer);
}

