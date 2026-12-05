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

// Geburt bei 0 Nachbarn auf dem unendlichen Feld: gespeichert ist nur die Abweichung, der Hintergrund ist ein Bit (inv)
{
    const real = (w, x, y) => w.has(x, y) !== (w.inv === 1);
    const run = (w, cfg, g, view) => { for (let i = 0; i < g; i++) w = step(w, { ...cfg, bgInv: w.inv | 0 }, view, () => 0.5); return w; };
    const view = { x: -5, y: -7, cols: 40, rows: 20 };
    const far = { x: -5e11, y: -3e11, cols: 1e12, rows: 6e11 };
    // B0 S2-3 (ohne S8): der Hintergrund wechselt jede Generation, die Abweichung bleibt leer, nichts wird gedeckelt
    let w = new CellStore();
    const b0 = { ...base, birthCount: 0 };
    const t0 = Date.now();
    w = run(w, b0, 1, far);
    assert.strictEqual(w.inv, 1, 'B0: Hintergrund nach Generation 1');
    assert.strictEqual(w.tileCount, 0, 'B0: Abweichung bleibt leer');
    for (const [x, y] of [[-5, -7], [0, 0], [5000, 5000], [-5e11, 3e11]]) assert(real(w, x, y), `B0: ${x},${y} lebt`);
    assert(!w.voidCapped, 'B0 rechnet ohne Fenster');
    assert(Date.now() - t0 < 500, 'B0 weit draussen ist sofort da');
    w = run(w, b0, 1, far);
    assert.strictEqual(w.inv, 0, 'B0 ohne S8: Hintergrund wechselt zurueck');
    assert(!real(w, 0, 0) && !real(w, 5000, 5000));
    // B0 S0-8: ab Generation 1 alles 1 und es bleibt so; ein Glider darin bleibt als Loch in der Eins-Welt erhalten
    const cfg = { ...base, birthCount: 0, survivalMin: 0, survivalMax: 8 };
    let v = run(new CellStore(), cfg, 30, view);
    assert.strictEqual(v.inv, 1); assert.strictEqual(v.tileCount, 0);
    assert(real(v, -40, -40) && real(v, 200, 200), 'B0 S0-8: alles 1');
    // Muster: zwei Generationen B0 ohne S8 sind die Identitaet auf der Abweichung des Musters (Hintergrund wieder 0)
    let m = new CellStore(); for (const [x, y] of P.glider) m.add(x, y);
    const m2 = run(m, { ...base, birthCount: 0, survivalMin: 0, survivalMax: 8 }, 2, view);
    assert.strictEqual(m2.inv, 1, 'B0 S0-8 mit Muster: Hintergrund 1');
    console.log('ok birth 0 unendlich', Date.now() - t0, 'ms');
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

// Ruhige Kacheln: Kacheln, deren Nachbarschaft sich seit einer (Periode 1) oder zwei Generationen (Periode 2)
// nicht geaendert hat, werden kopiert statt gerechnet. Das Ergebnis muss bitgenau dem vollen Rechnen gleichen,
// auch in Streifen geteilt (wie die Hilfs-Worker), nach Eingriffen und Regelwechseln.
{
    const { stepRows, Quiet, concatRows, lowerBound } = require('../../tools/life-core.js');
    const snapOf = (pts, ox, oy) => { const s = new CellStore(); for (const [x, y] of pts) s.add(x + ox, y + oy); return s.normalized(); };
    // Streifen wie parallelRows: Kachelzeilen-Grenzen, je Streifen ein Ausschnitt mit Randzeile (subarray, ohne Kopie)
    function strips(snap, cfg, q, cuts) {
        const bounds = [-Infinity, ...cuts, Infinity];
        const res = [];
        for (let c = 0; c + 1 < bounds.length; c++) {
            const tyA = c === 0 ? -Infinity : bounds[c], tyB = c + 2 === bounds.length ? Infinity : bounds[c + 1] - 1;
            const n = snap.keys.length / 2;
            const i0 = tyA === -Infinity ? 0 : lowerBound(snap.keys, tyA - 1, -Infinity);
            const i1 = tyB === Infinity ? n : lowerBound(snap.keys, tyB + 2, -Infinity);
            const part = q && Quiet.slice(q, i0, i1);
            res.push(stepRows(snap.keys.subarray(i0 * 2, i1 * 2), snap.data.subarray(i0 * 32, i1 * 32), cfg, null, tyA, tyB, null, part));
        }
        return concatRows(res, false);
    }
    function quietRun(name, pts, cfgs, gens, ox, oy, cuts, poke) {
        let plain = snapOf(pts, ox, oy), quiet = plain;
        const q = new Quiet();
        let skipped = 0;
        for (let g = 1; g <= gens; g++) {
            const cfg = cfgs[Math.floor((g - 1) / Math.ceil(gens / cfgs.length))];
            const p = stepRows(plain.keys, plain.data, cfg, null, -Infinity, Infinity, () => 0.5);
            plain = { keys: p.keys, data: p.data, count: p.count };
            const qin = q.prepare(quiet, cfg);
            const r = cuts ? strips(quiet, cfg, qin, cuts) : stepRows(quiet.keys, quiet.data, cfg, null, -Infinity, Infinity, () => 0.5, qin);
            q.commit(quiet, r);
            quiet = { keys: r.keys, data: r.data, count: r.count };
            skipped += r.skipped || 0;
            assert.strictEqual(r.count, p.count, `${name} gen ${g}: count ${r.count} vs ${p.count}`);
            assert.deepStrictEqual(Array.from(r.keys), Array.from(p.keys), `${name} gen ${g}: Kacheln verschieden`);
            assert.deepStrictEqual(Array.from(r.data), Array.from(p.data), `${name} gen ${g}: Bits verschieden`);
            if (poke && g % poke === 0) {
                // Eingriff wie von der Seite: neue Arrays (CellStore packt neu), beide Welten gleich
                const s = CellStore.fromSnapshot(quiet); s.add(ox + 3, oy + 3); s.add(ox + 40, oy + 5);
                quiet = s.normalized();
                const t = CellStore.fromSnapshot(plain); t.add(ox + 3, oy + 3); t.add(ox + 40, oy + 5);
                plain = t.normalized();
            }
        }
        console.log('ok ruhig', name, gens, 'gens,', skipped, 'Kacheln uebersprungen');
        return skipped;
    }
    // Suppe: Asche aus Stillleben und Blinkern, viel Ruhe
    const sk = quietRun('suppe', random(4242, 6000, 200), [base], 400, -100, -100, null, 0);
    assert(sk > 200, `Suppe: nur ${sk} Kacheln uebersprungen, Ruhe greift nicht`);
    quietRun('suppe streifen', random(4243, 6000, 200), [base], 300, -100, -100, [-2, 0, 1, 3], 0);
    quietRun('suppe eingriffe', random(4244, 4000, 160), [base], 200, -80, -80, null, 17);
    quietRun('suppe eingriffe streifen', random(4245, 4000, 160), [base], 200, -80, -80, [-1, 2], 23);
    // ruhige Welt aus Bloecken und Blinkern ueber viele Kacheln, mit Eingriffen mittendrin und an Kachelgrenzen
    const calmWorld = [];
    for (let i = 0; i < 12; i++) for (let j = 0; j < 12; j++) {
        const x = i * 17 + (j % 3), y = j * 17 + (i % 4);
        if ((i + j) % 2) calmWorld.push([x, y], [x + 1, y], [x, y + 1], [x + 1, y + 1]);
        else if (j % 2) calmWorld.push([x, y], [x + 1, y], [x + 2, y]);
        else calmWorld.push([x, y], [x, y + 1], [x, y + 2]);
    }
    for (const [name, cuts, poke] of [['ruhe', null, 0], ['ruhe eingriffe', null, 9], ['ruhe eingriffe streifen', [1, 3, 4], 11], ['ruhe streifen', [0, 2, 5], 0]]) {
        const s = quietRun(name, calmWorld, [base], 120, -31, -1, cuts, poke);
        assert(s > 1500, `${name}: nur ${s} Kacheln uebersprungen`);
    }
    quietRun('regelwechsel ruhe', calmWorld, [base, { ...base, survivalMax: 2 }], 40, -31, -1, null, 0);
    // gefundene Faelle (Suche mit Mutanten): eine Nachbarkachel verschwindet, ohne dass sich die anderen aendern
    quietRun('ecke verschwindet (gone1)', [[31, 31], [32, 30], [30, 32], [33, 33]], [base], 10, 0, 0, null, 0);
    quietRun('ecke verschwindet (gone2)', [[33, 31], [31, 33], [33, 32], [33, 33]], [base], 10, 0, 0, null, 0);
    // Kleinkram an einer Kachelecke: Kacheln verschwinden und kommen wieder, neben ruhigen Nachbarn
    {
        const r = lcg(31337);
        const QUIET_LOG = console.log; console.log = () => {};
        try {
            for (let t = 0; t < 1500; t++) {
                const pts = [];
                const n = 2 + Math.floor(r() * 9);
                for (let i = 0; i < n; i++) pts.push([28 + Math.floor(r() * 8), 28 + Math.floor(r() * 8)]);
                // ruhiger Block je Nachbarkachel, damit dort Ruhe gilt
                pts.push([20, 20], [21, 20], [20, 21], [21, 21], [42, 20], [43, 20], [42, 21], [43, 21], [20, 42], [21, 42], [20, 43], [21, 43], [42, 42], [43, 42], [42, 43], [43, 43]);
                const rule = t % 3 === 0 ? base : t % 3 === 1 ? rules[1] : rules[3];
                quietRun('ecke ' + t, pts, [rule], 12, 0, 0, t % 2 ? [1] : null, 0);
            }
        } finally { console.log = QUIET_LOG; }
        console.log('ok ruhig ecke 1500 Faelle');
    }
    quietRun('gun', P.gun, [base], 300, -5, -5, null, 0);
    quietRun('gun streifen', P.gun, [base], 300, -5, -5, [0, 1], 0);
    // Block und Blinker an einer Kachelgrenze (Kachel kommt und geht mit Periode 2): ab Generation 3 alles ruhig
    const bb = quietRun('blinker+block', [...P.blinker, [10, 10], [11, 10], [10, 11], [11, 11]], [base], 50, 31, -1, null, 0);
    assert(bb >= 47 * 4, `Blinker+Block: nur ${bb} Kacheln uebersprungen`);
    quietRun('weit draussen', random(4246, 2000, 120), [base], 150, 2 ** 40 - 60, -(2 ** 40) + 60, null, 0);
    quietRun('regelwechsel', random(4247, 5000, 160), [base, { ...base, birthCount: 2, survivalMin: 3, survivalMax: 6 }, base, rules[2]], 240, -80, -80, null, 0);
    for (const [i, rule] of rules.entries()) quietRun(`r${i} suppe`, random(77 + i, 2500, 120), [rule], 120, -60, -60, i % 2 ? [0] : null, 0);
    // Zufall und Birth 0: keine Ruhe-Abkuerzung (prepare gibt null)
    const q = new Quiet();
    assert.strictEqual(q.prepare(snapOf(P.glider, 0, 0), { ...base, spontaneousLife: 0.01 }), null);
    assert.strictEqual(q.prepare(snapOf(P.glider, 0, 0), { ...base, randomDeath: 0.01 }), null);
    assert.strictEqual(q.prepare(snapOf(P.glider, 0, 0), { ...base, birthCount: 0 }), null);
    console.log('ok ruhig: Zufall und Birth 0 ohne Abkuerzung');
}

{
    // Hash-Zufall: Ergebnis haengt nur von Seed, Generation und Ort ab (Grundlage fuer die bitgleiche GPU)
    const lc = require('../../tools/life-core.js');
    const thr = lc.hashThreshold(0.25);
    let ones = 0, n = 0;
    for (let tx = -20; tx < 20; tx++) for (let y = -20; y < 20; y++) { const w = lc.hashWord(thr, lc.hashKey(lc.hashRng(7, 3), 1), tx, y); for (let c = 0; c < 32; c++) ones += (w >>> c) & 1; n += 32; }
    assert(Math.abs(ones / n - 0.25) < 0.01, 'hash rate ' + ones / n);
    assert.strictEqual(lc.hashWord(0, 5, 1, 1), 0);
    assert.strictEqual(lc.hashWord(0xFFFFFFFF, 5, 1, 1), 0xFFFFFFFF);
    assert.notStrictEqual(lc.hashWord(thr, 11, 1, 1), lc.hashWord(thr, 12, 1, 1));
    const cfg = { ...base, spontaneousLife: 0.02, randomDeath: 0.03 };
    const run1 = () => {
        let st = new CellStore();
        for (const [x, y] of random(5, 3000, 150)) st.add(x - 75, y - 75);
        for (let g = 0; g < 40; g++) st = step(st, cfg, vp, lc.hashRng(99, g));
        return st.cells().map(([x, y]) => cellKey(x, y)).sort().join(';');
    };
    assert.strictEqual(run1(), run1());
    console.log('ok hash-zufall deterministisch');
}
console.log('ALLE GRUEN');
