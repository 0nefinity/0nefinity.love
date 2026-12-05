// Referenz fuer game0f1ife: so naiv wie moeglich, ohne Kacheln, ohne Bit-Tricks, ohne tools/life-core.js.
// Zwei Formen mit derselben Zellregel:
//  - sparse: Set lebender Zellen "x,y", unbeschraenkt (Koordinaten bis 2^52)
//  - dense:  Byte-Gitter fuer grosse dichte Suppen (Welt wachst hoechstens eine Zelle je Generation, Rand reicht)
// Regel (Wortlaut der Seite): lebende Zelle bleibt bei survivalMin <= n <= survivalMax, tote Zelle wird bei n == birthCount
// geboren (nur ganzzahlig 0..8); "Birth 0" gilt nur im Sichtfeld-Fenster (viewport, Kachelraster, eine Kachel Rand).
// Zufall nach Ort und Generation (Hash): spontanes Leben und Tod wirken nur auf Zellen, die leben oder einen
// lebenden Nachbarn haben; danach streut spontaneousLife im Sichtfeld einzelne Zellen dazu.
'use strict';

const C = 0x9E3779B9, S = 0x9E3779B1;
function mix(x) {
    x ^= x >>> 16; x = Math.imul(x, 0x7feb352d);
    x ^= x >>> 15; x = Math.imul(x, 0x846ca68b);
    x ^= x >>> 16;
    return x >>> 0;
}
function key(seed, gen, stream) { return mix((mix((seed ^ Math.imul(stream, S)) >>> 0) + gen) >>> 0); }
function threshold(p) { return p <= 0 ? 0 : p >= 1 ? 0xFFFFFFFF : Math.min(0xFFFFFFFF, Math.ceil(p * 4294967296)); }
// Bit der Zelle (x, y) im Zufallsfeld mit Schwelle thr und Schluessel k
function bit(thr, k, x, y) {
    if (thr === 0) return false;
    if (thr === 0xFFFFFFFF) return true;
    const tx = Math.floor(x / 32), c = x - tx * 32;
    const cw = mix((mix((k ^ (tx | 0)) >>> 0) ^ (y | 0)) >>> 0);
    return mix((cw + Math.imul(c + 1, C)) >>> 0) < thr;
}
function mulhi(a, b) { return Number((BigInt(a) * BigInt(b)) >> 32n); }

function ruleOf(cfg) {
    const b = cfg.birthCount;
    return { birth: Number.isInteger(b) && b >= 0 && b <= 8 ? b : -1, smin: cfg.survivalMin, smax: cfg.survivalMax };
}

// Ergebnis einer Zelle: alive, n Nachbarn, zwei Zufallsbits
function next(alive, n, rule, sp, die) {
    let will = alive ? (n >= rule.smin && n <= rule.smax) : n === rule.birth;
    if (sp && (alive || n > 0)) will = true;
    if (die && (alive || n > 0)) will = false;
    return will;
}

// Zufallsparameter einer Generation (null, wenn die Regel keinen Zufall hat)
function randomOf(cfg, seed, gen) {
    const spOn = cfg.spontaneousLife > 0, dieOn = cfg.randomDeath > 0;
    return {
        spOn, dieOn,
        thrSp: threshold(cfg.spontaneousLife), thrDie: threshold(cfg.randomDeath),
        kSp: key(seed, gen, 1), kDie: key(seed, gen, 2), kPos: key(seed, gen, 3),
    };
}

// Fenster der Leere (Birth 0): Kacheln wie die Seite sie rechnet, ohne Deckel (kleine Sichtfelder)
function voidWindow(vp) {
    const x0 = Math.floor(Math.floor(vp.x) / 32), y0 = Math.floor(Math.floor(vp.y) / 32);
    const nx = Math.ceil(vp.cols / 32) + 1, ny = Math.ceil(vp.rows / 32) + 1;
    return { x0: x0 * 32, y0: y0 * 32, x1: (x0 + nx) * 32 - 1, y1: (y0 + ny) * 32 - 1 };
}

// Zellen, die das Streuen im Sichtfeld setzt (Zufallsstrom aus Schluessel kPos, Aufruf k gibt mix(kPos + k*C))
function sprinkled(cfg, vp, r, limit) {
    let k = 0;
    const u32 = () => mix((r.kPos + Math.imul(k++, C)) >>> 0);
    const expected = Math.min(vp.cols * vp.rows * cfg.spontaneousLife, limit);
    const actual = Math.floor(expected) + (u32() / 4294967296 < (expected % 1) ? 1 : 0);
    const out = [];
    for (let i = 0; i < actual; i++) {
        const col = mulhi(u32(), vp.cols), row = mulhi(u32(), vp.rows);
        out.push([Math.floor(vp.x) + col, Math.floor(vp.y) + row]);
    }
    return out;
}

const K = (x, y) => x + ',' + y;

// --- sparse ---
function stepSparse(cells, cfg, vp, seed, gen, limit = 1000) {
    const rule = ruleOf(cfg), r = randomOf(cfg, seed, gen);
    const count = new Map();
    for (const k of cells) {
        const [x, y] = k.split(',').map(Number);
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            if (dx || dy) { const kk = K(x + dx, y + dy); count.set(kk, (count.get(kk) || 0) + 1); }
        }
    }
    const out = new Set();
    const decide = (k, alive, n) => {
        const [x, y] = k.split(',').map(Number);
        if (next(alive, n, rule, r.spOn && bit(r.thrSp, r.kSp, x, y), r.dieOn && bit(r.thrDie, r.kDie, x, y))) out.add(k);
    };
    for (const [k, n] of count) decide(k, cells.has(k), n);
    for (const k of cells) if (!count.has(k)) decide(k, true, 0);
    if (rule.birth === 0 && vp) {
        const w = voidWindow(vp);
        for (let y = w.y0; y <= w.y1; y++) for (let x = w.x0; x <= w.x1; x++) {
            const k = K(x, y);
            if (!cells.has(k) && !count.has(k)) out.add(k);
        }
    }
    if (r.spOn && vp) for (const [x, y] of sprinkled(cfg, vp, r, limit)) out.add(K(x, y));
    return out;
}

// --- dense: Gitter W x H mit Ursprung (ox, oy), Zeile y*W + x ---
function stepDense(g, cfg, vp, seed, gen, limit = 1000) {
    const { W, H, ox, oy, a } = g;
    const rule = ruleOf(cfg), r = randomOf(cfg, seed, gen);
    const b = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        let n = 0;
        for (let dy = -1; dy <= 1; dy++) {
            const yy = y + dy;
            if (yy < 0 || yy >= H) continue;
            for (let dx = -1; dx <= 1; dx++) {
                const xx = x + dx;
                if ((dx || dy) && xx >= 0 && xx < W) n += a[yy * W + xx];
            }
        }
        const alive = a[y * W + x] === 1;
        let will;
        if (alive || n > 0) {
            will = next(alive, n, rule, r.spOn && bit(r.thrSp, r.kSp, x + ox, y + oy), r.dieOn && bit(r.thrDie, r.kDie, x + ox, y + oy));
        } else will = rule.birth === 0 && vp !== null && inWindow(vp, x + ox, y + oy);
        if (will) b[y * W + x] = 1;
    }
    if (r.spOn && vp) for (const [x, y] of sprinkled(cfg, vp, r, limit)) b[(y - oy) * W + (x - ox)] = 1;
    return { W, H, ox, oy, a: b };
}
function inWindow(vp, x, y) { const w = voidWindow(vp); return x >= w.x0 && x <= w.x1 && y >= w.y0 && y <= w.y1; }
function denseFrom(cells, ox, oy, W, H) {
    const a = new Uint8Array(W * H);
    for (const [x, y] of cells) a[(y - oy) * W + (x - ox)] = 1;
    return { W, H, ox, oy, a };
}
function denseCells(g) {
    const out = [];
    for (let y = 0; y < g.H; y++) for (let x = 0; x < g.W; x++) if (g.a[y * g.W + x]) out.push([x + g.ox, y + g.oy]);
    return out;
}

// --- unendliches Feld mit Hintergrund (auch Birth 0): dev = Menge "x,y" der Zellen mit echtem Wert != bg ---
function realNext(v, n, rule) { return v ? (n >= rule.smin && n <= rule.smax ? 1 : 0) : (n === rule.birth ? 1 : 0); }
function stepInfSparse(dev, bg, cfg) {
    const rule = ruleOf(cfg);
    const bgNext = realNext(bg, 8 * bg, rule);
    const near = new Set();
    for (const k of dev) {
        const [x, y] = k.split(',').map(Number);
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) near.add(K(x + dx, y + dy));
    }
    const out = new Set();
    for (const k of near) {
        const [x, y] = k.split(',').map(Number);
        let n = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            if (dx || dy) n += bg ^ (dev.has(K(x + dx, y + dy)) ? 1 : 0);
        }
        const v = bg ^ (dev.has(k) ? 1 : 0);
        if (realNext(v, n, rule) !== bgNext) out.add(k);
    }
    return { dev: out, bg: bgNext };
}
// Gitter wie stepDense; Zellen ausserhalb des Gitters sind Hintergrund (Gitter muss die Abweichung samt Rand tragen)
function stepInfDense(g, bg, cfg) {
    const { W, H, ox, oy, a } = g;
    const rule = ruleOf(cfg);
    const bgNext = realNext(bg, 8 * bg, rule);
    const b = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        let n = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            if (!(dx || dy)) continue;
            const xx = x + dx, yy = y + dy;
            n += xx >= 0 && xx < W && yy >= 0 && yy < H ? bg ^ a[yy * W + xx] : bg;
        }
        const v = bg ^ a[y * W + x];
        b[y * W + x] = realNext(v, n, rule) !== bgNext ? 1 : 0;
    }
    return { g: { W, H, ox, oy, a: b }, bg: bgNext };
}

module.exports = { stepInfSparse, stepInfDense, stepSparse, stepDense, denseFrom, denseCells, K, mix, bit, key, threshold, ruleOf, voidWindow };
