// game0f1ife: Determinismus im echten Browser. Der Rechen-Worker der Seite (tools/workers/game0f1ife-worker.js) laeuft
// mit festem Seed und Generationszaehler; sein Ergebnis (Zellen im Sichtfeld, das die ganze Welt deckt) wird gegen die
// naive Referenz (tests/determinismus/referenz.js) verglichen: Kachel-CPU (seriell und mit Helfer-Workern, WASM),
// Grafikkarte (WebGPU) und HashLife, mit Wechseln des Rechenwegs mitten im Lauf (kleines Zeitbudget: der Worker erkundet
// dann andere Wege). Aufruf: node tests/determinismus/browser.js [baseUrl]   (Standard http://127.0.0.1:9137)
// Auf dem Blade: tower skript tests/determinismus/browser.js --port 9137 --geraet blade --ausgabe <ordner>
// Zwei Stufen, weil tower skript nur diese eine Datei auf den Blade bringt: dort `--roh` (nur der Browser-Teil, schreibt
// OUT_DIR/roh-browser.json; unter tower skript statt --roh die Umgebung NUR_ROH=1), danach auf dem VPS `node tests/determinismus/browser.js --pruefen <ordner>` (Referenz).
// Ohne Schalter laufen beide Stufen nacheinander (lokaler Browser).
// Umgebung: FAELLE=a,b (Auswahl), OUT_DIR (ergebnis.json), GENS (Generationen der grossen Faelle, Standard 24)
'use strict';
const fs = require('fs');
const path = require('path');
const cp = require('child_process');

const base = process.argv.find((a) => a.startsWith('http')) || 'http://127.0.0.1:9137';
const OUT = process.env.OUT_DIR || null;
const SEED = 0xBADC0DE1;
const BIG_GENS = Number(process.env.GENS || 24);

function lcg(seed) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); }
function soup(seed, w, h, density, ox, oy) {
    const r = lcg(seed), out = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (r() < density) out.push([x + ox, y + oy]);
    return out;
}
const rnd = { birthCount: 3, survivalMin: 2, survivalMax: 3, spontaneousLife: 0.0002, randomDeath: 0.002 };
const det = { birthCount: 3, survivalMin: 2, survivalMax: 3, spontaneousLife: 0, randomDeath: 0 };
const b0 = (lo, hi) => ({ birthCount: 0, survivalMin: lo, survivalMax: hi, spontaneousLife: 0, randomDeath: 0 });

// erwartet: Rechenwege, die im Lauf vorkommen muessen (sonst ist der Fall wertlos)
const CASES = {
    klein_zufall: { cells: soup(11, 60, 60, 0.35, 0, 0), cfg: { ...rnd, spontaneousLife: 0.002, randomDeath: 0.01 }, gens: 30, perGen: true, expect: ['tile'] },
    klein_hash: { cells: soup(12, 90, 90, 0.3, 0, 0), cfg: det, gens: 40, perGen: true, expect: ['hash'] },
    mittel_zufall: { cells: soup(13, 420, 420, 0.3, 0, 0), cfg: rnd, gens: BIG_GENS, expect: ['tile'] },
    gross_gpu_zufall: { cells: soup(14, 900, 900, 0.45, 0, 0), cfg: rnd, gens: BIG_GENS, expect: ['gpu'] },
    gross_gpu_det: { cells: soup(15, 900, 900, 0.45, 0, 0), cfg: det, gens: BIG_GENS, expect: ['gpu'] },
    // Birth 0 auf dem unendlichen Feld: Welt = Abweichung vom Hintergrund plus Hintergrundbit (inv), gegen die Referenz ohne Fenster
    b0_kippt_klein: { cells: soup(21, 60, 60, 0.35, 0, 0), cfg: b0(2, 3), gens: 30, perGen: true, expect: [] },
    b0_kippt_gross: { cells: soup(22, 420, 420, 0.3, 0, 0), cfg: b0(2, 3), gens: 14, expect: [] },
    b0_s8_klein: { cells: soup(23, 60, 60, 0.35, 0, 0), cfg: b0(0, 8), gens: 30, perGen: true, expect: [] },
    b0_s8_gross: { cells: soup(24, 420, 420, 0.3, 0, 0), cfg: b0(0, 8), gens: 14, expect: [] },
    b0_gpu_kippt: { cells: soup(25, 900, 900, 0.45, 0, 0), cfg: b0(2, 3), gens: Math.min(BIG_GENS, 12), expect: ['gpu'] },
    b0_gpu_s8: { cells: soup(26, 900, 900, 0.45, 0, 0), cfg: b0(0, 8), gens: Math.min(BIG_GENS, 12), expect: ['gpu'] },
    b0_s1_8_klein: { cells: soup(27, 50, 50, 0.4, 0, 0), cfg: b0(1, 8), gens: 20, perGen: true, expect: [] },
    b0_s0_3_klein: { cells: soup(28, 50, 50, 0.4, 0, 0), cfg: b0(0, 3), gens: 20, perGen: true, expect: [] },
};

function viewportFor(cells, gens) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of cells) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    const m = gens + 80;
    return { x: x0 - m, y: y0 - m, cols: x1 - x0 + 1 + 2 * m, rows: y1 - y0 + 1 + 2 * m, cellPx: 16, W: 100, H: 100, rgb: [255, 255, 255] };
}

// Im Browser: Worker starten, Welt setzen, bis gens Generationen rechnen, Zellen je Schritt (perGen) oder am Ende melden
async function inPage({ xy, cfg, vp, gens, perGen, seed }) {
    const w = new Worker('/tools/workers/game0f1ife-worker.js?testseed');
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
    const view = (m) => ({ keys: Array.from(m.keys), data: Array.from(m.data), engine: m.engine, population: m.population, capped: m.capped, inv: m.inv });
    // Welt als Schnappschuss in init (wie beim Neustart der Seite): so startet sie auf der Kachel-CPU, auch wenn sie gross ist
    const store = new LifeCore.CellStore();
    for (let i = 0; i < xy.length; i += 2) store.add(xy[i], xy[i + 1]);
    w.postMessage({ type: 'init', data: { config: cfg, viewport: vp, seed, generation: 0, snapshot: store.snapshot() } });
    await new Promise((r) => setTimeout(r, 1500));   // WebGPU im Worker wird asynchron bereit
    const shots = [], engines = [], budgets = [1, 4, 40, 2000, 1, 1, 2000];
    let done = 0, i = 0, hashedBig = null;
    while (done < gens) {
        const want = perGen ? 1 : gens - done;
        const m = await step(want, budgets[i++ % budgets.length]);
        if (m.steps > want) throw new Error('mehr Generationen als verlangt: ' + m.steps + ' > ' + want);
        done += m.steps;
        engines.push(m.engine);
        if (perGen && m.steps > 0) shots.push({ gen: done, ...view(m) });
        if (i > 4000) throw new Error('kein Fortschritt');
    }
    const last = view(await step(0, 2000));
    const info = { shared: undefined, cores: navigator.hardwareConcurrency, isolated: self.crossOriginIsolated };
    w.terminate();
    return { gens: done, engines, last: { gen: done, ...last }, shots, info, hashedBig };
}

const keyset = (cells) => new Set(cells.map(([x, y]) => x + ',' + y));

function refRun(R, c, vp, gens) {
    const pad = gens + 70;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of c.cells) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    for (const [a, b] of [[vp.x, vp.y], [vp.x + vp.cols, vp.y + vp.rows]]) { x0 = Math.min(x0, a); x1 = Math.max(x1, a); y0 = Math.min(y0, b); y1 = Math.max(y1, b); }
    let g = R.denseFrom(c.cells, x0 - pad, y0 - pad, x1 - x0 + 1 + 2 * pad, y1 - y0 + 1 + 2 * pad);
    const sets = [keyset(R.denseCells(g))];
    for (let n = 0; n < gens; n++) { g = R.stepDense(g, c.cfg, vp, SEED, n); sets.push(null); sets[n + 1] = keyset(R.denseCells(g)); }
    return sets;
}

// Birth 0 (ohne Zufall): Referenz auf dem unendlichen Feld, je Generation { dev: Menge "x,y", bg }
function refRunInf(R, c, gens) {
    let dev = keyset(c.cells), bg = 0;
    const sets = [{ dev, bg }];
    for (let n = 0; n < gens; n++) { ({ dev, bg } = R.stepInfSparse(dev, bg, c.cfg)); sets.push({ dev, bg }); }
    return sets;
}

function diff(a, b) {
    let only = 0, miss = 0, first = null;
    for (const k of a) if (!b.has(k)) { only++; first = first || 'zuviel ' + k; }
    for (const k of b) if (!a.has(k)) { miss++; first = first || 'fehlt ' + k; }
    return { only, miss, first };
}

// Windows-Chrome des Blade (nur der hat dort einen echten WebGPU-Adapter), wie tests/lib/browser.js: tower skript liefert
// nur diese eine Datei aus, ein require der Bibliothek ginge dort nicht.
async function launch(extraArgs) {
    const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');   // erst hier: die Pruefstufe auf dem VPS braucht es nicht
    if (process.env.WIN_CHROME !== '1') return chromium.launch({ args: extraArgs });
    const port = 9400 + Math.floor(Math.random() * 500);
    const prof = 'C:\\Windows\\Temp\\wc-prof-det-' + process.pid + '-' + port;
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
    const page = await (await browser.newContext()).newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
    await page.goto(base + '/game0f1ife.html?spontaneousLife=0', { waitUntil: 'load' });
    await page.waitForFunction(() => window.game0f1ife && window.game0f1ife.state.generation >= 0, null, { timeout: 15000 });
    const gpuInfo = await page.evaluate(async () => {
        let a = null;
        for (let t = 0; navigator.gpu && !a && t < 5; t++) { a = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }); if (!a) await new Promise((r) => setTimeout(r, 500)); }
        return { webgpu: !!a, isolated: self.crossOriginIsolated, cores: navigator.hardwareConcurrency, info: a && a.info ? { vendor: a.info.vendor, architecture: a.info.architecture, description: a.info.description, fallback: a.isFallbackAdapter } : null };
    });
    console.log('Geraet: ' + JSON.stringify(gpuInfo));
    const only = (process.env.FAELLE || Object.keys(CASES).join(',')).split(',');
    const roh = { geraet: gpuInfo, fehler: errs, faelle: {} };
    for (const name of only) {
        const c = CASES[name];
        if (!c) throw new Error('unbekannter Fall ' + name);
        const vp = viewportFor(c.cells, c.gens);
        const xy = []; for (const [x, y] of c.cells) xy.push(x, y);
        const t0 = Date.now();
        const got = await page.evaluate(inPage, { xy, cfg: c.cfg, vp, gens: c.gens, perGen: !!c.perGen, seed: SEED });
        roh.faelle[name] = { vp, got, browserMs: Date.now() - t0 };
        console.log(name + ': ' + got.gens + ' Generationen, Rechenwege ' + [...new Set(got.engines)].join(','));
    }
    await browser.close();
    roh.fehler = errs;
    if (!OUT) throw new Error('OUT_DIR fehlt');
    fs.writeFileSync(path.join(OUT, 'roh-browser.json'), JSON.stringify(roh));
    if (errs.length) console.log('Seitenfehler: ' + errs.slice(0, 5).join(' | '));
}

function pruefen(dir) {
    const LC = require('../../tools/life-core.js');
    const R = require('./referenz.js');
    const roh = JSON.parse(fs.readFileSync(path.join(dir, 'roh-browser.json'), 'utf8'));
    const cellsOf = (v) => LC.CellStore.fromSnapshot({ keys: Int32Array.from(v.keys), data: Uint32Array.from(v.data) }).cells();
    const results = [];
    let bad = 0;
    for (const [name, f] of Object.entries(roh.faelle)) {
        const c = CASES[name], got = f.got;
        const t1 = Date.now();
        const inf = c.cfg.birthCount === 0;
        const sets = inf ? refRunInf(R, c, got.gens) : refRun(R, c, f.vp, got.gens);
        const checks = [];
        if (c.perGen) for (const s of got.shots) checks.push([s.gen, s]);
        checks.push([got.gens, got.last]);
        let fails = 0, first = null;
        for (const [gen, v] of checks) {
            const d = diff(keyset(cellsOf(v)), inf ? sets[gen].dev : sets[gen]);
            if (inf && v.inv !== sets[gen].bg) { fails++; first = first || `Generation ${gen} (${v.engine}): Hintergrund ${v.inv}, erwartet ${sets[gen].bg}`; continue; }
            if (d.only || d.miss) { fails++; first = first || `Generation ${gen} (${v.engine}): ${d.only} zuviel, ${d.miss} fehlen, erste: ${d.first}`; }
        }
        const engines = [...new Set([...got.engines, ...got.shots.map((s) => s.engine), got.last.engine])];
        const missing = c.expect.filter((e) => !engines.includes(e));
        const r = { fall: name, zellenStart: c.cells.length, generationen: got.gens, rechenwege: engines.join(','), erwartetErreicht: missing.length === 0, geprueft: checks.length, abweichungen: fails, erste: first, browserMs: f.browserMs, refMs: Date.now() - t1, geraet: got.info };
        results.push(r);
        console.log(JSON.stringify(r));
        if (fails || missing.length) bad++;
    }
    console.log('Geraet: ' + JSON.stringify(roh.geraet));
    if (roh.fehler.length) console.log('Seitenfehler: ' + roh.fehler.slice(0, 5).join(' | '));
    fs.writeFileSync(path.join(dir, 'ergebnis-browser.json'), JSON.stringify({ geraet: roh.geraet, fehler: roh.fehler, results }, null, 1));
    console.log(bad ? 'ABWEICHUNG oder Weg nicht erreicht in ' + bad + ' Fall/Faellen' : 'Browser: alle Faelle gleich der Referenz');
    return bad ? 1 : 0;
}

(async () => {
    const pi = process.argv.indexOf('--pruefen');
    if (pi >= 0) process.exit(pruefen(process.argv[pi + 1]));
    await rohLauf();
    if (process.argv.includes('--roh') || process.env.NUR_ROH) return;
    process.exit(pruefen(OUT));
})().catch((e) => { console.error(e); process.exit(2); });
