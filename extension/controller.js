// SPDX-License-Identifier: MIT
//
// Window logic of Scenic View, independent of GNOME Shell so it can be tested
// under Node. extension.js feeds it Mutter signals and gives it a `platform`:
//
//   windowId(w)      stable id, the same after the extension was re-enabled
//   maxFlags(w)      0, MAX_H, MAX_V or MAX_BOTH
//   frameRect(w)     current frame rect
//   workArea(w)      Mutter's work area of the window's monitor (panels and
//                    docks excluded)
//   eligible(w)      normal, movable, resizable, not fullscreen
//   canMaximize(w)
//   maximize(w), unmaximize(w), moveResize(w, rect)
//   later(fn)        run fn once Mutter has finished the current operation
//   timeout(ms, fn)  run fn after ms milliseconds
//   now()            milliseconds, monotonic
//   log(msg)
//
// Mutter fills its work area exactly with maximized and tiled windows, and
// shrinking the work area (struts) would also move the edges where dragging
// a window maximizes or tiles it, and keep windows away from the top bar. So
// the gaps come from here, by "pseudo" states: the window is un-maximized
// right away and sized by us. It stays a normal window. Mutter tells us about
// a maximize or tile only after the fact, so the app sees it briefly.
//
// 1. Pseudo-maximize ("keep decoration" setting, which also keeps the shadow
//    and rounded corners GTK/libadwaita apps drop when maximized): sized to
//    the work area minus the edge gaps. Maximizing it again (button,
//    double-click, Super+Up) restores the previous geometry.
// 2. Pseudo-tile (whenever a gap is set): Super+Left/Right or dropping on a
//    side edge sizes the window to that half of the gapped area, with the gap
//    between the halves too. The same shortcut again restores the previous
//    geometry, like Mutter does.
// 3. Scenic view: sized to the work area minus the scenic margins. Toggling
//    again goes back to where it was before.

import * as G from './geometry.js';

export const MAX_H = 1;
export const MAX_V = 2;
export const MAX_BOTH = 3;

// After we size a pseudo window, geometry changes for this long are
// acknowledgements of our own (or of Mutter's un-maximize) requests: we fit
// the window again. Later unexpected changes mean the user or the app changed
// the window (keyboard tiling, app resize): it becomes a normal window.
export const SETTLE_MS = 1000;

export class ScenicController {
    // saved: saveState() of a previous controller, locked: see setLocked()
    constructor(platform, config, {saved = null, locked = false} = {}) {
        this._p = platform;
        this._saved = saved ?? new Map();
        this._locked = locked;
        this._cfg = {...config};
        this._windows = new Set();
        // w -> {kind: 'max' | 'tile' | 'scenic', side: 'left' | 'right' (tile),
        //       restore: rect, back: {kind, side} | null (what scenic view
        //       goes back to), settleUntil: ms}
        this._pseudo = new Map();
        this._lastNormal = new Map(); // w -> last geometry while not maximized
        this._busy = new Set(); // windows we are changing right now
        this._grabbed = new Map(); // w -> pseudo state when a move/resize grab began
        this._pending = new Set(); // windows with an intercepted maximize or tile queued
        // w -> {p, dropped, restore}: tiled by Mutter, waiting for the tile
        // geometry that tells us which side. Captured when the tile began.
        this._tiling = new Map();
        this._maximizeAt = new Map(); // w -> rect to reach before maximizing for real
        // Each maximize or tile costs two or three fits: Mutter's own geometry
        // reaches the client after our request.
        this._rate = new G.RateLimiter(8, 1000, () => platform.now());
    }

    get config() {
        return {...this._cfg};
    }

    isPseudo(w) {
        return this._pseudo.has(w);
    }

    pseudoKind(w) {
        return this._pseudo.get(w)?.kind ?? null;
    }

    // What a new controller needs to carry on. By window id, so that it doesn't
    // keep windows alive.
    saveState() {
        const saved = new Map();
        for (const w of this._windows) {
            const p = this._pseudo.get(w);
            const lastNormal = this._lastNormal.get(w);
            if (p || lastNormal)
                saved.set(this._p.windowId(w), {p, lastNormal});
        }
        return saved;
    }

    destroy() {
        this._saved.clear();
        this._windows.clear();
        this._pseudo.clear();
        this._lastNormal.clear();
        this._busy.clear();
        this._grabbed.clear();
        this._pending.clear();
        this._tiling.clear();
        this._maximizeAt.clear();
    }

    // -----------------------------------------------------------------------
    // Signals from extension.js

    addWindow(w) {
        if (this._windows.has(w))
            return;
        this._windows.add(w);
        const flags = this._p.maxFlags(w);
        if (this._restore(w, flags))
            return;
        if (!this._p.eligible(w))
            return;
        if (flags === 0)
            this._lastNormal.set(w, G.rectOf(this._p.frameRect(w)));
        else if (flags === MAX_BOTH && this._cfg.keepDecoration)
            this._interceptMaximize(w);
        else if (flags === MAX_V && this._tilingOn())
            this._tileChanged(w);
    }

    // Take over the saved state. True if w is a pseudo window again.
    _restore(w, flags) {
        const id = this._p.windowId(w);
        const s = this._saved.get(id);
        if (!s)
            return false;
        this._saved.delete(id);
        if (s.p && flags === 0) {
            this._pseudo.set(w, {...s.p});
            if (this._p.eligible(w))
                this._refit(w);
            return true;
        }
        // Maximized or tiled meanwhile: handled like any such window.
        const restore = s.p?.restore ?? s.lastNormal;
        if (restore)
            this._lastNormal.set(w, restore);
        return false;
    }

    removeWindow(w) {
        this._windows.delete(w);
        this._pseudo.delete(w);
        this._lastNormal.delete(w);
        this._busy.delete(w);
        this._grabbed.delete(w);
        this._pending.delete(w);
        this._tiling.delete(w);
        this._maximizeAt.delete(w);
        this._rate.forget(w);
    }

    // Size, position or maximize state changed.
    windowChanged(w) {
        if (!this._windows.has(w) || this._busy.has(w) || !this._p.eligible(w))
            return;
        const flags = this._p.maxFlags(w);
        const p = this._pseudo.get(w);

        const at = this._maximizeAt.get(w);
        if (at && flags === 0) {
            const g = this._p.frameRect(w);
            if (G.sameRect(g, at) || G.roundedFrom(g, at))
                this._maximizeNow(w);
            return;
        }

        if (flags !== MAX_V)
            this._tiling.delete(w);
        if (flags === MAX_BOTH) {
            if (this._cfg.keepDecoration)
                this._interceptMaximize(w);
            else if (p)
                this._pseudo.delete(w); // the user maximized a scenic window
            return;
        }
        if (flags === MAX_V && this._tilingOn()) {
            this._tileChanged(w);
            return;
        }
        if (flags !== 0) {
            // Partially maximized, or tiled without gaps: not ours any more.
            this._pseudo.delete(w);
            return;
        }
        if (p) {
            if (this._grabbed.has(w))
                return;
            if (this._p.now() < p.settleUntil) {
                this._fit(w);
                return;
            }
            if (this._locked)
                return; // not the user; setLocked() fits it again
            const g = this._p.frameRect(w);
            const t = this._target(w, p);
            if (!G.sameRect(g, t) && !G.roundedFrom(g, t))
                this._pseudo.delete(w);
            else
                return;
        }
        if (!this._pending.has(w))
            this._lastNormal.set(w, G.rectOf(this._p.frameRect(w)));
    }

    grabBegin(w) {
        if (!this._windows.has(w))
            return;
        const p = this._pseudo.get(w);
        if (p)
            this._grabbed.set(w, p);
    }

    grabEnd(w) {
        if (!this._grabbed.has(w))
            return;
        const atStart = this._grabbed.get(w);
        // Wait for a maximize from dropping the window on the top edge, which
        // re-enters pseudo-maximize with a new state object.
        this._p.later(() => {
            this._grabbed.delete(w);
            const p = this._pseudo.get(w);
            if (!p || p !== atStart || !this._windows.has(w))
                return;
            // Dropped on a side edge: tiled, the tile geometry may still be
            // on its way. windowChanged() takes it from here.
            if (this._p.maxFlags(w) !== 0)
                return;
            const g = this._p.frameRect(w);
            const t = this._target(w, p);
            if (!G.sameRect(g, t) && !G.roundedFrom(g, t)) {
                this._pseudo.delete(w); // moved or resized: a normal window now
                this._lastNormal.set(w, G.rectOf(g));
            }
        });
    }

    workAreasChanged() {
        for (const w of this._pseudo.keys())
            this._refit(w);
    }

    // While the screen is locked, nobody resizes windows by hand: it is Mutter
    // adapting them to monitors that come and go around suspend. So pseudo
    // windows stay pseudo and are fitted again after unlocking.
    setLocked(locked) {
        if (locked === this._locked)
            return;
        this._locked = locked;
        if (locked)
            return;
        for (const w of this._pseudo.keys()) {
            if (this._p.eligible(w))
                this._refit(w);
        }
    }

    setConfig(cfg) {
        const old = this._cfg;
        this._cfg = {...cfg};
        if (old.keepDecoration && !cfg.keepDecoration) {
            // Pseudo-maximized windows become really maximized.
            for (const [w, p] of [...this._pseudo]) {
                if (p.kind !== 'max')
                    continue;
                this._pseudo.delete(w);
                this._maximizeFrom(w, p.restore);
            }
        } else if (!old.keepDecoration && cfg.keepDecoration) {
            for (const w of this._windows) {
                if (this._p.eligible(w) && this._p.maxFlags(w) === MAX_BOTH)
                    this._interceptMaximize(w);
            }
        }
        if (this._tilingOn() && !(old.outerH > 0 || old.outerV > 0)) {
            for (const w of this._windows) {
                if (this._p.eligible(w) && this._p.maxFlags(w) === MAX_V)
                    this._tileChanged(w);
            }
        }
        this.workAreasChanged();
    }

    // -----------------------------------------------------------------------
    // Scenic view shortcut

    toggleScenic(w) {
        if (!w || !this._windows.has(w) || !this._p.eligible(w) || !this._p.canMaximize(w))
            return;
        const p = this._pseudo.get(w);

        if (p?.kind === 'scenic') {
            const back = p.back;
            if (!back) {
                this._leave(w);
            } else if (back.kind === 'max' && !this._cfg.keepDecoration) {
                this._pseudo.delete(w); // back to a real maximize
                this._maximizeFrom(w, p.restore);
            } else {
                // back to a gapped pseudo-maximize or pseudo-tile
                p.kind = back.kind;
                p.side = back.side;
                p.back = null;
                this._refit(w);
            }
            return;
        }
        if (p) {
            p.back = {kind: p.kind, side: p.side};
            p.kind = 'scenic';
            this._refit(w);
            return;
        }
        if (this._p.maxFlags(w) === MAX_BOTH) {
            const restore = this._lastNormal.get(w) ?? G.defaultRestore(this._p.workArea(w));
            this._enter(w, {kind: 'scenic', back: {kind: 'max'}}, restore);
        } else {
            // Floating, or partially maximized: restored as a floating window
            // at the same geometry.
            this._enter(w, {kind: 'scenic'}, G.rectOf(this._p.frameRect(w)));
        }
    }

    // -----------------------------------------------------------------------
    // Internals

    _own(w, fn) {
        this._busy.add(w);
        try {
            fn();
        } finally {
            this._busy.delete(w);
        }
    }

    // Tiling is intercepted only with a gap: without one, Mutter's tiling is
    // what we would do anyway (and the tile geometry couldn't tell a fresh
    // tile from one of ours).
    _tilingOn() {
        return this._cfg.outerH > 0 || this._cfg.outerV > 0;
    }

    _target(w, p) {
        const a = G.rectOf(this._p.workArea(w));
        if (p.kind === 'scenic')
            return G.scenicRect(a, this._cfg);
        if (p.kind === 'tile')
            return G.tileRect(a, this._cfg, p.side);
        return G.gapArea(a, this._cfg);
    }

    _fit(w) {
        const p = this._pseudo.get(w);
        if (!p || this._busy.has(w) || this._grabbed.has(w))
            return;
        const t = this._target(w, p);
        const g = this._p.frameRect(w);
        if (G.sameRect(g, t) || G.roundedFrom(g, t) || this._rate.limited(w))
            return;
        this._own(w, () => this._p.moveResize(w, t));
    }

    _refit(w) {
        const p = this._pseudo.get(w);
        if (!p)
            return;
        p.settleUntil = this._p.now() + SETTLE_MS;
        this._fit(w);
    }

    _enter(w, {kind, side, back = null}, restore) {
        const p = {kind, side, restore: G.rectOf(restore), back, settleUntil: 0};
        this._pseudo.set(w, p);
        if (this._p.maxFlags(w) !== 0)
            this._own(w, () => this._p.unmaximize(w));
        this._refit(w);
    }

    _leave(w) {
        const p = this._pseudo.get(w);
        this._pseudo.delete(w);
        if (p)
            this._own(w, () => this._p.moveResize(w, p.restore));
    }

    // Really maximize w so that un-maximizing it later restores `restore`.
    // Mutter saves the current geometry when maximizing, and on Wayland the
    // geometry changes only once the client acknowledged it. So move the
    // window first and maximize once it got there (or after a timeout, for
    // clients that don't take the size).
    _maximizeFrom(w, restore) {
        const r = G.rectOf(restore);
        const g = this._p.frameRect(w);
        if (G.sameRect(g, r) || G.roundedFrom(g, r)) {
            this._own(w, () => this._p.maximize(w));
            return;
        }
        this._maximizeAt.set(w, r);
        this._own(w, () => this._p.moveResize(w, r));
        this._p.timeout(SETTLE_MS, () => {
            if (this._maximizeAt.get(w) === r && this._windows.has(w))
                this._maximizeNow(w);
        });
    }

    _maximizeNow(w) {
        this._maximizeAt.delete(w);
        this._own(w, () => this._p.maximize(w));
    }

    // The window was just maximized (or already was). Take the maximize back
    // and pseudo-maximize it. If it was pseudo-maximized already, treat the
    // maximize as un-maximize (its maximize button showed "not maximized");
    // if it was in scenic view, pseudo-maximize it instead.
    _interceptMaximize(w) {
        if (this._pending.has(w))
            return;
        this._pending.add(w);
        const p = this._pseudo.get(w);
        const dropped = p !== undefined && this._grabbed.has(w); // dragged to the top edge
        const restore = p ? p.restore : this._lastNormal.get(w);
        this._p.later(() => {
            this._pending.delete(w);
            if (!this._windows.has(w) || !this._cfg.keepDecoration ||
                this._p.maxFlags(w) !== MAX_BOTH)
                return;
            if (p && !dropped && this._pseudo.get(w) === p) {
                this._own(w, () => this._p.unmaximize(w));
                if (p.kind !== 'max') {
                    // Scenic view and tiles aren't maximized (the button says
                    // so too): maximize, keeping the original restore geometry.
                    p.kind = 'max';
                    p.side = undefined;
                    p.back = null;
                    this._refit(w);
                } else {
                    this._leave(w);
                }
            } else {
                this._enter(w, {kind: 'max'}, restore ?? G.defaultRestore(this._p.workArea(w)));
            }
        });
    }

    // Mutter tiled the window (it is maximized vertically). Which side shows
    // only once the client took the tile geometry, so remember what the window
    // was when the tile began and decide when the geometry is there.
    _tileChanged(w) {
        let t = this._tiling.get(w);
        if (!t) {
            const p = this._pseudo.get(w);
            t = {
                p,
                dropped: p !== undefined && this._grabbed.has(w), // dragged to a side edge
                restore: p ? p.restore : this._lastNormal.get(w),
            };
            this._tiling.set(w, t);
        }
        const side = G.tileSide(this._p.frameRect(w), this._p.workArea(w));
        if (!side)
            return;
        this._tiling.delete(w);
        this._interceptTile(w, side, t);
    }

    // Take the tile back and pseudo-tile the window. Tiling a window that is
    // pseudo-tiled to the same side already restores it, like Mutter's
    // Super+Left/Right does for tiled windows.
    _interceptTile(w, side, {p, dropped, restore}) {
        if (this._pending.has(w))
            return;
        this._pending.add(w);
        this._p.later(() => {
            this._pending.delete(w);
            if (!this._windows.has(w) || !this._tilingOn() ||
                this._p.maxFlags(w) !== MAX_V)
                return;
            if (p && !dropped && this._pseudo.get(w) === p &&
                p.kind === 'tile' && p.side === side) {
                this._own(w, () => this._p.unmaximize(w));
                this._leave(w);
                return;
            }
            this._enter(w, {kind: 'tile', side},
                restore ?? G.defaultRestore(this._p.workArea(w)));
        });
    }
}
