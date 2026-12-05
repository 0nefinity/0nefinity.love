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
 *
 * Wie viel Leere "Birth 0" rechnet und wie viel spontanes Leben je Generation faellt, bestimmt der Aufrufer
 * (opts.maxVoidTiles, opts.maxSprinkle): der Worker misst, was die Hardware schafft, und gibt es vor.
 * Ein Schritt laesst sich nach Kachelzeilen teilen (stepRows), so rechnen mehrere Worker an einer Generation.
 * Laeuft im Worker (importScripts), im Hauptthread (script-Tag) und in Node (require).
 */
(function (root) {
    'use strict';

    // Groesste Kachelkoordinate, deren 32 Zellen alle noch sicher zaehlbar sind
    const TILE_LIMIT = Math.floor(Number.MAX_SAFE_INTEGER / 32) - 1;
    // Ohne Vorgabe des Aufrufers (Tests, Node): so viel Leere rechnet "Birth 0" je Generation, so viel spontanes Leben faellt
    const VOID_TILE_LIMIT = 1 << 14;
    const SPRINKLE_LIMIT = 1000;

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
        return Math.imul((v + (v >>> 4)) & 0x0F0F0F0F, 0x01010101) >>> 24;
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

    // Erste Stelle i im sortierten Schnappschuss mit (ty_i, tx_i) >= (ty, tx)
    function lowerBound(keys, ty, tx) {
        let lo = 0, hi = keys.length / 2;
        while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            const vy = keys[mid * 2], vx = keys[mid * 2 + 1];
            if (vy < ty || (vy === ty && vx < tx)) lo = mid + 1; else hi = mid;
        }
        return lo;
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
            const i = lowerBound(this.snapKeys, ty, tx);
            return i < this.snapKeys.length / 2 && this.snapKeys[i * 2] === ty && this.snapKeys[i * 2 + 1] === tx ? i : -1;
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
            return this._packed();
        }

        // Ohne Ueberlagerung: der Schnappschuss selbst (keine Kopie), sonst neu gepackt
        normalized() {
            if (this.overCount !== 0) {
                const p = this._packed();
                this.snapKeys = p.keys; this.snapData = p.data;
                this.over.clear(); this.overCount = 0; this._cx = NaN; this._ct = null;
            }
            return { keys: this.snapKeys, data: this.snapData, count: this.size };
        }

        _packed() {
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

    /**
     * Zufall nach Ort und Generation statt nach Aufrufreihenfolge (optionaler Modus, Tests und GPU): ein Bit ist
     * gesetzt, wenn mix(Schluessel, Wortkoordinate, Bitnummer) < Schwelle. Gleiche Zelle, gleiche Generation, gleiche
     * Zahl, egal wer rechnet; tools/life-gpu.js rechnet dieselben u32-Operationen in WGSL und stimmt bitgleich ueberein.
     * hashRng(seed, gen) gibt {hashed, seed, gen}; der Aufrufer zaehlt gen je Generation hoch.
     */
    const HASH_C = 0x9E3779B9, HASH_S = 0x9E3779B1;
    function mix(x) {
        x ^= x >>> 16; x = Math.imul(x, 0x7feb352d);
        x ^= x >>> 15; x = Math.imul(x, 0x846ca68b);
        x ^= x >>> 16;
        return x >>> 0;
    }
    // Generationszaehler: Number, solange er exakt bleibt (<= 2^53-1), danach BigInt. Schritte wie 2^k mit k bis 51 summieren sich darueber.
    function addGen(a, b) {
        if (typeof a === 'number' && typeof b === 'number') { const s = a + b; if (s <= Number.MAX_SAFE_INTEGER) return s; }
        return BigInt(a) + BigInt(b);
    }
    // die unteren 32 Bit (Zufall der Regel haengt nur an ihnen), fuer Number und BigInt
    function lowGen(g) { return typeof g === 'bigint' ? Number(BigInt.asUintN(32, g)) : g >>> 0; }
    function hashRng(seed, gen) { return { hashed: true, seed: seed >>> 0, gen: gen >>> 0 }; }
    // stream: 1 spontanes Leben, 2 Tod, 3 Position spontaner Zellen im Sichtfeld
    function hashKey(h, stream) { return mix((mix((h.seed ^ Math.imul(stream, HASH_S)) >>> 0) + h.gen) >>> 0); }
    function hashThreshold(p) { return p <= 0 ? 0 : p >= 1 ? 0xFFFFFFFF : Math.min(0xFFFFFFFF, Math.ceil(p * 4294967296)); }
    // Maske fuer das Wort (tx, Zeile y = ty*32 + r)
    function hashWord(thr, key, tx, y) {
        if (thr === 0) return 0;
        if (thr === 0xFFFFFFFF) return 0xFFFFFFFF;
        const cw = mix((mix((key ^ (tx | 0)) >>> 0) ^ (y | 0)) >>> 0);
        let w = 0;
        for (let c = 0; c < 32; c++) if (mix((cw + Math.imul(c + 1, HASH_C)) >>> 0) < thr) w |= 1 << c;
        return w >>> 0;
    }
    function hashMask(out, thr, key, tx, ty) {
        for (let r = 0; r < 32; r++) out[r] = hashWord(thr, key, tx, ty * 32 + r);
    }
    // Zufallsstrom fuer spontane Zellen im Sichtfeld: Aufruf k gibt mix(key + k*C) / 2^32
    function hashStream(h) {
        const key = hashKey(h, 3);
        let k = 0;
        const u32 = () => mix((key + Math.imul(k++, HASH_C)) >>> 0);
        const f = () => u32() / 4294967296;
        f.u32 = u32;
        return f;
    }
    // Obere 32 Bit von a*b (exakt, ohne 64-Bit-Rechnung); GPU rechnet dasselbe in WGSL
    function mulhi32(a, b) {
        const a0 = a & 0xFFFF, a1 = a >>> 16, b0 = b & 0xFFFF, b1 = b >>> 16;
        const p00 = a0 * b0, p01 = a0 * b1, p10 = a1 * b0, p11 = a1 * b1;
        const mid = (p00 >>> 16) + (p01 & 0xFFFF) + (p10 & 0xFFFF);
        return (p11 + (p01 >>> 16) + (p10 >>> 16) + (mid >>> 16)) >>> 0;
    }

    // Regel aus der Konfiguration: Nachbarzahl 0..8; nicht ganzzahlige Geburt trifft nie (count === 2.5 gibt es nicht)
    function ruleOf(cfg) {
        const birth = cfg.birthCount, smin = cfg.survivalMin, smax = cfg.survivalMax;
        const birthEq = Number.isInteger(birth) && birth >= 0 && birth <= 8 ? birth : -1;
        const survLo = Math.max(0, Math.ceil(smin)), survHi = Math.min(8, Math.floor(smax));
        let sm = 0;
        for (let q = survLo; q <= survHi; q++) sm |= 1 << q;
        return { birthEq, survLo, survHi, bm: birthEq >= 0 ? 1 << birthEq : 0, sm };
    }

    /**
     * Birth 0 auf dem unendlichen Feld (Golly-Verfahren): der Hintergrund ist immer einheitlich, gespeichert wird nur
     * die endliche Abweichung s = real XOR inv (Hintergrund 0 im Speicher). inv = Hintergrundbit der echten Welt.
     * derive(rule, inv) gibt die Regel (9-Bit-Masken bm/sm, ohne Birth 0) fuer den Speicherzustand und das neue inv:
     * Nachbarzahl k im Speicher ist echt inv ? 8-k : k; bm[k] = naechster echter Wert einer Hintergrundzelle, sm[k] einer
     * Abweichungszelle, jeweils XOR neues inv. bm[0] ist damit immer 0: die Leere bleibt leer, nichts entsteht aus dem Nichts.
     */
    function derive(rule, inv) {
        inv = inv ? 1 : 0;
        const next = inv ? ((rule.sm >> 8) & 1) : (rule.bm & 1);
        let bm = 0, sm = 0;
        for (let k = 0; k < 9; k++) {
            const n = inv ? 8 - k : k;
            const fb = inv ? (rule.sm >> n) & 1 : (rule.bm >> n) & 1;     // Zelle real = inv
            const fs = inv ? (rule.bm >> n) & 1 : (rule.sm >> n) & 1;     // Zelle real = !inv
            bm |= (fb ^ next) << k; sm |= (fs ^ next) << k;
        }
        return { bm, sm, next };
    }
    // Ruhe (Quiet) und HashLife brauchen eine gleichbleibende Regel: das Hintergrundbit aendert sich nicht mehr
    function steadyInv(rule, inv) { return derive(rule, inv).next === (inv ? 1 : 0); }

    /**
     * Geburt aus dem Nichts (0 Nachbarn): die unendliche Leere wird dort gerechnet, wo jemand hinsieht.
     * Passt das Sichtfeld nicht in maxTiles Kacheln, wird ein Ausschnitt um die Bildmitte gerechnet:
     * die Grenze kommt von der Rechenlast, nicht vom Zoom, und der Ausschnitt ist als helles Feld zu sehen.
     * Ausserhalb entsteht nichts aus dem Nichts, sonst wuechse die Leere je Generation um einen Kachelring.
     * Gibt {x0, y0, x1, y1 (Kacheln, einschliesslich), capped} oder null.
     */
    function voidWindow(viewport, birthEq, maxTiles) {
        if (birthEq !== 0 || !(viewport.cols > 0) || !(viewport.rows > 0)) return null;
        let x0 = Math.floor(Math.floor(viewport.x) / 32), y0 = Math.floor(Math.floor(viewport.y) / 32);
        let nx = Math.ceil(viewport.cols / 32) + 1, ny = Math.ceil(viewport.rows / 32) + 1;
        let capped = false;
        maxTiles = Math.max(1, Math.floor(maxTiles));
        if (nx * ny > maxTiles) {
            capped = true;
            const ratio = Math.min(nx / ny, maxTiles);
            const cny = Math.max(1, Math.min(ny, Math.floor(Math.sqrt(maxTiles / ratio))));
            const cnx = Math.max(1, Math.min(nx, Math.floor(maxTiles / cny)));
            const cx = Math.floor((viewport.x + viewport.cols / 2) / 32), cy = Math.floor((viewport.y + viewport.rows / 2) / 32);
            x0 = cx - Math.floor(cnx / 2); y0 = cy - Math.floor(cny / 2);
            nx = cnx; ny = cny;
        }
        return { x0, y0, x1: x0 + nx - 1, y1: y0 + ny - 1, capped };
    }

    // Fenster nur fuer Zufallsregeln mit Birth 0 (dort ist die Welt nicht als endliche Abweichung darstellbar); sonst null
    function windowFor(cfg, viewport, maxTiles) {
        return cfg.spontaneousLife > 0 || cfg.randomDeath > 0 ? voidWindow(viewport, ruleOf(cfg).birthEq, maxTiles) : null;
    }

    // Arbeitszeilen einer Kachel (je eine Zeile Rand oben/unten), einmal angelegt und wiederverwendet
    let MID = new Uint32Array(34), WEST = new Uint32Array(34), EAST = new Uint32Array(34);
    let SP_MASK = new Uint32Array(32), DIE_MASK = new Uint32Array(32);

    // WASM-Kern (tools/wasm/life-kernel.wasm, SIMD, 4 Zeilen je Schritt): bitgleich zur JS-Schleife unten.
    // Die Arbeitszeilen liegen dann im Speicher des Moduls; ohne Kern (null) rechnet die JS-Schleife.
    let WK = null, WOUT = null;
    function useWasm(bytes) {
        const mod = bytes instanceof WebAssembly.Module ? bytes : new WebAssembly.Module(bytes);
        const e = new WebAssembly.Instance(mod, {}).exports;
        const buf = e.memory.buffer;
        MID = new Uint32Array(buf, e.MID.value, 34); WEST = new Uint32Array(buf, e.WEST.value, 34); EAST = new Uint32Array(buf, e.EAST.value, 34);
        SP_MASK = new Uint32Array(buf, e.SP.value, 32); DIE_MASK = new Uint32Array(buf, e.DIE.value, 32);
        WOUT = new Uint32Array(buf, e.OUT.value, 32);
        WK = { tile: e.tile, hashmask: e.hashmask, sp: e.SP.value, die: e.DIE.value };
    }
    function noWasm() {
        WK = null; WOUT = null;
        MID = new Uint32Array(34); WEST = new Uint32Array(34); EAST = new Uint32Array(34);
        SP_MASK = new Uint32Array(32); DIE_MASK = new Uint32Array(32);
    }
    let CAND = new Float64Array(1024);
    let ROWS = new Float64Array(1024);

    function pushTo(arr, n, v) {
        if (n >= arr.length) { const b = new Float64Array(arr.length * 2); b.set(arr); arr = b; }
        arr[n] = v;
        return arr;
    }

    // Zeile mit ty im Zeilenverzeichnis (rowTy aufsteigend), -1 wenn keine
    function findRow(rowTy, nRows, ty) {
        let lo = 0, hi = nRows - 1;
        while (lo <= hi) {
            const mid = (lo + hi) >>> 1, v = rowTy[mid];
            if (v === ty) return mid;
            if (v < ty) lo = mid + 1; else hi = mid - 1;
        }
        return -1;
    }

    /**
     * Eine Generation fuer die Kachelzeilen tyA..tyB (einschliesslich; -Infinity..Infinity = alles).
     * keys/data: sortierter Schnappschuss, der mindestens die Zeilen tyA-1..tyB+1 enthaelt.
     * win: Ausschnitt der Leere fuer Birth 0 (voidWindow) oder null.
     * Gibt den sortierten Schnappschuss der neuen Zeilen zurueck, dazu work = gerechnete Kacheln.
     * quiet (Quiet.prepare, nur deterministische Regeln): ruhige Kacheln kopieren statt rechnen; dann kommen
     * c1/c2 (Kachel anders als vor 1/2 Generationen), gone (verschwundene Kacheln) und skipped mit zurueck.
     */
    function stepRows(keys, data, cfg, win, tyA, tyB, rng, quiet) {
        rng = rng || Math.random;
        const hashed = rng.hashed === true;
        const rule = ruleOf(cfg);
        const pSp = cfg.spontaneousLife, pDie = cfg.randomDeath;
        const inv = cfg.bgInv ? 1 : 0;
        const rnd = pSp > 0 || pDie > 0;
        if (rnd && inv) throw new Error('Zufallsregel braucht Hintergrund 0 (Abweichungsdarstellung gilt nur ohne Zufall)');
        // Zufall: Birth 0 nur im Fenster (Altweg); sonst die abgeleitete Regel auf der Abweichung
        const dr = rnd ? { bm: rule.bm, sm: rule.sm } : derive(rule, inv);
        const smask = dr.sm;
        const thrSp = hashed ? hashThreshold(pSp) : 0, thrDie = hashed ? hashThreshold(pDie) : 0;
        const keySp = hashed ? hashKey(rng, 1) : 0, keyDie = hashed ? hashKey(rng, 2) : 0;
        const needSp = pSp > 0, needDie = pDie > 0;
        quiet = quiet || null;
        if (quiet !== null && (needSp || needDie || !steadyInv(rule, inv))) throw new Error('Ruhige Kacheln nur bei deterministischer Regel mit gleichbleibendem Hintergrund');
        const ch1 = quiet !== null ? quiet.ch1 : null, ch2 = quiet !== null ? quiet.ch2 : null;
        const dirty1 = quiet !== null ? dilate(quiet.gone1) : null, dirty2 = quiet !== null ? dilate(quiet.gone2) : null;
        const prevK = quiet !== null ? quiet.prevKeys : null, prevD = quiet !== null ? quiet.prevData : null;
        let pp = -1;   // Zeiger in den Schnappschuss vor einer Generation, waechst mit (ty, tx)
        const prevAt = (ty, tx) => {
            if (pp < 0) pp = lowerBound(prevK, ty, tx);
            const n = prevK.length / 2;
            while (pp < n && (prevK[pp * 2] < ty || (prevK[pp * 2] === ty && prevK[pp * 2 + 1] < tx))) pp++;
            return pp < n && prevK[pp * 2] === ty && prevK[pp * 2 + 1] === tx ? pp * 32 : -1;
        };
        let outC1 = null, outC2 = null, gone = null, goneN = 0, skipped = 0;

        // Zeilenverzeichnis: rowTy[r], Kacheln rowS[r]..rowS[r+1]-1
        const nTiles = keys.length / 2;
        const rowTy = [], rowS = [];
        for (let i = 0; i < nTiles; i++) {
            const y = keys[i * 2];
            if (i === 0 || y !== keys[i * 2 - 2]) { rowTy.push(y); rowS.push(i); }
        }
        const nRows = rowTy.length;
        rowS.push(nTiles);

        // Zielzeilen: jede lebende Zeile wirkt auf sich und ihre Nachbarzeilen, dazu die Zeilen der Leere
        let nt = 0;
        for (let r = 0; r < nRows; r++) {
            const y = rowTy[r];
            for (let d = -1; d <= 1; d++) if (y + d >= tyA && y + d <= tyB) ROWS = pushTo(ROWS, nt++, y + d);
        }
        if (win) {
            const a = Math.max(win.y0, tyA), b = Math.min(win.y1, tyB);
            for (let y = a; y <= b; y++) ROWS = pushTo(ROWS, nt++, y);
        }
        const targets = ROWS.subarray(0, nt).sort();

        let cap = 256, outN = 0, count = 0, work = 0;
        let outKeys = new Float64Array(cap * 2), outData = new Uint32Array(cap * 32);
        if (quiet !== null) { outC1 = new Uint8Array(cap); outC2 = new Uint8Array(cap); gone = new Float64Array(64); }

        let lastTy = NaN;
        for (let k = 0; k < nt; k++) {
            const ty = targets[k];
            if (ty === lastTy) continue;
            lastTy = ty;
            checkTile(0, ty);
            const rN = findRow(rowTy, nRows, ty - 1), rC = findRow(rowTy, nRows, ty), rS = findRow(rowTy, nRows, ty + 1);

            // Kandidaten dieser Zeile: Kacheln, in die ein lebendes Randbit hineinwirkt
            let nc = 0;
            if (rN >= 0) for (let i = rowS[rN]; i < rowS[rN + 1]; i++) {
                const b = data[i * 32 + 31];
                if (b === 0) continue;
                const tx = keys[i * 2 + 1];
                CAND = pushTo(CAND, nc++, tx);
                if (b & 1) CAND = pushTo(CAND, nc++, tx - 1);
                if (b >>> 31) CAND = pushTo(CAND, nc++, tx + 1);
            }
            if (rC >= 0) for (let i = rowS[rC]; i < rowS[rC + 1]; i++) {
                const tx = keys[i * 2 + 1];
                let left = 0, right = 0;
                for (let r = 0; r < 32; r++) { const w = data[i * 32 + r]; left |= w & 1; right |= w >>> 31; }
                CAND = pushTo(CAND, nc++, tx);
                if (left) CAND = pushTo(CAND, nc++, tx - 1);
                if (right) CAND = pushTo(CAND, nc++, tx + 1);
            }
            if (rS >= 0) for (let i = rowS[rS]; i < rowS[rS + 1]; i++) {
                const b = data[i * 32];
                if (b === 0) continue;
                const tx = keys[i * 2 + 1];
                CAND = pushTo(CAND, nc++, tx);
                if (b & 1) CAND = pushTo(CAND, nc++, tx - 1);
                if (b >>> 31) CAND = pushTo(CAND, nc++, tx + 1);
            }
            const inWinRow = win !== null && ty >= win.y0 && ty <= win.y1;
            if (inWinRow) for (let x = win.x0; x <= win.x1; x++) CAND = pushTo(CAND, nc++, x);
            if (nc === 0) continue;
            const cand = CAND.subarray(0, nc).sort();

            // Zeiger in die drei Nachbarzeilen, wandern mit den aufsteigenden Kandidaten
            let pN = rN >= 0 ? rowS[rN] : 0, pC = rC >= 0 ? rowS[rC] : 0, pS = rS >= 0 ? rowS[rS] : 0;
            const eN = rN >= 0 ? rowS[rN + 1] : 0, eC = rC >= 0 ? rowS[rC + 1] : 0, eS = rS >= 0 ? rowS[rS + 1] : 0;

            let lastTx = NaN;
            for (let c = 0; c < nc; c++) {
                const tx = cand[c];
                if (tx === lastTx) continue;
                lastTx = tx;
                checkTile(tx, 0);

                while (pN < eN && keys[pN * 2 + 1] < tx - 1) pN++;
                while (pC < eC && keys[pC * 2 + 1] < tx - 1) pC++;
                while (pS < eS && keys[pS * 2 + 1] < tx - 1) pS++;
                let nw = -1, nn = -1, ne = -1, w = -1, cc = -1, e = -1, sw = -1, ss = -1, se = -1;
                for (let q = pN; q < eN && q < pN + 3; q++) { const d = keys[q * 2 + 1] - tx; if (d === -1) nw = q * 32; else if (d === 0) nn = q * 32; else if (d === 1) ne = q * 32; }
                for (let q = pC; q < eC && q < pC + 3; q++) { const d = keys[q * 2 + 1] - tx; if (d === -1) w = q * 32; else if (d === 0) cc = q * 32; else if (d === 1) e = q * 32; }
                for (let q = pS; q < eS && q < pS + 3; q++) { const d = keys[q * 2 + 1] - tx; if (d === -1) sw = q * 32; else if (d === 0) ss = q * 32; else if (d === 1) se = q * 32; }

                if (outN >= cap) {
                    cap *= 2;
                    const k2 = new Float64Array(cap * 2); k2.set(outKeys); outKeys = k2;
                    const d2 = new Uint32Array(cap * 32); d2.set(outData); outData = d2;
                    if (quiet !== null) {
                        const a2 = new Uint8Array(cap); a2.set(outC1); outC1 = a2;
                        const b2 = new Uint8Array(cap); b2.set(outC2); outC2 = b2;
                    }
                }
                const o = outN * 32;

                // Ruhe: ist die ganze Nachbarschaft wie vor einer Generation, bleibt die Kachel wie sie ist
                // (f(S_t) = f(S_t-1) = S_t); ist sie wie vor zwei, kommt die Kachel von vor einer zurueck.
                if (ch1 !== null) {
                    let src = -1, srcData = null, mode = 0;
                    if (calm(ch1, nw, nn, ne, w, cc, e, sw, ss, se) && !hit(dirty1, ty, tx)) { mode = 1; src = cc; srcData = data; }
                    else if (ch2 !== null && calm(ch2, nw, nn, ne, w, cc, e, sw, ss, se) && !hit(dirty2, ty, tx)) { mode = 2; src = prevAt(ty, tx); srcData = prevD; }
                    if (mode !== 0) {
                        skipped++;
                        let any = 0, diff = 0;
                        for (let r = 0; r < 32; r++) {
                            const v = src < 0 ? 0 : srcData[src + r];
                            outData[o + r] = v;
                            any |= v;
                            if (mode === 2) diff |= v ^ (cc < 0 ? 0 : data[cc + r]);
                        }
                        if (any !== 0) {
                            outKeys[outN * 2] = ty;
                            outKeys[outN * 2 + 1] = tx;
                            for (let r = 0; r < 32; r++) count += popcount(outData[o + r]);
                            outC1[outN] = diff !== 0 ? 1 : 0;
                            outC2[outN] = 0;
                            outN++;
                        } else if (cc >= 0) gone = pushPair(gone, goneN++, ty, tx);
                        continue;
                    }
                }
                work++;

                // Zeile i (= r + 1, r von -1 bis 32): mitte, Wert der Zelle links (WEST), rechts (EAST)
                for (let i = 0; i < 34; i++) {
                    const r = i - 1;
                    let m, wl, er;
                    if (r < 0) { m = nn < 0 ? 0 : data[nn + 31]; wl = nw < 0 ? 0 : data[nw + 31]; er = ne < 0 ? 0 : data[ne + 31]; }
                    else if (r > 31) { m = ss < 0 ? 0 : data[ss]; wl = sw < 0 ? 0 : data[sw]; er = se < 0 ? 0 : data[se]; }
                    else { m = cc < 0 ? 0 : data[cc + r]; wl = w < 0 ? 0 : data[w + r]; er = e < 0 ? 0 : data[e + r]; }
                    MID[i] = m;
                    WEST[i] = (m << 1) | (wl >>> 31);
                    EAST[i] = (m >>> 1) | ((er & 1) << 31);
                }

                const bmHere = (dr.bm & 1) && !(inWinRow && tx >= win.x0 && tx <= win.x1) ? dr.bm & ~1 : dr.bm;
                let any = 0, diff = 0;
                if (WK !== null) {
                    const ty32 = (ty * 32) | 0;
                    if (needSp) { if (hashed) WK.hashmask(WK.sp, thrSp, keySp, tx, ty32); else randomMask(SP_MASK, pSp, rng); }
                    if (needDie) { if (hashed) WK.hashmask(WK.die, thrDie, keyDie, tx, ty32); else randomMask(DIE_MASK, pDie, rng); }
                    const res = WK.tile(bmHere, smask, (needSp ? 1 : 0) | (needDie ? 2 : 0));
                    any = res & 1; diff = res >> 1;
                    outData.set(WOUT, o);
                } else {
                if (needSp) { if (hashed) hashMask(SP_MASK, thrSp, keySp, tx, ty); else randomMask(SP_MASK, pSp, rng); }
                if (needDie) { if (hashed) hashMask(DIE_MASK, thrDie, keyDie, tx, ty); else randomMask(DIE_MASK, pDie, rng); }
                for (let r = 0; r < 32; r++) {
                    const u = r, m = r + 1, d = r + 2;
                    // Zeilensumme oben (3 Bits), unten (3 Bits), mitte (2 Bits)
                    const a = WEST[u], b = MID[u], c3 = EAST[u];
                    const s1 = a ^ b ^ c3, c1 = (a & b) | (c3 & (a ^ b));
                    const ee = WEST[d], f = MID[d], g = EAST[d];
                    const s2 = ee ^ f ^ g, c2 = (ee & f) | (g & (ee ^ f));
                    const h = WEST[m], i2 = EAST[m];
                    const s3 = h ^ i2, cm = h & i2;
                    const n0 = s1 ^ s2 ^ s3;
                    const k1 = (s1 & s2) | (s3 & (s1 ^ s2));
                    const uu = c1 ^ c2, vv = cm ^ k1;
                    const n1 = uu ^ vv;
                    const x1 = c1 & c2, x2 = cm & k1, x3 = uu & vv;
                    const n2 = x1 ^ x2 ^ x3;
                    const n3 = x1 & x2;
                    const alive = MID[m];
                    const any1 = n0 | n1 | n2 | n3;
                    const nn0 = ~n0, nn1 = ~n1, nn2 = ~n2, nn3 = ~n3;
                    // Bitmaske "genau q Nachbarn" nur fuer die Zahlen, die die Regel braucht
                    let born = 0, surv = 0;
                    for (let q = 0; q < 9; q++) {
                        if (((bmHere | smask) >> q & 1) === 0) continue;
                        const eq = ((q & 1) ? n0 : nn0) & ((q & 2) ? n1 : nn1) & ((q & 4) ? n2 : nn2) & ((q & 8) ? n3 : nn3);
                        if (bmHere >> q & 1) born |= eq;
                        if (smask >> q & 1) surv |= eq;
                    }
                    let will = (alive & surv) | (~alive & born);
                    if (needSp) will |= SP_MASK[r] & (alive | any1);
                    if (needDie) will &= ~(DIE_MASK[r] & (any1 | alive));
                    outData[o + r] = will;
                    any |= will;
                    diff |= will ^ alive;
                }
                }
                if (any !== 0) {
                    outKeys[outN * 2] = ty;
                    outKeys[outN * 2 + 1] = tx;
                    for (let r = 0; r < 32; r++) count += popcount(outData[o + r]);
                    if (quiet !== null) {
                        outC1[outN] = diff !== 0 ? 1 : 0;
                        if (diff === 0) outC2[outN] = ch1 === null ? 1 : ch1[cc >> 5];   // wie zuvor: so alt wie die Eingabe
                        else if (prevK === null) outC2[outN] = 1;
                        else {
                            const pv = prevAt(ty, tx);
                            let d2 = 0;
                            if (pv < 0) d2 = 1;
                            else for (let r = 0; r < 32; r++) if (outData[o + r] !== prevD[pv + r]) { d2 = 1; break; }
                            outC2[outN] = d2;
                        }
                    }
                    outN++;
                } else if (quiet !== null && cc >= 0) gone = pushPair(gone, goneN++, ty, tx);
            }
        }
        const res = { keys: outKeys.slice(0, outN * 2), data: outData.slice(0, outN * 32), count, work };
        if (quiet !== null) {
            res.c1 = outC1.slice(0, outN); res.c2 = outC2.slice(0, outN);
            res.gone = gone.slice(0, goneN * 2); res.skipped = skipped;
        }
        return res;
    }

    // Ruhe-Hilfen: alle neun Nachbarkacheln (Index*32 oder -1 = leer) unveraendert?
    function calm(ch, a, b, c, d, e, f, g, h, i) {
        return (a < 0 || ch[a >> 5] === 0) && (b < 0 || ch[b >> 5] === 0) && (c < 0 || ch[c >> 5] === 0) &&
            (d < 0 || ch[d >> 5] === 0) && (e < 0 || ch[e >> 5] === 0) && (f < 0 || ch[f >> 5] === 0) &&
            (g < 0 || ch[g >> 5] === 0) && (h < 0 || ch[h >> 5] === 0) && (i < 0 || ch[i >> 5] === 0);
    }
    // Verschwundene Kacheln (leer, aber vorher nicht) samt Nachbarn: dort gilt "leer = unveraendert" nicht
    function dilate(gone) {
        if (gone === null || gone.length === 0) return null;
        const m = new Map();
        for (let i = 0; i < gone.length; i += 2) {
            for (let dy = -1; dy <= 1; dy++) {
                const y = gone[i] + dy;
                let row = m.get(y);
                if (row === undefined) { row = new Set(); m.set(y, row); }
                for (let dx = -1; dx <= 1; dx++) row.add(gone[i + 1] + dx);
            }
        }
        return m;
    }
    function hit(m, ty, tx) {
        if (m === null) return false;
        const row = m.get(ty);
        return row !== undefined && row.has(tx);
    }
    function pushPair(arr, n, a, b) {
        if (n * 2 + 1 >= arr.length) { const c = new Float64Array(arr.length * 2); c.set(arr); arr = c; }
        arr[n * 2] = a; arr[n * 2 + 1] = b;
        return arr;
    }

    /**
     * Ruhige Kacheln ueber Generationen verfolgen (Koordinator). prepare(snap, cfg) vor stepRows: gibt das
     * quiet-Argument zurueck, oder null bei Zufall/Birth 0. Passt snap nicht zum letzten commit (Eingriff,
     * Regelwechsel, anderer Rechenweg), faengt es von vorn an: dann wird nichts uebersprungen, nur gemessen.
     * commit(snapIn, res) nach dem Schritt (res mit c1/c2/gone, auch zusammengesetzt per concatRows).
     */
    class Quiet {
        constructor() { this.reset(); }
        reset() {
            this.lastKeys = null; this.lastData = null; this.rule = '';
            this.ch1 = null; this.ch2 = null; this.gone1 = null; this.goneOld = null;
            this.prevKeys = null; this.prevData = null; this.prevPrevKeys = null;
        }
        prepare(snap, cfg) {
            const r = ruleOf(cfg), inv = cfg.bgInv ? 1 : 0;
            if (cfg.spontaneousLife > 0 || cfg.randomDeath > 0 || !steadyInv(r, inv)) { this.reset(); return null; }
            const rule = r.birthEq + ',' + r.survLo + ',' + r.survHi + ',' + inv;
            if (snap.keys !== this.lastKeys || snap.data !== this.lastData || rule !== this.rule) {
                this.reset();
                this.rule = rule;
                return { ch1: null, ch2: null, gone1: null, gone2: null, prevKeys: null, prevData: null };
            }
            // vor zwei Generationen da, jetzt weg: seit einer weg (und vor zweien da) oder seit zweien weg (und
            // noch immer). Genau, sonst blockiert eine Kachel, die mit Periode 2 kommt und geht, ihre Nachbarn.
            const g2 = [];
            const has = (keys, ty, tx) => { const i = lowerBound(keys, ty, tx); return i < keys.length / 2 && keys[i * 2] === ty && keys[i * 2 + 1] === tx; };
            for (let i = 0; i < this.gone1.length; i += 2) {
                if (this.prevPrevKeys === null || has(this.prevPrevKeys, this.gone1[i], this.gone1[i + 1])) g2.push(this.gone1[i], this.gone1[i + 1]);
            }
            if (this.goneOld !== null) for (let i = 0; i < this.goneOld.length; i += 2) {
                if (!has(snap.keys, this.goneOld[i], this.goneOld[i + 1])) g2.push(this.goneOld[i], this.goneOld[i + 1]);
            }
            return { ch1: this.ch1, ch2: this.ch2, gone1: this.gone1, gone2: Float64Array.from(g2), prevKeys: this.prevKeys, prevData: this.prevData };
        }
        commit(snapIn, res) {
            if (res.c1 === undefined) { this.reset(); return; }
            this.prevPrevKeys = this.prevKeys;
            this.prevKeys = snapIn.keys; this.prevData = snapIn.data;
            this.lastKeys = res.keys; this.lastData = res.data;
            this.ch1 = res.c1; this.ch2 = res.c2;
            this.goneOld = this.gone1; this.gone1 = res.gone;
        }
        // quiet-Argument fuer den Ausschnitt i0..i1 (Kacheln) eines Streifens, ohne Kopie
        static slice(q, i0, i1) {
            return {
                ch1: q.ch1 === null ? null : q.ch1.subarray(i0, i1), ch2: q.ch2 === null ? null : q.ch2.subarray(i0, i1),
                gone1: q.gone1, gone2: q.gone2, prevKeys: q.prevKeys, prevData: q.prevData,
            };
        }
    }

    /**
     * Ergebnisse der Streifen (aufsteigende Zeilen) zu einem Schnappschuss zusammensetzen.
     * shared: Ziel in SharedArrayBuffer (die naechste Generation teilen die Hilfs-Worker dann ohne Kopie).
     */
    function concatRows(results, shared) {
        let nk = 0, ng = 0, count = 0, work = 0, skipped = 0;
        const withQuiet = results.length > 0 && results.every(r => r.c1 !== undefined);
        for (const r of results) { nk += r.keys.length; count += r.count; work += r.work; if (withQuiet) { ng += r.gone.length; skipped += r.skipped; } }
        const n = nk / 2;
        const alloc = (T, len) => shared ? new T(new SharedArrayBuffer(len * T.BYTES_PER_ELEMENT)) : new T(len);
        const keys = alloc(Float64Array, nk), data = alloc(Uint32Array, n * 32);
        const res = { keys, data, count, work };
        if (withQuiet) { res.c1 = alloc(Uint8Array, n); res.c2 = alloc(Uint8Array, n); res.gone = new Float64Array(ng); res.skipped = skipped; }
        let o = 0, g = 0;
        for (const r of results) {
            const m = r.keys.length / 2;
            keys.set(r.keys, o * 2); data.set(r.data, o * 32);
            if (withQuiet) { res.c1.set(r.c1, o); res.c2.set(r.c2, o); res.gone.set(r.gone, g); g += r.gone.length; }
            o += m;
        }
        return res;
    }

    // Zwei sortierte Schnappschuesse mit verschiedenen Kacheln zusammenfuehren
    function merge(a, b) {
        const na = a.keys.length / 2, nb = b.keys.length / 2;
        const keys = new Float64Array((na + nb) * 2), data = new Uint32Array((na + nb) * 32);
        let i = 0, j = 0, o = 0;
        while (i < na || j < nb) {
            const takeA = j >= nb || (i < na && (a.keys[i * 2] < b.keys[j * 2] || (a.keys[i * 2] === b.keys[j * 2] && a.keys[i * 2 + 1] < b.keys[j * 2 + 1])));
            const src = takeA ? a : b, s = takeA ? i++ : j++;
            keys[o * 2] = src.keys[s * 2]; keys[o * 2 + 1] = src.keys[s * 2 + 1];
            data.set(src.data.subarray(s * 32, s * 32 + 32), o * 32);
            o++;
        }
        return { keys, data, count: a.count + b.count };
    }

    /**
     * Spontanes Leben im Sichtfeld: im Mittel cols*rows*p Zellen, hoechstens maxCells (dann capped).
     * Aendert snap (Bits setzen) oder gibt einen neuen Schnappschuss zurueck.
     */
    function sprinkleCount(viewport, p, maxCells, rng) {
        const total = viewport.cols * viewport.rows;
        let expected = total * p;
        const capped = expected > maxCells;
        if (capped) expected = maxCells;
        return { actual: Math.floor(expected) + (rng() < (expected % 1) ? 1 : 0), capped };
    }
    function sprinkle(snap, viewport, p, maxCells, rng) {
        rng = rng || Math.random;
        const { actual, capped } = sprinkleCount(viewport, p, maxCells, rng);
        if (actual <= 0) return { snap, capped };
        let extra = null;
        for (let i = 0; i < actual; i++) {
            const col = rng.u32 ? mulhi32(rng.u32(), viewport.cols) : Math.floor(rng() * viewport.cols);
            const row = rng.u32 ? mulhi32(rng.u32(), viewport.rows) : Math.floor(rng() * viewport.rows);
            const x = Math.floor(viewport.x + col), y = Math.floor(viewport.y + row);
            checkCell(x, y);
            const tx = Math.floor(x / 32), ty = Math.floor(y / 32);
            const bit = 1 << (x - tx * 32), r = y - ty * 32;
            const k = lowerBound(snap.keys, ty, tx);
            let t;
            if (k < snap.keys.length / 2 && snap.keys[k * 2] === ty && snap.keys[k * 2 + 1] === tx) {
                t = snap.data.subarray(k * 32, k * 32 + 32);
            } else {
                if (extra === null) extra = new Map();
                t = mapGet(extra, tx, ty);
                if (t === undefined) { t = new Uint32Array(32); mapSet(extra, tx, ty, t); }
            }
            if ((t[r] & bit) === 0) { t[r] |= bit; snap.count++; }
        }
        if (extra !== null) {
            const list = [];
            for (const [ty, row] of extra) for (const [tx, t] of row) list.push([ty, tx, t]);
            const add = pack(list, 0);
            snap = merge(snap, add);
        }
        return { snap, capped };
    }

    /**
     * Eine Generation. cfg: birthCount, survivalMin, survivalMax, spontaneousLife, randomDeath.
     * viewport: {x, y, cols, rows}. rng: Zufallsquelle (Standard Math.random).
     * opts: {maxVoidTiles, maxSprinkle} (Standard VOID_TILE_LIMIT, SPRINKLE_LIMIT).
     * Gibt einen neuen CellStore zurueck (der alte bleibt unveraendert).
     */
    function step(store, cfg, viewport, rng, opts) {
        rng = rng || Math.random;
        opts = opts || {};
        const snap = store.normalized ? store.snapshot() : store;
        const win = windowFor(cfg, viewport, opts.maxVoidTiles || VOID_TILE_LIMIT);
        const res = stepRows(snap.keys, snap.data, cfg, win, -Infinity, Infinity, rng);
        const sp = sprinkle(res, viewport, cfg.spontaneousLife, opts.maxSprinkle || SPRINKLE_LIMIT, rng.hashed ? hashStream(rng) : rng);
        const next = CellStore.fromSnapshot(sp.snap);
        const rnd = cfg.spontaneousLife > 0 || cfg.randomDeath > 0;
        next.inv = rnd ? 0 : derive(ruleOf(cfg), cfg.bgInv ? 1 : 0).next;
        next.voidCapped = win !== null && win.capped;
        next.sprinkleCapped = sp.capped;
        return next;
    }

    // Kacheln im Rechteck x0..x1, y0..y1 (Zellen, einschliesslich) als sortierter Schnappschuss
    function tilesInRect(keys, data, x0, y0, x1, y1) {
        const tx0 = Math.floor(x0 / 32), tx1 = Math.floor(x1 / 32), ty0 = Math.floor(y0 / 32), ty1 = Math.floor(y1 / 32);
        const n = keys.length / 2;
        const idx = [];
        let count = 0;
        for (let i = lowerBound(keys, ty0, tx0); i < n;) {
            const ty = keys[i * 2];
            if (ty > ty1) break;
            const tx = keys[i * 2 + 1];
            if (tx < tx0) { i = lowerBound(keys, ty, tx0); continue; }
            if (tx > tx1) { i = lowerBound(keys, ty + 1, tx0); continue; }
            idx.push(i);
            for (let r = 0; r < 32; r++) count += popcount(data[i * 32 + r]);
            i++;
        }
        const outK = new Float64Array(idx.length * 2), outD = new Uint32Array(idx.length * 32);
        for (let j = 0; j < idx.length; j++) {
            const i = idx[j];
            outK[j * 2] = keys[i * 2]; outK[j * 2 + 1] = keys[i * 2 + 1];
            outD.set(data.subarray(i * 32, i * 32 + 32), j * 32);
        }
        return { keys: outK, data: outD, count };
    }

    // === AUS DER FERNE: Dichtebild ===
    // acc: {vpX, vpY, cellPx (Zelle in Dichtepixeln), W, H, counts Float32Array(W*H), lit Int32Array(W*H), n}
    function densityAcc(vpX, vpY, cellPx, W, H) {
        return { vpX, vpY, cellPx, W, H, counts: new Float32Array(W * H), lit: new Int32Array(W * H), n: 0, inv: 0 };
    }
    function densityLit(acc, px, py, n) {
        if (px < 0 || py < 0 || px >= acc.W || py >= acc.H) return;
        const i = py * acc.W + px;
        if (acc.counts[i] === 0) acc.lit[acc.n++] = i;
        acc.counts[i] += n;
    }
    // Eine Kachel (tx, ty, Zeilen t, ab Stelle o) ins Dichtebild
    function densityTile(acc, tx, ty, t, o) {
        o = o || 0;
        const cellPx = acc.cellPx;
        const tilePx = 32 * cellPx;
        const sx = (tx * 32 - acc.vpX) * cellPx, sy = (ty * 32 - acc.vpY) * cellPx;
        if (sx >= acc.W || sy >= acc.H || sx + tilePx < 0 || sy + tilePx < 0) return;
        if (tilePx < 2) {
            // ganze Kachel faellt auf ein Pixel
            let n = 0;
            for (let r = 0; r < 32; r++) n += popcount(t[o + r]);
            if (n) densityLit(acc, Math.floor(sx + tilePx / 2), Math.floor(sy + tilePx / 2), n);
            return;
        }
        // Blockkante s (Zweierpotenz): s x s Zellen teilen sich ungefaehr ein Pixel
        const s = cellPx >= 1 ? 1 : Math.min(32, 2 ** Math.floor(Math.log2(1 / cellPx)));
        if (s > 1) {
            const nb = 32 / s, mask = s === 32 ? 0xFFFFFFFF : (1 << s) - 1;
            for (let br = 0; br < nb; br++) {
                const py = Math.floor(sy + (br * s + s / 2) * cellPx);
                for (let bc = 0; bc < nb; bc++) {
                    let n = 0;
                    for (let r = br * s; r < br * s + s; r++) n += popcount((t[o + r] >>> (bc * s)) & mask);
                    if (n) densityLit(acc, Math.floor(sx + (bc * s + s / 2) * cellPx), py, n);
                }
            }
            return;
        }
        for (let r = 0; r < 32; r++) {
            let w = t[o + r];
            if (w === 0) continue;
            const py = Math.floor(sy + (r + 0.5) * cellPx);
            while (w !== 0) {
                const c = 31 - Math.clz32(w & -w);
                w &= w - 1;
                densityLit(acc, Math.floor(sx + (c + 0.5) * cellPx), py, 1);
            }
        }
    }
    // Alle Kacheln eines Schnappschusses, die im Bild liegen (Zeilen ausserhalb werden uebersprungen)
    function densitySnap(acc, keys, data) {
        const n = keys.length / 2;
        const tyMin = Math.floor(acc.vpY / 32) - 1, tyMax = Math.floor((acc.vpY + acc.H / acc.cellPx) / 32) + 1;
        for (let i = lowerBound(keys, tyMin, -Infinity); i < n; i++) {
            if (keys[i * 2] > tyMax) break;
            densityTile(acc, keys[i * 2 + 1], keys[i * 2], data, i * 32);
        }
    }
    // Leuchten nach Belegung: was lebt, bleibt sichtbar (mindestens floor), ein volles Pixel leuchtet ganz.
    // out32: RGBA (little endian), unbelegte Pixel bleiben durchsichtig.
    // acc.inv = 1: der Speicher hat Hintergrund 0, die echte Welt ist s XOR 1. Dann zaehlt jedes Pixel die echten
    // Lebenden (Pixelflaeche minus gespeicherte), ein ganz volles Pixel leuchtet ganz; ohne Lebende bleibt es durchsichtig.
    function densityColor(acc, rgb, floor, out32) {
        const cellsPerPixel = 1 / (acc.cellPx * acc.cellPx);
        const R = rgb[0], G = rgb[1], B = rgb[2];
        if (acc.inv) {
            for (let i = 0; i < acc.W * acc.H; i++) {
                const real = cellsPerPixel - acc.counts[i];
                if (real < 1e-6) continue;
                const v = floor + (1 - floor) * Math.min(1, Math.sqrt(real / cellsPerPixel));
                out32[i] = 0xFF000000 | (Math.round(B * v) << 16) | (Math.round(G * v) << 8) | Math.round(R * v);
            }
            return;
        }
        for (let j = 0; j < acc.n; j++) {
            const i = acc.lit[j];
            const v = floor + (1 - floor) * Math.min(1, Math.sqrt(acc.counts[i] / cellsPerPixel));
            out32[i] = 0xFF000000 | (Math.round(B * v) << 16) | (Math.round(G * v) << 8) | Math.round(R * v);
        }
    }

    const api = {
        CellStore, step, stepRows, useWasm, noWasm, Quiet, concatRows, sprinkle, sprinkleCount, merge, hashRng, addGen, lowGen, hashKey, hashThreshold, hashStream, hashWord, mix, mulhi32, voidWindow, windowFor, ruleOf, derive, steadyInv, tilesInRect, lowerBound, popcount,
        densityAcc, densityLit, densityTile, densitySnap, densityColor,
        TILE_LIMIT, VOID_TILE_LIMIT, SPRINKLE_LIMIT, checkCell
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.LifeCore = api;
})(typeof self !== 'undefined' ? self : this);
