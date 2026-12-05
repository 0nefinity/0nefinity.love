// Hyperspeed: Generation N ueber Spruenge verschiedener Weite == Generation fuer Generation (Referenz),
// und der Generationszaehler bleibt ueber 2^53 exakt (addGen/lowGen).
// Aufruf: node tests/hashlife/hyper.js
const assert = require('assert');
const LC = require('../../tools/life-core.js');
const { HashLife } = require('../../tools/hashlife.js');

const conway = { birthCount: 3, survivalMin: 2, survivalMax: 3, spontaneousLife: 0, randomDeath: 0 };
const rpent = [[1, 0], [2, 0], [0, 1], [1, 1], [1, 2]];
function load(pts) {
    const st = new LC.CellStore(); for (const [x, y] of pts) st.add(x, y);
    const s = st.snapshot(); const h = new HashLife(conway); h.loadTiles(s.keys, s.data); return h;
}
const cellsOf = (h) => LC.CellStore.fromSnapshot(h.allTiles()).cells().map(c => c.join(',')).sort();

// 1) Referenz: 512 Einzelschritte; Spruenge 2^9, 2^8+2^7+..., gemischt: alle landen auf derselben Welt
const ref = load(rpent); for (let i = 0; i < 512; i++) ref.step(0);
const refCells = cellsOf(ref);
for (const plan of [[9], [8, 8], [7, 7, 7, 7], [0, 1, 2, 3, 4, 5, 6, 7, 8, 0], [5, 5, 6, 7, 8, 0, 1, 2, 3, 4]]) {
    const total = plan.reduce((a, k) => a + 2 ** k, 0);
    if (total !== 512 && !(plan.length === 10)) continue;
    const h = load(rpent); let g = 0; for (const k of plan) { h.step(k); g += 2 ** k; }
    const r = load(rpent); for (let i = 0; i < g; i++) r.step(0);
    assert.deepStrictEqual(cellsOf(h), cellsOf(r), 'Sprungplan ' + plan);
}
assert.strictEqual(cellsOf(ref).length, ref.population);

// 2) Zaehler exakt ueber 2^53
const M = Number.MAX_SAFE_INTEGER;
assert.strictEqual(LC.addGen(5, 7), 12);
assert.strictEqual(typeof LC.addGen(M - 1, 1), 'number');
const over = LC.addGen(M, 1);
assert.strictEqual(typeof over, 'bigint'); assert.strictEqual(over, 2n ** 53n);
assert.strictEqual(LC.addGen(over, 2 ** 40), 2n ** 53n + 2n ** 40n);
let g = M; for (let i = 0; i < 5; i++) g = LC.addGen(g, 2 ** 51);
assert.strictEqual(g, BigInt(M) + 5n * 2n ** 51n);
assert.strictEqual(LC.lowGen(2n ** 53n + 5n), 5);
assert.strictEqual(LC.lowGen(2 ** 32 + 9), 9);
assert.strictEqual(LC.lowGen(7), 7);

// 3) grosser Sprung am Stueck (2^20) bricht nicht und aendert die Welt wie erwartet: Glider wandert 2^18 Zellen
const gl = load([[1, 0], [2, 1], [0, 2], [1, 2], [2, 2]]); gl.step(20);
const c = cellsOf(gl).map(s => s.split(',').map(Number));
assert.strictEqual(c.length, 5);
assert.strictEqual(Math.min(...c.map(p => p[0])), 2 ** 18);
console.log('hashlife/hyper: ok');
