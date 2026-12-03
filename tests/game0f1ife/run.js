// game0f1ife im Browser (Playwright). Aufruf:
//   node tests/game0f1ife/run.js [baseUrl]      (Standard http://127.0.0.1:9137, z. B. tests/lib/serve.js)
// Prueft: Zuruecksetzen nach Rauszoomen belebt das ganze Bild (nicht nur eine Ecke), Reset waehrend
// laufender Rechnung, Speed ueber 60/s, Leertaste = Pause, Einstellungen in der URL, Handy: Vorschau
// beim ersten Tippen, Setzen beim zweiten, Drehen durch erneutes Antippen des Musters, scharfe Pixel.
// Screenshots nach $OUT_DIR (falls gesetzt). Playwright per PLAYWRIGHT_PATH, Chromium per CHROME_PATH.
const path = require('path');
const { chromium, devices } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const base = process.argv.find(a => a.startsWith('http')) || 'http://127.0.0.1:9137';
const OUT = process.env.OUT_DIR || null;
const failures = [];
const check = (name, ok, info) => { console.log(`  ${ok ? 'ok' : 'x '} ${name}${info ? ': ' + info : ''}`); if (!ok) failures.push(name + (info ? ': ' + info : '')); };
const shot = async (p, name) => { if (OUT) await p.screenshot({ path: path.join(OUT, name + '.png') }); };

async function open(ctx, query = '') {
    const p = await ctx.newPage();
    p.on('pageerror', e => failures.push('pageerror: ' + e.message));
    // 404 des Mini-Servers (kein PHP, keine dev-Extras) zaehlen nur fuer die Dateien dieser Seite
    p.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) failures.push('console.error: ' + m.text()); });
    p.on('response', r => { if (r.status() >= 400 && /game0f1ife|life-core|controls\.js|zoom\.js/.test(new URL(r.url()).pathname)) failures.push(`${r.status()} ${r.url()}`); });
    await p.goto(base + '/game0f1ife.html' + query, { waitUntil: 'load' });
    await p.waitForFunction(() => window.game0f1ife && window.game0f1ife.state.generation > 0, null, { timeout: 10000 });
    return p;
}

const g = (p, fn) => p.evaluate(fn);

(async () => {
    const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});

    // ---- Desktop ----
    console.log('desktop 1280x720');
    const dctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    let p = await open(dctx);

    // Tims Fehler: rauszoomen, zuruecksetzen -> neues Leben muss im ganzen Bild entstehen, sofort
    await p.mouse.move(640, 360);
    for (let i = 0; i < 14; i++) { await p.mouse.wheel(0, 120); await p.waitForTimeout(70); }
    await p.waitForTimeout(800);
    await p.mouse.move(1270, 700);   // Maus aus dem Weg, damit sie nichts zeichnet
    await g(p, () => document.querySelector('.ctrl-reset-btn').click());
    await p.waitForTimeout(1500);
    const spread = await g(p, () => {
        const { state, config, zoom } = window.game0f1ife;
        const z = zoom.getState();
        const vx = -z.offsetX / config.cellSize, vy = -z.offsetY / config.cellSize;
        const W = innerWidth / config.cellSize, H = innerHeight / config.cellSize;
        // Lebende Zellen auf vier Bildviertel verteilen
        const q = [0, 0, 0, 0];
        for (let y = Math.floor(vy); y < vy + H; y++) for (let x = Math.floor(vx); x < vx + W; x++) {
            if (!state.cells.has(x, y)) continue;
            q[(x - vx > W / 2 ? 1 : 0) + (y - vy > H / 2 ? 2 : 0)]++;
        }
        return { q, dvx: Math.abs(state.viewport.x - vx), dvy: Math.abs(state.viewport.y - vy), gen: state.generation, cs: config.cellSize };
    });
    check('Reset nach Rauszoomen: Ansicht und Rechnung deckungsgleich', spread.dvx < 1e-6 && spread.dvy < 1e-6, JSON.stringify(spread));
    check('Reset nach Rauszoomen: Leben in allen vier Bildvierteln', spread.q.every(n => n > 20), JSON.stringify(spread.q));
    await shot(p, 'desktop-reset-nach-rauszoomen');

    // Reset waehrend schneller Rechnung: alte Welt kommt nicht zurueck, Generation faengt bei 0 an
    await p.goto(base + '/game0f1ife.html?speed=2000&spontaneousLife=0', { waitUntil: 'load' });
    await p.waitForTimeout(500);
    await g(p, () => { const s = window.game0f1ife.state; for (let i = 0; i < 400; i++) s.cells.add(i % 40, Math.floor(i / 40) * 3); });
    await g(p, () => document.querySelector('.ctrl-reset-btn').click());
    await p.waitForTimeout(400);
    // Zuruecksetzen stellt auch random life wieder an; gezaehlt wird nur, was von der alten Welt uebrig ist
    const afterReset = await g(p, () => {
        const s = window.game0f1ife.state;
        let old = 0;
        for (let i = 0; i < 400; i++) if (s.cells.has(i % 40, Math.floor(i / 40) * 3)) old++;
        return { old, gen: s.generation };
    });
    check('Reset waehrend Rechnung: alte Welt kommt nicht zurueck, Generation von vorn', afterReset.old < 40 && afterReset.gen < 50, JSON.stringify(afterReset));

    // Speed: ?speed=600 -> deutlich mehr als 60 Generationen pro Sekunde
    await p.goto(base + '/game0f1ife.html?speed=600', { waitUntil: 'load' });
    await p.waitForFunction(() => window.game0f1ife && window.game0f1ife.state.generation > 0);
    const g0 = await g(p, () => window.game0f1ife.state.generation);
    await p.waitForTimeout(2000);
    const g1 = await g(p, () => window.game0f1ife.state.generation);
    check('Speed 600 laeuft schneller als 60/s', (g1 - g0) / 2 > 200, `${((g1 - g0) / 2).toFixed(0)} Gen/s`);
    const sliderSpeed = await g(p, () => document.querySelector('[data-key="speed"] .ctrl-value-input').value);
    check('URL-Wert steht im Regler', sliderSpeed.replace(/\D/g, '') === '600', sliderSpeed);

    // Leertaste = Pause
    await p.mouse.click(640, 400);   // Fokus auf die Seite (setzt nebenbei eine Zelle, egal)
    await p.keyboard.press('Space');
    await p.waitForTimeout(300);
    const pg0 = await g(p, () => window.game0f1ife.state.generation);
    await p.waitForTimeout(600);
    const pg1 = await g(p, () => window.game0f1ife.state.generation);
    check('Leertaste pausiert', pg0 === pg1, `${pg0} -> ${pg1}`);
    await p.waitForTimeout(200);
    check('pausiert und still: kein Neuzeichnen faellig', await g(p, () => window.game0f1ife.dirty === false));
    await p.keyboard.press('Space');
    await p.waitForTimeout(400);
    check('Leertaste startet wieder', (await g(p, () => window.game0f1ife.state.generation)) > pg1);

    // Regler -> URL
    await g(p, () => {
        const inp = document.querySelector('[data-key="birthCount"] .ctrl-value-input');
        inp.value = '0'; inp.dispatchEvent(new Event('input', { bubbles: true })); inp.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await p.waitForTimeout(500);
    const url = await g(p, () => location.search);
    check('Birth 0 steht in der URL', /birthCount=0/.test(url), url);
    await p.waitForTimeout(500);
    await shot(p, 'desktop-birth-0');
    // Kopfknoepfe (Play/Pause-Symbole) bleiben bewusst (Tim: Punkt 8), geprueft wird der Panel-Inhalt
    const stats = await g(p, () => { const c = document.querySelector('.ctrl-panel').cloneNode(true); c.querySelectorAll('.ctrl-header-btn').forEach(b => b.remove()); return c.innerText; });
    check('kein Emoji im Panel',!/\p{Extended_Pictographic}/u.test(stats));

    // Vorschau beim Loeschen ohne Rot
    await p.goto(base + '/game0f1ife.html?spontaneousLife=0', { waitUntil: 'load' });
    await p.waitForTimeout(500);
    await p.keyboard.press('Space');
    await p.mouse.click(700, 300);
    await p.mouse.move(700, 300);
    await p.waitForTimeout(200);
    const red = await p.evaluate(() => {
        const c = document.getElementById('game-canvas');
        const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] > d[i + 1] + 30) n++;
        return n;
    });
    check('keine roten Pixel', red === 0, String(red));
    await shot(p, 'desktop-vorschau-loeschen');
    await dctx.close();

    // ---- Handy 412 px ----
    console.log('Handy 412 px');
    const mctx = await browser.newContext({ ...devices['Pixel 7'], viewport: { width: 412, height: 860 } });
    p = await open(mctx, '?spontaneousLife=0');
    const dpr = await g(p, () => ({ w: document.getElementById('game-canvas').width, iw: innerWidth, dpr: devicePixelRatio }));
    check('Canvas in Geraetepixeln', dpr.w === Math.round(dpr.iw * dpr.dpr), JSON.stringify(dpr));
    await g(p, () => document.querySelector('.ctrl-header-btn[title="Play/Pause"]').click());
    await g(p, () => [...document.querySelectorAll('.ctrl-pattern-btn')].find(b => b.title === 'Glider').click());
    const n0 = await g(p, () => window.game0f1ife.state.cells.size);
    await p.touchscreen.tap(200, 200);
    await p.waitForTimeout(200);
    const preview = await g(p, () => ({ n: window.game0f1ife.state.cells.size, a: window.game0f1ife.state.touchAnchor }));
    check('erstes Tippen: nur Vorschau', preview.n === n0 && preview.a !== null, JSON.stringify(preview));
    await shot(p, 'handy-vorschau');
    await g(p, () => [...document.querySelectorAll('.ctrl-pattern-btn')].find(b => b.title === 'Glider').click());
    const rot = await g(p, () => window.game0f1ife.state.placementMode.rotation);
    check('Muster erneut antippen dreht', rot === 1, String(rot));
    await shot(p, 'handy-vorschau-gedreht');
    await p.touchscreen.tap(200, 200);
    await p.waitForTimeout(200);
    const placed = await g(p, () => window.game0f1ife.state.cells.size);
    check('zweites Tippen auf die Vorschau setzt das Muster', placed === n0 + 5, `${n0} -> ${placed}`);
    await shot(p, 'handy-gesetzt');
    await mctx.close();

    // ---- 320 px ----
    const sctx = await browser.newContext({ ...devices['Pixel 7'], viewport: { width: 320, height: 640 } });
    p = await open(sctx);
    await p.waitForTimeout(800);
    await shot(p, 'handy-320');
    await sctx.close();

    await browser.close();
    if (failures.length) { console.log('ROT:\n  ' + failures.join('\n  ')); process.exit(1); }
    console.log('ALLE GRUEN');
})().catch(e => { console.error(e); process.exit(2); });
