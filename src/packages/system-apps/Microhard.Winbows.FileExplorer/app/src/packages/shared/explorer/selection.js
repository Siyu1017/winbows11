function getPosition(element) {
    const rect = element.getBoundingClientRect();
    return {
        x: rect.left + (window.pageXOffset || document.documentElement.scrollLeft),
        y: rect.top + (window.pageYOffset || document.documentElement.scrollTop)
    };
}

export function bindSelection(viewerContainer, canvas, onSelect, { multiple = true } = {}) {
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
    viewerContainer.tabIndex = 0;

    let anchor = null;
    let start = null;
    let pointer = null;
    let dragged = false;

    function updateSelection(items, matches) {
        const selected = [];
        items.forEach((item, index) => {
            const active = matches(item, index);
            item.classList.toggle('active', active);
            if (active) selected.push(item.dataset.path);
        });
        onSelect(selected);
    }

    function selectItems(items = [], { preserveAnchor = false } = {}) {
        items = items.filter(item => !item.hidden);
        if (!preserveAnchor) anchor = items[0] ?? null;
        else if (anchor && !viewerContainer.contains(anchor)) {
            // A refresh replaces the nodes, but a visible item can still be the range anchor.
            const path = anchor.dataset.path;
            anchor = [...viewerContainer.querySelectorAll('.explorer-viewer-item:not([hidden])')]
                .find(item => item.dataset.path === path) ?? null;
        } else if (anchor?.hidden) anchor = null;
        if (start) selectionEnd();
        viewerContainer.querySelectorAll('.explorer-viewer-item.active').forEach(item => {
            item.classList.remove('active');
        });
        for (const item of items) item.classList.add('active');
        onSelect(items.map(item => item.dataset.path));
    }

    viewerContainer.addEventListener('click', event => {
        const item = event.target.closest('.explorer-viewer-item');
        if (!item || item.hidden || dragged) return;
        const items = [...item.parentElement.querySelectorAll('.explorer-viewer-item:not([hidden])')];
        const from = items.indexOf(anchor);
        if (multiple && event.shiftKey && from !== -1) {
            const to = items.indexOf(item);
            const first = Math.min(from, to);
            const last = Math.max(from, to);
            updateSelection(items, (_, index) => index >= first && index <= last);
            return;
        }

        anchor = item;
        if (multiple && event.ctrlKey) {
            const select = !item.classList.contains('active');
            updateSelection(items, current => current === item ? select : current.classList.contains('active'));
        } else {
            updateSelection(items, current => current === item);
        }
    });

    function selectAll() {
        const items = viewerContainer.querySelectorAll('.explorer-viewer-item:not([hidden])');
        if (!items.length) return false;
        if (!multiple) return true;
        if (!viewerContainer.contains(anchor) || anchor.hidden) anchor = items[0];
        updateSelection(items, () => true);
        return true;
    }

    function invertSelection() {
        if (!multiple) return;
        const items = viewerContainer.querySelectorAll('.explorer-viewer-item:not([hidden])');
        updateSelection(items, item => !item.classList.contains('active'));
        if (!anchor?.classList.contains('active')) anchor = null;
    }

    viewerContainer.addEventListener('keydown', event => {
        if (event.target !== viewerContainer || !event.ctrlKey || event.altKey || event.shiftKey ||
            event.key.toLowerCase() !== 'a') return;
        if (selectAll()) event.preventDefault();
    });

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
        const x = start.x - position.x - viewer.scrollLeft;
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
        return { x: source.pageX + viewer.scrollLeft, y: source.pageY + viewer.scrollTop };
    }

    function selectionStart(event) {
        if (event.button === 2 || event.target?.closest('.explorer-details-header')) return;
        const viewer = viewerContainer.querySelector('.explorer-item-viewer');
        if (!viewer) return;

        dragged = false;
        if (!event.target?.closest('.explorer-viewer-item')) selectItems();
        if (multiple) start = pointer = pointerPosition(event, viewer);
    }

    function selectionMove(event) {
        if (!start) return;
        const viewer = viewerContainer.querySelector('.explorer-item-viewer');
        if (!viewer) return;

        pointer = pointerPosition(event, viewer);
        // Small movements during a click must not replace the selection with a marquee.
        if (!dragged && Math.hypot(pointer.x - start.x, pointer.y - start.y) < 4) return;
        dragged = true;
        document.getSelection().removeAllRanges();
        render();

        const left = Math.min(start.x, pointer.x);
        const right = Math.max(start.x, pointer.x);
        const top = Math.min(start.y, pointer.y);
        const bottom = Math.max(start.y, pointer.y);
        anchor = null;
        updateSelection(viewer.querySelectorAll('.explorer-viewer-item:not([hidden])'), item => {
            const position = getPosition(item);
            const itemLeft = position.x + viewer.scrollLeft;
            const itemTop = position.y + viewer.scrollTop;
            const overlaps = itemLeft <= right && itemLeft + item.offsetWidth >= left
                && itemTop <= bottom && itemTop + item.offsetHeight >= top;
            if (overlaps && !anchor) anchor = item;
            return overlaps;
        });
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
    return { selectItems, selectAll, invertSelection };
}

