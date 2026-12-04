// Musterbibliothek von game0f1ife im Browser (Playwright). Aufruf:
//   node tests/game0f1ife/library.js [baseUrl]   (Standard http://127.0.0.1:9137, z. B. tests/lib/serve.js)
// Prueft: Liste laedt erst im Bild, ueber 4000 Muster, Suche, Auswahl setzt das Muster, groesstes Muster
// ohne Fehler, Esc hebt die Auswahl auf, Icons nur schwarz/weiss, Handy 412 px: Suche, Tippen, Setzen.
const path = require('path');
const { chromium, devices } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const base = process.argv.find(a => a.startsWith('http')) || 'http://127.0.0.1:9137';
const OUT = process.env.OUT_DIR || null;
const failures = [];
const check = (name, ok, info) => { console.log(`  ${ok ? 'ok' : 'x '} ${name}${info ? ': ' + info : ''}`); if (!ok) failures.push(name + (info ? ': ' + info : '')); };
const shot = async (p, name) => { if (OUT) await p.screenshot({ path: path.join(OUT, name + '.png') }); };

async function open(ctx) {
    const p = await ctx.newPage();
    p.on('pageerror', e => failures.push('pageerror: ' + e.message));
    p.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) failures.push('console.error: ' + m.text()); });
    const loaded = [];
    p.on('response', r => {
        const u = new URL(r.url()).pathname;
        if (u.includes('/assets/life-patterns/')) loaded.push(u);
        if (r.status() >= 400 && /life-|game0f1ife/.test(u)) failures.push(`${r.status()} ${r.url()}`);
    });
    p.loaded = loaded;
    await p.goto(base + '/game0f1ife.html?spontaneousLife=0', { waitUntil: 'load' });
    await p.waitForFunction(() => window.game0f1ife && window.game0f1ife.state.generation > 0, null, { timeout: 10000 });
    await p.evaluate(() => document.querySelector('.ctrl-header-btn[title="Play/Pause"]').click());
    return p;
}

const g = (p, fn, arg) => p.evaluate(fn, arg);
const rows = (p) => g(p, () => [...document.querySelectorAll('.ctrl-life-row')].map(r => r.textContent));

async function search(p, q) {
    await p.fill('.ctrl-life-search', q);
    await p.waitForTimeout(400);
    await p.waitForFunction(() => document.querySelectorAll('.ctrl-life-row').length > 0, null, { timeout: 5000 });
}

// Icons: gezeichnet und ohne Farbe
const icons = (p) => g(p, () => {
    let drawn = 0, colored = 0;
    for (const c of document.querySelectorAll('.ctrl-life-icon')) {
        if (!c.width) continue;
        const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        let lit = 0;
        for (let i = 0; i < d.length; i += 4) {
            if (d[i + 3]) lit++;
            if (Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]) > 8) colored++;
        }
        if (lit) drawn++;
    }
    return { drawn, colored };
});

(async () => {
    const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});

    console.log('desktop 1280x720');
    const dctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    let p = await open(dctx);
    await p.evaluate(() => document.querySelector('.ctrl-life-library').scrollIntoView());
    await p.waitForFunction(() => document.querySelectorAll('.ctrl-life-row').length > 0, null, { timeout: 8000 });
    const idx = await g(p, () => fetch('/assets/life-patterns/index.json').then(r => r.json()));
    check('ueber 4000 Muster', idx.muster.length > 4000, String(idx.muster.length));
    await p.waitForTimeout(800);
    check('nur wenige Stuecke geladen, nicht alles', p.loaded.length < 15, String(p.loaded.length));
    let ic = await icons(p);
    check('Icons gezeichnet, ohne Farbe', ic.drawn > 3 && ic.colored === 0, JSON.stringify(ic));
    await shot(p, 'bibliothek-liste');

    await search(p, 'gosper glider gun');
    const found = await rows(p);
    check('Suche findet die Gosper glider gun', found.length > 0 && /gosper/i.test(found[0]), JSON.stringify(found.slice(0, 3)));
    await p.click('.ctrl-life-row');
    await p.waitForFunction(() => window.game0f1ife.state.placementMode, null, { timeout: 5000 });
    const pm = await g(p, () => ({ n: window.game0f1ife.state.placementMode.pattern.cells.length, active: document.querySelectorAll('.ctrl-life-row.active').length, grid: document.querySelectorAll('.ctrl-pattern-btn.active').length }));
    check('Auswahl: Muster haengt an der Maus, Zeile markiert, Picker frei', pm.n >= 36 && pm.active === 1 && pm.grid === 0, JSON.stringify(pm));
    const before = await g(p, () => window.game0f1ife.state.cells.size);
    await p.mouse.move(900, 360);
    await p.mouse.click(900, 360);
    await p.waitForTimeout(200);
    const after = await g(p, () => window.game0f1ife.state.cells.size);
    check('Klick setzt das Muster', after - before === pm.n, `${before} -> ${after}`);
    await shot(p, 'bibliothek-gun-gesetzt');
    await p.keyboard.press('Escape');
    await p.waitForTimeout(100);
    const esc = await g(p, () => ({ pm: window.game0f1ife.state.placementMode, active: document.querySelectorAll('.ctrl-life-row.active').length }));
    check('Esc hebt die Auswahl auf', esc.pm === null && esc.active === 0, JSON.stringify(esc));

    // Picker-Muster danach: Bibliothek gibt die Markierung ab
    await search(p, 'pulsar');
    await p.click('.ctrl-life-row');
    await p.waitForTimeout(200);
    await g(p, () => [...document.querySelectorAll('.ctrl-pattern-btn')].find(b => b.title === 'Glider').click());
    const sw = await g(p, () => ({ id: window.game0f1ife.state.placementMode.pattern.id, active: document.querySelectorAll('.ctrl-life-row.active').length }));
    check('Picker nach Bibliothek: Glider aktiv, Bibliothek frei', sw.id === 'glider' && sw.active === 0, JSON.stringify(sw));
    await p.keyboard.press('Escape');

    // groesstes Muster: kein Fehler, alles gesetzt
    const biggest = idx.muster.reduce((a, b) => (b[2] > a[2] ? b : a));
    await search(p, biggest[0]);
    const t0 = Date.now();
    await g(p, (name) => [...document.querySelectorAll('.ctrl-life-row')].find(r => r.textContent === name).click(), biggest[0]);
    await p.waitForFunction(() => window.game0f1ife.state.placementMode, null, { timeout: 15000 });
    const b0 = await g(p, () => window.game0f1ife.state.cells.size);
    await p.mouse.move(640, 360);
    await p.mouse.click(640, 360);
    await p.waitForTimeout(500);
    const b1 = await g(p, () => window.game0f1ife.state.cells.size);
    check(`groesstes Muster (${biggest[2]} Zellen) gesetzt`, b1 - b0 >= biggest[2] * 0.99, `${b0} -> ${b1}, ${Date.now() - t0} ms`);
    await shot(p, 'bibliothek-groesstes');
    await p.close();
    await dctx.close();

    console.log('Handy 412 px');
    const mctx = await browser.newContext({ ...devices['Pixel 7'], viewport: { width: 412, height: 860 } });
    p = await open(mctx);
    await p.evaluate(() => document.querySelector('.ctrl-life-library').scrollIntoView());
    await p.tap('.ctrl-life-search');
    await p.keyboard.type('copperhead');
    await p.waitForTimeout(500);
    await p.waitForFunction(() => document.querySelectorAll('.ctrl-life-row').length > 0, null, { timeout: 5000 });
    const box = await g(p, () => { const r = document.querySelector('.ctrl-life-row').getBoundingClientRect(); return { h: r.height, w: r.width, right: r.right }; });
    check('Zeile am Handy gross genug und im Bild', box.h >= 40 && box.right <= 412, JSON.stringify(box));
    await shot(p, 'handy-bibliothek');
    await p.tap('.ctrl-life-row');
    await p.waitForFunction(() => window.game0f1ife.state.placementMode, null, { timeout: 5000 });
    const n = await g(p, () => window.game0f1ife.state.placementMode.pattern.cells.length);
    // Panel weg vom Spielfeld: Tippen oben ins Bild
    const c0 = await g(p, () => window.game0f1ife.state.cells.size);
    await p.touchscreen.tap(200, 120);
    await p.waitForTimeout(200);
    await p.touchscreen.tap(200, 120);
    await p.waitForTimeout(200);
    const c1 = await g(p, () => window.game0f1ife.state.cells.size);
    check('Handy: Vorschau, dann setzen', c1 - c0 === n, `${c0} -> ${c1} (Muster ${n})`);
    await shot(p, 'handy-bibliothek-gesetzt');
    await p.close();
    await mctx.close();

    await browser.close();
    if (failures.length) { console.log('ROT:\n  ' + failures.join('\n  ')); process.exit(1); }
    console.log('ALLE GRUEN');
})().catch(e => { console.error(e); process.exit(2); });
