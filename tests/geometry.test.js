// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';

import * as G from '../extension/geometry.js';

const monitor = {x: 0, y: 0, width: 1920, height: 1080};

test('inset caps margins at a quarter of the area', () => {
    assert.deepEqual(G.inset(monitor, 80, 80), {x: 80, y: 80, width: 1760, height: 920});
    assert.deepEqual(G.inset({x: 0, y: 0, width: 400, height: 400}, 300, 300),
        {x: 100, y: 100, width: 200, height: 200});
    assert.deepEqual(G.inset(monitor, -5, 0), monitor);
});

const workArea = {x: 0, y: 32, width: 1920, height: 1048}; // below the top bar
const cfg = {outerH: 24, outerV: 16, scenicH: 80, scenicV: 80};

test('gapArea and scenicRect measure from the work area', () => {
    assert.deepEqual(G.gapArea(workArea, cfg), {x: 24, y: 48, width: 1872, height: 1016});
    assert.deepEqual(G.scenicRect(workArea, cfg), {x: 80, y: 112, width: 1760, height: 888});
});

test('tileRect splits the gapped area with the left/right gap between the halves', () => {
    const l = G.tileRect(workArea, cfg, 'left');
    const r = G.tileRect(workArea, cfg, 'right');
    assert.deepEqual(l, {x: 24, y: 48, width: 924, height: 1016});
    assert.deepEqual(r, {x: 972, y: 48, width: 924, height: 1016});
    assert.equal(r.x - (l.x + l.width), 24);
    // Odd widths: the halves still fill the gapped area exactly.
    const odd = {...workArea, width: 1921};
    const lo = G.tileRect(odd, cfg, 'left'), ro = G.tileRect(odd, cfg, 'right');
    assert.equal(ro.x + ro.width - lo.x, 1921 - 48);
    assert.equal(ro.x - (lo.x + lo.width), 24);
});

test('tileSide recognizes Mutter\'s tile geometry only', () => {
    assert.equal(G.tileSide({x: 0, y: 32, width: 960, height: 1048}, workArea), 'left');
    assert.equal(G.tileSide({x: 960, y: 32, width: 960, height: 1048}, workArea), 'right');
    // Our own pseudo tiles, a pseudo maximize and a vertical maximize are not.
    assert.equal(G.tileSide(G.tileRect(workArea, cfg, 'left'), workArea), null);
    assert.equal(G.tileSide(G.gapArea(workArea, cfg), workArea), null);
    assert.equal(G.tileSide(workArea, workArea), null);
    assert.equal(G.tileSide({x: 300, y: 32, width: 960, height: 1048}, workArea), null);
    // A window at the left edge that isn't full height yet.
    assert.equal(G.tileSide({x: 0, y: 200, width: 960, height: 600}, workArea), null);
});

test('roundedFrom accepts sizes rounded down by a size increment', () => {
    const r = {x: 10, y: 10, width: 1000, height: 800};
    assert.ok(G.roundedFrom({x: 10, y: 10, width: 993, height: 790}, r));
    assert.ok(!G.roundedFrom({x: 10, y: 10, width: 1001, height: 800}, r));
    assert.ok(!G.roundedFrom({x: 12, y: 10, width: 1000, height: 800}, r));
});

test('RateLimiter', () => {
    let now = 0;
    const rl = new G.RateLimiter(2, 1000, () => now);
    assert.ok(!rl.limited('a'));
    assert.ok(!rl.limited('a'));
    assert.ok(rl.limited('a'));
    assert.ok(!rl.limited('b'));
    now = 1500;
    assert.ok(!rl.limited('a'));
});
