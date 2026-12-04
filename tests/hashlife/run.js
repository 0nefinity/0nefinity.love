// HashLife (tools/hashlife.js) gegen den Kachel-Rechenkern (tools/life-core.js), Generation fuer Generation,
// dazu grosse Spruenge (2^k Generationen auf einmal) und Koordinaten weit draussen.
// Aufruf: node tests/hashlife/run.js
const assert = require('assert');
const LC = require('../../tools/life-core.js');
const { HashLife } = require('../../tools/hashlife.js');

function lcg(seed) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); }
const vp = { x: 0, y: 0, cols: 100, rows: 100 };
const conway = { birthCount: 3, survivalMin: 2, survivalMax: 3, spontaneousLife: 0, randomDeath: 0 };

const GUN = `
........................O...........
......................O.O...........
............OO......................
...........O...O....................
OO........O.....O...................
OO........O...O.OO....O.O...........
..........O.....O.......O...........
...........O...O....................
............OO......................`.trim().split('\n');
// Gosper-Gun richtig (Zeilen 2-5 ergaenzt um die Bloecke rechts)
GUN[2] = '............OO......OO............OO';
GUN[3] = '...........O...O....OO............OO';
GUN[4] = 'OO........O.....O...OO..............';
const P = {
    glider: [[1, 0], [2, 1], [0, 2], [1, 2], [2, 2]],
    rpent: [[1, 0], [2, 0], [0, 1], [1, 1], [1, 2]],
    gun: GUN.flatMap((l, y) => [...l].map((c, x) => c === 'O' ? [x, y] : null).filter(Boolean)),
};
function soup(seed, n, w) { const r = lcg(seed), out = []; for (let i = 0; i < n; i++) out.push([Math.floor(r() * w) - (w >> 1), Math.floor(r() * w) - (w >> 1)]); return out; }

function storeOf(pts, ox, oy) { const s = new LC.CellStore(); for (const [x, y] of pts) s.add(x + ox, y + oy); return s; }
function cellsOfSnap(snap) { return LC.CellStore.fromSnapshot(snap).cells().map(c => c.join(',')).sort(); }
function hlOf(pts, cfg, ox, oy) { const s = storeOf(pts, ox, oy).snapshot(); const h = new HashLife(cfg); h.loadTiles(s.keys, s.data); return h; }

function same(name, h, st) {
    const a = cellsOfSnap(h.allTiles()), b = st.cells().map(c => c.join(',')).sort();
    assert.strictEqual(h.population, st.size, `${name}: Bevoelkerung ${h.population} != ${st.size}`);
    assert.deepStrictEqual(a, b, name);
}

// 1. Einzelschritte gegen life-core
function compare(name, pts, cfg, gens, ox, oy) {
    let st = storeOf(pts, ox, oy);
    const h = hlOf(pts, cfg, ox, oy);
    same(name + ' Start', h, st);
    for (let g = 1; g <= gens; g++) {
        st = LC.step(st, cfg, vp);
        h.step(0);
        if (g % 50 === 0 || g === gens) same(`${name} gen ${g}`, h, st);
    }
    console.log('ok', name, gens, 'gens');
}
compare('gun', P.gun, conway, 1000, 0, 0);
compare('rpent', P.rpent, conway, 1000, 3, -7);
compare('soup', soup(1, 3000, 120), conway, 1000, 0, 0);
compare('soup weit', soup(2, 800, 60), conway, 300, 1e9, -3e9);
compare('highlife-ish B3/S1-5', soup(3, 600, 50), { ...conway, survivalMin: 1, survivalMax: 5 }, 300, 0, 0);
compare('surv 0..8 B3', soup(4, 300, 40), { ...conway, survivalMin: 0, survivalMax: 8 }, 120, 0, 0);
compare('surv 0..1 B2', soup(5, 200, 40), { ...conway, birthCount: 2, survivalMin: 0, survivalMax: 1 }, 80, 0, 0);
compare('B1 S0', [[0, 0]], { ...conway, birthCount: 1, survivalMin: 0, survivalMax: 0 }, 40, 0, 0);
compare('surv 2.5..3', soup(6, 400, 40), { ...conway, survivalMin: 2.5, survivalMax: 3 }, 100, 0, 0);

// 2. Sprung 2^k == 2^k Einzelschritte
for (const k of [1, 3, 5, 8]) {
    const pts = soup(10 + k, 1500, 90);
    const a = hlOf(pts, conway, 0, 0), b = hlOf(pts, conway, 0, 0);
    for (let r = 0; r < 3; r++) {
        a.step(k);
        for (let i = 0; i < (1 << k); i++) b.step(0);
        assert.deepStrictEqual(cellsOfSnap(a.allTiles()), cellsOfSnap(b.allTiles()), 'Sprung 2^' + k);
    }
    console.log('ok Sprung 2^' + k);
}
// gemischte Schrittweiten (Cache wechselt)
{
    const pts = soup(99, 1500, 90);
    const a = hlOf(pts, conway, 0, 0);
    let st = storeOf(pts, 0, 0);
    let g = 0;
    for (const k of [2, 0, 4, 1, 4, 0, 3]) { a.step(k); for (let i = 0; i < (1 << k); i++) st = LC.step(st, conway, vp); g += 1 << k; }
    same('gemischte Schritte ' + g, a, st);
    console.log('ok gemischte Schritte', g);
}

// 3. Glider weit draussen: 2^50
{
    const X = 2 ** 50, Y = -(2 ** 50);
    const h = hlOf(P.glider, conway, X, Y);
    h.step(2);  // 4 Generationen: Glider um (1, 1) weiter
    const got = cellsOfSnap(h.allTiles());
    const want = P.glider.map(([x, y]) => [x + X + 1, y + Y + 1].join(',')).sort();
    assert.deepStrictEqual(got, want, 'Glider bei 2^50');
    console.log('ok Glider bei 2^50');
}
// Glider 2^20 Generationen in einem Sprung: 2^18 Zellen diagonal
{
    const h = hlOf(P.glider, conway, 0, 0);
    h.step(20);
    const d = 2 ** 18;
    assert.deepStrictEqual(cellsOfSnap(h.allTiles()), P.glider.map(([x, y]) => [x + d, y + d].join(',')).sort(), 'Glider 2^20');
    console.log('ok Glider 2^20 Generationen');
}
// Gun 2^30 Generationen: Bevoelkerung waechst linear (ein Glider je 30 Generationen), Rechenzeit klein
{
    const h = hlOf(P.gun, conway, 0, 0);
    const t0 = Date.now();
    for (let i = 0; i < 30; i++) h.step(i < 10 ? i : 10);
    const gens = (2 ** 10 - 1) + 20 * 2 ** 10;
    const t = Date.now() - t0;
    // Gun 36 Zellen Grundbestand, je 30 Gen ein Glider (5 Zellen); exakter Wert gegen life-core in kleinem Massstab oben
    assert(h.population > gens / 30 * 5 * 0.9 && h.population < gens / 30 * 5 * 1.1 + 100, 'Gun Bevoelkerung ' + h.population);
    console.log('ok Gun', gens, 'gens in', t, 'ms, Bevoelkerung', h.population);
}

// 4. Rand: jenseits des Zaehlbaren laut
{
    const h = hlOf(P.glider, conway, 2 ** 52, 2 ** 52);
    assert.throws(() => { for (let i = 0; i < 60; i++) h.step(52); }, RangeError);
    console.log('ok Rand laut');
}

// 5. Ausschnitt und Dichte
{
    const pts = soup(7, 2000, 200);
    const h = hlOf(pts, conway, 0, 0);
    const st = storeOf(pts, 0, 0).snapshot();
    const a = h.tilesInRect(-40, -40, 40, 40), b = LC.tilesInRect(st.keys, st.data, -40, -40, 40, 40);
    assert.deepStrictEqual(Array.from(a.keys), Array.from(b.keys), 'Ausschnitt Kacheln');
    assert.deepStrictEqual(Array.from(a.data), Array.from(b.data), 'Ausschnitt Daten');
    assert.strictEqual(a.count, b.count);
    // Dichte: Summe ueber alle Pixel == Bevoelkerung im Bild
    const acc = LC.densityAcc(-100, -100, 0.25, 50, 50);
    h.density(acc);
    let sum = 0; for (let i = 0; i < acc.n; i++) sum += acc.counts[acc.lit[i]];
    assert.strictEqual(sum, h.population, 'Dichte Summe');
    console.log('ok Ausschnitt und Dichte');
}

// 6. Einzelzellen setzen und loeschen, leeren
{
    const h = new HashLife(conway);
    h.setCell(5, 5, true); h.setCell(6, 5, true); h.setCell(7, 5, true); h.setCell(2 ** 40, -3, true);
    assert.strictEqual(h.population, 4);
    h.setCell(2 ** 40, -3, false);
    assert.strictEqual(h.population, 3);
    h.step(1);
    assert.deepStrictEqual(cellsOfSnap(h.allTiles()), ['5,5', '6,5', '7,5']);
    h.clear();
    assert.strictEqual(h.population, 0);
    console.log('ok setCell/clear');
}

// 7. Speicher: Aufraeumen haelt Ergebnis gleich
{
    const pts = soup(8, 3000, 150);
    const a = hlOf(pts, conway, 0, 0), b = hlOf(pts, conway, 0, 0);
    a.maxNodes = 5000;
    for (let i = 0; i < 40; i++) { a.step(3); b.step(3); }
    assert.deepStrictEqual(cellsOfSnap(a.allTiles()), cellsOfSnap(b.allTiles()), 'nach gc');
    assert(a.gcCount > 0, 'gc lief nicht');
    console.log('ok gc', a.gcCount);
}

// 8. Sicherung: exportTree/fromTree gibt die ganze Welt zurueck (auch weit draussen), sie laeuft danach gleich weiter
{
    const pts = soup(9, 2000, 120);
    const a = hlOf(pts, conway, 0, 0);
    for (const [x, y] of P.glider) a.setCell(x + 2 ** 45, y - 2 ** 45, true);
    for (let i = 0; i < 5; i++) a.step(4);
    const tree = a.exportTree();
    assert(tree.children instanceof Int32Array, 'children als Int32Array (uebertragbar)');
    const b = HashLife.fromTree(tree, conway);
    assert.strictEqual(b.population, a.population, 'Bevoelkerung nach Sicherung');
    assert.strictEqual(b.rootL, a.rootL);
    assert.deepStrictEqual(cellsOfSnap(b.allTiles()), cellsOfSnap(a.allTiles()), 'Welt nach Sicherung');
    for (let i = 0; i < 6; i++) { a.step(5); b.step(5); }
    assert.deepStrictEqual(cellsOfSnap(b.allTiles()), cellsOfSnap(a.allTiles()), 'weiter gerechnet nach Sicherung');
    // die Sicherung ist kompakt: Knoten statt Kacheln
    assert(tree.children.length / 4 < a.n, 'nur erreichbare Knoten');
    // leere Welt
    const e = HashLife.fromTree(new HashLife(conway).exportTree(), conway);
    assert.strictEqual(e.population, 0);
    console.log('ok exportTree/fromTree', tree.children.length / 4, 'Knoten');
}

// 9. Sprungweite am Rand des Zaehlbaren: HashLife.MAX_K ist der groesste Sprung, den step() ohne RangeError kann
{
    const { MAX_K } = require('../../tools/hashlife.js');
    assert(Number.isInteger(MAX_K) && MAX_K > 40, 'MAX_K ' + MAX_K);
    const h = hlOf(P.glider, conway, 0, 0);
    h.step(MAX_K);
    assert.strictEqual(h.population, 5, 'Glider nach 2^MAX_K');
    console.log('ok MAX_K', MAX_K);
}

// 10. addTiles legt ein Gebilde kachelweise dazu: dasselbe wie setCell je Zelle, auch ueber Bestehendes und weit draussen
{
    const base = soup(3, 3000, 200), extra = soup(4, 20000, 400);
    for (const [ox, oy] of [[0, 0], [-37, 1001], [2 ** 40 + 5, -(2 ** 40) - 3]]) {
        const a = hlOf(base, conway, 0, 0), b = hlOf(base, conway, 0, 0);
        for (const [x, y] of extra) a.setCell(x + ox, y + oy, true);
        const s = storeOf(extra, ox, oy).snapshot();
        b.addTiles(s.keys, s.data);
        assert.strictEqual(b.population, a.population, 'addTiles Bevoelkerung ' + ox);
        assert.deepStrictEqual(cellsOfSnap(b.allTiles()), cellsOfSnap(a.allTiles()), 'addTiles Welt ' + ox);
        for (let i = 0; i < 3; i++) { a.step(3); b.step(3); }
        assert.deepStrictEqual(cellsOfSnap(b.allTiles()), cellsOfSnap(a.allTiles()), 'addTiles weiter gerechnet ' + ox);
    }
    // schnell: 360 000 Zellen in einem Bruchteil dessen, was setCell braucht
    const big = soup(5, 360000, 2000), s = storeOf(big, 0, 0).snapshot();
    const h = new HashLife(conway);
    let t = Date.now(); h.addTiles(s.keys, s.data); const msTiles = Date.now() - t;
    const h2 = new HashLife(conway);
    t = Date.now(); for (const [x, y] of big) h2.setCell(x, y, true); const msCells = Date.now() - t;
    assert.strictEqual(h.population, h2.population);
    assert(msTiles * 3 < msCells, `addTiles ${msTiles} ms, setCell ${msCells} ms`);
    console.log('ok addTiles', msTiles, 'ms statt', msCells, 'ms');
}
console.log('ALLE GRUEN');
