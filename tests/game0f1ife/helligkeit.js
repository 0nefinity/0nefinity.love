// game0f1ife: Helligkeit ohne Schwelle (Playwright). Aufruf:
//   node tests/game0f1ife/helligkeit.js [baseUrl]   (Standard http://127.0.0.1:9137, z. B. tests/lib/serve.js)
// Eine Suppe (400 x 400 Zellen, 30 % lebendig) liegt im Feld. Gezoomt wird in feinen Schritten von 30 px je
// Zelle bis 0,1 px, ueber alle Darstellungen (Symbole, Laeufe, Dichtebild). Gemessen wird die mittlere
// Helligkeit innerhalb der Suppe. Von Stufe zu Stufe darf sie sich nur wenig aendern (kein Sprung), und
// die Lebenden bleiben auf jeder Stufe deutlich heller als die leeren Nullen daneben.
// Laeuft am Desktop (1280 x 800) und als Handy (412 px, dpr 2.625). OUT_DIR: Screenshots je Stufe.
const path = require('path');
const { chromium, devices } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const base = process.argv.find(a => a.startsWith('http')) || 'http://127.0.0.1:9137';
const OUT = process.env.OUT_DIR || null;
const failures = [];
const check = (name, ok, info) => { console.log(`  ${ok ? 'ok' : 'x '} ${name}${info ? ': ' + info : ''}`); if (!ok) failures.push(name + (info ? ': ' + info : '')); };
const g = (p, fn, arg) => p.evaluate(fn, arg);
const settle = (p, ms = 300) => g(p, (ms) => new Promise(r => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(r)), ms)), ms);
const SOUP = 400;

async function open(ctx) {
    const p = await ctx.newPage();
    p.on('pageerror', e => failures.push('pageerror: ' + e.message));
    p.on('console', m => { if (m.type() === 'error' && !/Failed to load resource|live-reload/.test(m.text())) failures.push('console.error: ' + m.text()); });
    await p.goto(base + '/game0f1ife.html?spontaneousLife=0', { waitUntil: 'load' });
    await p.waitForFunction(() => window.game0f1ife && window.game0f1ife.state.generation > 0, null, { timeout: 10000 });
    await g(p, () => document.querySelector('.ctrl-header-btn[title="Play/Pause"]').click());
    await g(p, () => document.querySelector('.ctrl-reset-btn').click());
    await settle(p);
    // Suppe mit festem Zufall (gleiche Zellen bei jedem Lauf)
    await g(p, (N) => {
        let s = 18;
        const rnd = () => ((s = (s * 1103515245 + 12345) >>> 0) / 4294967296);
        const xy = [];
        for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (rnd() < 0.3) xy.push(x, y);
        const G = window.game0f1ife;
        for (let i = 0; i < xy.length; i += 2) G.state.cells.add(xy[i], xy[i + 1]);
        G.state.population = G.state.cells.size;
        G.post({ type: 'setCells', data: { xy: new Float64Array(xy) } });
    }, SOUP);
    await settle(p, 500);
    return p;
}

// mittlere Helligkeit (0..255) eines Rechtecks in Weltkoordinaten, nur der sichtbare Teil ueber dem Panel
const region = (p, wx0, wy0, wx1, wy1) => g(p, ({ wx0, wy0, wx1, wy1 }) => {
    const G = window.game0f1ife;
    const c = document.querySelector('canvas');
    const ctx = c.getContext('2d');
    const dpr = c.width / innerWidth;
    const panel = document.querySelector('.ctrl-panel').getBoundingClientRect();
    const side = panel.width < innerWidth * 0.8;
    const cp = G.config.cellSize * dpr, vp = G.state.viewport;
    let x0 = Math.ceil((wx0 - vp.x) * cp), y0 = Math.ceil((wy0 - vp.y) * cp);
    let x1 = Math.floor((wx1 - vp.x) * cp), y1 = Math.floor((wy1 - vp.y) * cp);
    x0 = Math.max(x0, side ? Math.ceil((panel.right + 10) * dpr) : 0);
    y0 = Math.max(y0, 0);
    x1 = Math.min(x1, c.width);
    y1 = Math.min(y1, side ? c.height : Math.floor((panel.top - 10) * dpr));
    if (x1 - x0 < 4 || y1 - y0 < 4) return null;
    const d = ctx.getImageData(x0, y0, x1 - x0, y1 - y0).data;
    let s = 0;
    for (let i = 0; i < d.length; i += 4) s += (d[i] + d[i + 1] + d[i + 2]) / 3 * (d[i + 3] / 255);
    return s / (d.length / 4);
}, { wx0, wy0, wx1, wy1 });

async function run(label, ctxOpts) {
    const browser = await chromium.launch();
    const ctx = await browser.newContext(ctxOpts);
    const p = await open(ctx);
    const base0 = await g(p, () => window.game0f1ife.config.cellSize / window.game0f1ife.zoom.getState().scale);
    const steps = [];
    for (let cs = 30; cs > 0.1; cs *= 0.9) steps.push(cs);
    const seen = [];
    for (const cs of steps) {
        // Mitte der Suppe in die Mitte des freien Felds
        await g(p, ({ s, cs, N }) => {
            const panel = document.querySelector('.ctrl-panel').getBoundingClientRect();
            const side = panel.width < innerWidth * 0.8;
            const cx = side ? (panel.right + innerWidth) / 2 : innerWidth / 2;
            const cy = side ? innerHeight / 2 : panel.top / 2;
            window.game0f1ife.zoom.setView({ scale: s, offsetX: cx - N / 2 * cs, offsetY: cy - N / 2 * cs }, false);
        }, { s: cs / base0, cs, N: SOUP });
        await settle(p);
        const inner = await region(p, 0, 0, SOUP, SOUP);
        // leere Nullen: ein Streifen neben der Suppe, so breit wie die Suppe
        const zero = await region(p, SOUP + 2, 0, 2 * SOUP + 2, SOUP);
        seen.push({ cs: Math.round(cs * 100) / 100, inner: inner === null ? null : Math.round(inner * 10) / 10, zero: zero === null ? null : Math.round(zero * 10) / 10 });
        if (OUT) await p.screenshot({ path: path.join(OUT, `${label}-${cs.toFixed(2).replace('.', '_')}.png`) });
    }
    let worst = 1, at = '';
    for (let i = 1; i < seen.length; i++) {
        const a = seen[i - 1].inner, b = seen[i].inner;
        if (a === null || b === null) continue;
        const r = Math.max(a, b) / Math.max(0.5, Math.min(a, b));
        if (r > worst) { worst = r; at = `${seen[i - 1].cs} -> ${seen[i].cs}`; }
    }
    console.log(`  ${label}: ` + seen.map(s => `${s.cs}:${s.inner}/${s.zero}`).join(' '));
    check(`${label}: kein Sprung der Helligkeit (Schritt x0.9, hoechstens x1.3)`, worst <= 1.3, `${worst.toFixed(2)} bei ${at}`);
    const weak = seen.filter(s => s.inner !== null && s.zero !== null && s.inner < s.zero + 15);
    check(`${label}: Lebende auf jeder Stufe deutlich heller als die Nullen`, weak.length === 0, JSON.stringify(weak.slice(0, 5)));
    await browser.close();
}

(async () => {
    console.log('desktop 1280x800');
    await run('desktop', { viewport: { width: 1280, height: 800 } });
    console.log('handy 412 px');
    await run('handy', { ...devices['Pixel 7'], viewport: { width: 412, height: 892 }, deviceScaleFactor: 2.625 });
    if (failures.length) { console.log('FEHLER:\n  ' + failures.join('\n  ')); process.exit(1); }
    console.log('alles ok');
})().catch(e => { console.error(e); process.exit(1); });
