/**
 * Hybrid aus HashLife und Grafikkarte (game0f1ife).
 *
 * Der HashLife-Baum bleibt die Wahrheit. Wo er nichts gewinnt, weil das Bild dicht und nie wiederholt ist (die Suppe), rechnet
 * stattdessen die Grafikkarte; alles Wiederholende (Guns, Gleiterstroeme, Stillleben, OTCA-Gitter) bleibt im Baum und springt.
 *
 * Genau, nicht genaehert (Lichtkegel). Sprung n = 2^k, Halo h = n auf Kachelgroesse aufgerundet, heisse Region B (Kachelgrenzen):
 *   G = B + h, P = B + 2h (Rechtecke, je Seite um h bzw. 2h verbreitert).
 *   1. Aus dem alten Baum die Kacheln in P holen, auf die Karte legen, n Generationen rechnen (festes Feld, kein Wachsen).
 *      Ausserhalb P fehlt der Inhalt, der Fehler wandert je Generation eine Zelle nach innen: in P - n ist das Ergebnis richtig,
 *      und P - n enthaelt G.
 *   2. G lesen. Erst jetzt den Baum anfassen: B leeren, n Generationen HashLife (richtig ausserhalb B + n, weil dort kein
 *      Lichtkegel B trifft), dann G durch das Ergebnis der Karte ersetzen (G enthaelt B + n).
 * Scheitert etwas, bevor der Baum angefasst wird (kein Platz, Karte weg), bleibt er unveraendert und der Aufrufer rechnet
 * reines HashLife. Birth 0: Baum und Karte speichern beide die Abweichung vom Hintergrund und leiten die Regel je Generation
 * gleich ab; der Hintergrund danach muss uebereinstimmen, sonst bricht der Schritt laut ab.
 */
(function (root) {
    'use strict';

    const LEVEL = 8;            // Bloecke 256 x 256 (8 x 8 Kacheln)
    const MIN_POP = 1500;       // ab hier lohnt der Block (rund 2 % Dichte; Gleiter und Stillleben liegen darunter)
    const PAD = 64;             // Rand um heisse Bloecke, damit der Baum an der Kante nicht ausfranst

    /** Heisse Bloecke: Ebene-8-Knoten, die genau einmal vorkommen (nicht cachebar) und dicht genug sind. [{x0, y0, x1, y1}] in Zellen */
    function findHot(hl, o) {
        o = o || {};
        const level = o.level || LEVEL, minPop = o.minPop || MIN_POP;
        const P = hl.POP;
        if (P[hl.root] === 0) return [];
        const s0 = hl.origin;
        if (hl.rootL <= level) return P[hl.root] >= minPop ? [{ x0: s0, y0: s0, x1: s0 + 2 ** hl.rootL - 1, y1: s0 + 2 ** hl.rootL - 1 }] : [];
        // Vielfachheit der Knoten je Ebene, von oben nach unten: ein Block mit Vielfachheit 1 ist nirgends wiederholt
        let cur = new Map([[hl.root, 1]]);
        for (let L = hl.rootL; L > level; L--) {
            const next = new Map();
            for (const [id, m] of cur) {
                for (const ch of [hl.NW[id], hl.NE[id], hl.SW[id], hl.SE[id]]) {
                    if (P[ch] === 0) continue;
                    next.set(ch, (next.get(ch) || 0) + m);
                }
            }
            cur = next;
        }
        const hot = new Set();
        for (const [id, m] of cur) if (m === 1 && P[id] >= minPop) hot.add(id);
        if (hot.size === 0) return [];
        const has = new Map();
        const contains = (id, L) => {
            if (L === level) return hot.has(id);
            let r = has.get(id);
            if (r !== undefined) return r;
            r = P[id] !== 0 && (contains(hl.NW[id], L - 1) || contains(hl.NE[id], L - 1) || contains(hl.SW[id], L - 1) || contains(hl.SE[id], L - 1));
            has.set(id, r);
            return r;
        };
        const out = [];
        const walk = (id, L, x, y) => {
            if (!contains(id, L)) return;
            const s = 2 ** L;
            if (L === level) { out.push({ x0: x, y0: y, x1: x + s - 1, y1: y + s - 1 }); return; }
            const h = s / 2;
            walk(hl.NW[id], L - 1, x, y); walk(hl.NE[id], L - 1, x + h, y);
            walk(hl.SW[id], L - 1, x, y + h); walk(hl.SE[id], L - 1, x + h, y + h);
        };
        walk(hl.root, hl.rootL, s0, s0);
        return out;
    }

    const grow = (r, d) => ({ x0: r.x0 - d, y0: r.y0 - d, x1: r.x1 + d, y1: r.y1 + d });
    const meet = (a, b) => a.x0 <= b.x1 && b.x0 <= a.x1 && a.y0 <= b.y1 && b.y0 <= a.y1;

    /** Bloecke zu Rechtecken verschmelzen, deren Halo-Zonen (B + h) sich beruehren; Rand PAD. */
    function cluster(blocks, h) {
        let rs = blocks.map(b => grow(b, PAD));
        for (;;) {
            rs.sort((a, b) => a.x0 - b.x0);
            const out = [];
            let merged = false;
            const dead = new Uint8Array(rs.length);
            for (let i = 0; i < rs.length; i++) {
                if (dead[i]) continue;
                let a = rs[i];
                for (let j = i + 1; j < rs.length; j++) {
                    if (dead[j]) continue;
                    if (rs[j].x0 - h > a.x1 + h) break;     // sortiert nach x0: alle weiteren liegen noch weiter rechts
                    if (meet(grow(a, h), grow(rs[j], h))) {
                        a = { x0: Math.min(a.x0, rs[j].x0), y0: Math.min(a.y0, rs[j].y0), x1: Math.max(a.x1, rs[j].x1), y1: Math.max(a.y1, rs[j].y1) };
                        dead[j] = 1; merged = true;
                    }
                }
                out.push(a);
            }
            rs = out;
            if (!merged) return rs;
        }
    }

    /**
     * Ein Hybrid-Schritt: 2^k Generationen. cfg: Regel (Hintergrund wird aus hl.inv genommen). Gibt null zurueck, wenn es nichts
     * Heisses gibt oder die Karte es nicht fasst (Baum unberuehrt, der Aufrufer rechnet hl.step(k) selbst); sonst Kennzahlen.
     */
    async function step(hl, gpu, cfg, k, o) {
        o = o || {};
        const n = 2 ** k, h = Math.ceil(n / 32) * 32;
        const t0 = performance.now();
        const blocks = findHot(hl, o);
        if (blocks.length === 0) return null;
        const clusters = cluster(blocks, h);
        const tFind = performance.now();
        const jobs = [];
        let cells = 0;
        const expectInv = (hl.alt && k === 0) ? hl.inv ^ 1 : hl.inv;
        for (const B of clusters) {
            const Pr = grow(B, 2 * h), Gr = grow(B, h);
            const snap = hl.tilesInRect(Pr.x0, Pr.y0, Pr.x1, Pr.y1);
            // Karte rechnet in 32-Bit-Koordinaten: Cluster kachelgenau an den Ursprung schieben (Welt kann weit ausserhalb liegen)
            const sx = -Math.floor(Pr.x0 / 32), sy = -Math.floor(Pr.y0 / 32);
            for (let i = 0; i < snap.keys.length; i += 2) { snap.keys[i] += sy; snap.keys[i + 1] += sx; }
            const dx = 32 * sx, dy = 32 * sy;
            if (!gpu.load(snap, { x0: Pr.x0 + dx, y0: Pr.y0 + dy, x1: Pr.x1 + dx, y1: Pr.y1 + dy }, true)) return null;
            cells += (Pr.x1 - Pr.x0 + 1) * (Pr.y1 - Pr.y0 + 1);
            const r = await gpu.run({ ...cfg, spontaneousLife: 0, randomDeath: 0, bgInv: hl.inv }, 0, 0, n, { x: 0, y: 0, cols: 1, rows: 1 }, { fixed: true, noFuse: o.noFuse });
            if (r.failed || r.done !== n) throw new Error('life-hybrid: Karte rechnete ' + r.done + ' von ' + n + ' Generationen (' + (r.failed || 'unvollstaendig') + ')');
            if ((r.inv ? 1 : 0) !== expectInv) throw new Error('life-hybrid: Hintergrund Karte ' + r.inv + ' gegen Baum ' + expectInv);
            const out = await gpu.readRect(Gr.x0 + dx, Gr.y0 + dy, Gr.x1 + dx, Gr.y1 + dy);
            for (let i = 0; i < out.keys.length; i += 2) { out.keys[i] -= sy; out.keys[i + 1] -= sx; }
            jobs.push({ B, Gr, snap: out });
        }
        const tGpu = performance.now();
        for (const j of jobs) hl.clearRect(j.B.x0, j.B.y0, j.B.x1, j.B.y1);
        hl.step(k);
        if (hl.inv !== expectInv) throw new Error('life-hybrid: Hintergrund Baum ' + hl.inv + ' gegen erwartet ' + expectInv);
        for (const j of jobs) hl.replaceRect(j.Gr.x0, j.Gr.y0, j.Gr.x1, j.Gr.y1, j.snap);
        const t1 = performance.now();
        return { clusters: clusters.length, blocks: blocks.length, cells, ms: t1 - t0, findMs: tFind - t0, gpuMs: tGpu - tFind, treeMs: t1 - tGpu };
    }

    const api = { step, findHot, cluster, LEVEL, MIN_POP, PAD };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.LifeHybrid = api;
})(typeof self !== 'undefined' ? self : this);
