// game0f1ife: Zoom und Verschieben duerfen die Rechnung nie beeinflussen (Zufall aus). Ein grosses Feld mit viel Zeug
// (dichte Suppe 2048x2048, verstreute Muster, Guns, Koordinaten bis 2^40) laeuft im Rechen-Worker der Seite; zwischen
// den Schritten wechselt der Ausschnitt dauernd (einzelne Zellen, Dichtebild, weit neben der Welt, extrem weit raus,
// mehrere Wechsel hintereinander ohne Antwort abzuwarten, Zeitbudgets von 1 ms bis 2 s, damit Kachel/HashLife/GPU wechseln).
// Am Ende wird die ganze Welt gelesen und bitgenau gegen die naive Referenz (referenz.js) mit derselben Generationszahl
// verglichen; ebenso ein Lauf ganz ohne Ausschnittwechsel. Birth 0 (ohne Zufall) rechnet auf dem unendlichen Feld:
// gelesen wird die Abweichung vom Hintergrund samt Hintergrundbit, die Referenz ist stepInfSparse ohne Fenster.
// Zwei Stufen wie browser.js (tower skript liefert nur diese Datei auf den Blade):
//   Blade:  tower skript tests/determinismus/zoom.js --port 9137 --geraet blade --env WIN_CHROME=1 --env NUR_ROH=1 --ausgabe <ordner>
//           (Handy: --env PROFIL=handy: 412 px, CPU 4x gedrosselt)
//   VPS:    node tests/determinismus/zoom.js --pruefen <ordner>
// Umgebung: FAELLE=a,b  GENS (Generationen der grossen Faelle, Standard 24)  OUT_DIR  PROFIL=handy
'use strict';
const fs = require('fs');
const path = require('path');
const cp = require('child_process');

const base = process.argv.find((a) => a.startsWith('http')) || 'http://127.0.0.1:9137';
const OUT = process.env.OUT_DIR || null;
const SEED = 0xBADC0DE1;
const BIG_GENS = Number(process.env.GENS || 24);
const HANDY = process.env.PROFIL === 'handy';

// --- Beschreibung der Startwelt: laeuft im Browser und in Node gleich (Quelltext wird uebergeben) ---
function genCells(specs) {
    const out = [];
    for (const s of specs) {
        if (s.t === 'cells') { for (const [x, y] of s.c) out.push([x + (s.ox || 0), y + (s.oy || 0)]); continue; }
        let st = s.seed >>> 0;
        const r = () => ((st = (Math.imul(st, 1664525) + 1013904223) >>> 0) / 4294967296);
        for (let y = 0; y < s.h; y++) for (let x = 0; x < s.w; x++) if (r() < s.d) out.push([x + s.ox, y + s.oy]);
    }
    return out;
}
function rows(strs) { const c = []; strs.forEach((r, y) => [...r].forEach((ch, x) => { if (ch === 'O') c.push([x, y]); })); return c; }
const GUN = rows(['........................O...........', '......................O.O...........', '............OO......OO............OO', '...........O...O....OO............OO', 'OO........O.....O...OO..............', 'OO........O...O.OO....O.O...........', '..........O.....O.......O...........', '...........O...O....................', '............OO......................']);
const RPENT = rows(['.OO', 'OO.', '.O.']);
const GLIDER = rows(['.O.', '..O', 'OOO']);
const B = 3, det = { birthCount: B, survivalMin: 2, survivalMax: 3, spontaneousLife: 0, randomDeath: 0 };
const T40 = 2 ** 40;
const CASES = {
    suppe_2048: { specs: [{ t: 'soup', seed: 21, w: 2048, h: 2048, d: 0.35, ox: 0, oy: 0 }], cfg: det, gens: BIG_GENS, dense: true, expect: ['gpu'] },
    verstreut: {
        specs: [
            { t: 'soup', seed: 31, w: 130, h: 130, d: 0.4, ox: 0, oy: 0 }, { t: 'soup', seed: 32, w: 110, h: 110, d: 0.35, ox: 1000000, oy: -2000000 },
            { t: 'soup', seed: 33, w: 90, h: 90, d: 0.45, ox: -5000000000, oy: 3000000000 }, { t: 'soup', seed: 34, w: 100, h: 100, d: 0.4, ox: T40, oy: -T40 },
            { t: 'cells', c: GUN, ox: 400, oy: 50 }, { t: 'cells', c: GUN, ox: 70000, oy: 70000 }, { t: 'cells', c: GUN, ox: -T40, oy: 5 },
            { t: 'cells', c: RPENT, ox: -3000, oy: 900 }, { t: 'cells', c: GLIDER, ox: 800, oy: 800 }, { t: 'cells', c: GLIDER, ox: 123456789, oy: 987654321 },
        ],
        cfg: det, gens: Math.max(BIG_GENS, 96), dense: false, expect: ['tile'],
    },
    mittel_mix: { specs: [{ t: 'soup', seed: 41, w: 500, h: 500, d: 0.3, ox: 0, oy: 0 }, { t: 'cells', c: GUN, ox: 700, oy: 100 }], cfg: det, gens: BIG_GENS, dense: true, expect: ['tile'] },
    // Birth 0: Hintergrund kippt (S2-3) oder bleibt ab Generation 1 voll (S0-8); Koordinaten bis 2^40, Zoom/Pan wie oben
    b0_kippt_verstreut: {
        specs: [
            { t: 'soup', seed: 71, w: 120, h: 120, d: 0.4, ox: 0, oy: 0 }, { t: 'soup', seed: 72, w: 90, h: 90, d: 0.35, ox: -5000000000, oy: 3000000000 },
            { t: 'soup', seed: 73, w: 80, h: 80, d: 0.4, ox: T40, oy: -T40 }, { t: 'cells', c: GUN, ox: 400, oy: 50 }, { t: 'cells', c: GLIDER, ox: 123456789, oy: 987654321 },
        ],
        cfg: { ...det, birthCount: 0, survivalMin: 2, survivalMax: 3 }, gens: Math.max(BIG_GENS, 40), dense: false, expect: [],
    },
    b0_s8_verstreut: {
        specs: [
            { t: 'soup', seed: 74, w: 120, h: 120, d: 0.4, ox: 0, oy: 0 }, { t: 'soup', seed: 75, w: 90, h: 90, d: 0.35, ox: 1000000, oy: -2000000 },
            { t: 'cells', c: RPENT, ox: -T40, oy: 7 }, { t: 'cells', c: GLIDER, ox: 800, oy: 800 },
        ],
        cfg: { ...det, birthCount: 0, survivalMin: 0, survivalMax: 8 }, gens: Math.max(BIG_GENS, 40), dense: false, expect: [],
    },
    b0_kippt_dicht: { specs: [{ t: 'soup', seed: 76, w: 600, h: 600, d: 0.3, ox: 0, oy: 0 }], cfg: { ...det, birthCount: 0, survivalMin: 2, survivalMax: 3 }, gens: 16, dense: false, expect: [] },
    // andere Regel, damit auch Nicht-Life-Regeln den Ausschnitt nie sehen (B36/S23 ist mit birthCount nicht ausdrueckbar: B2)
    regel_b2: { specs: [{ t: 'soup', seed: 51, w: 300, h: 300, d: 0.25, ox: 0, oy: 0 }], cfg: { ...det, birthCount: 2, survivalMin: 1, survivalMax: 4 }, gens: 16, dense: true, expect: ['tile'] },
};

function bbox(cells) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of cells) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    return { x0, y0, x1, y1 };
}
// Zellen jedes Spec-Blocks fuer das Auslesen am Ende: ein Rechteck je Block mit Rand, danach Gesamtzahl gegen population
function readRects(specs, gens) {
    const m = gens + 90;
    return specs.map((s) => {
        const c = genCells([s]), b = bbox(c);
        return { x: b.x0 - m, y: b.y0 - m, cols: b.x1 - b.x0 + 1 + 2 * m, rows: b.y1 - b.y0 + 1 + 2 * m };
    });
}
// Pruefsumme einer Zellmenge (Anzahl, Summe, Xor), unabhaengig von der Reihenfolge
function digestOf(cells) {
    const mixHash = (x) => { x ^= x >>> 16; x = Math.imul(x, 0x7feb352d); x ^= x >>> 15; x = Math.imul(x, 0x846ca68b); x ^= x >>> 16; return x >>> 0; };
    const lo = (v) => (((v % 4294967296) + 4294967296) % 4294967296) >>> 0, hi = (v) => Math.floor(v / 4294967296) | 0;
    let a = 0, b = 0, n = 0;
    for (const [x, y] of cells) {
        const h = mixHash((mixHash((lo(x) ^ Math.imul(hi(x), 0x85ebca6b)) >>> 0) ^ mixHash((lo(y) ^ Math.imul(hi(y), 0xc2b2ae35)) >>> 0)) >>> 0);
        a = (a + h) >>> 0; b ^= mixHash(h + 1); n++;
    }
    return n + ':' + a + ':' + (b >>> 0);
}

// Im Browser: Worker starten, Welt setzen, bis gens Generationen rechnen, dabei (zoom) den Ausschnitt dauernd wechseln, am Ende die Welt lesen
async function inPage({ genSrc, hashSrc, specs, cfg, gens, zoom, seed, rects, handy, echt }) {
    const genCells = eval('(' + genSrc + ')');
    const digestOf = eval('(' + hashSrc + ')');
    const w = new Worker('/tools/workers/game0f1ife-worker.js' + (echt ? '' : '?testseed'));
    let seq = 0, waiting = null, fatal = null;
    w.onmessage = (e) => {
        const m = e.data;
        if (m.type === 'error') { fatal = m.message; if (waiting) waiting.reject(new Error(m.message)); return; }
        if (m.type === 'cells' && waiting && m.seq === waiting.seq) waiting.resolve(m);
    };
    w.onerror = (e) => { fatal = e.message; if (waiting) waiting.reject(new Error(e.message)); };
    const step = (n, budgetMs) => new Promise((resolve, reject) => {
        waiting = { seq: ++seq, resolve, reject };
        if (fatal) return reject(new Error(fatal));
        w.postMessage({ type: 'step', data: { n, seq, epoch: 0, speed: 1, budgetMs } });
    });
    const cells = genCells(specs);
    const store = new LifeCore.CellStore();
    for (const [x, y] of cells) store.add(x, y);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of cells) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    const W = handy ? 412 : 1280, H = handy ? 800 : 720;
    const view = (x, y, cols, rows, cellPx) => ({ x, y, cols, rows, cellPx, W, H, rgb: [255, 255, 255] });
    const at = (cx, cy, cellPx) => view(cx - W / cellPx / 2, cy - H / cellPx / 2, W / cellPx, H / cellPx, cellPx);
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, span = Math.max(x1 - x0, y1 - y0, 1);
    const ring = [];
    // Ausschnitte: einzelne Zellen, Zellen, Mitte, Dichtebild der ganzen Welt, extrem weit raus, weit neben der Welt
    const lcg = (() => { let s = 12345; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); })();
    const pick = cells.length ? cells : [[0, 0]];
    const some = () => pick[Math.floor(lcg() * pick.length)];
    for (let i = 0; i < 24; i++) {
        const p = some();
        ring.push(at(p[0], p[1], 32), at(p[0], p[1], 6), at(cx, cy, 2), at(cx, cy, W / (span * 1.3)), at(cx, cy, 1e-3), at(p[0] + (lcg() - 0.5) * span, p[1] + (lcg() - 0.5) * span, 0.5 + lcg() * 20),
            at(cx + 1e7, cy - 1e7, 16), at(cx, cy, 1e-9), at(p[0], p[1], 0.02));
    }
    w.postMessage({ type: 'init', data: { config: cfg, viewport: at(cx, cy, 8), seed, generation: 0, snapshot: store.snapshot() } });
    await new Promise((r) => setTimeout(r, 1500));   // WebGPU im Worker wird asynchron bereit
    const budgets = [1, 4, 40, 2000, 1, 1, 2000, 8], ns = [1, 1, 2, 3, 5, 1, 7, 2];
    const engines = [];
    let done = 0, i = 0, views = 0;
    while (done < gens) {
        if (zoom) {
            const burst = 1 + (i % 3);   // mehrere Wechsel hintereinander, ohne Antwort abzuwarten
            for (let b = 0; b < burst; b++) { w.postMessage({ type: 'viewport', data: ring[views++ % ring.length] }); }
        }
        const want = Math.min(ns[i % ns.length], gens - done);
        const m = await step(want, budgets[i++ % budgets.length]);
        if (m.steps > want) throw new Error('mehr Generationen als verlangt: ' + m.steps + ' > ' + want);
        done += m.steps;
        engines.push(m.engine);
        if (i > 6000) throw new Error('kein Fortschritt');
    }
    // Welt lesen: je Block ein Rechteck; die Summe aller gelesenen Zellen muss der Bevoelkerung des Workers gleichen
    const all = [];
    let population = 0, engine = null, inv = 0;
    const seen = new Set();
    for (const r of rects) {
        w.postMessage({ type: 'viewport', data: view(r.x, r.y, r.cols, r.rows, 16) });
        const m = await step(0, 2000);
        population = m.population; engine = m.engine; inv = m.inv ? 1 : 0;
        const s = LifeCore.CellStore.fromSnapshot({ keys: m.keys, data: m.data });
        for (const [x, y] of s.cells()) { const k = x + ',' + y; if (!seen.has(k)) { seen.add(k); all.push([x, y]); } }
    }
    w.terminate();
    return { gens: done, engines, population, engine, inv, count: all.length, digest: digestOf(all), cells: all.length <= 200000 ? all : null, views };
}

const keyset = (cells) => new Set(cells.map(([x, y]) => x + ',' + y));

async function launch(extraArgs) {
    const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
    if (process.env.WIN_CHROME !== '1') return chromium.launch({ args: extraArgs });
    const port = 9400 + Math.floor(Math.random() * 500);
    const prof = 'C:\\Windows\\Temp\\wc-prof-zoom-' + process.pid + '-' + port;
    const proc = cp.spawn('/mnt/c/Program Files/Google/Chrome/Application/chrome.exe', ['--headless=new', '--remote-debugging-port=' + port, '--user-data-dir=' + prof, '--no-first-run', ...extraArgs, 'about:blank'], { stdio: 'ignore' });
    let browser = null, lastErr;
    for (let i = 0; i < 60 && !browser; i++) {
        try { browser = await chromium.connectOverCDP('http://127.0.0.1:' + port); } catch (e) { lastErr = e; await new Promise((r) => setTimeout(r, 500)); }
    }
    if (!browser) { proc.kill(); throw new Error('Windows-Chrome nicht erreichbar: ' + (lastErr && lastErr.message)); }
    const close = browser.close.bind(browser);
    browser.close = async () => { await close().catch(() => {}); proc.kill(); };
    return browser;
}

async function rohLauf() {
    const browser = await launch(['--enable-unsafe-webgpu', '--ignore-gpu-blocklist']);
    const ctx = HANDY ? await browser.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2.6, isMobile: true, hasTouch: true }) : await browser.newContext();
    const page = await ctx.newPage();
    if (HANDY) { const cdp = await ctx.newCDPSession(page); await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 }); }
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
    await page.goto(base + '/game0f1ife.html?spontaneousLife=0', { waitUntil: 'load' });
    await page.waitForFunction(() => window.game0f1ife && window.game0f1ife.state.generation >= 0, null, { timeout: 15000 });
    const gpuInfo = await page.evaluate(async () => {
        let a = null;
        for (let t = 0; navigator.gpu && !a && t < 5; t++) { a = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }); if (!a) await new Promise((r) => setTimeout(r, 500)); }
        return { webgpu: !!a, cores: navigator.hardwareConcurrency, isolated: self.crossOriginIsolated, info: a && a.info ? { vendor: a.info.vendor, architecture: a.info.architecture, description: a.info.description, fallback: a.isFallbackAdapter } : null };
    });
    console.log('Geraet: ' + JSON.stringify(gpuInfo) + (HANDY ? ' Profil handy 412 px, CPU 4x' : ''));
    const only = (process.env.FAELLE || Object.keys(CASES).join(',')).split(',');
    const roh = { geraet: gpuInfo, profil: HANDY ? 'handy' : 'desktop', fehler: errs, faelle: {} };
    for (const name of only) {
        const c = CASES[name];
        if (!c) throw new Error('unbekannter Fall ' + name);
        const rects = readRects(c.specs, c.gens);
        roh.faelle[name] = {};
        for (const zoom of [false, true]) {
            const t0 = Date.now();
            const got = await page.evaluate(inPage, { genSrc: genCells.toString(), hashSrc: digestOf.toString(), specs: c.specs, cfg: c.cfg, gens: c.gens, zoom, seed: SEED, rects, handy: HANDY });
            roh.faelle[name][zoom ? 'zoom' : 'ruhig'] = { got, browserMs: Date.now() - t0 };
            console.log(name + (zoom ? ' (Zoom)' : ' (ruhig)') + ': ' + got.gens + ' Generationen, Rechenwege ' + [...new Set(got.engines)].join(',') + ', ' + got.count + ' Zellen, ' + got.views + ' Ausschnittwechsel, ' + (Date.now() - t0) + ' ms');
        }
    }
    // Zufall an, Startwert wie auf der echten Seite (ohne ?testseed): zwei Laeufe vom gleichen Start muessen auseinanderlaufen
    {
        const c = { specs: [{ t: 'soup', seed: 61, w: 200, h: 200, d: 0.3, ox: 0, oy: 0 }], cfg: { ...det, spontaneousLife: 0.002, randomDeath: 0.01 }, gens: 20 };
        const rects = readRects(c.specs, c.gens);
        roh.zufall = [];
        for (let k = 0; k < 2; k++) {
            const got = await page.evaluate(inPage, { genSrc: genCells.toString(), hashSrc: digestOf.toString(), specs: c.specs, cfg: c.cfg, gens: c.gens, zoom: false, seed: SEED, rects, handy: HANDY, echt: true });
            roh.zufall.push({ gens: got.gens, count: got.count, digest: got.digest });
            console.log('Zufall Lauf ' + (k + 1) + ': ' + got.count + ' Zellen, ' + got.digest);
        }
    }
    await browser.close();
    roh.fehler = errs;
    if (!OUT) throw new Error('OUT_DIR fehlt');
    fs.writeFileSync(path.join(OUT, 'roh-zoom.json'), JSON.stringify(roh));
    if (errs.length) console.log('Seitenfehler: ' + errs.slice(0, 5).join(' | '));
}

function refCells(R, c, gens) {
    const cells = genCells(c.specs);
    if (c.cfg.birthCount === 0) {
        let dev = new Set(cells.map(([x, y]) => R.K(x, y))), bg = 0;
        for (let n = 0; n < gens; n++) ({ dev, bg } = R.stepInfSparse(dev, bg, c.cfg));
        const out = [...dev].map((k) => k.split(',').map(Number));
        out.bg = bg;
        return out;
    }
    if (!c.dense) {
        let s = new Set(cells.map(([x, y]) => R.K(x, y)));
        for (let n = 0; n < gens; n++) s = R.stepSparse(s, c.cfg, null, SEED, n);
        return [...s].map((k) => k.split(',').map(Number));
    }
    const pad = gens + 70, b = bbox(cells);
    let g = R.denseFrom(cells, b.x0 - pad, b.y0 - pad, b.x1 - b.x0 + 1 + 2 * pad, b.y1 - b.y0 + 1 + 2 * pad);
    for (let n = 0; n < gens; n++) g = R.stepDense(g, c.cfg, null, SEED, n);
    return R.denseCells(g);
}

function pruefen(dir) {
    const R = require('./referenz.js');
    const roh = JSON.parse(fs.readFileSync(path.join(dir, 'roh-zoom.json'), 'utf8'));
    const results = [];
    let bad = 0;
    for (const [name, f] of Object.entries(roh.faelle)) {
        const c = CASES[name];
        const t1 = Date.now();
        const ref = refCells(R, c, f.ruhig.got.gens);
        const refDigest = digestOf(ref);
        for (const mode of ['ruhig', 'zoom']) {
            const got = f[mode].got;
            if (got.gens !== f.ruhig.got.gens) throw new Error(name + ': Laeufe mit verschiedener Generationszahl');
            const inf = c.cfg.birthCount === 0;
            let ok = got.digest === refDigest && got.count === ref.length && (inf ? got.inv === ref.bg : got.population === ref.length);
            let first = null;
            if (!ok) {
                first = `Hintergrund ${got.inv} (erwartet ${ref.bg}); Pruefsumme ${got.digest} statt ${refDigest}; gelesen ${got.count}, Bevoelkerung ${got.population}, Referenz ${ref.length}`;
                if (got.cells) {
                    const a = keyset(got.cells), b = keyset(ref);
                    let only = 0, miss = 0;
                    for (const k of a) if (!b.has(k)) { only++; first += only === 1 ? ' erste zuviel ' + k : ''; }
                    for (const k of b) if (!a.has(k)) { miss++; first += miss === 1 ? ' erste fehlt ' + k : ''; }
                    first += `: ${only} zuviel, ${miss} fehlen`;
                }
            }
            const engines = [...new Set(got.engines.concat(got.engine))];
            const missing = c.expect.filter((e) => !engines.includes(e));
            const r = { fall: name, lauf: mode, generationen: got.gens, zellen: ref.length, rechenwege: engines.join(','), erwartetErreicht: missing.length === 0, ausschnittwechsel: got.views, gleichReferenz: ok, erste: first, browserMs: f[mode].browserMs };
            results.push(r);
            console.log(JSON.stringify(r));
            if (!ok || missing.length) bad++;
        }
        console.log(name + ': Referenz ' + (Date.now() - t1) + ' ms');
    }
    if (roh.zufall) {
        const same = roh.zufall[0].digest === roh.zufall[1].digest;
        console.log('Zufall: zwei Laeufe vom gleichen Start ' + (same ? 'GLEICH (Fehler)' : 'verschieden'));
        if (same) bad++;
    }
    console.log('Geraet: ' + JSON.stringify(roh.geraet) + ' Profil ' + roh.profil);
    if (roh.fehler.length) console.log('Seitenfehler: ' + roh.fehler.slice(0, 5).join(' | '));
    fs.writeFileSync(path.join(dir, 'ergebnis-zoom.json'), JSON.stringify({ geraet: roh.geraet, profil: roh.profil, fehler: roh.fehler, results }, null, 1));
    console.log(bad ? 'ABWEICHUNG oder Weg nicht erreicht in ' + bad + ' Lauf/Laeufen' : 'Zoom: alle Laeufe (ruhig und mit Zoom) gleich der Referenz');
    return bad ? 1 : 0;
}

(async () => {
    const pi = process.argv.indexOf('--pruefen');
    if (pi >= 0) process.exit(pruefen(process.argv[pi + 1]));
    await rohLauf();
    if (process.argv.includes('--roh') || process.env.NUR_ROH) return;
    process.exit(pruefen(OUT));
})().catch((e) => { console.error(e); process.exit(2); });
