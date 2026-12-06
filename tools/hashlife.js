/**
 * HashLife fuer game0f1ife: die Welt als Quadtree, in dem jedes Muster nur einmal existiert.
 * Gleiche Teilbilder sind derselbe Knoten (hash-consing); was ein Knoten in 2^k Generationen wird,
 * wird einmal gerechnet und gemerkt. Darum laeuft eine Glider Gun in Spruengen von Tausenden Generationen.
 *
 * Gilt fuer jede deterministische Regel: Geburt bei genau birthCount (0..8) Nachbarn, Ueberleben bei
 * survivalMin..survivalMax (0 zaehlt mit). Zufall rechnet life-core.
 * Birth 0 (Golly-Verfahren, siehe life-core derive): gespeichert ist die Abweichung vom einheitlichen Hintergrund
 * (im Baum Hintergrund 0), gerechnet wird mit der abgeleiteten Regel ohne Birth 0. Wechselt der Hintergrund jede
 * Generation (Birth 0 ohne Survive 8), gelten zwei Regeln im Wechsel: Ergebnisse haengen dann an der Phase
 * (RES0/RES1), eine Generation dreht die Phase, jeder Sprung 2^k mit k >= 1 laesst sie.
 *
 * Knoten 0 und 1 sind die beiden Zellen: nichts und eins. Alles andere ist aus ihnen zusammengesetzt.
 * Speicher: Typed Arrays (vier Kinder, Ebene, Bevoelkerung, gemerktes Ergebnis), Hash-Tabelle mit offener Adressierung.
 * Laeuft im Worker (importScripts nach life-core.js), in Node (require).
 */
(function (root) {
    'use strict';

    const LC = typeof module !== 'undefined' && module.exports ? require('./life-core.js') : root.LifeCore;

    // Zahlen bis 2^53 sind genau; die Wurzel liegt bei -2^(L-1), also hoechstens Ebene 54
    const MAX_LEVEL = 54;
    // Mindestebene der Wurzel: 2^6 = zwei Kacheln, Ursprung auf Kachelgrenze
    const MIN_LEVEL = 6;

    // Ebene 2 (4 x 4): Bit y*4+x. Ebene 1 (2 x 2): Bit y*2+x.
    function spread(b) { return (b & 3) | ((b & 12) << 2); }

    class HashLife {
        constructor(cfg) {
            this.cap = 1 << 16;
            this._alloc(this.cap);
            this.n = 2;                       // 0 = nichts, 1 = eins
            this.POP[1] = 1;
            this.LV[0] = 0; this.LV[1] = 0;
            this.tableMask = (1 << 17) - 1;
            this.table = new Int32Array(this.tableMask + 1);
            this.alt = false;                 // Hintergrund wechselt jede Generation: zwei Regeln, Ergebnisse je Phase
            this.inv = 0;                     // echtes Hintergrundbit des Zustands (= Phase)
            this.RES1 = null;
            this.maxNodes = Infinity;         // ab hier raeumt step() auf (Worker setzt nach Geraetespeicher)
            this.gcCount = 0;
            this.k = -1;
            this.L1 = new Int32Array(16);
            for (let b = 0; b < 16; b++) this.L1[b] = this.join(b & 1, (b >> 1) & 1, (b >> 2) & 1, (b >> 3) & 1);
            this.setRule(cfg);
            this.clear();
        }

        _alloc(cap) {
            const grow = (A, old) => { const a = new A(cap); if (old) a.set(old.subarray(0, Math.min(old.length, cap))); return a; };
            this.NW = grow(Int32Array, this.NW); this.NE = grow(Int32Array, this.NE);
            this.SW = grow(Int32Array, this.SW); this.SE = grow(Int32Array, this.SE);
            this.LV = grow(Uint8Array, this.LV); this.POP = grow(Float64Array, this.POP);
            this.BITS = grow(Uint16Array, this.BITS);
            const oldRes = this.RES;
            this.RES = new Int32Array(cap).fill(-1);
            if (oldRes) this.RES.set(oldRes);
            const old1 = this.RES1;
            this.RES1 = this.alt ? new Int32Array(cap).fill(-1) : null;
            if (old1 && this.RES1) this.RES1.set(old1);
        }

        /**
         * Regel und Hintergrund des Zustands (cfg.bgInv). Gleichbleibender Hintergrund: eine Regel; wechselnder: zwei
         * (Phase = Hintergrundbit). Ein einmaliger Uebergang (Birth 0 mit Survive 8 aus Hintergrund 0) ist keine
         * HashLife-Lage: erst einen Schritt auf Kacheln rechnen.
         */
        setRule(cfg) {
            const r = LC.ruleOf(cfg), inv = cfg.bgInv ? 1 : 0;
            const alt = LC.derive(r, 0).next === 1 && LC.derive(r, 1).next === 0;
            if (!alt && !LC.steadyInv(r, inv)) throw new Error('hashlife: Hintergrund steht noch im Uebergang, erst einen Schritt auf Kacheln rechnen');
            const key = r.birthEq + ',' + r.survLo + ',' + r.survHi + (alt ? ',alt' : ',' + inv);
            const same = this.ruleKey === key;
            this.rule = r;
            this.inv = inv;
            this.alt = alt;
            if (same) return;
            this.ruleKey = key;
            const lut = (d) => {
                // 4 x 4 -> mittlere 2 x 2 nach einer Generation
                const T = new Int32Array(65536);
                for (let p = 0; p < 65536; p++) {
                    let out = 0;
                    for (let cy = 1; cy <= 2; cy++) for (let cx = 1; cx <= 2; cx++) {
                        let nb = 0;
                        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
                            if (dx || dy) nb += (p >> ((cy + dy) * 4 + cx + dx)) & 1;
                        }
                        const alive = (p >> (cy * 4 + cx)) & 1;
                        if (((alive ? d.sm : d.bm) >> nb) & 1) out |= 1 << ((cy - 1) * 2 + (cx - 1));
                    }
                    T[p] = this.L1[out];
                }
                return T;
            };
            if (alt) { this.LUT = lut(LC.derive(r, 0)); this.LUT1 = lut(LC.derive(r, 1)); }
            else { this.LUT = lut(LC.derive(r, inv)); this.LUT1 = this.LUT; }
            this.RES.fill(-1);
            this.RES1 = alt ? (this.RES1 || new Int32Array(this.cap)).fill(-1) : null;
            this.k = -1;
        }

        // Knoten aus vier Kindern, jeder nur einmal
        join(nw, ne, sw, se) {
            let h = (Math.imul(nw, 0x9E3779B1) ^ Math.imul(ne, 0x85EBCA77) ^ Math.imul(sw, 0xC2B2AE3D) ^ Math.imul(se, 0x27D4EB2F)) >>> 0;
            h = (h ^ (h >>> 15)) & this.tableMask;
            const T = this.table;
            for (;;) {
                const id = T[h] - 1;
                if (id < 0) break;
                if (this.NW[id] === nw && this.NE[id] === ne && this.SW[id] === sw && this.SE[id] === se) return id;
                h = (h + 1) & this.tableMask;
            }
            if (this.n >= this.cap) { this.cap *= 2; this._alloc(this.cap); }
            const id = this.n++;
            this.NW[id] = nw; this.NE[id] = ne; this.SW[id] = sw; this.SE[id] = se;
            const lv = this.LV[nw] + 1;
            this.LV[id] = lv;
            this.POP[id] = this.POP[nw] + this.POP[ne] + this.POP[sw] + this.POP[se];
            if (lv === 1) this.BITS[id] = nw | (ne << 1) | (sw << 2) | (se << 3);
            else if (lv === 2) this.BITS[id] = spread(this.BITS[nw]) | (spread(this.BITS[ne]) << 2) | (spread(this.BITS[sw]) << 8) | (spread(this.BITS[se]) << 10);
            T[h] = id + 1;
            if (this.n * 2 > this.tableMask) this._rehash();
            return id;
        }

        _rehash() {
            this.tableMask = this.tableMask * 2 + 1;
            const T = new Int32Array(this.tableMask + 1);
            for (let id = 2; id < this.n; id++) {
                let h = (Math.imul(this.NW[id], 0x9E3779B1) ^ Math.imul(this.NE[id], 0x85EBCA77) ^ Math.imul(this.SW[id], 0xC2B2AE3D) ^ Math.imul(this.SE[id], 0x27D4EB2F)) >>> 0;
                h = (h ^ (h >>> 15)) & this.tableMask;
                while (T[h] !== 0) h = (h + 1) & this.tableMask;
                T[h] = id + 1;
            }
            this.table = T;
        }

        empty(L) {
            if (!this._empty) this._empty = [0];
            while (this._empty.length <= L) { const e = this._empty[this._empty.length - 1]; this._empty.push(this.join(e, e, e, e)); }
            return this._empty[L];
        }

        clear() {
            this._empty = null;
            this.root = this.empty(MIN_LEVEL);
            this.rootL = MIN_LEVEL;
        }

        get population() { return this.POP[this.root]; }
        get origin() { return -(2 ** (this.rootL - 1)); }

        centre(n) { return this.join(this.SE[this.NW[n]], this.SW[this.NE[n]], this.NE[this.SW[n]], this.NW[this.SE[n]]); }
        hcentre(w, e) { return this.join(this.NE[w], this.NW[e], this.SE[w], this.SW[e]); }
        vcentre(n, s) { return this.join(this.SW[n], this.SE[n], this.NW[s], this.NE[s]); }

        // Mitte des Knotens (Ebene L-1), 2^min(k, L-2) Generationen weiter
        // Phase p (0/1): Hintergrundbit am Anfang; ohne Wechsel immer 0
        result(n, p) {
            const R = p === 1 ? this.RES1 : this.RES;
            const r = R[n];
            if (r >= 0) return r;
            const L = this.LV[n];
            let out;
            if (this.POP[n] === 0) out = this.NW[n];   // Leere bleibt leer (die abgeleitete Regel kennt keine Geburt aus dem Nichts)
            else if (L === 2) out = (p === 1 ? this.LUT1 : this.LUT)[this.BITS[n]];
            else {
                const nw = this.NW[n], ne = this.NE[n], sw = this.SW[n], se = this.SE[n];
                const n01 = this.hcentre(nw, ne), n10 = this.vcentre(nw, sw), n11 = this.centre(n);
                const n12 = this.vcentre(ne, se), n21 = this.hcentre(sw, se);
                let a, b, c, d, e, f, g, h, i;
                // zweite Runde: erst nach 2^(L-3) Generationen, die Phase dreht nur bei einer ungeraden Zahl (L = 3)
                let q = p;
                if (this.k >= L - 2) {
                    a = this.result(nw, p); b = this.result(n01, p); c = this.result(ne, p);
                    d = this.result(n10, p); e = this.result(n11, p); f = this.result(n12, p);
                    g = this.result(sw, p); h = this.result(n21, p); i = this.result(se, p);
                    if (this.alt && L === 3) q = p ^ 1;
                } else {
                    a = this.centre(nw); b = this.centre(n01); c = this.centre(ne);
                    d = this.centre(n10); e = this.centre(n11); f = this.centre(n12);
                    g = this.centre(sw); h = this.centre(n21); i = this.centre(se);
                }
                out = this.join(
                    this.result(this.join(a, b, d, e), q), this.result(this.join(b, c, e, f), q),
                    this.result(this.join(d, e, g, h), q), this.result(this.join(e, f, h, i), q));
            }
            R[n] = out;
            return out;
        }

        // Wurzel eine Ebene groesser, altes Bild in der Mitte
        expand() {
            if (this.rootL + 1 > MAX_LEVEL) throw new RangeError('hashlife: die Welt reicht ueber das Zaehlbare hinaus');
            const E = this.empty(this.rootL - 1), r = this.root;
            this.root = this.join(
                this.join(E, E, E, this.NW[r]), this.join(E, E, this.NE[r], E),
                this.join(E, this.SW[r], E, E), this.join(this.SE[r], E, E, E));
            this.rootL++;
        }

        // Liegt alles Lebende in der inneren Haelfte der Wurzel?
        centred() {
            const r = this.root, P = this.POP;
            const nw = this.NW[r], ne = this.NE[r], sw = this.SW[r], se = this.SE[r];
            const inner = P[this.SE[nw]] + P[this.SW[ne]] + P[this.NE[sw]] + P[this.NW[se]];
            return inner === P[r];
        }

        shrink() {
            while (this.rootL > MIN_LEVEL && this.centred()) { this.root = this.centre(this.root); this.rootL--; }
        }

        /** 2^k Generationen auf einmal */
        step(k) {
            if (k !== this.k) { this.RES.fill(-1, 0, this.n); if (this.RES1) this.RES1.fill(-1, 0, this.n); this.k = k; }
            while (this.rootL < k + 2 || !this.centred()) this.expand();
            this.expand();
            this.root = this.result(this.root, this.alt ? this.inv : 0);
            if (this.alt && k === 0) this.inv ^= 1;
            this.rootL--;
            this.shrink();
            if (this.n > this.maxNodes) this.gc();
        }

        // Nur behalten, was von der Wurzel aus erreichbar ist (gemerkte Ergebnisse gehen dabei verloren)
        gc() {
            const old = { NW: this.NW, NE: this.NE, SW: this.SW, SE: this.SE, n: this.n };
            const map = new Int32Array(old.n).fill(-1);
            map[0] = 0; map[1] = 1;
            this.cap = Math.max(1 << 16, 1 << Math.ceil(Math.log2(Math.max(2, old.n))));
            this.NW = this.NE = this.SW = this.SE = this.LV = this.POP = this.BITS = this.RES = this.RES1 = null;
            this._alloc(this.cap);
            this.POP[1] = 1;
            this.n = 2;
            this.tableMask = (1 << 17) - 1;
            this.table = new Int32Array(this.tableMask + 1);
            const copy = (id) => {
                if (map[id] >= 0) return map[id];
                const v = this.join(copy(old.NW[id]), copy(old.NE[id]), copy(old.SW[id]), copy(old.SE[id]));
                map[id] = v;
                return v;
            };
            this._empty = null;
            this.root = copy(this.root);
            this.L1 = this.L1.map(copy);
            const lut0 = this.LUT;
            this.LUT = lut0.map(copy);
            this.LUT1 = this.LUT1 === lut0 ? this.LUT : this.LUT1.map(copy);
            this.k = -1;
            this.gcCount++;
        }

        // Knoten mit Teilknoten `sub` (Ebene subL) an Stelle (x, y) relativ zum Knoten n (Ebene L)
        _put(n, L, x, y, sub, subL) {
            if (L === subL) return sub;
            const half = 2 ** (L - 1);
            const right = x >= half, down = y >= half;
            const nx = right ? x - half : x, ny = down ? y - half : y;
            let nw = this.NW[n], ne = this.NE[n], sw = this.SW[n], se = this.SE[n];
            if (!down && !right) nw = this._put(nw, L - 1, nx, ny, sub, subL);
            else if (!down) ne = this._put(ne, L - 1, nx, ny, sub, subL);
            else if (!right) sw = this._put(sw, L - 1, nx, ny, sub, subL);
            else se = this._put(se, L - 1, nx, ny, sub, subL);
            return this.join(nw, ne, sw, se);
        }

        // Wurzel so weit vergroessern, dass das Rechteck x0..x1, y0..y1 hineinpasst
        _fit(x0, y0, x1, y1) {
            for (;;) {
                const o = this.origin, s = 2 ** this.rootL;
                if (x0 >= o && y0 >= o && x1 < o + s && y1 < o + s) return;
                this.expand();
            }
        }

        setCell(x, y, alive) {
            LC.checkCell(x, y);
            this._fit(x, y, x, y);
            const o = this.origin;
            const cur = this.getCell(x, y);
            if (cur === !!alive) return;
            this.root = this._put(this.root, this.rootL, x - o, y - o, alive ? 1 : 0, 0);
        }

        getCell(x, y) {
            const o = this.origin, s = 2 ** this.rootL;
            if (x < o || y < o || x >= o + s || y >= o + s) return false;
            let n = this.root, L = this.rootL, lx = x - o, ly = y - o;
            while (L > 0) {
                const half = 2 ** (L - 1);
                const right = lx >= half, down = ly >= half;
                n = down ? (right ? this.SE[n] : this.SW[n]) : (right ? this.NE[n] : this.NW[n]);
                if (right) lx -= half;
                if (down) ly -= half;
                L--;
            }
            return n === 1;
        }

        // Kachel (32 x 32 Zeilen ab data[o]) als Knoten der Ebene 5
        _tileNode(data, o) {
            const build = (L, x, y) => {
                if (L === 1) {
                    const r0 = data[o + y], r1 = data[o + y + 1];
                    return this.L1[((r0 >>> x) & 1) | (((r0 >>> (x + 1)) & 1) << 1) | (((r1 >>> x) & 1) << 2) | (((r1 >>> (x + 1)) & 1) << 3)];
                }
                const h = 1 << (L - 1);
                return this.join(build(L - 1, x, y), build(L - 1, x + h, y), build(L - 1, x, y + h), build(L - 1, x + h, y + h));
            };
            return build(5, 0, 0);
        }

        /** Sortierten Kachel-Schnappschuss (life-core) uebernehmen, ersetzt die Welt */
        loadTiles(keys, data) {
            this.clear();
            const n = keys.length / 2;
            if (n === 0) return;
            let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
            for (let i = 0; i < n; i++) {
                const ty = keys[i * 2], tx = keys[i * 2 + 1];
                if (tx < x0) x0 = tx; if (tx > x1) x1 = tx; if (ty < y0) y0 = ty; if (ty > y1) y1 = ty;
            }
            LC.checkCell(x0 * 32, y0 * 32); LC.checkCell(x1 * 32 + 31, y1 * 32 + 31);
            this._fit(x0 * 32, y0 * 32, x1 * 32 + 31, y1 * 32 + 31);
            const o = this.origin;
            for (let i = 0; i < n; i++) {
                const t = this._tileNode(data, i * 32);
                if (t === this.empty(5)) continue;
                this.root = this._put(this.root, this.rootL, keys[i * 2 + 1] * 32 - o, keys[i * 2] * 32 - o, t, 5);
            }
        }

        // Knoten der Ebene L an Stelle (x, y) relativ zur Wurzelecke
        _nodeAt(x, y, L) {
            let n = this.root, l = this.rootL;
            while (l > L) {
                const half = 2 ** (l - 1);
                const right = x >= half, down = y >= half;
                n = down ? (right ? this.SE[n] : this.SW[n]) : (right ? this.NE[n] : this.NW[n]);
                if (right) x -= half;
                if (down) y -= half;
                l--;
            }
            return n;
        }

        /**
         * Kachel-Schnappschuss (life-core, sortiert) in die Welt dazulegen: gesetzt bleibt gesetzt.
         * Ein Pfad je Kachel statt einer je Zelle: ein Gebilde mit 360 000 Zellen sind gut 10 000 Kacheln.
         */
        addTiles(keys, data) {
            const n = keys.length / 2;
            if (n === 0) return;
            let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
            for (let i = 0; i < n; i++) {
                const ty = keys[i * 2], tx = keys[i * 2 + 1];
                if (tx < x0) x0 = tx; if (tx > x1) x1 = tx; if (ty < y0) y0 = ty; if (ty > y1) y1 = ty;
            }
            LC.checkCell(x0 * 32, y0 * 32); LC.checkCell(x1 * 32 + 31, y1 * 32 + 31);
            this._fit(x0 * 32, y0 * 32, x1 * 32 + 31, y1 * 32 + 31);
            const o = this.origin, rows = new Uint32Array(32);
            for (let i = 0; i < n; i++) {
                const x = keys[i * 2 + 1] * 32 - o, y = keys[i * 2] * 32 - o;
                const cur = this._nodeAt(x, y, 5);
                rows.set(data.subarray(i * 32, i * 32 + 32));
                if (this.POP[cur] !== 0) this._rows(cur, rows, 0);
                const t = this._tileNode(rows, 0);
                if (t !== cur) this.root = this._put(this.root, this.rootL, x, y, t, 5);
            }
        }

        /**
         * Zellrechteck x0..x1, y0..y1 (einschliesslich, auf Kachelgrenzen) leeren. Knoten ausserhalb bleiben dieselben,
         * die Arbeit hangelt sich nur an den Rand des Rechtecks entlang.
         */
        clearRect(x0, y0, x1, y1) {
            if ((x0 & 31) || (y0 & 31) || ((x1 + 1) & 31) || ((y1 + 1) & 31)) throw new RangeError('hashlife: clearRect nur auf Kachelgrenzen');
            const walk = (n, L, x, y) => {
                if (this.POP[n] === 0) return n;
                const s = 2 ** L;
                if (x > x1 || y > y1 || x + s <= x0 || y + s <= y0) return n;
                if (x >= x0 && y >= y0 && x + s - 1 <= x1 && y + s - 1 <= y1) return this.empty(L);
                const h = s / 2;
                return this.join(walk(this.NW[n], L - 1, x, y), walk(this.NE[n], L - 1, x + h, y),
                    walk(this.SW[n], L - 1, x, y + h), walk(this.SE[n], L - 1, x + h, y + h));
            };
            this.root = walk(this.root, this.rootL, this.origin, this.origin);
        }

        /** Rechteck leeren und den Kachel-Schnappschuss hineinlegen (Hybrid: Ergebnis der Grafikkarte zurueck in den Baum) */
        replaceRect(x0, y0, x1, y1, snap) {
            this.clearRect(x0, y0, x1, y1);
            if (snap.keys.length) this.addTiles(snap.keys, snap.data);
        }

        // Kacheln (Ebene 5) im Zellrechteck, fn(tx, ty, node)
        _tiles(x0, y0, x1, y1, fn) {
            const walk = (n, L, x, y) => {
                if (this.POP[n] === 0) return;
                const s = 2 ** L;
                if (x > x1 || y > y1 || x + s <= x0 || y + s <= y0) return;
                if (L === 5) { fn(x / 32, y / 32, n); return; }
                const h = s / 2;
                walk(this.NW[n], L - 1, x, y); walk(this.NE[n], L - 1, x + h, y);
                walk(this.SW[n], L - 1, x, y + h); walk(this.SE[n], L - 1, x + h, y + h);
            };
            walk(this.root, this.rootL, this.origin, this.origin);
        }

        _rows(n, out, o) {
            const fill = (n, L, x, y) => {
                if (this.POP[n] === 0) return;
                if (L === 2) {
                    const b = this.BITS[n];
                    for (let r = 0; r < 4; r++) out[o + y + r] |= ((b >>> (r * 4)) & 15) << x;
                    return;
                }
                const h = 1 << (L - 1);
                fill(this.NW[n], L - 1, x, y); fill(this.NE[n], L - 1, x + h, y);
                fill(this.SW[n], L - 1, x, y + h); fill(this.SE[n], L - 1, x + h, y + h);
            };
            fill(n, 5, 0, 0);
        }

        _snap(x0, y0, x1, y1) {
            const list = [];
            let count = 0;
            this._tiles(x0, y0, x1, y1, (tx, ty, n) => { list.push([ty, tx, n]); count += this.POP[n]; });
            list.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
            const keys = new Float64Array(list.length * 2), data = new Uint32Array(list.length * 32);
            for (let i = 0; i < list.length; i++) {
                keys[i * 2] = list[i][0]; keys[i * 2 + 1] = list[i][1];
                this._rows(list[i][2], data, i * 32);
            }
            return { keys, data, count };
        }

        /** Ganze Welt als sortierter Kachel-Schnappschuss */
        allTiles() { return this._snap(-Infinity, -Infinity, Infinity, Infinity); }

        /** Kacheln, die das Zellrechteck x0..x1, y0..y1 beruehren */
        tilesInRect(x0, y0, x1, y1) {
            return this._snap(Math.floor(x0 / 32) * 32, Math.floor(y0 / 32) * 32, x1, y1);
        }

        /**
         * Ganze Welt als Knotenbaum, zum Sichern ausserhalb des Workers: children[4 * (i - 2) ..] sind NW, NE, SW, SE
         * von Knoten i; 0 und 1 bleiben nichts und eins. Kinder stehen immer vor ihren Eltern, die Wurzel zuletzt.
         * Kostet nur die erreichbaren Knoten, nicht die Kacheln: ein Gun nach 2^40 Generationen bleibt klein.
         */
        exportTree() {
            const map = new Map([[0, 0], [1, 1]]);
            const out = [];
            const visit = (id) => {
                if (map.has(id)) return map.get(id);
                const nw = visit(this.NW[id]), ne = visit(this.NE[id]), sw = visit(this.SW[id]), se = visit(this.SE[id]);
                const v = out.length / 4 + 2;
                out.push(nw, ne, sw, se);
                map.set(id, v);
                return v;
            };
            const root = visit(this.root);
            return { children: Int32Array.from(out), root, rootL: this.rootL };
        }

        /** Gegenstueck zu exportTree */
        static fromTree(tree, cfg) {
            const h = new HashLife(cfg);
            const c = tree.children, n = c.length / 4;
            const ids = new Int32Array(n + 2);
            ids[0] = 0; ids[1] = 1;
            for (let i = 0; i < n; i++) ids[i + 2] = h.join(ids[c[i * 4]], ids[c[i * 4 + 1]], ids[c[i * 4 + 2]], ids[c[i * 4 + 3]]);
            if (n > 0) { h.root = ids[tree.root]; h.rootL = tree.rootL; }
            return h;
        }

        /** Dichtebild (life-core densityAcc): Knoten, die auf ein Pixel fallen, zaehlen als Ganzes */
        density(acc) {
            const cp = acc.cellPx, W = acc.W, H = acc.H;
            const walk = (n, L, x, y) => {
                const pop = this.POP[n];
                if (pop === 0) return;
                const s = 2 ** L;
                const sx = (x - acc.vpX) * cp, sy = (y - acc.vpY) * cp, sp = s * cp;
                if (sx >= W || sy >= H || sx + sp <= 0 || sy + sp <= 0) return;
                if (sp <= 1 || L === 0) { LC.densityLit(acc, Math.floor(sx + sp / 2), Math.floor(sy + sp / 2), pop); return; }
                const h = s / 2;
                walk(this.NW[n], L - 1, x, y); walk(this.NE[n], L - 1, x + h, y);
                walk(this.SW[n], L - 1, x, y + h); walk(this.SE[n], L - 1, x + h, y + h);
            };
            walk(this.root, this.rootL, this.origin, this.origin);
        }
    }

    // groesster Sprung 2^k: step() braucht die Wurzel auf Ebene k + 2 und eine Ebene Luft
    const MAX_K = MAX_LEVEL - 3;
    const api = { HashLife, MAX_LEVEL, MAX_K };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.HashLifeCore = api;
})(typeof self !== 'undefined' ? self : this);
