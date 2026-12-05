// game0f1ife im Browser (Playwright). Aufruf:
//   node tests/game0f1ife/run.js [baseUrl]      (Standard http://127.0.0.1:9137, z. B. tests/lib/serve.js)
// Prueft: unbegrenztes Rauszoomen (Mausrad, scale 1e-12, Reset und Birth 0 dort, fps), Zuruecksetzen nach
// Rauszoomen belebt das ganze Bild (nicht nur eine Ecke), Reset waehrend
// laufender Rechnung, Speed ueber 60/s, Leertaste = Pause, Einstellungen in der URL, Handy: Vorschau
// beim ersten Tippen, Setzen beim zweiten, Drehen durch erneutes Antippen des Musters, scharfe Pixel.
// Screenshots nach $OUT_DIR (falls gesetzt). Playwright per PLAYWRIGHT_PATH, Chromium per CHROME_PATH.
const path = require('path');
const { chromium, devices } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const base = process.argv.find(a => a.startsWith('http')) || 'http://127.0.0.1:9137';
const OUT = process.env.OUT_DIR || null;
const failures = [];
let crashAllowed = false;   // waehrend der Absturzprobe sind die lauten Worker-Meldungen gewollt
let edgeAllowed = false;    // ebenso die Meldung am Rand des Zaehlbaren
const check = (name, ok, info) => { console.log(`  ${ok ? 'ok' : 'x '} ${name}${info ? ': ' + info : ''}`); if (!ok) failures.push(name + (info ? ': ' + info : '')); };
const shot = async (p, name) => { if (OUT) await p.screenshot({ path: path.join(OUT, name + '.png') }); };

async function open(ctx, query = '') {
    const p = await ctx.newPage();
    p.on('pageerror', e => failures.push('pageerror: ' + e.message));
    // 404 des Mini-Servers (kein PHP, keine dev-Extras) zaehlen nur fuer die Dateien dieser Seite
    p.on('console', m => {
        if (m.type() !== 'error' || /Failed to load resource/.test(m.text())) return;
        if (crashAllowed && /Worker abgestuerzt|unbekannte Nachricht/.test(m.text())) return;
        if (edgeAllowed && /Rand des Zaehlbaren/.test(m.text())) return;        failures.push('console.error: ' + m.text());
    });
    p.on('response', r => { if (r.status() >= 400 && /game0f1ife|life-core|hashlife|controls\.js|zoom\.js/.test(new URL(r.url()).pathname)) failures.push(`${r.status()} ${r.url()}`); });
    await p.goto(base + '/game0f1ife.html' + query, { waitUntil: 'load' });
    try {
        await p.waitForFunction(() => window.game0f1ife && window.game0f1ife.state.generation > 0, null, { timeout: 10000 });
    } catch (e) {
        const st = await p.evaluate(() => { const g = window.game0f1ife; return g ? { gen: g.state.generation, n: g.state.cells.size, vp: g.state.viewport, cs: g.config.cellSize, paused: g.config.paused, url: location.search } : 'keine Seite'; });
        throw new Error(`Seite ${query} startet nicht: ${JSON.stringify(st)} | ${failures.join(' | ')}`);
    }
    return p;
}

const g = (p, fn, arg) => p.evaluate(fn, arg);

// Bilder pro Sekunde (rAF) ueber ms Millisekunden; die Seite zeichnet im rAF neu, also misst das auch das Rendern
const fps = (p, ms = 2000) => p.evaluate((ms) => new Promise(res => {
    let n = 0; const t0 = performance.now();
    const f = () => { n++; if (performance.now() - t0 < ms) requestAnimationFrame(f); else res(n * 1000 / (performance.now() - t0)); };
    requestAnimationFrame(f);
}), ms);

// Leuchtende Pixel zaehlen, Farbe (Kanaele ungleich) gesondert, Mitte des Bildes
const pixels = (p) => p.evaluate(() => {
    const c = document.getElementById('game-canvas');
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let lit = 0, colored = 0;
    for (let i = 0; i < d.length; i += 4) {
        const r = d[i], gg = d[i + 1], b = d[i + 2];
        if (r | gg | b) lit++;
        if (Math.max(r, gg, b) - Math.min(r, gg, b) > 8) colored++;
    }
    // hellstes Pixel im 9 x 9-Feld um die Bildmitte
    let center = 0;
    for (let y = (c.height >> 1) - 4; y <= (c.height >> 1) + 4; y++) for (let x = (c.width >> 1) - 4; x <= (c.width >> 1) + 4; x++) center = Math.max(center, d[(y * c.width + x) * 4]);
    return { lit, colored, center, w: c.width, h: c.height };
});

// Ansicht direkt setzen: scale, Bildmitte auf Weltursprung
const viewAt = (p, scale) => p.evaluate((scale) => {
    window.game0f1ife.zoom.setView({ scale, offsetX: innerWidth / 2, offsetY: innerHeight / 2 }, false);
}, scale);

// Unbegrenztes Rauszoomen: Mausrad ueber die alte Grenze, ganz weit raus, Reset, Birth 0, viele Lebende
async function farOut(ctx, label, minFps) {
    const res = {};
    let p = await open(ctx);
    if (label === 'desktop') {
        await p.mouse.move(640, 360);
        for (let i = 0; i < 45; i++) { await p.mouse.wheel(0, 120); await p.waitForTimeout(60); }
        await p.waitForTimeout(1000);
        const sc = await g(p, () => window.game0f1ife.zoom.getState().scale);
        check(`${label}: Mausrad zoomt ueber die alte Grenze 0.025 hinaus`, sc < 0.025, String(sc));
        await p.mouse.move(5, 5);
    }

    // ganz weit: eine Bildbreite fasst ~10^14 Zellen
    await viewAt(p, 1e-12);
    await p.waitForTimeout(1500);
    const st = await g(p, () => ({ scale: window.game0f1ife.zoom.getState().scale, cs: window.game0f1ife.config.cellSize, n: window.game0f1ife.state.cells.size }));
    check(`${label}: ganz weit draussen (scale 1e-12)`, st.scale <= 1.0001e-12, JSON.stringify(st));
    res.farFps = await fps(p);
    check(`${label}: weit draussen fluessig`, res.farFps >= minFps, res.farFps.toFixed(1) + ' fps');
    const px = await pixels(p);
    check(`${label}: weit draussen leuchtet Leben (random life)`, px.lit > 50, JSON.stringify(px));
    check(`${label}: weit draussen nur Graustufen`, px.colored === 0, String(px.colored));
    await shot(p, `${label}-weit-draussen`);

    // Reset ganz weit draussen: kein Fehler, neue Welt, Leben im Bild
    await g(p, () => document.querySelector('.ctrl-reset-btn').click());
    await p.waitForTimeout(1200);
    const rs = await g(p, () => ({ gen: window.game0f1ife.state.generation, scale: window.game0f1ife.zoom.getState().scale }));
    const rpx = await pixels(p);
    check(`${label}: Reset weit draussen`, rs.gen < 30 && rs.scale <= 1.0001e-12 && rpx.lit > 50, JSON.stringify({ ...rs, lit: rpx.lit }));
    await p.close();

    // Birth 0 ganz weit draussen: das unendliche Feld rechnet exakt, ohne Fenster; der Hintergrund lebt dauerhaft
    // Surv 0-8: was einmal lebt, bleibt (Hintergrund ab Generation 1 immer 1)
    p = await open(ctx, '?birthCount=0&survivalMin=0&survivalMax=8&spontaneousLife=0');
    await viewAt(p, 1e-12);
    await p.waitForTimeout(2000);
    const b0 = await g(p, () => ({ capped: window.game0f1ife.state.capped, inv: window.game0f1ife.state.inv, cells: window.game0f1ife.state.cells.size }));
    check(`${label}: Birth 0 weit draussen: unendliches Feld ohne Fenster`, b0.capped === false && b0.inv === 1, JSON.stringify(b0));
    res.b0Fps = await fps(p);
    check(`${label}: Birth 0 weit draussen fluessig`, res.b0Fps >= minFps, res.b0Fps.toFixed(1) + ' fps');
    const bpx = await pixels(p);
    check(`${label}: Birth 0 weit draussen: ganzes Bild hell, nur Graustufen`, bpx.center > 0 && bpx.colored === 0 && bpx.lit > 0.9 * bpx.w * bpx.h, JSON.stringify(bpx));
    await shot(p, `${label}-birth0-weit-draussen`);

    // Birth 0 mit Surv 2-3 blinkt: der Hintergrund lebt und stirbt im Wechsel (gewollt), auch bei einem halben Pixel je Zelle
    await p.close();
    p = await open(ctx, '?birthCount=0&survivalMin=2&survivalMax=3&spontaneousLife=0');
    const dpr = await g(p, () => devicePixelRatio);
    await viewAt(p, 0.5 / (16 * dpr));
    await p.waitForTimeout(2500);
    const seen = await g(p, () => new Promise(res => {
        const s = new Set();
        let k = 0;
        const t = setInterval(() => { s.add(window.game0f1ife.state.inv); if (++k >= 30) { clearInterval(t); res([...s].sort()); } }, 100);
    }));
    res.bigFps = await fps(p);
    check(`${label}: Birth 0 S2-3 blinkt (Hintergrund 0 und 1) und bleibt fluessig`, seen.length === 2 && res.bigFps >= minFps, JSON.stringify(seen) + ' ' + res.bigFps.toFixed(1) + ' fps');
    await shot(p, `${label}-birth0-halbes-pixel`);
    await p.close();
    return res;
}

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

    // Speed ohne Obergrenze: 2^40 Generationen pro Sekunde, HashLife springt, der Regler zeigt die Zweierpotenz
    await p.goto(base + '/game0f1ife.html?spontaneousLife=0&speed=' + (2 ** 40 - 1), { waitUntil: 'load' });
    await p.waitForFunction(() => window.game0f1ife && window.game0f1ife.state.generation > 0);
    await g(p, () => window.game0f1ife.post({ type: 'setCells', data: { positions: [[1, 0], [2, 1], [0, 2], [1, 2], [2, 2]] } }));
    await p.waitForTimeout(2500);
    const fast = await g(p, () => ({ gen: window.game0f1ife.state.generation, pop: window.game0f1ife.state.population, engine: window.game0f1ife.state.engine, shown: document.querySelector('[data-key="speed"] .ctrl-value-input').value }));
    check('Speed 2^40: Milliarden Generationen, Glider lebt (HashLife)', fast.gen > 1e9 && fast.pop === 5 && fast.engine === 'hash', JSON.stringify(fast));
    check('Speed 2^40 im Regler als Zweierpotenz', fast.shown === '2^40', fast.shown);
    // Eintippen ueber die alte Grenze 9999 hinaus
    edgeAllowed = true;
    await g(p, () => {
        const inp = document.querySelector('[data-key="speed"] .ctrl-value-input');
        inp.value = '2^60'; inp.dispatchEvent(new Event('input', { bubbles: true })); inp.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await p.waitForTimeout(300);
    const typed = await g(p, () => window.game0f1ife.config.speed);
    check('Speed 2^60 eintippbar', Math.abs(Math.log2(typed + 1) - 60) < 1e-6, String(typed));
    // 2^60 traegt den Glider bis an den Rand des Zaehlbaren: anhalten statt abstuerzen, der Glider bleibt
    await p.waitForFunction(() => window.game0f1ife.config.paused, null, { timeout: 8000 }).catch(() => {});
    const edge = await g(p, () => ({ paused: window.game0f1ife.config.paused, pop: window.game0f1ife.state.population, opacity: document.getElementById('game-canvas').style.opacity }));
    check('Rand des Zaehlbaren: haelt an, Glider bleibt, kein Absturz', edge.paused && edge.pop === 5 && edge.opacity !== '0.3', JSON.stringify(edge));
    await p.waitForTimeout(500);   // die Konsole kommt bei Playwright verspaetet an
    edgeAllowed = false;

    // Absturz: der neue Worker faengt mit der ganzen Welt an, nicht nur mit dem Bildausschnitt
    await p.goto(base + '/game0f1ife.html?spontaneousLife=0', { waitUntil: 'load' });
    await p.waitForFunction(() => window.game0f1ife && window.game0f1ife.state.generation > 0);
    // zwei Bloecke: einer im Bild, einer weit ausserhalb (Stillleben, die Bevoelkerung bleibt 8)
    await g(p, () => window.game0f1ife.post({ type: 'setCells', data: { positions: [[5, 5], [6, 5], [5, 6], [6, 6], [100000, 5], [100001, 5], [100000, 6], [100001, 6]] } }));
    await p.waitForFunction(() => window.game0f1ife.backup && window.game0f1ife.state.population === 8, null, { timeout: 8000 }).catch(() => {});
    const pre = await g(p, () => ({ pop: window.game0f1ife.state.population, gen: window.game0f1ife.state.generation, b: !!window.game0f1ife.backup }));
    // nach der Sicherung noch eine Zelle setzen: sie muss den Absturz ueberleben (Nachtrag aus dem Protokoll)
    await g(p, () => window.game0f1ife.post({ type: 'setCells', data: { positions: [[-50000, 0], [-49999, 0], [-50000, 1], [-49999, 1]] } }));
    crashAllowed = true;
    await g(p, () => window.game0f1ife.post({ type: 'kaputt' }));
    await p.waitForTimeout(1500);
    crashAllowed = false;
    const post = await g(p, () => ({ pop: window.game0f1ife.state.population, gen: window.game0f1ife.state.generation, opacity: document.getElementById('game-canvas').style.opacity }));
    check('Absturz: ganze Welt kommt zurueck (auch ausserhalb des Bildes)', pre.b && pre.pop === 8 && post.pop === 12, JSON.stringify({ pre, post }));
    check('Absturz: Spiel laeuft weiter', post.gen >= pre.gen && post.opacity !== '0.3', JSON.stringify(post));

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
    await p.close();
    const dFar = await farOut(dctx, 'desktop', 30);
    console.log('  fps desktop', JSON.stringify(dFar));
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
    // Speed am Handy: + verdoppelt, - halbiert, bis 0 hinunter
    // die Knoepfe hoeren auf pointerdown/pointerup, also echt antippen
    const plus = () => p.locator('[data-key="speed"] .ctrl-stepper-btn[data-action="inc"]').tap();
    const minus = () => p.locator('[data-key="speed"] .ctrl-stepper-btn[data-action="dec"]').tap();
    const sp0 = await g(p, () => window.game0f1ife.config.speed);
    await plus(); await plus();
    const sp1 = await g(p, () => window.game0f1ife.config.speed);
    check('Handy: + verdoppelt Speed', sp1 === sp0 * 4, `${sp0} -> ${sp1}`);
    for (let i = 0; i < 12; i++) await minus();
    const sp2 = await g(p, () => window.game0f1ife.config.speed);
    check('Handy: - fuehrt bis 0', sp2 === 0, String(sp2));
    await shot(p, 'handy-speed');
    await p.close();
    const mFar = await farOut(mctx, 'handy', 30);
    console.log('  fps handy', JSON.stringify(mFar));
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
