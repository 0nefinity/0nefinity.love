// Vergleich Rechenkern (tools/life-core.js) gegen den alten Set/Map-Algorithmus, Generation fuer Generation.
// Aufruf: node tests/life-core/run.js
const assert = require('assert');
const { CellStore, step } = require('../../tools/life-core.js');

// Referenz rechnet mit Textschluesseln: kein Packen, also auch kein Rand
const cellKey = (x, y) => x + ',' + y;
const parseKey = (k) => k.split(',').map(Number);

// Referenz: unveraenderter Algorithmus aus dem alten Worker (rng einsetzbar)
function refStep(cells, config, viewport, rng) {
    const neighborCount = new Map();
    for (const key of cells) {
        const [x, y] = parseKey(key);
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nkey = cellKey(x + dx, y + dy);
            neighborCount.set(nkey, (neighborCount.get(nkey) || 0) + 1);
        }
    }
    const newCells = new Set();
    for (const [key, count] of neighborCount) {
        const alive = cells.has(key);
        let willLive = alive ? (count >= config.survivalMin && count <= config.survivalMax) : count === config.birthCount;
        if (!willLive && rng() < config.spontaneousLife) willLive = true;
        if (willLive && rng() < config.randomDeath) willLive = false;
        if (willLive) newCells.add(key);
    }
    // Einsame Zellen (0 Nachbarn): ueberleben, wenn 0 im Ueberlebensbereich liegt
    for (const key of cells) {
        if (neighborCount.has(key)) continue;
        if (0 >= config.survivalMin && 0 <= config.survivalMax) newCells.add(key);
        else if (rng() < config.spontaneousLife) newCells.add(key);
    }
    const total = viewport.cols * viewport.rows;
    const expected = Math.min(total * config.spontaneousLife, 1000);
    const actual = Math.floor(expected) + (rng() < (expected % 1) ? 1 : 0);
    for (let i = 0; i < actual; i++) {
        const col = Math.floor(rng() * viewport.cols), row = Math.floor(rng() * viewport.rows);
        newCells.add(cellKey(Math.floor(viewport.x + col), Math.floor(viewport.y + row)));
    }
    return newCells;
}

function lcg(seed) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); }
const vp = { x: 0, y: 0, cols: 100, rows: 100 };
const base = { birthCount: 3, survivalMin: 2, survivalMax: 3, spontaneousLife: 0, randomDeath: 0 };

const P = {
    blinker: [[0, 0], [1, 0], [2, 0]],
    glider: [[1, 0], [2, 1], [0, 2], [1, 2], [2, 2]],
    rpent: [[1, 0], [2, 0], [0, 1], [1, 1], [1, 2]],
    acorn: [[1, 0], [3, 1], [0, 2], [1, 2], [4, 2], [5, 2], [6, 2]],
    gun: `
........................O...........
......................O.O...........
............OO......OO............OO
...........O...O....OO............OO
OO........O.....O...OO..............
OO........O...O.OO....O.O...........
..........O.....O.......O...........
...........O...O....................
............OO......................`.trim().split('\n').flatMap((l, y) => [...l].map((c, x) => c === 'O' ? [x, y] : null).filter(Boolean)),
};
function random(seed, n, w) { const r = lcg(seed), out = []; for (let i = 0; i < n; i++) out.push([Math.floor(r() * w), Math.floor(r() * w)]); return out; }

function sorted(a) { return Array.from(a).sort(); }
function run(name, pts, cfg, gens, ox, oy) {
    let ref = new Set(pts.map(([x, y]) => cellKey(x + ox, y + oy)));
    let st = new CellStore();
    for (const [x, y] of pts) st.add(x + ox, y + oy);
    const rng = () => 0.5;
    for (let g = 1; g <= gens; g++) {
        ref = refStep(ref, cfg, vp, rng);
        st = step(st, cfg, vp, rng);
        const a = sorted(ref), b = sorted(st.cells().map(([x, y]) => cellKey(x, y)));
        assert.strictEqual(st.size, ref.size, `${name} gen ${g}: size ${st.size} vs ${ref.size}`);
        assert.deepStrictEqual(b, a, `${name} gen ${g}: cells differ`);
    }
    console.log('ok', name, gens, 'gens');
}

const rules = [
    base,
    { ...base, birthCount: 2, survivalMin: 3, survivalMax: 6 },
    { ...base, birthCount: 4, survivalMin: 1, survivalMax: 8 },
    { ...base, birthCount: 3, survivalMin: 0, survivalMax: 100 },
    { ...base, birthCount: 3, survivalMin: 1.5, survivalMax: 3.5 },
    { ...base, birthCount: 2, survivalMin: 0, survivalMax: 0 },
];
// Offsets: Ursprung, Kachelgrenzen, negative Koordinaten, die alte Grenze 2^20 und weit dahinter
const offs = [[0, 0], [-1, -1], [30, 30], [-33, 29], [-31, 62], [0x100000 - 40, 0x100000 - 40], [-0x100000 + 3, -0x100000 + 3], [2 ** 40 - 7, -(2 ** 40) + 5], [2 ** 52 - 20, -(2 ** 52) + 20]];
for (const [i, rule] of rules.entries()) {
    for (const [ox, oy] of offs) {
        if (i > 0 && Math.abs(ox) > 2 ** 41) continue;
        run(`r${i} blinker ${ox},${oy}`, P.blinker, rule, 4, ox, oy);
        run(`r${i} glider ${ox},${oy}`, P.glider, rule, 70, ox, oy);
    }
    run(`r${i} rpent`, P.rpent, rule, 150, -10, -10);
    run(`r${i} acorn`, P.acorn, rule, 150, -3, -3);
    run(`r${i} soup`, random(7 + i, 900, 60), rule, 60, -30, -30);
}
run('gun', P.gun, base, 200, -5, -5);
run('soup dense', random(99, 3000, 80), base, 80, -40, -40);

// Zufallsmodus: mit gleicher Zufallsquelle ist der Strom anders (Absicht), also statistisch pruefen
function stat(cfg, trials, gens) {
    let ra = 0, rb = 0;
    for (let t = 0; t < trials; t++) {
        const pts = random(1000 + t, 600, 50);
        let ref = new Set(pts.map(([x, y]) => cellKey(x - 25, y - 25)));
        let st = new CellStore(); for (const [x, y] of pts) st.add(x - 25, y - 25);
        const r1 = lcg(t + 1), r2 = lcg(t + 5000);
        for (let g = 0; g < gens; g++) { ref = refStep(ref, cfg, vp, r1); st = step(st, cfg, vp, r2); }
        ra += ref.size; rb += st.size;
    }
    return [ra / trials, rb / trials];
}
for (const cfg of [
    { ...base, spontaneousLife: 0.001 },
    { ...base, randomDeath: 0.05 },
    { ...base, spontaneousLife: 0.01, randomDeath: 0.02 },
]) {
    const [a, b] = stat(cfg, 40, 6);
    const rel = Math.abs(a - b) / Math.max(a, 1);
    assert(rel < 0.05, `random cfg ${JSON.stringify(cfg)}: ref ${a} new ${b}`);
    console.log('ok random', JSON.stringify(cfg), a.toFixed(1), b.toFixed(1));
}

// Store: setzen, loeschen, Schnappschuss-Rundlauf
{
    const s = new CellStore();
    s.add(5, 5); s.add(-40, 70); s.add(5, 5);
    assert.strictEqual(s.size, 2);
    assert(s.has(5, 5) && s.has(-40, 70) && !s.has(6, 5));
    const snap = s.snapshot();
    const t = CellStore.fromSnapshot(snap);
    assert(t.has(5, 5) && t.has(-40, 70) && t.size === 2);
    t.delete(5, 5); t.add(1, 1);
    assert(!t.has(5, 5) && t.has(1, 1) && t.size === 2);
    assert(s.has(5, 5), 'Original unveraendert');
    t.clear(); assert.strictEqual(t.size, 0); assert(!t.has(1, 1));
    console.log('ok store');
}

// 0 ist ein gueltiger Wert: Ueberleben mit 0 Nachbarn
{
    const s = new CellStore();
    s.add(3, 3);
    const n = step(s, { ...base, survivalMin: 0, survivalMax: 3 }, vp, () => 0.5);
    assert(n.has(3, 3) && n.size === 1, 'einsame Zelle ueberlebt bei Surv Min 0');
    const d = step(s, base, vp, () => 0.5);
    assert.strictEqual(d.size, 0, 'einsame Zelle stirbt bei Surv Min 2');
    console.log('ok survival 0');
}

// Geburt bei 0 Nachbarn: das ganze Sichtfeld wird lebendig (die Welt ist unendlich, gerechnet wird das Sichtbare)
{
    const s = new CellStore();
    const view = { x: -5, y: -7, cols: 40, rows: 20 };
    const n = step(s, { ...base, birthCount: 0 }, view, () => 0.5);
    for (let y = view.y; y < view.y + view.rows; y++) {
        for (let x = view.x; x < view.x + view.cols; x++) assert(n.has(x, y), `B0: ${x},${y} lebt`);
    }
    // weit weg vom Sichtfeld und von lebenden Zellen bleibt es leer
    assert(!n.has(5000, 5000), 'B0 rechnet nicht die ganze Welt');
    console.log('ok birth 0');
}

// Geburt bei 0 Nachbarn, extrem weit rausgezoomt: gerechnet wird ein gedeckelter Ausschnitt um die Bildmitte,
// nicht 10^20 Kacheln. Die Grenze haengt an der Rechenlast (VOID_TILE_LIMIT), nicht am Zoom.
{
    const { VOID_TILE_LIMIT } = require('../../tools/life-core.js');
    assert(Number.isInteger(VOID_TILE_LIMIT) && VOID_TILE_LIMIT > 0, 'VOID_TILE_LIMIT exportiert');
    const s = new CellStore();
    const view = { x: -5e11, y: -3e11, cols: 1e12, rows: 6e11 };
    const t0 = Date.now();
    const n = step(s, { ...base, birthCount: 0 }, view, () => 0.5);
    const ms = Date.now() - t0;
    assert(ms < 3000, `B0 weit draussen dauert ${ms} ms`);
    assert(n.tileCount > 0 && n.tileCount <= VOID_TILE_LIMIT, `B0 weit draussen: ${n.tileCount} Kacheln`);
    // der Ausschnitt liegt um die Bildmitte
    const cx = view.x + view.cols / 2, cy = view.y + view.rows / 2;
    assert(n.has(cx, cy), 'B0: Bildmitte lebt');
    assert(!n.has(view.x, view.y), 'B0: Bildecke bleibt ungerechnet');
    assert.strictEqual(n.voidCapped, true, 'B0: gedeckelt wird gemeldet');
    // kleines Sichtfeld: nicht gedeckelt
    const m = step(s, { ...base, birthCount: 0 }, { x: 0, y: 0, cols: 64, rows: 64 }, () => 0.5);
    assert.strictEqual(m.voidCapped, false, 'B0 klein: nicht gedeckelt');
    console.log('ok birth 0 weit draussen', ms, 'ms', n.tileCount, 'Kacheln');

    // Was lebt, bleibt (Surv 0-8): die Leere waechst trotzdem nicht ueber den gerechneten Ausschnitt hinaus
    let w = new CellStore();
    const small = { x: 0, y: 0, cols: 64, rows: 64 };
    const cfg = { ...base, birthCount: 0, survivalMin: 0, survivalMax: 8 };
    for (let g = 0; g < 30; g++) w = step(w, cfg, small, () => 0.5);
    assert(w.tileCount <= 9, `B0 Surv 0-8 nach 30 Generationen: ${w.tileCount} Kacheln`);
    assert(!w.has(-40, -40) && !w.has(200, 200), 'B0: keine Geburt aus dem Nichts ausserhalb des Ausschnitts');
    let v = new CellStore();
    for (let g = 0; g < 5; g++) v = step(v, cfg, view, () => 0.5);
    assert(v.tileCount <= VOID_TILE_LIMIT + 4 * Math.sqrt(VOID_TILE_LIMIT) + 4, `B0 weit draussen nach 5 Generationen: ${v.tileCount} Kacheln`);
    console.log('ok birth 0 waechst nicht', w.tileCount, v.tileCount);
}

// Kein Weltrand: ein Glider weit draussen laeuft einfach weiter, nichts wickelt um, nichts verschwindet
{
    const far = 2 ** 40;
    for (const [sx, sy] of [[0x100000 - 6, 0x100000 - 6], [far, far], [-far, far], [2 ** 52, -(2 ** 52)]]) {
        let s = new CellStore();
        for (const [x, y] of P.glider) s.add(sx + x, sy + y);
        for (let g = 0; g < 400; g++) {
            s = step(s, base, vp, () => 0.5);
            assert.strictEqual(s.size, 5, `Glider ${sx},${sy} gen ${g + 1} hat ${s.size} Zellen`);
        }
        // nach 400 Generationen ist er genau 100 Zellen nach rechts unten gewandert
        const got = sorted(s.cells().map(([x, y]) => cellKey(x, y)));
        const want = sorted(P.glider.map(([x, y]) => cellKey(sx + x + 100, sy + y + 100)));
        assert.deepStrictEqual(got, want, `Glider ${sx},${sy} nach 400 Generationen`);
    }
    // Zellen weit draussen sind eigene Zellen, keine Kopie einer nahen
    const t = new CellStore();
    t.add(far + 3, 0);
    assert(t.has(far + 3, 0) && !t.has(3, 0) && !t.has(far + 3 - 0x200000, 0), 'keine Umwicklung');
    // jenseits des Zaehlbaren: laut statt still
    assert.throws(() => t.add(Number.MAX_SAFE_INTEGER + 1, 0), RangeError);
    assert.throws(() => t.add(0.5, 0), RangeError);
    console.log('ok unendlich');
}
console.log('ALLE GRUEN');
