// Determinismus von game0f1ife: jeder Rechenweg und jeder Wechsel mitten im Lauf gegen eine naive Referenz
// (tests/determinismus/referenz.js), Generation fuer Generation, Bit fuer Bit (Summe ueber alle Zellen).
// Aufruf: node tests/determinismus/run.js [--lang]
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const LC = require('../../tools/life-core.js');
const { HashLife } = require('../../tools/hashlife.js');
const R = require('./referenz.js');

const LANG = process.argv.includes('--lang');
const WASM = fs.readFileSync(path.join(__dirname, '../../tools/wasm/life-kernel.wasm'));
const SEED = 0xC0FFEE11;

function lcg(seed) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); }
function parse(txt) { return txt.trim().split('\n').flatMap((l, y) => [...l].map((c, x) => c === 'O' ? [x, y] : null).filter(Boolean)); }
const P = {
    blinker: [[0, 0], [1, 0], [2, 0]],
    glider: [[1, 0], [2, 1], [0, 2], [1, 2], [2, 2]],
    rpent: [[1, 0], [2, 0], [0, 1], [1, 1], [1, 2]],
    gun: parse(`
........................O...........
......................O.O...........
............OO......OO............OO
...........O...O....OO............OO
OO........O.....O...OO..............
OO........O...O.OO....O.O...........
..........O.....O.......O...........
...........O...O....................
............OO......................`),
    pulsar: parse(`
..OOO...OOO..
.............
O....O.O....O
O....O.O....O
O....O.O....O
..OOO...OOO..
.............
..OOO...OOO..
O....O.O....O
O....O.O....O
O....O.O....O
.............
..OOO...OOO..`),
    pentadecathlon: parse(`
..O....O..
OO.OOOO.OO
..O....O..`),
};
function soup(seed, w, h, density, ox = 0, oy = 0) {
    const r = lcg(seed), out = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (r() < density) out.push([x + ox, y + oy]);
    return out;
}
const shift = (pts, dx, dy) => pts.map(([x, y]) => [x + dx, y + dy]);

// --- Pruefsumme: unabhaengig von der Reihenfolge, ueber Zellkoordinaten bis 2^52 ---
function fold(x) { const hi = Math.floor(x / 4294967296), lo = x - hi * 4294967296; return LC.mix((LC.mix(lo >>> 0) + hi + 0x55) >>> 0); }
function cellHash(x, y) { return LC.mix((fold(x) ^ Math.imul(fold(y), 0x9E3779B1)) >>> 0); }
function sumOf(cells) {
    let a = 0, b = 0, n = 0;
    for (const [x, y] of cells) { const h = cellHash(x, y); a = (a + h) >>> 0; b ^= LC.mix(h + 1); n++; }
    return n + ':' + a + ':' + (b >>> 0);
}

const isRandom = (cfg) => cfg.spontaneousLife > 0 || cfg.randomDeath > 0;
// --- Referenz ---
class Ref {
    constructor(cells, cfg, vp, gens, seed) {
        this.cfg = cfg; this.vp = vp; this.seed = seed; this.gen = 0;
        // deterministisch: unendliches Feld (Abweichung + Hintergrundbit, auch Birth 0); Zufall: Altmodell mit Fenster
        this.inf = !isRandom(cfg); this.bg = 0;
        const dense = cells.length > 3000;
        this.dense = dense;
        if (dense) {
            let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
            for (const [x, y] of cells) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
            for (const [a, b] of [[vp.x, vp.y], [vp.x + vp.cols, vp.y + vp.rows]]) { x0 = Math.min(x0, a); x1 = Math.max(x1, a); y0 = Math.min(y0, b); y1 = Math.max(y1, b); }
            const m = gens + 70;
            x0 -= m; y0 -= m; x1 += m; y1 += m;
            this.g = R.denseFrom(cells, x0, y0, x1 - x0 + 1, y1 - y0 + 1);
        } else this.s = new Set(cells.map(([x, y]) => R.K(x, y)));
    }
    step() {
        if (this.inf) {
            if (this.dense) { const r = R.stepInfDense(this.g, this.bg, this.cfg); this.g = r.g; this.bg = r.bg; }
            else { const r = R.stepInfSparse(this.s, this.bg, this.cfg); this.s = r.dev; this.bg = r.bg; }
        } else if (this.dense) this.g = R.stepDense(this.g, this.cfg, this.vp, this.seed, this.gen);
        else this.s = R.stepSparse(this.s, this.cfg, this.vp, this.seed, this.gen);
        this.gen++;
    }
    cells() { return this.dense ? R.denseCells(this.g) : [...this.s].map((k) => k.split(',').map(Number)); }
    sig() { return sumOf(this.cells()) + '|' + this.bg; }
}

// --- Rechenwege ---
function stepStore(store, cfg, vp, gen, kind, inv = 0) {
    cfg = withInv(cfg, inv);
    const rng = LC.hashRng(SEED, gen);
    if (kind === 'wasm') LC.useWasm(WASM); else LC.noWasm();
    return LC.step(store, cfg, vp, rng);
}
// Hintergrundbit nach einem Schritt (Zufall: Abweichungsdarstellung gilt nicht, Hintergrund bleibt 0)
const nextInv = (cfg, inv) => isRandom(cfg) ? 0 : LC.derive(LC.ruleOf(cfg), inv).next;
const withInv = (cfg, inv) => ({ ...cfg, bgInv: inv });
// Wie game0f1ife-worker.js: Quiet.prepare, stepRows, Quiet.commit, sprinkle
function stepQuiet(store, cfg, vp, gen, quiet, inv = 0) {
    cfg = withInv(cfg, inv);
    const snap = store.normalized();
    const win = LC.windowFor(cfg, vp, LC.VOID_TILE_LIMIT);
    const qin = quiet.prepare(snap, cfg);
    const rng = LC.hashRng(SEED, gen);
    const res = LC.stepRows(snap.keys, snap.data, cfg, win, -Infinity, Infinity, rng, qin);
    if (qin !== null) quiet.commit(snap, res);
    const sp = LC.sprinkle(res, vp, cfg.spontaneousLife, LC.SPRINKLE_LIMIT, rng.hashed ? LC.hashStream(rng) : rng);
    return LC.CellStore.fromSnapshot(sp.snap);
}
// Streifen wie parallelRows: n Streifen nach Kachelzeilen, jeder mit seinem Rand, concatRows
function stepStrips(store, cfg, vp, gen, parts, inv = 0) {
    cfg = withInv(cfg, inv);
    const snap = store.normalized();
    const win = LC.windowFor(cfg, vp, LC.VOID_TILE_LIMIT);
    const rng = LC.hashRng(SEED, gen);
    const n = snap.keys.length / 2;
    const rows = [...new Set([...Array(n).keys()].map((i) => snap.keys[i * 2]).concat(win ? Array.from({ length: win.y1 - win.y0 + 1 }, (_, i) => win.y0 + i) : []))].sort((a, b) => a - b);
    const per = Math.max(1, Math.ceil(rows.length / parts));
    const strips = [];
    for (let i = 0; i < rows.length; i += per) strips.push({ tyA: i === 0 ? -Infinity : rows[i], tyB: i + per >= rows.length ? Infinity : rows[i + per] - 1 });
    const results = strips.map((s) => {
        const i0 = s.tyA === -Infinity ? 0 : LC.lowerBound(snap.keys, s.tyA - 1, -Infinity);
        const i1 = s.tyB === Infinity ? n : LC.lowerBound(snap.keys, s.tyB + 2, -Infinity);
        return LC.stepRows(snap.keys.slice(i0 * 2, i1 * 2), snap.data.slice(i0 * 32, i1 * 32), cfg, win, s.tyA, s.tyB, rng);
    });
    const res = LC.concatRows(results, false);
    const sp = LC.sprinkle(res, vp, cfg.spontaneousLife, LC.SPRINKLE_LIMIT, LC.hashStream(rng));
    return LC.CellStore.fromSnapshot(sp.snap);
}

// Eine Welt, die ihren Rechenweg wechseln kann. plan(gen) gibt die Art der Generation: js | wasm | quiet | strips | hash
class World {
    constructor(cells, cfg, vp) {
        this.cfg = cfg; this.vp = vp;
        this.store = new LC.CellStore();
        for (const [x, y] of cells) this.store.add(x, y);
        this.hl = null; this.quiet = new LC.Quiet(); this.where = 'store';
        this.inv = 0;   // Hintergrundbit der echten Welt (Speicher = Abweichung)
    }
    // HashLife rechnet deterministisch bei gleichbleibendem oder wechselndem Hintergrund, nicht im Uebergang
    hashable() {
        if (isRandom(this.cfg)) return false;
        const r = LC.ruleOf(this.cfg);
        return LC.steadyInv(r, this.inv) || (LC.derive(r, 0).next === 1 && LC.derive(r, 1).next === 0);
    }
    sig() { return sumOf(this.cells()) + '|' + this.inv; }
    toStore() {
        if (this.where === 'hash') { this.store = LC.CellStore.fromSnapshot(this.hl.allTiles()); this.where = 'store'; }
    }
    step(gen, kind) {
        if (kind === 'hash') {
            if (this.where !== 'hash') {
                const s = this.store.snapshot();
                this.hl = new HashLife(withInv(this.cfg, this.inv)); this.hl.loadTiles(s.keys, s.data); this.where = 'hash';
            }
            this.hl.step(0);
            this.inv = this.hl.inv;
            return;
        }
        this.toStore();
        if (kind === 'quiet') this.store = stepQuiet(this.store, this.cfg, this.vp, gen, this.quiet, this.inv);
        else if (kind === 'strips') this.store = stepStrips(this.store, this.cfg, this.vp, gen, 3, this.inv);
        else this.store = stepStore(this.store, this.cfg, this.vp, gen, kind, this.inv);
        this.inv = nextInv(this.cfg, this.inv);
    }
    cells() { this.toStore(); return this.store.cells(); }
    // Griff von aussen (Zeichnen): Zelle umschalten
    toggle(x, y) { this.toStore(); this.hl = null; this.store.has(x, y) ? this.store.delete(x, y) : this.store.add(x, y); this.quiet.reset(); }
}

const SCHEDULES = {
    js: () => 'js', wasm: () => 'wasm', strips: () => 'strips',
    quiet: () => 'quiet',
    hash: () => 'hash',
    mixed: (g) => ['js', 'wasm', 'quiet', 'strips', 'hash', 'hash', 'wasm', 'js', 'quiet', 'quiet', 'strips', 'hash'][g % 12],
    wechsel: (g) => ['hash', 'js', 'hash', 'wasm', 'strips', 'quiet'][Math.floor(g / 3) % 6],
};

let checks = 0, fails = 0;
function fail(msg) { fails++; console.log('FAIL ' + msg); }

// Ein Fall: alle Zeitplaene gegen die Referenz, Pruefsumme nach jeder Generation
function runCase(name, cells, cfg, vp, gens, plans) {
    const det = !isRandom(cfg);
    const ref = new Ref(cells, cfg, vp, gens, SEED);
    const refSums = [ref.sig()];
    for (let g = 0; g < gens; g++) { ref.step(); refSums.push(ref.sig()); }
    for (const pn of plans) {
        if ((pn === 'quiet' || pn === 'hash' || pn === 'mixed' || pn === 'wechsel') && !det) { if (pn !== 'mixed' && pn !== 'wechsel') continue; }
        const w = new World(cells, cfg, vp);
        const sched = SCHEDULES[pn];
        let bad = null;
        for (let g = 0; g < gens && bad === null; g++) {
            let kind = sched(g);
            if ((kind === 'hash' || kind === 'quiet') && !w.hashable()) kind = g % 2 ? 'wasm' : 'js';
            w.step(g, kind);
            const got = w.sig();
            checks++;
            if (got !== refSums[g + 1]) bad = { g: g + 1, kind, got, want: refSums[g + 1] };
        }
        if (bad) fail(`${name} [${pn}] Generation ${bad.g} (${bad.kind}): ${bad.got} != Referenz ${bad.want}`);
    }
}

const base = { birthCount: 3, survivalMin: 2, survivalMax: 3, spontaneousLife: 0, randomDeath: 0 };
const vp0 = { x: -40, y: -40, cols: 100, rows: 100 };
const ALL = ['js', 'wasm', 'strips', 'quiet', 'hash', 'mixed', 'wechsel'];
const t0 = Date.now();
const G = LANG ? 3 : 1;

// 1. Muster an Kachelkanten und Ecken, Wechsel mitten im Lauf
for (const [pn, pat] of Object.entries(P)) {
    for (const [dx, dy] of [[0, 0], [29, 0], [30, 30], [31, 31], [-3, -3], [-32, 29], [61, -35], [14, 13]]) {
        runCase(`${pn}@${dx},${dy}`, shift(pat, dx, dy), base, vp0, 40 * G, ALL);
    }
}
runCase('gun', P.gun, base, vp0, 120 * G, ALL);
runCase('gun@Kachelnaht', shift(P.gun, 23, 25), base, vp0, 100 * G, ALL);
runCase('glider ueber Kachelgrenzen', shift(P.glider, 5, 5), base, vp0, 200 * G, ALL);
// 2. Weit draussen: 2^40 positiv und negativ, am Kachelrand, ueber Vorzeichengrenze
for (const [ox, oy] of [[2 ** 40, 2 ** 40], [-(2 ** 40), -(2 ** 40) + 3], [2 ** 40 + 31, -(2 ** 40) - 1], [-1, -1], [2 ** 45, 7]]) {
    runCase(`glider@${ox},${oy}`, shift(P.glider, ox, oy), base, { x: ox - 10, y: oy - 10, cols: 64, rows: 64 }, 60, ALL);
    runCase(`rpent@${ox},${oy}`, shift(P.rpent, ox, oy), base, { x: 0, y: 0, cols: 64, rows: 64 }, 80, ALL);
}
// weit auseinanderliegende Muster in einer Welt
runCase('weit auseinander', [...P.glider, ...shift(P.blinker, 2 ** 40, 0), ...shift(P.rpent, -(2 ** 40), 2 ** 38), ...shift(P.glider, 1000, -1000)], base, vp0, 80 * G, ALL);
// 3. Dichte Suppen
for (const [w, d, g] of [[512, 0.3, 12], [512, 0.12, 25], [1024, 0.25, 6], ...(LANG ? [[2048, 0.3, 4]] : [])]) {
    runCase(`Suppe ${w}`, soup(w, w, w, d, -(w >> 1), -(w >> 1)), base, { x: -(w >> 1), y: -(w >> 1), cols: 200, rows: 200 }, g, ['js', 'wasm', 'strips', 'quiet', 'hash', 'mixed']);
}
// 4. Alle Regeln, auch Birth 0, nicht ganzzahlige Grenzen
const RULES = [[3, 2, 3], [0, 2, 3], [0, 0, 8], [0, 0, 0], [1, 0, 8], [2, 1, 2], [8, 0, 8], [4, 3, 5], [3, 1.5, 3.5], [2.5, 2, 3], [6, 2, 3], [3, 0, 0], [3, 8, 8], [0, 8, 8], [0, 3, 8], [0, 1, 2], [0, 0, 7], [0, 5, 8]];
for (const [b, lo, hi] of RULES) {
    const cfg = { ...base, birthCount: b, survivalMin: lo, survivalMax: hi };
    const vps = { x: -20, y: -20, cols: 64, rows: 64 };
    runCase(`Regel B${b} S${lo}-${hi} Suppe`, soup(b * 7 + 1, 48, 48, 0.3, -24, -24), cfg, vps, 24 * G, ALL);
    runCase(`Regel B${b} S${lo}-${hi} Muster`, [...P.glider, ...shift(P.blinker, 40, 40)], cfg, vps, 24 * G, ALL);
}
// 5. Zufall: spontanes Leben und Tod nach Ort und Generation, alle Wege
for (const [sp, die] of [[0.01, 0], [0, 0.05], [0.003, 0.2], [0.5, 0.5], [1, 0], [0, 1], [0.0001, 0]]) {
    for (const [b, lo, hi] of [[3, 2, 3], [0, 2, 3], [1, 0, 8]]) {
        const cfg = { birthCount: b, survivalMin: lo, survivalMax: hi, spontaneousLife: sp, randomDeath: die };
        const vps = { x: -20, y: -20, cols: 80, rows: 70 };
        runCase(`Zufall sp=${sp} die=${die} B${b}`, [...soup(5, 40, 40, 0.3, -20, -20), ...shift(P.glider, 2 ** 40, 0)], cfg, vps, 30 * G, ['js', 'wasm', 'strips', 'mixed']);
    }
}
// 6. Eingriffe zwischen den Schritten (Zeichnen) ueber Wechsel hinweg
{
    const ref = new Ref([...P.blinker], base, vp0, 60, SEED);
    const w = new World([...P.blinker], base, vp0);
    for (let g = 0; g < 60; g++) {
        if (g % 7 === 3) { ref.s.has(R.K(g, 1)) ? ref.s.delete(R.K(g, 1)) : ref.s.add(R.K(g, 1)); w.toggle(g, 1); }
        ref.step(); w.step(g, SCHEDULES.wechsel(g));
        checks++;
        if (w.sig() !== ref.sig()) { fail(`Eingriff Generation ${g + 1}`); break; }
    }
}
// 7. HashLife-Spruenge 2^k gegen die Referenz, auch Birth 0 (wechselnder Hintergrund: beide Phasen am Start)
const B0RULES = [[0, 2, 3], [0, 0, 8], [0, 0, 0], [0, 8, 8], [0, 3, 8], [0, 1, 2], [0, 0, 7]];
for (const [b, lo, hi] of [[3, 2, 3], ...B0RULES]) {
    const cfg = { ...base, birthCount: b, survivalMin: lo, survivalMax: hi };
    for (const k of [1, 2, 3, 4, 5, 6]) {
        for (const [name, pat] of [['rpent', P.rpent], ['gun', P.gun], ['glider', shift(P.glider, 2 ** 40, -(2 ** 40))], ['suppe', soup(3, 40, 40, 0.3, -20, -20)]]) {
            for (const pre of (b === 0 ? [0, 1, 2] : [0])) {
                const w = new World(pat, cfg, vp0), ref = new Ref(pat, cfg, vp0, 2 ** k + pre, SEED);
                for (let g = 0; g < pre; g++) { w.step(g, 'js'); ref.step(); }
                if (!w.hashable()) { w.step(pre, 'js'); ref.step(); }
                const s0 = w.store.snapshot();
                const hl = new HashLife(withInv(cfg, w.inv)); hl.loadTiles(s0.keys, s0.data);
                hl.step(k);
                for (let g = 0; g < 2 ** k; g++) ref.step();
                checks++;
                const got = sumOf(LC.CellStore.fromSnapshot(hl.allTiles()).cells()) + '|' + hl.inv;
                if (got !== ref.sig()) fail(`HashLife-Sprung 2^${k} ${name} B${b} S${lo}-${hi} Vorlauf ${pre}`);
            }
        }
    }
    // gemischte Sprungfolge: jede Generation einzeln und dazwischen Spruenge, Phase muss stimmen
    if (b === 0) {
        const pat = [...P.gun, ...shift(P.rpent, 50, 50)];
        const w = new World(pat, cfg, vp0), ref = new Ref(pat, cfg, vp0, 80, SEED);
        if (!w.hashable()) { w.step(0, 'js'); ref.step(); }
        const s0 = w.store.snapshot();
        const hl = new HashLife(withInv(cfg, w.inv)); hl.loadTiles(s0.keys, s0.data);
        for (const k of [0, 1, 0, 0, 2, 3, 0, 1, 4, 0]) {
            hl.step(k);
            for (let g = 0; g < 2 ** k; g++) ref.step();
            checks++;
            const got = sumOf(LC.CellStore.fromSnapshot(hl.allTiles()).cells()) + '|' + hl.inv;
            if (got !== ref.sig()) { fail(`HashLife Sprungfolge B0 S${lo}-${hi} bei k=${k}`); break; }
        }
    }
}
// 8. Durchlauf: dieselbe Rechnung zweimal und auf allen Wegen gibt dieselbe Welt (Zufall nur aus Seed und Generation)
{
    const cfg = { ...base, spontaneousLife: 0.02, randomDeath: 0.05 };
    const run = (kind) => { let st = new LC.CellStore(); for (const [x, y] of soup(9, 60, 60, 0.3)) st.add(x, y); for (let g = 0; g < 40; g++) st = stepStore(st, cfg, vp0, g, kind); return sumOf(st.cells()); };
    checks++;
    if (run('js') !== run('js') || run('js') !== run('wasm')) fail('Zufall: zwei Laeufe weichen ab');
}

console.log(`${checks} Vergleiche, ${fails} Abweichungen, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
if (fails) process.exit(1);
