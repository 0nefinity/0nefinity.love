// game0f1ife: Blinker/Pulsar/Pentadecathlon im echten Browser auf jeder Tempostufe (Playwright). Aufruf:
//   node tests/determinismus/blinker.js [baseUrl]   (Standard http://127.0.0.1:9137, Server: tests/lib/serve.js)
// Je Bild (requestAnimationFrame): Generationszaehler, lebende Zellen des Zustands, Pixel-Hash des Feldes.
// Prueft (1) Rechnung: Zellen bei Generation g == naive Referenz bei g (spontaneousLife 0), und
// (2) Anzeige: wie viele verschiedene Bilder erscheinen. Mit nur einem Bild sieht ein Blinker still aus
// (Stroboskop: gerade Generationen je Bild oder HashLife-Sprung), die Rechnung bleibt richtig.
// OUT_DIR: bild-<muster>-<speed>.png und ergebnis.json
const path = require('path');
const fs = require('fs');
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const base = process.argv.find(a => a.startsWith('http')) || 'http://127.0.0.1:9137';
const OUT = process.env.OUT_DIR || null;
const PATTERNS = {
    blinker: [[0, 0], [1, 0], [2, 0]],
    pulsar: (() => {
        const rows = ['..###...###..', '.............', '#....#.#....#', '#....#.#....#', '#....#.#....#', '..###...###..', '.............', '..###...###..', '#....#.#....#', '#....#.#....#', '#....#.#....#', '.............', '..###...###..'];
        const c = []; rows.forEach((r, y) => [...r].forEach((ch, x) => { if (ch === '#') c.push([x, y]); })); return c;
    })(),
    pentadecathlon: Array.from({ length: 10 }, (_, x) => [x, 0]),
};
const PERIOD = { blinker: 2, pulsar: 3, pentadecathlon: 15 };
const SPEEDS = (process.env.SPEEDS ? process.env.SPEEDS.split(',').map(Number) : [1, 3, 7, 15, 30, 59, 60, 119, 120, 239, 479, 959, 2 ** 12 - 1, 2 ** 16 - 1]);

function lifeStep(set) {
    const cnt = new Map();
    for (const k of set) { const [x, y] = k.split(',').map(Number); for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) if (dx || dy) { const kk = (x + dx) + ',' + (y + dy); cnt.set(kk, (cnt.get(kk) || 0) + 1); } }
    const out = new Set();
    for (const [k, n] of cnt) if (n === 3 || (n === 2 && set.has(k))) out.add(k);
    return out;
}
const sig = (set) => [...set].sort().join(';');

async function run(browser, name, speed) {
    const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    const errs = [];
    p.on('pageerror', e => errs.push(e.message));
    await p.goto(base + `/game0f1ife.html?spontaneousLife=0&speed=${speed}`, { waitUntil: 'load' });
    await p.waitForFunction(() => window.game0f1ife && window.game0f1ife.state.generation >= 0, null, { timeout: 15000 });
    await p.evaluate(() => document.querySelector('.ctrl-header-btn[title="Play/Pause"]').click());
    await p.waitForTimeout(400);
    const cells = PATTERNS[name];
    const info = await p.evaluate(({ cells }) => {
        const G = window.game0f1ife;
        const s = G.zoom.getState();
        const cx = Math.floor((innerWidth * 0.6 - s.offsetX) / (G.config.cellSize * s.scale));
        const cy = Math.floor((innerHeight * 0.5 - s.offsetY) / (G.config.cellSize * s.scale));
        const xy = new Float64Array(cells.length * 2);
        cells.forEach(([x, y], i) => { xy[i * 2] = cx + x; xy[i * 2 + 1] = cy + y; });
        G.post({ type: 'setCells', data: { xy } });
        return { cx, cy, gen: G.state.generation };
    }, { cells });
    await p.waitForTimeout(300);
    await p.evaluate(() => document.querySelector('.ctrl-header-btn[title="Play/Pause"]').click());
    const secs = speed < 10 ? 6 : 2.5;
    const frames = await p.evaluate(({ ms }) => new Promise(res => {
        const G = window.game0f1ife, c = document.querySelector('canvas'), ctx = c.getContext('2d'), out = [];
        const t0 = performance.now();
        const sx = Math.floor(c.width * 0.3), sy = Math.floor(c.height * 0.2), w = Math.floor(c.width * 0.6), h = Math.floor(c.height * 0.6);
        const tick = () => {
            const d = new Uint32Array(ctx.getImageData(sx, sy, w, h).data.buffer);
            let a = 2166136261 >>> 0, lit = 0;
            for (let i = 0; i < d.length; i += 3) { a = Math.imul(a ^ d[i], 16777619) >>> 0; }
            for (let i = 0; i < d.length; i += 1) if ((d[i] & 0xff) > 0x60) lit++;
            out.push({ t: Math.round(performance.now() - t0), gen: G.state.generation, pop: G.state.population, cells: G.state.cells.cells().map(q => q[0] + ',' + q[1]), px: a, lit, engine: G.state.engine });
            if (performance.now() - t0 < ms) requestAnimationFrame(tick); else res(out);
        };
        requestAnimationFrame(tick);
    }), { ms: secs * 1000 });
    if (OUT) await p.screenshot({ path: path.join(OUT, `bild-${name}-${speed}.png`) });
    await p.close();
    const start = new Set(cells.map(([x, y]) => (info.cx + x) + ',' + (info.cy + y)));
    // Referenz: naive Schritte vom Start, mit Zykluserkennung (Vorperiode, dann periodisch); at(n) = Zellen nach n Generationen
    const seq = []; const seen = new Map();
    let cur = start, preperiod = 0, period = 0;
    for (let i = 0; i < 400; i++) {
        const sg = sig(cur);
        if (seen.has(sg)) { preperiod = seen.get(sg); period = i - preperiod; break; }
        seen.set(sg, i); seq.push(sg); cur = lifeStep(cur);
    }
    if (!period) throw new Error(name + ': Referenz wird nicht periodisch');
    const at = (n) => seq[n < seq.length ? n : preperiod + ((n - preperiod) % period)];
    // Startgeneration g0 = Zaehler beim Setzen (Spiel pausiert); jede Aufzeichnung ab g0 muss at(gen - g0) sein
    const g0 = info.gen;
    const first = frames.findIndex(f => f.gen >= g0 && f.cells.length > 0);
    let wrong = 0, checked = 0;
    for (const f of frames.slice(first < 0 ? frames.length : first)) { checked++; if (sig(new Set(f.cells)) !== at(f.gen - g0)) wrong++; }
    const gens = frames.map(f => f.gen);
    const steps = []; for (let i = 1; i < gens.length; i++) steps.push(gens[i] - gens[i - 1]);
    const tail = frames.slice(first >= 0 ? first : 0);
    const perFrame = steps.filter(s => s > 0);
    return { muster: name, speed, frames: frames.length, gen0: frames[0] && frames[0].gen, gen1: gens[gens.length - 1], engines: [...new Set(frames.map(f => f.engine))].join(','),
        schrittProBild: perFrame.length ? { min: Math.min(...perFrame), max: Math.max(...perFrame), ungerade: perFrame.filter(s => s % 2).length, gerade: perFrame.filter(s => s % 2 === 0).length, n: perFrame.length } : null,
        verschiedeneBilder: new Set(tail.map(f => f.px)).size, verschiedeneHelligkeiten: new Set(tail.map(f => f.lit)).size,
        geprueft: checked, falsch: wrong, startGefunden: first >= 0, fehler: errs };
}

(async () => {
    const browser = await chromium.launch({ args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
    const only = (process.env.MUSTER || Object.keys(PATTERNS).join(',')).split(',');
    const results = [];
    for (const name of only) for (const sp of SPEEDS) {
        const r = await run(browser, name, sp);
        results.push(r);
        console.log(JSON.stringify(r));
    }
    if (OUT) fs.writeFileSync(path.join(OUT, 'ergebnis.json'), JSON.stringify(results, null, 1));
    await browser.close();
    const bad = results.filter(r => r.falsch > 0 || !r.startGefunden || r.fehler.length);
    console.log(bad.length ? 'ABWEICHUNG/FEHLER: ' + bad.map(r => r.muster + '@' + r.speed).join(' ') : 'Rechnung in allen Stufen korrekt');
    process.exit(bad.length ? 1 : 0);
})();
