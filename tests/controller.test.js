// SPDX-License-Identifier: MIT
//
// Tests of the window logic against a small Mutter mock. Modeled behavior:
// - maximize()/unmaximize() change the maximize state right away (and notify),
//   the geometry follows when the client acknowledges the configure (async).
// - un-maximize restores the geometry saved at maximize time.
// - a fully maximized window is constrained to the work area, a tiled one to
//   its half.
// - later() runs after the current operation (idle).
// This is not Mutter; check changes in a real session too.

import test from 'node:test';
import assert from 'node:assert/strict';

import {ScenicController, MAX_V, MAX_BOTH, SETTLE_MS} from '../extension/controller.js';
import {sameRect} from '../extension/geometry.js';

const MONITOR = {x: 0, y: 0, width: 1920, height: 1080};
const WORK_AREA = {x: 0, y: 32, width: 1920, height: 1048}; // below the top bar
const GAP = 32;

class World {
    constructor(cfg = {}) {
        this.clock = 0;
        this.queue = [];
        this.timers = [];
        this.area = {...WORK_AREA}; // Mutter's work area
        this.gap = GAP;
        this.moveResizeCalls = 0;
        this.nextId = 1;
        const world = this;
        this.platform = {
            windowId: w => w.id,
            maxFlags: w => w.flags,
            frameRect: w => ({...w.rect}),
            workArea: () => ({...world.area}),
            eligible: w => !w.fullscreen,
            canMaximize: () => true,
            maximize: w => world.maximize(w),
            unmaximize: w => world.unmaximize(w),
            moveResize: (w, r) => {
                world.moveResizeCalls++;
                world.configure(w, w.flags === MAX_BOTH ? world.area
                    : w.flags === MAX_V && w.tile ? world.nativeTile(w.tile) : r);
            },
            later: fn => world.queue.push(fn),
            timeout: (ms, fn) => world.timers.push({at: world.clock + ms, fn}),
            now: () => world.clock,
            log: () => {},
        };
        this.c = new ScenicController(this.platform, {
            outerH: GAP, outerV: GAP, scenicH: 80, scenicV: 80, keepDecoration: true, ...cfg,
        });
    }

    // Where pseudo-maximized windows go: the work area minus the gaps.
    gapped() {
        const b = this.area, g = this.gap;
        return {x: b.x + g, y: b.y + g, width: b.width - 2 * g, height: b.height - 2 * g};
    }

    // Pseudo-tiled halves: the gap at the edges and between the halves.
    tiled(side) {
        const a = this.gapped(), g = this.gap;
        const left = Math.floor((a.width - g) / 2), right = a.width - g - left;
        return side === 'left'
            ? {...a, width: left}
            : {...a, x: a.x + a.width - right, width: right};
    }

    // Mutter's own tile geometry.
    nativeTile(side) {
        const a = this.area, half = a.width / 2;
        return {...a, x: side === 'left' ? a.x : a.x + half, width: half};
    }

    scenic() {
        return {x: this.area.x + 80, y: this.area.y + 80, width: this.area.width - 160, height: this.area.height - 160};
    }

    window(rect, opts = {}) {
        const w = {id: this.nextId++, rect: {...rect}, flags: 0, saved: null, fullscreen: false, ...opts};
        this.c.addWindow(w);
        this.run();
        return w;
    }

    // What the client makes of a requested size.
    adjust(w, r) {
        if (w.fixedSize)
            return {...r, width: w.rect.width, height: w.rect.height};
        if (w.step) {
            return {...r, width: r.width - (r.width % w.step), height: r.height - (r.height % w.step)};
        }
        return {...r};
    }

    configure(w, r) {
        const target = {...r};
        this.queue.push(() => {
            const next = this.adjust(w, target);
            if (sameRect(next, w.rect))
                return;
            w.rect = next;
            this.c.windowChanged(w);
        });
    }

    maximize(w) {
        if (w.flags === MAX_BOTH)
            return;
        if (w.flags === 0)
            w.saved = {...w.rect};
        w.flags = MAX_BOTH;
        w.tile = null;
        this.c.windowChanged(w); // notify::maximized-*
        this.configure(w, this.area);
    }

    unmaximize(w) {
        if (w.flags === 0)
            return;
        w.flags = 0;
        w.tile = null;
        this.c.windowChanged(w);
        if (w.saved)
            this.configure(w, w.saved);
    }

    // The user or the app maximizes / un-maximizes (button, double-click, Super+Up).
    userMaximize(w) {
        if (w.flags === MAX_BOTH)
            this.unmaximize(w);
        else
            this.maximize(w);
        this.run();
    }

    // Mutter's tile: maximized vertically at once, the geometry follows.
    // Like handle_toggle_tiled(), the same side again un-tiles.
    tile(w, side) {
        if (w.flags === MAX_V && w.tile === side) {
            this.unmaximize(w);
            return;
        }
        if (w.flags === 0)
            w.saved = {...w.rect};
        w.flags = MAX_V;
        w.tile = side;
        this.c.windowChanged(w);
        this.configure(w, this.nativeTile(side));
    }

    // Super+Left/Right
    userTile(w, side = 'left') {
        this.tile(w, side);
        this.run();
    }

    // drop: 'top' maximizes, 'left'/'right' tiles. Mutter applies it before
    // the grab ends; the client acknowledges the geometry afterwards.
    drag(w, dx, dy, {drop = null} = {}) {
        this.c.grabBegin(w);
        w.rect = {...w.rect, x: w.rect.x + dx, y: w.rect.y + dy};
        this.c.windowChanged(w);
        if (drop === 'top')
            this.maximize(w);
        else if (drop)
            this.tile(w, drop);
        this.c.grabEnd(w);
        this.run();
    }

    // The extension is disabled and enabled again (GNOME Shell does this to
    // extensions enabled after one that it disables, e.g. when locking).
    restart(windows, {locked = false} = {}) {
        const cfg = this.c.config, saved = this.c.saveState();
        this.c.destroy();
        this.c = new ScenicController(this.platform, cfg, {saved, locked});
        windows.forEach(w => this.c.addWindow(w));
        this.run();
    }

    // The monitor is smaller for a moment while waking up. Mutter shrinks the
    // window before it reports the new work area, and doesn't grow it again.
    wakeUp(w) {
        const area = this.area;
        this.area = {x: 0, y: 32, width: 1280, height: 688};
        w.rect = {...this.area};
        this.c.windowChanged(w);
        this.c.workAreasChanged();
        this.run();
        this.advance(SETTLE_MS * 2);
        this.area = area;
        this.c.windowChanged(w);
        this.c.workAreasChanged();
        this.run();
    }

    shortcut(w) {
        this.c.toggleScenic(w);
        this.run();
    }

    advance(ms) {
        this.clock += ms;
        const due = this.timers.filter(t => t.at <= this.clock);
        this.timers = this.timers.filter(t => t.at > this.clock);
        due.forEach(t => this.queue.push(t.fn));
        this.run();
    }

    run() {
        for (let i = 0; this.queue.length; i++) {
            assert.ok(i < 1000, 'event loop does not settle');
            this.queue.shift()();
            this.clock += 1;
        }
    }
}

const FLOAT = {x: 300, y: 200, width: 900, height: 600};

test('pseudo-maximize: maximizing sizes the window to the gapped area, not maximized', () => {
    const t = new World();
    const w = t.window(FLOAT);
    t.userMaximize(w);
    assert.equal(w.flags, 0);
    assert.deepEqual(w.rect, t.gapped());
    assert.equal(t.c.pseudoKind(w), 'max');
});

test('pseudo-maximize: maximizing again restores the previous geometry', () => {
    const t = new World();
    const w = t.window(FLOAT);
    t.userMaximize(w);
    t.advance(SETTLE_MS * 2);
    t.userMaximize(w);
    assert.equal(w.flags, 0);
    assert.deepEqual(w.rect, FLOAT);
    assert.ok(!t.c.isPseudo(w));
    // ...and once more
    t.userMaximize(w);
    assert.deepEqual(w.rect, t.gapped());
});

test('a window that is maximized when first seen gets a centered restore size', () => {
    const t = new World();
    const w = {rect: {...t.area}, flags: MAX_BOTH, saved: null, fullscreen: false};
    t.c.addWindow(w);
    t.run();
    assert.equal(w.flags, 0);
    assert.equal(t.c.pseudoKind(w), 'max');
    t.advance(SETTLE_MS * 2);
    t.userMaximize(w);
    assert.ok(!t.c.isPseudo(w));
    assert.ok(w.rect.width < t.gapped().width && w.rect.height < t.gapped().height);
});

test('dragging a pseudo-maximized window makes it a normal window', () => {
    const t = new World();
    const w = t.window(FLOAT);
    t.userMaximize(w);
    t.advance(SETTLE_MS * 2);
    t.drag(w, 50, 40);
    assert.ok(!t.c.isPseudo(w));
    // Maximizing now pseudo-maximizes again and restores the dragged geometry.
    t.userMaximize(w);
    assert.equal(t.c.pseudoKind(w), 'max');
    t.advance(SETTLE_MS * 2);
    const dragged = {...t.gapped(), x: t.gapped().x + 50, y: t.gapped().y + 40};
    t.userMaximize(w);
    assert.deepEqual(w.rect, dragged);
});

test('dropping a pseudo-maximized window on the top edge keeps the original restore size', () => {
    const t = new World();
    const w = t.window(FLOAT);
    t.userMaximize(w);
    t.advance(SETTLE_MS * 2);
    t.drag(w, 50, 40, {drop: 'top'});
    assert.equal(t.c.pseudoKind(w), 'max');
    assert.deepEqual(w.rect, t.gapped());
    t.advance(SETTLE_MS * 2);
    t.userMaximize(w);
    assert.deepEqual(w.rect, FLOAT);
});

test('scenic view from a floating window and back', () => {
    const t = new World();
    const w = t.window(FLOAT);
    t.shortcut(w);
    assert.deepEqual(w.rect, t.scenic());
    assert.equal(t.c.pseudoKind(w), 'scenic');
    t.shortcut(w);
    assert.deepEqual(w.rect, FLOAT);
    assert.ok(!t.c.isPseudo(w));
});

test('scenic view from a pseudo-maximized window goes back to maximized', () => {
    const t = new World();
    const w = t.window(FLOAT);
    t.userMaximize(w);
    t.shortcut(w);
    assert.deepEqual(w.rect, t.scenic());
    t.shortcut(w);
    assert.deepEqual(w.rect, t.gapped());
    assert.equal(t.c.pseudoKind(w), 'max');
    t.advance(SETTLE_MS * 2);
    t.userMaximize(w);
    assert.deepEqual(w.rect, FLOAT);
});

test('maximizing a window in scenic view maximizes it, maximizing again restores it', () => {
    const t = new World();
    const w = t.window(FLOAT);
    t.shortcut(w);
    t.advance(SETTLE_MS * 2);
    t.userMaximize(w);
    assert.equal(w.flags, 0);
    assert.deepEqual(w.rect, t.gapped());
    assert.equal(t.c.pseudoKind(w), 'max');
    t.advance(SETTLE_MS * 2);
    t.userMaximize(w);
    assert.deepEqual(w.rect, FLOAT);
    assert.ok(!t.c.isPseudo(w));
});

test('maximize, scenic view, maximize: maximized again, then the original size', () => {
    const t = new World();
    const w = t.window(FLOAT);
    t.userMaximize(w);
    t.shortcut(w);
    assert.deepEqual(w.rect, t.scenic());
    t.advance(SETTLE_MS * 2);
    t.userMaximize(w);
    assert.deepEqual(w.rect, t.gapped());
    assert.equal(t.c.pseudoKind(w), 'max');
    // The shortcut toggles scenic view from there as usual.
    t.shortcut(w);
    assert.deepEqual(w.rect, t.scenic());
    t.shortcut(w);
    assert.deepEqual(w.rect, t.gapped());
    t.advance(SETTLE_MS * 2);
    t.userMaximize(w);
    assert.deepEqual(w.rect, FLOAT);
    assert.ok(!t.c.isPseudo(w));
});

test('real maximize mode: maximize is left to Mutter, without gaps', () => {
    const t = new World({keepDecoration: false});
    const w = t.window(FLOAT);
    t.userMaximize(w);
    assert.equal(w.flags, MAX_BOTH);
    assert.deepEqual(w.rect, t.area);
    assert.equal(t.moveResizeCalls, 0);
});

test('real maximize mode: scenic view and back to a real maximize that restores the original size', () => {
    const t = new World({keepDecoration: false});
    const w = t.window(FLOAT);
    t.userMaximize(w);
    t.shortcut(w);
    assert.equal(w.flags, 0);
    assert.deepEqual(w.rect, t.scenic());
    t.shortcut(w);
    assert.equal(w.flags, MAX_BOTH);
    assert.deepEqual(w.rect, t.area);
    t.userMaximize(w); // un-maximize
    assert.deepEqual(w.rect, FLOAT);
});

test('work area changes refit pseudo windows', () => {
    const t = new World();
    const w = t.window(FLOAT);
    t.userMaximize(w);
    t.advance(SETTLE_MS * 2);
    t.area = {x: 0, y: 48, width: 1920, height: 1032}; // taller top bar
    t.c.workAreasChanged();
    t.run();
    assert.deepEqual(w.rect, t.gapped());
    t.gap = 10;
    t.c.setConfig({...t.c.config, outerH: 10, outerV: 10});
    t.run();
    assert.deepEqual(w.rect, t.gapped());
});

test('an app resizing a pseudo window after it settled makes it a normal window', () => {
    const t = new World();
    const w = t.window(FLOAT);
    t.userMaximize(w);
    t.advance(SETTLE_MS * 2);
    t.configure(w, {...w.rect, width: 700});
    t.run();
    assert.ok(!t.c.isPseudo(w));
    assert.equal(w.rect.width, 700);
});

test('size-increment clients are accepted a few pixels short', () => {
    const t = new World();
    const w = t.window({x: 300, y: 200, width: 800, height: 600}, {step: 20});
    t.userMaximize(w);
    t.advance(SETTLE_MS * 2);
    const a = t.gapped();
    assert.deepEqual(w.rect, {x: a.x, y: a.y, width: a.width - (a.width % 20), height: a.height - (a.height % 20)});
    assert.ok(t.moveResizeCalls <= 3, `moveResize called ${t.moveResizeCalls} times`);
    assert.equal(t.c.pseudoKind(w), 'max');
});

test('clients that refuse the size are not fought endlessly', () => {
    const t = new World();
    const w = t.window(FLOAT, {fixedSize: true});
    t.shortcut(w);
    assert.ok(t.moveResizeCalls <= 4, `moveResize called ${t.moveResizeCalls} times`);
});

test('switching keep-decoration off turns pseudo-maximized windows into real ones', () => {
    const t = new World();
    const w = t.window(FLOAT);
    t.userMaximize(w);
    t.c.setConfig({...t.c.config, keepDecoration: false});
    t.run();
    assert.equal(w.flags, MAX_BOTH);
    assert.ok(!t.c.isPseudo(w));
    t.userMaximize(w);
    assert.deepEqual(w.rect, FLOAT);
});

test('switching keep-decoration on turns maximized windows into pseudo ones', () => {
    const t = new World({keepDecoration: false});
    const w = t.window(FLOAT);
    t.userMaximize(w);
    t.c.setConfig({...t.c.config, keepDecoration: true});
    t.run();
    assert.equal(w.flags, 0);
    assert.equal(t.c.pseudoKind(w), 'max');
    t.advance(SETTLE_MS * 2);
    t.userMaximize(w);
    assert.deepEqual(w.rect, FLOAT);
});

test('removed windows are forgotten, queued work for them is dropped', () => {
    const t = new World();
    const w = t.window(FLOAT);
    t.maximize(w);
    t.c.removeWindow(w);
    t.run();
    assert.ok(!t.c.isPseudo(w));
    assert.equal(w.flags, MAX_BOTH);
});

test('fullscreen windows are left alone', () => {
    const t = new World();
    const w = t.window(FLOAT);
    w.fullscreen = true;
    t.shortcut(w);
    t.userMaximize(w);
    assert.ok(!t.c.isPseudo(w));
});

test('real maximize from a window that refuses the restore size still happens after a timeout', () => {
    const t = new World({keepDecoration: false});
    const w = t.window(FLOAT);
    t.userMaximize(w);
    t.shortcut(w);
    w.fixedSize = true; // from now on the client keeps its size
    t.shortcut(w);
    assert.equal(w.flags, 0);
    t.advance(SETTLE_MS + 1);
    assert.equal(w.flags, MAX_BOTH);
});

test('pseudo-tile: Super+Left sizes the window to the gapped left half, not tiled', () => {
    const t = new World();
    const w = t.window(FLOAT);
    t.userTile(w, 'left');
    assert.equal(w.flags, 0);
    assert.deepEqual(w.rect, t.tiled('left'));
    assert.equal(t.c.pseudoKind(w), 'tile');
    t.advance(SETTLE_MS * 2);
    assert.deepEqual(w.rect, t.tiled('left'));
});

test('pseudo-tile: the two halves keep the gap between them', () => {
    const t = new World();
    const a = t.window(FLOAT);
    const b = t.window({...FLOAT, x: 500});
    t.userTile(a, 'left');
    t.userTile(b, 'right');
    assert.equal(b.rect.x - (a.rect.x + a.rect.width), GAP);
    assert.equal(b.rect.x + b.rect.width, t.gapped().x + t.gapped().width);
});

test('pseudo-tile: the same side again restores the previous geometry, like Mutter', () => {
    const t = new World();
    const w = t.window(FLOAT);
    t.userTile(w, 'left');
    t.advance(SETTLE_MS * 2);
    t.userTile(w, 'left');
    assert.equal(w.flags, 0);
    assert.deepEqual(w.rect, FLOAT);
    assert.ok(!t.c.isPseudo(w));
});

test('pseudo-tile: the other side moves it there and keeps the restore geometry', () => {
    const t = new World();
    const w = t.window(FLOAT);
    t.userTile(w, 'left');
    t.advance(SETTLE_MS * 2);
    t.userTile(w, 'right');
    assert.deepEqual(w.rect, t.tiled('right'));
    t.advance(SETTLE_MS * 2);
    t.userTile(w, 'right');
    assert.deepEqual(w.rect, FLOAT);
});

test('pseudo-tile: maximizing a tiled window maximizes it, then restores the original size', () => {
    const t = new World();
    const w = t.window(FLOAT);
    t.userTile(w, 'right');
    t.advance(SETTLE_MS * 2);
    t.userMaximize(w);
    assert.equal(t.c.pseudoKind(w), 'max');
    assert.deepEqual(w.rect, t.gapped());
    t.advance(SETTLE_MS * 2);
    t.userMaximize(w);
    assert.deepEqual(w.rect, FLOAT);
});

test('pseudo-tile: tiling a pseudo-maximized window keeps the original restore size', () => {
    const t = new World();
    const w = t.window(FLOAT);
    t.userMaximize(w);
    t.advance(SETTLE_MS * 2);
    t.userTile(w, 'left');
    assert.equal(t.c.pseudoKind(w), 'tile');
    assert.deepEqual(w.rect, t.tiled('left'));
    t.advance(SETTLE_MS * 2);
    t.userTile(w, 'left');
    assert.deepEqual(w.rect, FLOAT);
});

test('pseudo-tile: dropping a window on a side edge tiles it with gaps', () => {
    const t = new World();
    const w = t.window(FLOAT);
    t.drag(w, -200, 0, {drop: 'left'});
    assert.equal(t.c.pseudoKind(w), 'tile');
    assert.deepEqual(w.rect, t.tiled('left'));
    // The restore geometry is where the window was dragged from.
    t.advance(SETTLE_MS * 2);
    t.userTile(w, 'left');
    assert.deepEqual(w.rect, {...FLOAT, x: FLOAT.x - 200});
});

test('pseudo-tile: dropping a pseudo-tiled window on the same edge tiles it again', () => {
    const t = new World();
    const w = t.window(FLOAT);
    t.userTile(w, 'left');
    t.advance(SETTLE_MS * 2);
    t.drag(w, 100, 50, {drop: 'left'});
    assert.equal(t.c.pseudoKind(w), 'tile');
    assert.deepEqual(w.rect, t.tiled('left'));
    t.advance(SETTLE_MS * 2);
    t.userTile(w, 'left');
    assert.deepEqual(w.rect, FLOAT);
});

test('pseudo-tile: dragging a pseudo-tiled window away makes it a normal window', () => {
    const t = new World();
    const w = t.window(FLOAT);
    t.userTile(w, 'left');
    t.advance(SETTLE_MS * 2);
    t.drag(w, 100, 50);
    assert.ok(!t.c.isPseudo(w));
});

test('pseudo-tile: works in real maximize mode too', () => {
    const t = new World({keepDecoration: false});
    const w = t.window(FLOAT);
    t.userTile(w, 'left');
    assert.equal(w.flags, 0);
    assert.deepEqual(w.rect, t.tiled('left'));
});

test('without gaps, tiling is left to Mutter', () => {
    const t = new World({outerH: 0, outerV: 0});
    t.gap = 0;
    const w = t.window(FLOAT);
    t.userTile(w, 'left');
    assert.equal(w.flags, MAX_V);
    assert.deepEqual(w.rect, t.nativeTile('left'));
    assert.ok(!t.c.isPseudo(w));
    // Setting a gap picks up the tiled window.
    t.gap = GAP;
    t.c.setConfig({...t.c.config, outerH: GAP, outerV: GAP});
    t.run();
    assert.equal(w.flags, 0);
    assert.deepEqual(w.rect, t.tiled('left'));
});

test('a window that is tiled when first seen is pseudo-tiled', () => {
    const t = new World();
    const w = {rect: t.nativeTile('right'), flags: MAX_V, tile: 'right', saved: null, fullscreen: false};
    t.c.addWindow(w);
    t.run();
    assert.equal(w.flags, 0);
    assert.deepEqual(w.rect, t.tiled('right'));
});

test('scenic view from a pseudo-tiled window goes back to the tile', () => {
    const t = new World();
    const w = t.window(FLOAT);
    t.userTile(w, 'left');
    t.shortcut(w);
    assert.deepEqual(w.rect, t.scenic());
    t.shortcut(w);
    assert.deepEqual(w.rect, t.tiled('left'));
    assert.equal(t.c.pseudoKind(w), 'tile');
    t.advance(SETTLE_MS * 2);
    t.userTile(w, 'left');
    assert.deepEqual(w.rect, FLOAT);
});

test('only vertically maximized (not at an edge) is not a tile', () => {
    const t = new World();
    const w = t.window(FLOAT);
    w.flags = MAX_V;
    t.c.windowChanged(w);
    t.configure(w, {...FLOAT, y: t.area.y, height: t.area.height});
    t.run();
    assert.equal(w.flags, MAX_V);
    assert.ok(!t.c.isPseudo(w));
});

test('lock and wake-up: scenic, maximized and tiled windows keep size and state', () => {
    for (const restart of [false, true]) {
        for (const [enter, expected, kind] of [
            [(t, w) => t.shortcut(w), t => t.scenic(), 'scenic'],
            [(t, w) => t.userMaximize(w), t => t.gapped(), 'max'],
            [(t, w) => t.userTile(w, 'right'), t => t.tiled('right'), 'tile'],
        ]) {
            const t = new World();
            const w = t.window(FLOAT);
            enter(t, w);
            t.advance(SETTLE_MS * 2);
            t.c.setLocked(true);
            if (restart)
                t.restart([w], {locked: true});
            t.wakeUp(w);
            t.c.setLocked(false);
            t.run();
            assert.equal(t.c.pseudoKind(w), kind);
            assert.deepEqual(w.rect, expected(t));
            t.advance(SETTLE_MS * 2);
            enter(t, w); // the same action again goes back
            assert.deepEqual(w.rect, FLOAT);
        }
    }
});

test('locked: a window resized without a work area change is fitted again on unlock', () => {
    const t = new World();
    const w = t.window(FLOAT);
    t.shortcut(w);
    t.advance(SETTLE_MS * 2);
    t.c.setLocked(true);
    t.configure(w, {x: 0, y: 32, width: 1280, height: 688});
    t.run();
    t.c.setLocked(false);
    t.run();
    assert.deepEqual(w.rect, t.scenic());
});

test('restart: a window maximized meanwhile keeps its original restore size', () => {
    const t = new World();
    const w = t.window(FLOAT);
    t.shortcut(w);
    t.advance(SETTLE_MS * 2);
    const saved = t.c.saveState(), cfg = t.c.config;
    t.c.destroy();
    t.maximize(w);
    t.run();
    t.c = new ScenicController(t.platform, cfg, {saved});
    t.c.addWindow(w);
    t.run();
    assert.equal(t.c.pseudoKind(w), 'max');
    t.advance(SETTLE_MS * 2);
    t.userMaximize(w);
    assert.deepEqual(w.rect, FLOAT);
});

test('after unlocking, resizing a pseudo window makes it a normal window again', () => {
    const t = new World();
    const w = t.window(FLOAT);
    t.shortcut(w);
    t.c.setLocked(true);
    t.c.setLocked(false);
    t.advance(SETTLE_MS * 2);
    t.configure(w, {...w.rect, width: 700});
    t.run();
    assert.ok(!t.c.isPseudo(w));
});
