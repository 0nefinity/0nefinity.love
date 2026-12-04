/**
 * Rechenkern fuer game0f1ife: dichtes Bitgrid in Kacheln.
 * Eine Kachel = 32 x 32 Zellen = 32 Uint32-Zeilen, Bit c einer Zeile = Spalte c (LSB links).
 * Eine Generation rechnet 32 Zellen je Wortoperation (bit-sliced Nachbarzaehler).
 * Regeln: Geburt bei genau birthCount Nachbarn, Ueberleben bei survivalMin..survivalMax
 * (0 Nachbarn zaehlt mit), spontanes Leben, zufaelliger Tod, spontane Zellen im Sichtfeld.
 *
 * Die Welt hat keinen Rand. Kacheln heissen nach ihrer Lage (tx, ty), zwei Zahlen statt einer
 * gepackten, also passt jede Koordinate hinein, die JavaScript noch genau zaehlen kann:
 * +-Number.MAX_SAFE_INTEGER. Dahinter beginnt nicht die Welt von vorn, dahinter hoert das Zaehlen auf;
 * wer dort ankommt, bekommt einen Fehler, keinen stillen Verlust.
 * Laeuft im Worker (importScripts), im Hauptthread (script-Tag) und in Node (require).
 */
(function (root) {
    'use strict';

    // Groesste Kachelkoordinate, deren 32 Zellen alle noch sicher zaehlbar sind
    const TILE_LIMIT = Math.floor(Number.MAX_SAFE_INTEGER / 32) - 1;
    // Hoechstens so viele Kacheln Leere rechnet "Birth 0" je Generation (2^14 Kacheln = 2^24 Zellen)
    const VOID_TILE_LIMIT = 1 << 14;

    function checkCell(x, y) {
        if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y)) {
            throw new RangeError(`life-core: Zelle ${x},${y} liegt jenseits des Zaehlbaren`);
        }
    }
    function checkTile(tx, ty) {
        if (tx > TILE_LIMIT || tx < -TILE_LIMIT || ty > TILE_LIMIT || ty < -TILE_LIMIT) {
            throw new RangeError(`life-core: Kachel ${tx},${ty} liegt jenseits des Zaehlbaren`);
        }
    }

    function popcount(v) {
        v = v - ((v >>> 1) & 0x55555555);
        v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
        return (((v + (v >>> 4)) & 0x0F0F0F0F) * 0x01010101) >>> 24;
    }

    // Kachelkarte: ty -> (tx -> Zeilen)
    function mapGet(m, tx, ty) {
        const row = m.get(ty);
        return row === undefined ? undefined : row.get(tx);
    }
    function mapSet(m, tx, ty, t) {
        let row = m.get(ty);
        if (row === undefined) { row = new Map(); m.set(ty, row); }
        row.set(tx, t);
    }

    /**
     * Zellmenge. Zwei Schichten: unveraenderlicher Schnappschuss (nach (ty, tx) sortierte Kachellagen
     * + Daten, ohne Aufbaukosten aus einer Worker-Nachricht uebernehmbar) und eine Ueberlagerung fuer Aenderungen.
     * snapKeys: Float64Array [ty0, tx0, ty1, tx1, ...].
     */
    class CellStore {
        constructor() {
            this.snapKeys = new Float64Array(0);
            this.snapData = new Uint32Array(0);
            this.over = new Map();        // ty -> Map(tx -> Uint32Array(32)), ersetzt die Schnappschuss-Kachel
            this.overCount = 0;
            this.size = 0;
            this.voidCapped = false;      // step(): Leere nur ausschnittweise gerechnet
            this._cx = NaN; this._cy = NaN; this._ct = null;   // Einzel-Cache fuer tile()
        }

        static fromSnapshot(snap) {
            const s = new CellStore();
            s.snapKeys = snap.keys;
            s.snapData = snap.data;
            s.size = snap.count;
            return s;
        }

        get tileCount() { return this.snapKeys.length / 2 + this.overCount; }

        _find(tx, ty) {
            const keys = this.snapKeys;
            let lo = 0, hi = keys.length / 2 - 1;
            while (lo <= hi) {
                const mid = (lo + hi) >>> 1;
                const vy = keys[mid * 2], vx = keys[mid * 2 + 1];
                if (vy === ty && vx === tx) return mid;
                if (vy < ty || (vy === ty && vx < tx)) lo = mid + 1; else hi = mid - 1;
            }
            return -1;
        }

        // Kachelzeilen lesen (ohne Kopie), null wenn leer
        tile(tx, ty) {
            if (tx === this._cx && ty === this._cy) return this._ct;
            let t = mapGet(this.over, tx, ty);
            if (t === undefined) {
                const i = this._find(tx, ty);
                t = i < 0 ? null : this.snapData.subarray(i * 32, i * 32 + 32);
            }
            this._cx = tx; this._cy = ty; this._ct = t;
            return t;
        }

        has(x, y) {
            const tx = Math.floor(x / 32), ty = Math.floor(y / 32);
            const t = this.tile(tx, ty);
            return t !== null && (t[y - ty * 32] >>> (x - tx * 32) & 1) === 1;
        }

        // Kachel zum Schreiben holen (Kopie in die Ueberlagerung)
        _writable(tx, ty, create) {
            let t = mapGet(this.over, tx, ty);
            if (t !== undefined) return t;
            const i = this._find(tx, ty);
            if (i < 0) {
                if (!create) return null;
                t = new Uint32Array(32);
            } else {
                t = this.snapData.slice(i * 32, i * 32 + 32);
            }
            mapSet(this.over, tx, ty, t);
            this.overCount++;
            this._cx = NaN;
            return t;
        }

        add(x, y) {
            checkCell(x, y);
            const tx = Math.floor(x / 32), ty = Math.floor(y / 32);
            const t = this._writable(tx, ty, true);
            const bit = 1 << (x - tx * 32), r = y - ty * 32;
            if ((t[r] & bit) === 0) { t[r] |= bit; this.size++; }
        }

        delete(x, y) {
            if (!this.has(x, y)) return;
            const tx = Math.floor(x / 32), ty = Math.floor(y / 32);
            const t = this._writable(tx, ty, false);
            t[y - ty * 32] &= ~(1 << (x - tx * 32));
            this.size--;
        }

        clear() {
            this.snapKeys = new Float64Array(0);
            this.snapData = new Uint32Array(0);
            this.over.clear();
            this.overCount = 0;
            this.size = 0;
            this._cx = NaN; this._ct = null;
        }

        // alle Kacheln: fn(tx, ty, Zeilen)
        forEachTile(fn) {
            const keys = this.snapKeys, n = keys.length / 2;
            for (let i = 0; i < n; i++) {
                const ty = keys[i * 2], tx = keys[i * 2 + 1];
                if (this.overCount !== 0 && mapGet(this.over, tx, ty) !== undefined) continue;
                fn(tx, ty, this.snapData.subarray(i * 32, i * 32 + 32));
            }
            for (const [ty, row] of this.over) for (const [tx, t] of row) fn(tx, ty, t);
        }

        // alle lebenden Zellen als [x, y] (fuer Tests)
        cells() {
            const out = [];
            this.forEachTile((tx, ty, t) => {
                for (let r = 0; r < 32; r++) {
                    let w = t[r];
                    while (w !== 0) {
                        const c = 31 - Math.clz32(w & -w);
                        w &= w - 1;
                        out.push([tx * 32 + c, ty * 32 + r]);
                    }
                }
            });
            return out;
        }

        // Sortierter, uebertragbarer Schnappschuss ohne leere Kacheln
        snapshot() {
            if (this.overCount === 0) return { keys: this.snapKeys.slice(), data: this.snapData.slice(), count: this.size };
            const list = [];
            this.forEachTile((tx, ty, t) => {
                for (let r = 0; r < 32; r++) if (t[r] !== 0) { list.push([ty, tx, t]); return; }
            });
            return pack(list, this.size);
        }
    }

    // [[ty, tx, Zeilen], ...] -> sortierter Schnappschuss
    function pack(list, count) {
        list.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
        const keys = new Float64Array(list.length * 2);
        const data = new Uint32Array(list.length * 32);
        for (let i = 0; i < list.length; i++) {
            keys[i * 2] = list[i][0];
            keys[i * 2 + 1] = list[i][1];
            data.set(list[i][2], i * 32);
        }
        return { keys, data, count };
    }

    // Zufallsmaske: jedes Bit mit Wahrscheinlichkeit p (geometrische Spruenge, ~p*1024 Zufallszahlen je Kachel)
    function randomMask(out, p, rng) {
        out.fill(0);
        if (p <= 0) return;
        if (p >= 1) { out.fill(0xFFFFFFFF); return; }
        const lq = Math.log(1 - p);
        let pos = -1;
        for (;;) {
            pos += 1 + Math.floor(Math.log(1 - rng()) / lq);
            if (pos >= 1024) return;
            out[pos >> 5] |= 1 << (pos & 31);
        }
    }

    const ZERO = new Uint32Array(32);
    const EMPTY_ROW = new Map();
    // Arbeitszeilen einer Kachel (je eine Zeile Rand oben/unten), einmal angelegt und wiederverwendet
    const MID = new Uint32Array(34), WEST = new Uint32Array(34), EAST = new Uint32Array(34);
    const SP_MASK = new Uint32Array(32), DIE_MASK = new Uint32Array(32);

    /**
     * Eine Generation. cfg: birthCount, survivalMin, survivalMax, spontaneousLife, randomDeath.
     * viewport: {x, y, cols, rows}. rng: Zufallsquelle (Standard Math.random).
     * Gibt einen neuen CellStore zurueck (der alte bleibt unveraendert).
     */
    function step(store, cfg, viewport, rng) {
        rng = rng || Math.random;
        const birth = cfg.birthCount, smin = cfg.survivalMin, smax = cfg.survivalMax;
        const pSp = cfg.spontaneousLife, pDie = cfg.randomDeath;

        // Nachbarzahl 0..8; nicht ganzzahlige Geburt trifft nie (count === 2.5 gibt es nicht)
        const birthEq = Number.isInteger(birth) && birth >= 0 && birth <= 8 ? birth : -1;
        const survLo = Math.max(0, Math.ceil(smin)), survHi = Math.min(8, Math.floor(smax));

        // Arbeitsliste: lebende Kacheln und die Nachbarn, in die ein Randbit hineinwirkt
        const live = new Map();     // ty -> Map(tx -> Zeilen)
        const work = new Map();     // ty -> Set(tx)
        const want = (tx, ty) => {
            let row = work.get(ty);
            if (row === undefined) { row = new Set(); work.set(ty, row); }
            row.add(tx);
        };
        store.forEachTile((tx, ty, t) => {
            let any = 0;
            for (let r = 0; r < 32; r++) any |= t[r];
            if (any === 0) return;
            mapSet(live, tx, ty, t);
            want(tx, ty);
            let left = 0, right = 0;
            for (let r = 0; r < 32; r++) { left |= t[r] & 1; right |= (t[r] >>> 31) & 1; }
            if (left !== 0) want(tx - 1, ty);
            if (right !== 0) want(tx + 1, ty);
            if (t[0] !== 0) want(tx, ty - 1);
            if (t[31] !== 0) want(tx, ty + 1);
            if ((t[0] & 1) !== 0) want(tx - 1, ty - 1);
            if (((t[0] >>> 31) & 1) !== 0) want(tx + 1, ty - 1);
            if ((t[31] & 1) !== 0) want(tx - 1, ty + 1);
            if (((t[31] >>> 31) & 1) !== 0) want(tx + 1, ty + 1);
        });
        // Geburt aus dem Nichts (0 Nachbarn): die unendliche Leere wird dort gerechnet, wo jemand hinsieht.
        // Sieht jemand sehr weit, wird nur ein Ausschnitt um die Bildmitte gerechnet (VOID_TILE_LIMIT Kacheln):
        // die Grenze kommt von der Rechenlast, nicht vom Zoom, und der Ausschnitt ist als helles Feld zu sehen.
        // Ausserhalb des Ausschnitts entsteht nichts aus dem Nichts, sonst wuechse die Leere je Generation um einen Kachelring
        let voidCapped = false;
        let vx0 = 0, vy0 = 0, vx1 = -1, vy1 = -1;
        if (birthEq === 0 && viewport.cols > 0 && viewport.rows > 0) {
            let x0 = Math.floor(Math.floor(viewport.x) / 32), y0 = Math.floor(Math.floor(viewport.y) / 32);
            let nx = Math.ceil(viewport.cols / 32) + 1, ny = Math.ceil(viewport.rows / 32) + 1;
            if (nx * ny > VOID_TILE_LIMIT) {
                voidCapped = true;
                const ratio = Math.min(nx / ny, VOID_TILE_LIMIT);
                const cny = Math.max(1, Math.min(ny, Math.floor(Math.sqrt(VOID_TILE_LIMIT / ratio))));
                const cnx = Math.max(1, Math.min(nx, Math.floor(VOID_TILE_LIMIT / cny)));
                const cx = Math.floor((viewport.x + viewport.cols / 2) / 32), cy = Math.floor((viewport.y + viewport.rows / 2) / 32);
                x0 = cx - Math.floor(cnx / 2); y0 = cy - Math.floor(cny / 2);
                nx = cnx; ny = cny;
            }
            for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) want(x0 + i, y0 + j);
            vx0 = x0; vy0 = y0; vx1 = x0 + nx - 1; vy1 = y0 + ny - 1;
        }

        const result = [];          // [ty, tx, Zeilen]
        const needSp = pSp > 0, needDie = pDie > 0;
        let count = 0;

        for (const [ty, cols] of work) {
            checkTile(0, ty);
            const rowN = live.get(ty - 1) || EMPTY_ROW, rowC = live.get(ty) || EMPTY_ROW, rowS = live.get(ty + 1) || EMPTY_ROW;
            for (const tx of cols) {
                checkTile(tx, 0);
                const birthHere = birthEq === 0 && (tx < vx0 || tx > vx1 || ty < vy0 || ty > vy1) ? -1 : birthEq;
                const C = rowC.get(tx) || ZERO;
                const N = rowN.get(tx) || ZERO, S = rowS.get(tx) || ZERO;
                const Wt = rowC.get(tx - 1) || ZERO, Et = rowC.get(tx + 1) || ZERO;
                const NW = rowN.get(tx - 1) || ZERO, NE = rowN.get(tx + 1) || ZERO;
                const SW = rowS.get(tx - 1) || ZERO, SE = rowS.get(tx + 1) || ZERO;

                // Zeile i (= r + 1, r von -1 bis 32): mitte, Wert der Zelle links (WEST), rechts (EAST)
                for (let i = 0; i < 34; i++) {
                    const r = i - 1;
                    let m, wl, er;
                    if (r < 0) { m = N[31]; wl = NW[31]; er = NE[31]; }
                    else if (r > 31) { m = S[0]; wl = SW[0]; er = SE[0]; }
                    else { m = C[r]; wl = Wt[r]; er = Et[r]; }
                    MID[i] = m;
                    WEST[i] = (m << 1) | (wl >>> 31);
                    EAST[i] = (m >>> 1) | ((er & 1) << 31);
                }

                const out = new Uint32Array(32);
                let any = 0;
                if (needSp) randomMask(SP_MASK, pSp, rng);
                if (needDie) randomMask(DIE_MASK, pDie, rng);
                for (let r = 0; r < 32; r++) {
                    const u = r, m = r + 1, d = r + 2;
                    // Zeilensumme oben (3 Bits), unten (3 Bits), mitte (2 Bits)
                    const a = WEST[u], b = MID[u], c = EAST[u];
                    const s1 = a ^ b ^ c, c1 = (a & b) | (c & (a ^ b));
                    const e = WEST[d], f = MID[d], g = EAST[d];
                    const s2 = e ^ f ^ g, c2 = (e & f) | (g & (e ^ f));
                    const h = WEST[m], i2 = EAST[m];
                    const s3 = h ^ i2, c3 = h & i2;
                    const n0 = s1 ^ s2 ^ s3;
                    const k1 = (s1 & s2) | (s3 & (s1 ^ s2));
                    const uu = c1 ^ c2, vv = c3 ^ k1;
                    const n1 = uu ^ vv;
                    const x1 = c1 & c2, x2 = c3 & k1, x3 = uu & vv;
                    const n2 = x1 ^ x2 ^ x3;
                    const n3 = x1 & x2;
                    const alive = MID[m];
                    const any1 = n0 | n1 | n2 | n3;
                    const nn0 = ~n0, nn1 = ~n1, nn2 = ~n2, nn3 = ~n3;
                    let born = 0, surv = 0;
                    for (let q = 0; q <= 8; q++) {
                        const eq = ((q & 1) ? n0 : nn0) & ((q & 2) ? n1 : nn1) & ((q & 4) ? n2 : nn2) & ((q & 8) ? n3 : nn3);
                        if (q === birthHere) born = eq;
                        if (q >= survLo && q <= survHi) surv |= eq;
                    }
                    let will = (alive & surv) | (~alive & born);
                    if (needSp) will |= SP_MASK[r] & (alive | any1);
                    if (needDie) will &= ~(DIE_MASK[r] & (any1 | alive));
                    out[r] = will;
                    any |= will;
                }
                if (any !== 0) {
                    result.push([ty, tx, out]);
                    for (let r = 0; r < 32; r++) count += popcount(out[r]);
                }
            }
        }

        // Spontanes Leben im Sichtfeld
        const total = viewport.cols * viewport.rows;
        const expected = Math.min(total * pSp, 1000);
        const actual = Math.floor(expected) + (rng() < (expected % 1) ? 1 : 0);
        let born = null;            // nur angelegt, wenn wirklich spontan etwas entsteht
        for (let i = 0; i < actual; i++) {
            const col = Math.floor(rng() * viewport.cols);
            const row = Math.floor(rng() * viewport.rows);
            const x = Math.floor(viewport.x + col), y = Math.floor(viewport.y + row);
            checkCell(x, y);
            if (born === null) {
                born = new Map();
                for (const e of result) mapSet(born, e[1], e[0], e[2]);
            }
            const tx = Math.floor(x / 32), ty = Math.floor(y / 32);
            let t = mapGet(born, tx, ty);
            if (t === undefined) { t = new Uint32Array(32); mapSet(born, tx, ty, t); result.push([ty, tx, t]); }
            const bit = 1 << (x - tx * 32), r = y - ty * 32;
            if ((t[r] & bit) === 0) { t[r] |= bit; count++; }
        }
        const next = CellStore.fromSnapshot(pack(result, count));
        next.voidCapped = voidCapped;
        return next;
    }

    const api = { CellStore, step, TILE_LIMIT, VOID_TILE_LIMIT };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.LifeCore = api;
})(typeof self !== 'undefined' ? self : this);
