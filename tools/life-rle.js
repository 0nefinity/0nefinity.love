// RLE, das Austauschformat fuer Life-Muster: Lauflaengen aus b (0, tot), o (1, lebt), $ (Zeilenende), ! (Ende).
// Laeuft in Seite und Node (Test tests/life-rle/run.js).
(function (root) {
    'use strict';

    // Life ist B3/S23, in allen Schreibweisen, die im Umlauf sind; eine endliche Welt (":P..", ":T..") ist es nicht
    function isLifeRule(rule) {
        const r = String(rule || 'B3/S23').trim().toUpperCase().replace(/\s+/g, '');
        if (r.includes(':')) return false;
        let m = r.match(/^B(\d*)\/S(\d*)$/) || r.match(/^S(\d*)\/B(\d*)$/);
        if (m && r[0] === 'S') m = [m[0], m[2], m[1]];
        if (!m) {
            const old = r.match(/^(\d*)\/(\d*)$/);   // alte Schreibweise: Ueberleben/Geburt
            if (old) m = [old[0], old[2], old[1]];
        }
        if (!m) return false;
        const norm = (s) => [...new Set(s)].sort().join('');
        return norm(m[1]) === '3' && norm(m[2]) === '23';
    }

    // Koerper in Zellen; Laengen ohne Zahl sind 1
    function decodeBody(body) {
        const cells = [];
        let x = 0, y = 0, n = '';
        for (let i = 0; i < body.length; i++) {
            const c = body[i];
            if (c >= '0' && c <= '9') { n += c; continue; }
            if (c === ' ' || c === '\n' || c === '\r' || c === '\t') continue;   // Umbruch mitten im Koerper, auch mitten in einer Zahl
            const run = n === '' ? 1 : parseInt(n, 10);
            n = '';
            if (c === 'b' || c === '.') x += run;
            else if (c === 'o') { for (let k = 0; k < run; k++) cells.push([x + k, y]); x += run; }
            else if (c === '$') { y += run; x = 0; }
            else if (c === '!') break;
            else throw new Error(`RLE: Zustand "${c}" gibt es in Life nicht`);
        }
        return cells;
    }

    // Zellen in Koerper, auf 0,0 normalisiert
    function encodeBody(cells) {
        if (!cells.length) return '!';
        let minX = Infinity, minY = Infinity;
        for (const [x, y] of cells) { if (x < minX) minX = x; if (y < minY) minY = y; }
        const rows = new Map();
        for (const [x, y] of cells) {
            const r = y - minY;
            if (!rows.has(r)) rows.set(r, []);
            rows.get(r).push(x - minX);
        }
        const ys = [...rows.keys()].sort((a, b) => a - b);
        const run = (k, ch) => (k === 1 ? '' : String(k)) + ch;
        let out = '', lastY = 0;
        for (const y of ys) {
            if (y > lastY) out += run(y - lastY, '$');
            lastY = y;
            const xs = [...new Set(rows.get(y))].sort((a, b) => a - b);
            let x = 0;
            for (let i = 0; i < xs.length;) {
                let j = i;
                while (j + 1 < xs.length && xs[j + 1] === xs[j] + 1) j++;
                if (xs[i] > x) out += run(xs[i] - x, 'b');
                out += run(j - i + 1, 'o');
                x = xs[j] + 1;
                i = j + 1;
            }
        }
        return out + '!';
    }

    function parseRLE(text) {
        const lines = String(text).split(/\r?\n/);
        let name = '', header = null, i = 0;
        for (; i < lines.length; i++) {
            const l = lines[i].trim();
            if (l === '') continue;
            if (l[0] === '#') {
                if (/^#N\s/.test(l)) name = l.slice(3).trim();
                continue;
            }
            const m = l.match(/^x\s*=\s*(\d+)\s*,\s*y\s*=\s*(\d+)(?:\s*,\s*rule\s*=\s*(\S+))?/i);
            if (!m) break;
            header = { width: +m[1], height: +m[2], rule: m[3] || 'B3/S23' };
            i++;
            break;
        }
        if (!header) throw new Error('RLE: Kopf "x = .., y = .." fehlt');
        const cells = decodeBody(lines.slice(i).join('\n'));
        return { name, rule: header.rule, isLife: isLifeRule(header.rule), width: header.width, height: header.height, cells };
    }

    const api = { parseRLE, decodeBody, encodeBody, isLifeRule };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.LifeRLE = api;
})(typeof self !== 'undefined' ? self : this);
