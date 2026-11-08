// SPDX-License-Identifier: MIT
//
// Pure geometry helpers. No GNOME imports, so the tests run under Node.
// All rects are {x, y, width, height} in logical pixels.

export const near = (a, b) => Math.abs(a - b) < 1;

export function rectOf(r) {
    return {x: r.x, y: r.y, width: r.width, height: r.height};
}

export function sameRect(a, b) {
    return near(a.x, b.x) && near(a.y, b.y) && near(a.width, b.width) && near(a.height, b.height);
}

// g is what a client with size increments (terminals) makes of the requested
// rect r: same position, size rounded down by less than one increment.
export function roundedFrom(g, r) {
    const maxStep = 48;
    return near(g.x, r.x) && near(g.y, r.y) &&
        g.width <= r.width + 0.5 && g.width > r.width - maxStep &&
        g.height <= r.height + 0.5 && g.height > r.height - maxStep;
}

// Shrink area by h on the left and right and v on the top and bottom. Never
// below half the area, whatever the configured margins.
export function inset(area, h, v) {
    h = Math.max(0, Math.min(h, Math.floor(area.width / 4)));
    v = Math.max(0, Math.min(v, Math.floor(area.height / 4)));
    return {x: area.x + h, y: area.y + v, width: area.width - 2 * h, height: area.height - 2 * v};
}

// The area maximized and tiled windows fill: Mutter's work area (panels and
// docks excluded) shrunk by the edge gaps.
export function gapArea(workArea, cfg) {
    return inset(workArea, cfg.outerH, cfg.outerV);
}

// Scenic view: the work area shrunk by the scenic margins.
export function scenicRect(workArea, cfg) {
    return inset(workArea, cfg.scenicH, cfg.scenicV);
}

// Half of the gapped area, with the left/right gap between the two halves too.
export function tileRect(workArea, cfg, side) {
    const a = gapArea(workArea, cfg);
    const between = Math.min(Math.max(0, cfg.outerH), Math.floor(a.width / 4));
    const left = Math.floor((a.width - between) / 2);
    const right = a.width - between - left;
    return side === 'left'
        ? {x: a.x, y: a.y, width: left, height: a.height}
        : {x: a.x + a.width - right, y: a.y, width: right, height: a.height};
}

// Which half Mutter tiled a window to, judged by its geometry: Mutter doesn't
// expose the tile mode, a tiled window is just maximized vertically. Its frame
// fills the work area's height and half its width, at the left or right edge.
// null while the geometry hasn't followed yet (Wayland clients acknowledge the
// tile size asynchronously), or for a window only maximized vertically.
export function tileSide(frame, workArea) {
    const close = (a, b) => Math.abs(a - b) <= 2;
    if (!close(frame.y, workArea.y) || !close(frame.height, workArea.height) ||
        !close(frame.width, workArea.width / 2))
        return null;
    if (close(frame.x, workArea.x))
        return 'left';
    if (close(frame.x + frame.width, workArea.x + workArea.width))
        return 'right';
    return null;
}

// Restore geometry for windows that were already maximized when we first saw
// them (we don't know their previous geometry).
export function defaultRestore(area) {
    const width = Math.round(area.width * 0.6);
    const height = Math.round(area.height * 0.7);
    return {
        x: area.x + Math.round((area.width - width) / 2),
        y: area.y + Math.round((area.height - height) / 2),
        width,
        height,
    };
}

// Safety net against clients that refuse a size: at most `max` geometry
// changes per window within `windowMs`.
export class RateLimiter {
    constructor(max, windowMs, now) {
        this._max = max;
        this._windowMs = windowMs;
        this._now = now;
        this._recent = new Map();
    }

    limited(key) {
        const now = this._now();
        const list = (this._recent.get(key) ?? []).filter(t => now - t < this._windowMs);
        this._recent.set(key, list);
        if (list.length >= this._max)
            return true;
        list.push(now);
        return false;
    }

    forget(key) {
        this._recent.delete(key);
    }
}
