/**
 * Rechenkern fuer game0f1ife: dichtes Bitgrid in Kacheln.
 * Eine Kachel = 32 x 32 Zellen = 32 Uint32-Zeilen, Bit c einer Zeile = Spalte c (LSB links).
 * Eine Generation rechnet 32 Zellen je Wortoperation (bit-sliced Nachbarzaehler).
 * Gleiche Regeln wie vorher: Geburt bei genau birthCount Nachbarn, Ueberleben bei
 * survivalMin..survivalMax, spontanes Leben, zufaelliger Tod, spontane Zellen im Sichtfeld.
 * Laeuft im Worker (importScripts), im Hauptthread (script-Tag) und in Node (require).
 */
(function (root) {
    'use strict';

    const COORD_OFFSET = 0x100000;   // wie bisher: Koordinaten -2^20 .. 2^20
    const TILE_COLS = 0x10000;       // Kacheln je Zeile (2^21 / 32)

    // Alte Zellschluessel (x+OFF) + (y+OFF)*2^21 <-> Koordinaten
    function cellKey(x, y) { return (x + COORD_OFFSET) + (y + COORD_OFFSET) * 0x200000; }
    function parseKey(key) {
        const xo = key % 0x200000;
        return [xo - COORD_OFFSET, Math.floor(key / 0x200000) - COORD_OFFSET];
    }

    function popcount(v) {
        v = v - ((v >>> 1) & 0x55555555);
        v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
        return (((v + (v >>> 4)) & 0x0F0F0F0F) * 0x01010101) >>> 24;
    }

    // Kachel-Schluessel aus Kachelkoordinaten (tx, ty >= 0)
    function tileKey(tx, ty) { return ty * TILE_COLS + tx; }

    /**
     * Zellmenge. Zwei Schichten: unveraenderlicher Schnappschuss (sortierte Kachelschluessel + Daten,
     * ohne Aufbaukosten aus einer Worker-Nachricht uebernehmbar) und ein Ueberlagerungs-Map fuer Aenderungen.
     */
    class CellStore {
        constructor() {
            this.snapKeys = new Uint32Array(0);
            this.snapData = new Uint32Array(0);
            this.over = new Map();        // tileKey -> Uint32Array(32), ersetzt die Schnappschuss-Kachel
            this.size = 0;
            this._ck = -1; this._ct = null;   // Einzel-Cache fuer has()
        }

        static fromSnapshot(snap) {
            const s = new CellStore();
            s.snapKeys = snap.keys;
            s.snapData = snap.data;
            s.size = snap.count;
            return s;
        }

        _find(k) {
            const keys = this.snapKeys;
            let lo = 0, hi = keys.length - 1;
            while (lo <= hi) {
                const mid = (lo + hi) >>> 1;
                const v = keys[mid];
                if (v === k) return mid;
                if (v < k) lo = mid + 1; else hi = mid - 1;
            }
            return -1;
        }

        // Kachelzeilen lesen (ohne Kopie), null wenn leer
        tile(k) {
            if (k === this._ck) return this._ct;
            let t = this.over.get(k);
            if (t === undefined) {
                const i = this._find(k);
                t = i < 0 ? null : this.snapData.subarray(i * 32, i * 32 + 32);
            }
            this._ck = k; this._ct = t;
            return t;
        }

        has(x, y) {
            const px = x + COORD_OFFSET, py = y + COORD_OFFSET;
            if (px < 0 || py < 0 || px >= 0x200000 || py >= 0x200000) return false;
            const t = this.tile(tileKey(px >> 5, py >> 5));
            return t !== null && (t[py & 31] >>> (px & 31) & 1) === 1;
        }

        // Kachel zum Schreiben holen (Kopie in die Ueberlagerung)
        _writable(k, create) {
            let t = this.over.get(k);
            if (t !== undefined) return t;
            const i = this._find(k);
            if (i < 0) {
                if (!create) return null;
                t = new Uint32Array(32);
            } else {
                t = this.snapData.slice(i * 32, i * 32 + 32);
            }
            this.over.set(k, t);
            this._ck = -1;
            return t;
        }

        add(x, y) {
            const px = x + COORD_OFFSET, py = y + COORD_OFFSET;
            if (px < 0 || py < 0 || px >= 0x200000 || py >= 0x200000) return;
            const t = this._writable(tileKey(px >> 5, py >> 5), true);
            const bit = 1 << (px & 31), r = py & 31;
            if ((t[r] & bit) === 0) { t[r] |= bit; this.size++; }
        }

        delete(x, y) {
            const px = x + COORD_OFFSET, py = y + COORD_OFFSET;
            if (px < 0 || py < 0 || px >= 0x200000 || py >= 0x200000) return;
            const k = tileKey(px >> 5, py >> 5);
            if (!this.has(x, y)) return;
            const t = this._writable(k, false);
            t[py & 31] &= ~(1 << (px & 31));
            this.size--;
        }

        clear() {
            this.snapKeys = new Uint32Array(0);
            this.snapData = new Uint32Array(0);
            this.over.clear();
            this.size = 0;
            this._ck = -1; this._ct = null;
        }

        // alle nichtleeren Kacheln als Map tileKey -> Zeilen (Kopie nur fuer Ueberlagerung nicht noetig)
        forEachTile(fn) {
            const keys = this.snapKeys;
            for (let i = 0; i < keys.length; i++) {
                const k = keys[i];
                if (this.over.has(k)) continue;
                fn(k, this.snapData.subarray(i * 32, i * 32 + 32));
            }
            for (const [k, t] of this.over) fn(k, t);
        }

        // Alte Schluessel (nur fuer Tests / init)
        keys() {
            const out = [];
            this.forEachTile((k, t) => {
                const tx = k % TILE_COLS, ty = Math.floor(k / TILE_COLS);
                for (let r = 0; r < 32; r++) {
                    let w = t[r];
                    while (w !== 0) {
                        const c = 31 - Math.clz32(w & -w);
                        w &= w - 1;
                        out.push(cellKey(tx * 32 + c - COORD_OFFSET, ty * 32 + r - COORD_OFFSET));
                    }
                }
            });
            return out;
        }

        // Sortierter, uebertragbarer Schnappschuss ohne leere Kacheln
        snapshot() {
            if (this.over.size === 0) return { keys: this.snapKeys.slice(), data: this.snapData.slice(), count: this.size };
            const list = [];
            this.forEachTile((k, t) => {
                for (let r = 0; r < 32; r++) if (t[r] !== 0) { list.push(k); return; }
            });
            list.sort((a, b) => a - b);
            const keys = new Uint32Array(list.length);
            const data = new Uint32Array(list.length * 32);
            for (let i = 0; i < list.length; i++) {
                keys[i] = list[i];
                data.set(this.tile(list[i]), i * 32);
            }
            this._ck = -1;
            return { keys, data, count: this.size };
        }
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
    const NB = [0, 0, 0, 0, 0, 0, 0, 0, 0];   // Nachbarkacheln (Wiederverwendung)

    /**
     * Eine Generation. cfg: birthCount, survivalMin, survivalMax, spontaneousLife, randomDeath.
     * viewport: {x, y, cols, rows}. rng: Zufallsquelle (Standard Math.random).
     * Gibt einen neuen CellStore zurueck (der alte bleibt unveraendert).
     */
    function step(store, cfg, viewport, rng) {
        rng = rng || Math.random;
        const birth = cfg.birthCount, smin = cfg.survivalMin, smax = cfg.survivalMax;
        const pSp = cfg.spontaneousLife, pDie = cfg.randomDeath;

        // Zaehler-Masken: nur Nachbarzahl 1..8 loest Regeln aus (wie der alte Map-Algorithmus)
        const birthOk = Number.isInteger(birth) && birth >= 1 && birth <= 8;
        const survLo = Math.max(1, Math.ceil(smin)), survHi = Math.min(8, Math.floor(smax));
        // Nicht ganzzahlige Reglerwerte: alter Code verglich count >= min, count <= max, count === birth
        const birthEq = birthOk ? birth : -1;

        // Arbeitsliste: lebende Kacheln und die Nachbarn, in die ein Randbit hineinwirkt
        const live = new Map();
        const work = new Set();
        store.forEachTile((k, t) => {
            let any = 0;
            for (let r = 0; r < 32; r++) any |= t[r];
            if (any === 0) return;
            live.set(k, t);
        });
        for (const [k, t] of live) {
            work.add(k);
            const tx = k % TILE_COLS, ty = (k - tx) / TILE_COLS;
            let top = t[0], bot = t[31], left = 0, right = 0;
            for (let r = 0; r < 32; r++) { left |= t[r] & 1; right |= (t[r] >>> 31) & 1; }
            const hasTop = top !== 0, hasBot = bot !== 0;
            const hasL = left !== 0, hasR = right !== 0;
            if (hasL && tx > 0) work.add(k - 1);
            if (hasR && tx < TILE_COLS - 1) work.add(k + 1);
            if (hasTop && ty > 0) work.add(k - TILE_COLS);
            if (hasBot && ty < TILE_COLS - 1) work.add(k + TILE_COLS);
            if ((t[0] & 1) !== 0 && tx > 0 && ty > 0) work.add(k - TILE_COLS - 1);
            if (((t[0] >>> 31) & 1) !== 0 && tx < TILE_COLS - 1 && ty > 0) work.add(k - TILE_COLS + 1);
            if ((t[31] & 1) !== 0 && tx > 0 && ty < TILE_COLS - 1) work.add(k + TILE_COLS - 1);
            if (((t[31] >>> 31) & 1) !== 0 && tx < TILE_COLS - 1 && ty < TILE_COLS - 1) work.add(k + TILE_COLS + 1);
        }

        const result = new Map();
        const spMask = new Uint32Array(32), dieMask = new Uint32Array(32);
        const cur = new Uint32Array(34 * 3);       // Zeilen mit je einer Zeile Rand oben/unten: [links | mitte | rechts]
        const get = (k) => live.get(k) || ZERO;
        let count = 0;

        for (const k of work) {
            const tx = k % TILE_COLS, ty = (k - tx) / TILE_COLS;
            const has = (dx, dy) => {
                const x = tx + dx, y = ty + dy;
                if (x < 0 || y < 0 || x >= TILE_COLS || y >= TILE_COLS) return ZERO;
                return get(k + dy * TILE_COLS + dx);
            };
            const C = get(k);
            const N = has(0, -1), S = has(0, 1), Wt = has(-1, 0), Et = has(1, 0);
            const NW = has(-1, -1), NE = has(1, -1), SW = has(-1, 1), SE = has(1, 1);

            // Zeile y (-1..32) als Tripel (mitte, westlicher-Nachbarbit-Vektor, oestlicher) aufbauen
            // mitte(r), W(r) = Wert der Zelle links, E(r) = Wert der Zelle rechts
            const mid = new Uint32Array(34), west = new Uint32Array(34), east = new Uint32Array(34);
            for (let i = 0; i < 34; i++) {
                const r = i - 1;
                let m, wl, er;   // m = Zeile in dieser Kachel, wl = linke Kachel dieselbe Zeile, er = rechte Kachel
                if (r < 0) { m = N[31]; wl = NW[31]; er = NE[31]; }
                else if (r > 31) { m = S[0]; wl = SW[0]; er = SE[0]; }
                else { m = C[r]; wl = Wt[r]; er = Et[r]; }
                mid[i] = m;
                west[i] = (m << 1) | (wl >>> 31);
                east[i] = (m >>> 1) | ((er & 1) << 31);
            }

            const out = new Uint32Array(32);
            let any = 0;
            const needSp = pSp > 0, needDie = pDie > 0;
            if (needSp) randomMask(spMask, pSp, rng);
            if (needDie) randomMask(dieMask, pDie, rng);
            for (let r = 0; r < 32; r++) {
                const u = r, m = r + 1, d = r + 2;
                // Zeilensumme oben (3 Bits), unten (3 Bits), mitte (2 Bits)
                const a = west[u], b = mid[u], c = east[u];
                const s1 = a ^ b ^ c, c1 = (a & b) | (c & (a ^ b));
                const e = west[d], f = mid[d], g = east[d];
                const s2 = e ^ f ^ g, c2 = (e & f) | (g & (e ^ f));
                const h = west[m], i2 = east[m];
                const s3 = h ^ i2, c3 = h & i2;
                const n0 = s1 ^ s2 ^ s3;
                const k1 = (s1 & s2) | (s3 & (s1 ^ s2));
                const uu = c1 ^ c2, vv = c3 ^ k1;
                const n1 = uu ^ vv;
                const x1 = c1 & c2, x2 = c3 & k1, x3 = uu & vv;
                const n2 = x1 ^ x2 ^ x3;
                const n3 = x1 & x2;
                const alive = mid[m];
                const any1 = n0 | n1 | n2 | n3;
                const nn0 = ~n0, nn1 = ~n1, nn2 = ~n2, nn3 = ~n3;
                let born = 0, surv = 0;
                for (let q = 1; q <= 8; q++) {
                    const eq = ((q & 1) ? n0 : nn0) & ((q & 2) ? n1 : nn1) & ((q & 4) ? n2 : nn2) & ((q & 8) ? n3 : nn3);
                    if (q === birthEq) born = eq;
                    if (q >= survLo && q <= survHi) surv |= eq;
                }
                let will = (alive & surv) | (~alive & born);
                if (needSp) will |= spMask[r] & (alive | any1);
                if (needDie) will &= ~(dieMask[r] & any1);
                out[r] = will;
                any |= will;
            }
            if (any !== 0) {
                result.set(k, out);
                for (let r = 0; r < 32; r++) count += popcount(out[r]);
            }
        }

        // Spontanes Leben im Sichtfeld (wie vorher)
        const total = viewport.cols * viewport.rows;
        const expected = Math.min(total * pSp, 1000);
        const actual = Math.floor(expected) + (rng() < (expected % 1) ? 1 : 0);
        for (let i = 0; i < actual; i++) {
            const col = Math.floor(rng() * viewport.cols);
            const row = Math.floor(rng() * viewport.rows);
            const px = Math.floor(viewport.x + col) + COORD_OFFSET, py = Math.floor(viewport.y + row) + COORD_OFFSET;
            if (px < 0 || py < 0 || px >= 0x200000 || py >= 0x200000) continue;
            const k = tileKey(px >> 5, py >> 5);
            let t = result.get(k);
            if (t === undefined) { t = new Uint32Array(32); result.set(k, t); }
            const bit = 1 << (px & 31), r = py & 31;
            if ((t[r] & bit) === 0) { t[r] |= bit; count++; }
        }
        const next = new CellStore();
        const list = Array.from(result.keys()).sort((a, b) => a - b);
        const keys = new Uint32Array(list.length), data = new Uint32Array(list.length * 32);
        for (let i = 0; i < list.length; i++) { keys[i] = list[i]; data.set(result.get(list[i]), i * 32); }
        next.snapKeys = keys; next.snapData = data; next.size = count;
        return next;
    }

    const api = { CellStore, step, cellKey, parseKey, COORD_OFFSET };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.LifeCore = api;
})(typeof self !== 'undefined' ? self : this);
