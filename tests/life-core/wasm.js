// WASM-Kern gegen die JS-Schleife: gleiche Welt, gleiche Regel, gleicher Zufall, Generation fuer Generation bitgleich.
// Aufruf: node tests/life-core/wasm.js [Durchlaeufe]
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const LC = require('../../tools/life-core.js');
const bytes = fs.readFileSync(process.env.KERNEL_WASM || path.join(__dirname, '../../tools/wasm/life-kernel.wasm'));

function seeded(seed) {
    let a = seed >>> 0;
    return () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const pick = (r, list) => list[Math.floor(r() * list.length)];

function world(r, ox, oy) {
    const s = new LC.CellStore();
    const kind = Math.floor(r() * 3), n = 20 + Math.floor(r() * 400), span = pick(r, [8, 40, 100]);
    for (let i = 0; i < n; i++) s.add(ox + Math.floor(r() * span) - (kind === 2 ? 0 : 3), oy + Math.floor(r() * span));
    if (kind === 1) for (let x = 0; x < 70; x++) { s.add(ox + x, oy + 31); s.add(ox + x, oy + 32); }
    return s;
}

function run(seed, useWasm) {
    const r = seeded(seed);
    const ox = pick(r, [0, -50, 31, 1e9, -1e9 - 17, 123456789]), oy = pick(r, [0, -33, 1e9, -777777777]);
    const cfg = {
        birthCount: pick(r, [3, 3, 0, 1, 2, 4, 5, 8, 2.5]),
        survivalMin: pick(r, [2, 2, 0, 1, 3]), survivalMax: pick(r, [3, 3, 8, 4, 5, 0]),
        spontaneousLife: pick(r, [0, 0, 0.001, 0.05, 0.5, 1]), randomDeath: pick(r, [0, 0, 0.01, 0.3, 1])
    };
    const hashed = r() < 0.7;
    const seedH = Math.floor(r() * 4294967296), prng = seeded(seed ^ 0xABCDEF);
    const view = { x: ox - 10, y: oy - 10, cols: pick(r, [40, 100, 300]), rows: pick(r, [30, 80, 200]) };
    let store = world(r, ox, oy);
    if (useWasm) LC.useWasm(bytes); else LC.noWasm();
    const snaps = [];
    for (let g = 0; g < 6; g++) {
        const rng = hashed ? LC.hashRng(seedH, g) : prng;
        store = LC.step(store, cfg, view, rng);
        const sn = store.snapshot();
        snaps.push({ keys: Array.from(sn.keys), data: Array.from(sn.data), count: sn.count });
    }
    LC.noWasm();
    return { snaps, cfg, hashed };
}

const N = +(process.argv[2] || 300);
let withCells = 0;
for (let seed = 1; seed <= N; seed++) {
    const a = run(seed, false), b = run(seed, true);
    try { assert.deepStrictEqual(b.snaps, a.snaps); } catch (e) {
        console.error('Abweichung bei Seed', seed, JSON.stringify(a.cfg), a.hashed); throw e;
    }
    if (a.snaps[5].count > 0) withCells++;
}
assert(withCells > N / 4, 'zu wenige Durchlaeufe mit lebenden Zellen: ' + withCells);
console.log('ok wasm bitgleich zu JS,', N, 'Durchlaeufe,', withCells, 'mit Leben am Ende');
