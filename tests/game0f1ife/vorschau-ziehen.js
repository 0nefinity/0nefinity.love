// game0f1ife: Mustervorschau am Handy verschieben und drehen (Playwright). Aufruf:
//   node tests/game0f1ife/vorschau-ziehen.js [baseUrl]   (Standard http://127.0.0.1:9137, z. B. tests/lib/serve.js)
// Handy (Touch, 412 px):
// 1. Erstes Tippen zeigt die Vorschau und den Drehknopf.
// 2. Ziehen, das auf der Vorschau beginnt, schiebt die Vorschau; die Welt (Viewport) bleibt stehen, nichts wird gesetzt.
// 3. Ziehen neben der Vorschau verschiebt weiter die Welt.
// 4. Drehknopf dreht um 90 Grad, setzt nichts; erneutes Antippen des Musterknopfs dreht weiter.
// 5. Tippen auf die Vorschau setzt das Muster an der verschobenen Stelle; danach ist der Drehknopf weg.
// Desktop: die Vorschau folgt der Maus, der Drehknopf erscheint dort nicht.
// OUT_DIR: Screenshots je Schritt.
const path = require('path');
const { chromium, devices } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const base = process.argv.find(a => a.startsWith('http')) || 'http://127.0.0.1:9137';
const OUT = process.env.OUT_DIR || null;
const failures = [];
const check = (name, ok, info) => { console.log(`  ${ok ? 'ok' : 'x '} ${name}${info ? ': ' + info : ''}`); if (!ok) failures.push(name + (info ? ': ' + info : '')); };
const shot = async (p, name) => { if (OUT) await p.screenshot({ path: path.join(OUT, name + '.png') }); };
const g = (p, fn, arg) => p.evaluate(fn, arg);
const settle = (p, ms = 250) => g(p, (ms) => new Promise(r => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(r)), ms)), ms);

async function open(ctx) {
    const p = await ctx.newPage();
    p.on('pageerror', e => failures.push('pageerror: ' + e.message));
    p.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) failures.push('console.error: ' + m.text()); });
    await p.goto(base + '/game0f1ife.html?spontaneousLife=0', { waitUntil: 'load' });
    await p.waitForFunction(() => window.game0f1ife && window.game0f1ife.state.generation > 0, null, { timeout: 10000 });
    await g(p, () => document.querySelector('.ctrl-header-btn[title="Play/Pause"]').click());
    await g(p, () => document.querySelector('.ctrl-reset-btn').click());
    await settle(p);
    return p;
}

// Finger-Zug ueber CDP: echte touchstart/touchmove/touchend in Schritten
async function drag(p, cdp, x0, y0, x1, y1, steps = 8) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: y0 }] });
    for (let i = 1; i <= steps; i++) {
        const x = x0 + (x1 - x0) * i / steps, y = y0 + (y1 - y0) * i / steps;
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await settle(p);
}

const view = (p) => g(p, () => ({ ...window.game0f1ife.state.viewport }));
const anchor = (p) => g(p, () => window.game0f1ife.state.touchAnchor);
const count = (p) => g(p, () => window.game0f1ife.state.cells.size);
const btn = (p) => g(p, () => {
    const b = document.querySelector('.life-rotate-btn');
    if (!b || b.hidden) return null;
    const r = b.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width };
});

(async () => {
    const browser = await chromium.launch();

    console.log('Handy 412 px');
    const mctx = await browser.newContext({ ...devices['Pixel 7'], viewport: { width: 412, height: 860 } });
    const p = await open(mctx);
    const cdp = await mctx.newCDPSession(p);
    await g(p, () => [...document.querySelectorAll('.ctrl-pattern-btn')].find(b => b.title === 'Glider').click());
    check('vor dem ersten Tippen kein Drehknopf', (await btn(p)) === null);
    await p.touchscreen.tap(150, 200);
    await settle(p);
    const a0 = await anchor(p);
    check('erstes Tippen: Vorschau steht', a0 !== null, JSON.stringify(a0));
    const b0 = await btn(p);
    check('Drehknopf sichtbar', b0 !== null && b0.w >= 36, JSON.stringify(b0));
    await shot(p, 'vorschau-1-tippen');

    // 2. Vorschau ziehen
    const v0 = await view(p), n0 = await count(p);
    const cs = await g(p, () => window.game0f1ife.config.cellSize);
    await drag(p, cdp, 150, 200, 150 + 4 * cs, 200 + 3 * cs);
    const a1 = await anchor(p), v1 = await view(p);
    check('Ziehen auf der Vorschau verschiebt die Vorschau', a1 && a1.x === a0.x + 4 && a1.y === a0.y + 3, `${JSON.stringify(a0)} -> ${JSON.stringify(a1)}`);
    check('dabei bleibt die Welt stehen', v1.x === v0.x && v1.y === v0.y, `${JSON.stringify(v0)} -> ${JSON.stringify(v1)}`);
    check('dabei wird nichts gesetzt', (await count(p)) === n0);
    const b1 = await btn(p);
    check('Drehknopf wandert mit', b1 && Math.round(b1.x - b0.x) === Math.round(4 * cs) && Math.round(b1.y - b0.y) === Math.round(3 * cs), `${JSON.stringify(b0)} -> ${JSON.stringify(b1)}`);
    await shot(p, 'vorschau-2-gezogen');

    // 3. Ziehen neben der Vorschau verschiebt die Welt
    await drag(p, cdp, 340, 420, 290, 380);
    const v2 = await view(p), a2 = await anchor(p);
    check('Ziehen daneben verschiebt die Welt', v2.x !== v1.x || v2.y !== v1.y, `${JSON.stringify(v1)} -> ${JSON.stringify(v2)}`);
    check('Vorschau bleibt an ihrer Weltzelle', a2.x === a1.x && a2.y === a1.y);

    // 4. Drehen per Knopf und per Musterknopf
    const b2 = await btn(p);
    await p.touchscreen.tap(b2.x, b2.y);
    await settle(p);
    check('Drehknopf dreht um 90 Grad', (await g(p, () => window.game0f1ife.state.placementMode.rotation)) === 1);
    check('Drehknopf setzt nichts', (await count(p)) === n0);
    await shot(p, 'vorschau-3-gedreht');
    await g(p, () => [...document.querySelectorAll('.ctrl-pattern-btn')].find(b => b.title === 'Glider').click());
    check('Musterknopf dreht weiter', (await g(p, () => window.game0f1ife.state.placementMode.rotation)) === 2);

    // 5. Tippen auf die Vorschau setzt dort
    const scr = await g(p, () => {
        const s = window.game0f1ife.state, c = window.game0f1ife.config;
        return { x: (s.touchAnchor.x + 0.5 - s.viewport.x) * c.cellSize, y: (s.touchAnchor.y + 0.5 - s.viewport.y) * c.cellSize };
    });
    await p.touchscreen.tap(scr.x, scr.y);
    await settle(p);
    check('Tippen auf die Vorschau setzt das Muster', (await count(p)) === n0 + 5);
    const at = await g(p, ({ a }) => {
        let n = 0;
        for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) if (window.game0f1ife.state.cells.has(a.x + dx, a.y + dy)) n++;
        return n;
    }, { a: a2 });
    check('an der verschobenen Stelle', at === 5, String(at));
    check('danach kein Drehknopf', (await btn(p)) === null);
    await shot(p, 'vorschau-4-gesetzt');
    await mctx.close();

    console.log('Desktop 1280 px');
    const dctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const d = await open(dctx);
    await g(d, () => [...document.querySelectorAll('.ctrl-pattern-btn')].find(b => b.title === 'Glider').click());
    await d.mouse.move(700, 300);
    await settle(d);
    check('Desktop: kein Drehknopf', (await btn(d)) === null);
    const before = await g(d, () => window.game0f1ife.ghostAnchor && window.game0f1ife.ghostAnchor());
    await d.mouse.move(800, 400);
    await settle(d);
    const after = await g(d, () => window.game0f1ife.ghostAnchor && window.game0f1ife.ghostAnchor());
    check('Desktop: Vorschau folgt der Maus', before && after && (after.x !== before.x || after.y !== before.y), `${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
    await dctx.close();

    await browser.close();
    if (failures.length) { console.log('FEHLER:\n  ' + failures.join('\n  ')); process.exit(1); }
    console.log('alles ok');
})().catch(e => { console.error(e); process.exit(1); });
