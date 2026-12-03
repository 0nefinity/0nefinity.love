/**
 * Rechenkern fuer game0f1ife: dichtes Bitgrid in Kacheln.
 * Eine Kachel = 32 x 32 Zellen = 32 Uint32-Zeilen, Bit c einer Zeile = Spalte c (LSB links).
 * Eine Generation rechnet 32 Zellen je Wortoperation (bit-sliced Nachbarzaehler).
 * Regeln: Geburt bei genau birthCount Nachbarn, Ueberleben bei survivalMin..survivalMax
 * (0 Nachbarn zaehlt mit), spontanes Leben, zufaelliger Tod, spontane Zellen im Sichtfeld.
 * Die Welt hat keinen Rand: 2^21 x 2^21 Zellen, die sich zu einem Torus schliessen.
 * Wer weit genug nach rechts geht, kommt links wieder an; das Ende ist der Anfang.
 * Laeuft im Worker (importScripts), im Hauptthread (script-Tag) und in Node (require).
 */
(function (root) {
    'use strict';

    const COORD_OFFSET = 0x100000;   // Koordinaten -2^20 .. 2^20, danach geht es von vorn los
    const WORLD = 0x200000;          // Umfang der Welt in Zellen
    const TILE_COLS = 0x10000;       // Kacheln je Zeile (2^21 / 32)
    const TILE_MASK = TILE_COLS - 1;

    // Zellkoordinate -> Position 0 .. WORLD-1 (periodisch)
    function wrap(v) {
        v = (v + COORD_OFFSET) % WORLD;
        return v < 0 ? v + WORLD : v;
    }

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
            const px = wrap(x), py = wrap(y);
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
            const px = wrap(x), py = wrap(y);
            const t = this._writable(tileKey(px >> 5, py >> 5), true);
            const bit = 1 << (px & 31), r = py & 31;
            if ((t[r] & bit) === 0) { t[r] |= bit; this.size++; }
        }

        delete(x, y) {
            const px = wrap(x), py = wrap(y);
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
    // Arbeitszeilen einer Kachel (je eine Zeile Rand oben/unten), einmal angelegt und wiederverwendet
    const MID = new Uint32Array(34), WEST = new Uint32Array(34), EAST = new Uint32Array(34);
    const SP_MASK = new Uint32Array(32), DIE_MASK = new Uint32Array(32);

    // Nachbarkachel, die Welt schliesst sich an allen Seiten
    function nbKey(tx, ty, dx, dy) { return ((ty + dy) & TILE_MASK) * TILE_COLS + ((tx + dx) & TILE_MASK); }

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
            let left = 0, right = 0;
            for (let r = 0; r < 32; r++) { left |= t[r] & 1; right |= (t[r] >>> 31) & 1; }
            if (left !== 0) work.add(nbKey(tx, ty, -1, 0));
            if (right !== 0) work.add(nbKey(tx, ty, 1, 0));
            if (t[0] !== 0) work.add(nbKey(tx, ty, 0, -1));
            if (t[31] !== 0) work.add(nbKey(tx, ty, 0, 1));
            if ((t[0] & 1) !== 0) work.add(nbKey(tx, ty, -1, -1));
            if (((t[0] >>> 31) & 1) !== 0) work.add(nbKey(tx, ty, 1, -1));
            if ((t[31] & 1) !== 0) work.add(nbKey(tx, ty, -1, 1));
            if (((t[31] >>> 31) & 1) !== 0) work.add(nbKey(tx, ty, 1, 1));
        }
        // Geburt aus dem Nichts (0 Nachbarn): die unendliche Leere wird dort gerechnet, wo jemand hinsieht
        if (birthEq === 0 && viewport.cols > 0 && viewport.rows > 0) {
            const x0 = wrap(Math.floor(viewport.x)) >> 5, y0 = wrap(Math.floor(viewport.y)) >> 5;
            const nx = Math.min(TILE_COLS, Math.ceil(viewport.cols / 32) + 1);
            const ny = Math.min(TILE_COLS, Math.ceil(viewport.rows / 32) + 1);
            for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) work.add(nbKey(x0, y0, i, j));
        }

        const result = new Map();
        const get = (k) => live.get(k) || ZERO;
        const needSp = pSp > 0, needDie = pDie > 0;
        let count = 0;

        for (const k of work) {
            const tx = k % TILE_COLS, ty = (k - tx) / TILE_COLS;
            const C = get(k);
            const N = get(nbKey(tx, ty, 0, -1)), S = get(nbKey(tx, ty, 0, 1));
            const Wt = get(nbKey(tx, ty, -1, 0)), Et = get(nbKey(tx, ty, 1, 0));
            const NW = get(nbKey(tx, ty, -1, -1)), NE = get(nbKey(tx, ty, 1, -1));
            const SW = get(nbKey(tx, ty, -1, 1)), SE = get(nbKey(tx, ty, 1, 1));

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
                    if (q === birthEq) born = eq;
                    if (q >= survLo && q <= survHi) surv |= eq;
                }
                let will = (alive & surv) | (~alive & born);
                if (needSp) will |= SP_MASK[r] & (alive | any1);
                if (needDie) will &= ~(DIE_MASK[r] & (any1 | alive));
                out[r] = will;
                any |= will;
            }
            if (any !== 0) {
                result.set(k, out);
                for (let r = 0; r < 32; r++) count += popcount(out[r]);
            }
        }

        // Spontanes Leben im Sichtfeld
        const total = viewport.cols * viewport.rows;
        const expected = Math.min(total * pSp, 1000);
        const actual = Math.floor(expected) + (rng() < (expected % 1) ? 1 : 0);
        for (let i = 0; i < actual; i++) {
            const col = Math.floor(rng() * viewport.cols);
            const row = Math.floor(rng() * viewport.rows);
            const px = wrap(Math.floor(viewport.x + col)), py = wrap(Math.floor(viewport.y + row));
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

    const api = { CellStore, step, cellKey, parseKey, wrap, COORD_OFFSET, WORLD, TILE_COLS };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.LifeCore = api;
})(typeof self !== 'undefined' ? self : this);
