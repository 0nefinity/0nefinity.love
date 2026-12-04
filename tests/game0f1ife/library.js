// Musterbibliothek von game0f1ife im Browser (Playwright). Aufruf:
//   node tests/game0f1ife/library.js [baseUrl]   (Standard http://127.0.0.1:9137, z. B. tests/lib/serve.js)
// Prueft: Raster oben nutzt die volle Breite, kuratierte Auswahl steht sofort (Knöpfe vorab angelegt, kein Sprung) und
// bekommt Icons in Schwarz/Weiss, kleine und grosse Auswahl-Muster lassen sich setzen; "more patterns" oeffnet
// das Modal mit allen Mustern, nur die sichtbaren Zeilen im DOM, Suche, Auswahl schliesst das Modal und setzt
// das Muster, Esc und Tippen daneben schliessen, Esc im Modal laesst die Auswahl stehen, Scrollen ist fluessig,
// Lizenzzeile im Fuss. Handy 412 px: Modal passt, keine Tastatur beim Oeffnen, Tippen waehlt, Play/Pause als SVG.
// OUT_DIR: Screenshots, beim Oeffnen und Schliessen Bild fuer Bild.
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
const rows = (p) => g(p, () => [...document.querySelectorAll('.ctrl-life-row')].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map(r => r.textContent));
const modalOpen = (p) => g(p, () => !!document.querySelector('.ctrl-life-modal[open]'));

async function search(p, q) {
    await p.fill('.ctrl-life-search', q);
    await p.waitForTimeout(400);
    await p.waitForFunction(() => document.querySelectorAll('.ctrl-life-row').length > 0, null, { timeout: 5000 });
}

// Icons: gezeichnet und ohne Farbe
const icons = (p, sel) => g(p, (sel) => {
    let drawn = 0, colored = 0, total = 0;
    for (const c of document.querySelectorAll(sel)) {
        total++;
        if (!c.width) continue;
        const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        let lit = 0;
        for (let i = 0; i < d.length; i += 4) {
            if (d[i + 3]) lit++;
            if (d[i + 3] && Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]) > 8) colored++;
        }
        if (lit) drawn++;
    }
    return { total, drawn, colored };
}, sel);

// Bild fuer Bild, solange etwas passiert (Oeffnen/Schliessen)
async function frames(p, name, n = 4) {
    if (!OUT) return;
    for (let i = 0; i < n; i++) {
        await p.screenshot({ path: path.join(OUT, `${name}-${i}.png`) });
        await g(p, () => new Promise(r => requestAnimationFrame(r)));
    }
}

(async () => {
    const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});

    console.log('desktop 1280x720');
    const dctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    let p = await open(dctx);
    const idx = await g(p, () => fetch('/assets/life-patterns/index.json').then(r => r.json()));
    const cur = await g(p, () => fetch('/assets/life-patterns/curated.json').then(r => r.json()));

    // Raster oben
    const grid = await g(p, () => {
        const pk = document.querySelector('.ctrl-pattern-picker[data-key="pattern"]');
        const gr = pk.querySelector('.ctrl-pattern-grid');
        const btns = gr.querySelectorAll('.ctrl-pattern-btn');
        const cols = getComputedStyle(gr).gridTemplateColumns.split(' ').length;
        const last = btns[btns.length - 1].getBoundingClientRect();
        return { pw: pk.getBoundingClientRect().width, gw: gr.getBoundingClientRect().width, right: gr.getBoundingClientRect().right, lastRight: last.right, cols, curated: gr.querySelectorAll('.ctrl-life-curated').length, btns: btns.length };
    });
    check('Raster nutzt die volle Breite', grid.cols > 4 && Math.abs(grid.gw - grid.pw) < 2, JSON.stringify(grid));
    check('kuratierte Auswahl im Raster', grid.curated === cur.muster.length && grid.curated >= 30, `${grid.curated} von ${cur.muster.length}`);
    const order = await g(p, () => [...document.querySelectorAll('.ctrl-life-curated')].map(b => b.title));
    check('Auswahl von klein nach gross', JSON.stringify(order) === JSON.stringify(cur.muster.map(m => m.name)));
    await p.waitForTimeout(500);
    let ic = await icons(p, '.ctrl-life-curated canvas');
    check('Auswahl-Icons gezeichnet, ohne Farbe', ic.drawn === ic.total && ic.colored === 0, JSON.stringify(ic));
    check('Start laedt nur curated.json, keine Stuecke', !p.loaded.some(u => /\/\d{3}\.json$/.test(u)), JSON.stringify(p.loaded));
    await shot(p, 'raster');

    // kleines Auswahl-Muster
    const small = cur.muster.find(m => m.name === 'Copperhead');
    await g(p, () => document.querySelector('.ctrl-life-curated[title="Copperhead"]').click());
    await p.waitForFunction(() => window.game0f1ife.state.placementMode, null, { timeout: 5000 });
    let st = await g(p, () => ({ n: window.game0f1ife.state.placementMode.pattern.cells.length, active: [...document.querySelectorAll('.ctrl-pattern-btn.active')].map(b => b.title) }));
    check('Copperhead aus der Auswahl', st.n === small.n && st.active.length === 1 && st.active[0] === 'Copperhead', JSON.stringify(st));
    // Picker danach gibt die Markierung ab
    await g(p, () => [...document.querySelectorAll('.ctrl-pattern-btn')].find(b => b.title === 'Glider').click());
    st = await g(p, () => ({ id: window.game0f1ife.state.placementMode.pattern.id, active: [...document.querySelectorAll('.ctrl-pattern-btn.active')].map(b => b.title) }));
    check('Glider danach: nur Glider markiert', st.id === 'glider' && st.active.join() === 'Glider', JSON.stringify(st));

    // grosses Auswahl-Muster: Koerper aus dem Stueck
    const big = cur.muster[cur.muster.length - 1];
    const t0 = Date.now();
    await g(p, (name) => [...document.querySelectorAll('.ctrl-life-curated')].find(b => b.title === name).click(), big.name);
    await p.waitForFunction((n) => window.game0f1ife.state.placementMode && window.game0f1ife.state.placementMode.pattern.cells.length === n, big.n, { timeout: 15000 });
    const b0 = await g(p, () => window.game0f1ife.state.cells.size);
    await p.mouse.move(900, 360);
    await p.mouse.click(900, 360);
    await p.waitForTimeout(500);
    const b1 = await g(p, () => window.game0f1ife.state.cells.size);
    check(`groesstes Auswahl-Muster (${big.n} Zellen) gesetzt`, b1 - b0 >= big.n * 0.99, `${b0} -> ${b1}, ${Date.now() - t0} ms`);
    await p.keyboard.press('Escape');

    // more patterns
    const link = await g(p, () => { const l = document.querySelector('.ctrl-life-more-link'); const pk = document.querySelector('.ctrl-pattern-picker[data-key="pattern"] .ctrl-pattern-grid'); return l && { text: l.textContent, below: l.getBoundingClientRect().top >= pk.getBoundingClientRect().bottom }; });
    check('Link "more patterns" unter dem Raster', link && link.text === 'more patterns' && link.below, JSON.stringify(link));
    await g(p, () => document.querySelector('.ctrl-life-more-link').click());
    await frames(p, 'modal-auf');
    await p.waitForFunction(() => document.querySelectorAll('.ctrl-life-row').length > 0, null, { timeout: 8000 });
    check('Modal offen', await modalOpen(p));
    const dom = await g(p, () => ({ rows: document.querySelectorAll('.ctrl-life-row').length, spacer: parseFloat(document.querySelector('.ctrl-life-spacer').style.height), credit: document.querySelector('.ctrl-life-credit').textContent, focus: document.activeElement && document.activeElement.className }));
    check('virtualisiert: wenige Zeilen im DOM, Hoehe fuer alle', dom.rows < 60 && dom.spacer >= idx.muster.length * 40, JSON.stringify(dom));
    check('Lizenzzeile', dom.credit === 'Muster: LifeWiki (GFDL 1.2)', dom.credit);
    check('Desktop: Cursor in der Suche', /ctrl-life-search/.test(dom.focus), dom.focus);
    await p.waitForTimeout(400);
    ic = await icons(p, '.ctrl-life-icon');
    check('Listen-Icons gezeichnet, ohne Farbe', ic.drawn > 5 && ic.colored === 0, JSON.stringify(ic));
    await shot(p, 'modal');

    // Scrollen: Mausrad durch die ganze Liste, Frame-Zeiten messen
    const box = await g(p, () => { const r = document.querySelector('.ctrl-life-scroll').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
    await p.mouse.move(box.x, box.y);
    await g(p, () => { window.__ft = []; let last = performance.now(); const tick = (t) => { window.__ft.push(t - last); last = t; if (window.__ft.length < 2000) window.__ftId = requestAnimationFrame(tick); }; window.__ftId = requestAnimationFrame(tick); });
    for (let i = 0; i < 120; i++) { await p.mouse.wheel(0, 900); await p.waitForTimeout(16); }
    const fps = await g(p, () => { cancelAnimationFrame(window.__ftId); const f = window.__ft.slice(2).sort((a, b) => a - b); return { frames: f.length, median: f[f.length >> 1], p95: f[Math.floor(f.length * 0.95)], max: f[f.length - 1], top: document.querySelector('.ctrl-life-scroll').scrollTop, rows: document.querySelectorAll('.ctrl-life-row').length }; });
    check('Scrollen fluessig (p95 Frame < 34 ms), DOM bleibt klein', fps.p95 < 34 && fps.rows < 60 && fps.top > 50000, JSON.stringify(fps));
    await p.waitForTimeout(600);
    const vis = await g(p, () => { const s = document.querySelector('.ctrl-life-scroll').getBoundingClientRect(); return [...document.querySelectorAll('.ctrl-life-row')].filter(r => { const b = r.getBoundingClientRect(); return b.bottom > s.top && b.top < s.bottom; }).map(r => r.textContent).length; });
    check('nach dem Scrollen stehen Zeilen im Bild', vis > 5, String(vis));
    await shot(p, 'modal-gescrollt');

    // Suche, Auswahl schliesst das Modal
    await search(p, 'gosper glider gun');
    const found = await rows(p);
    check('Suche findet die Gosper glider gun', found.length > 0 && /gosper/i.test(found[0]), JSON.stringify(found.slice(0, 3)));
    await g(p, () => [...document.querySelectorAll('.ctrl-life-row')].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0].click());
    await p.waitForFunction(() => window.game0f1ife.state.placementMode && !document.querySelector('.ctrl-life-modal[open]'), null, { timeout: 5000 });
    await frames(p, 'modal-zu');
    const pm = await g(p, () => ({ n: window.game0f1ife.state.placementMode.pattern.cells.length, grid: document.querySelectorAll('.ctrl-pattern-btn.active').length }));
    check('Auswahl: Modal zu, Muster haengt an der Maus, Picker frei', pm.n >= 36 && pm.grid === 0, JSON.stringify(pm));
    const before = await g(p, () => window.game0f1ife.state.cells.size);
    await p.mouse.move(900, 300);
    await p.mouse.click(900, 300);
    await p.waitForTimeout(200);
    const after = await g(p, () => window.game0f1ife.state.cells.size);
    check('Klick setzt das Muster', after - before === pm.n, `${before} -> ${after}`);

    // Esc im Modal: nur das Modal geht zu
    await g(p, () => document.querySelector('.ctrl-life-more-link').click());
    await p.waitForTimeout(150);
    await p.keyboard.press('Escape');
    await p.waitForTimeout(150);
    const esc = await g(p, () => ({ open: !!document.querySelector('.ctrl-life-modal[open]'), pm: !!window.game0f1ife.state.placementMode }));
    check('Esc schliesst das Modal, Auswahl bleibt', !esc.open && esc.pm, JSON.stringify(esc));
    await p.keyboard.press('Escape');
    await p.waitForTimeout(100);
    check('zweites Esc hebt die Auswahl auf', !(await g(p, () => window.game0f1ife.state.placementMode)));

    // Klick daneben
    await g(p, () => document.querySelector('.ctrl-life-more-link').click());
    await p.waitForTimeout(150);
    await p.mouse.click(10, 360);
    await p.waitForTimeout(150);
    check('Klick neben das Modal schliesst es', !(await modalOpen(p)));
    await p.close();
    await dctx.close();

    console.log('Handy 412 px');
    const mctx = await browser.newContext({ ...devices['Pixel 7'], viewport: { width: 412, height: 860 } });
    p = await open(mctx);
    const pause = await g(p, () => { const b = document.querySelector('.ctrl-header-btn[title="Play/Pause"]'); return { svg: !!b.querySelector('svg'), text: b.textContent.trim() }; });
    check('Play/Pause als SVG, kein Emoji-Zeichen', pause.svg && pause.text === '', JSON.stringify(pause));
    const mgrid = await g(p, () => { const gr = document.querySelector('.ctrl-pattern-picker[data-key="pattern"] .ctrl-pattern-grid'); return { cols: getComputedStyle(gr).gridTemplateColumns.split(' ').length, right: gr.getBoundingClientRect().right }; });
    check('Handy: Raster passt in die Breite', mgrid.right <= 412 && mgrid.cols >= 4, JSON.stringify(mgrid));
    await g(p, () => document.querySelector('.ctrl-life-more-link').scrollIntoView({ block: 'center' }));
    await shot(p, 'handy-raster');
    await p.tap('.ctrl-life-more-link');
    await frames(p, 'handy-modal-auf');
    await p.waitForFunction(() => document.querySelectorAll('.ctrl-life-row').length > 0, null, { timeout: 8000 });
    const mm = await g(p, () => { const r = document.querySelector('.ctrl-life-modal').getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, focus: document.activeElement.className }; });
    check('Handy: Modal im Bild, Suche nicht fokussiert', mm.l >= 0 && mm.r <= 412 && mm.t >= 0 && mm.b <= 860 && !/ctrl-life-search/.test(mm.focus), JSON.stringify(mm));
    await shot(p, 'handy-modal');
    await p.tap('.ctrl-life-search');
    await p.keyboard.type('copperhead');
    await p.waitForTimeout(500);
    const row = await g(p, () => {
        const s = document.querySelector('.ctrl-life-scroll'), sr = s.getBoundingClientRect();
        const el = [...document.querySelectorAll('.ctrl-life-row')].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
            .find(r => r.getBoundingClientRect().top >= sr.top - 1);
        const r = el.getBoundingClientRect();
        return { h: r.height, right: r.right, x: r.x + 60, y: r.y + r.height / 2, first: el.textContent, scrollTop: s.scrollTop };
    });
    check('Zeile am Handy gross genug und im Bild, Treffer oben', row.h >= 40 && row.right <= 412 && /copperhead/i.test(row.first) && row.scrollTop === 0, JSON.stringify(row));
    await p.touchscreen.tap(row.x, row.y);
    await p.waitForFunction(() => window.game0f1ife.state.placementMode && !document.querySelector('.ctrl-life-modal[open]'), null, { timeout: 5000 });
    await frames(p, 'handy-modal-zu');
    const n = await g(p, () => window.game0f1ife.state.placementMode.pattern.cells.length);
    const c0 = await g(p, () => window.game0f1ife.state.cells.size);
    await p.touchscreen.tap(200, 120);
    await p.waitForTimeout(200);
    await p.touchscreen.tap(200, 120);
    await p.waitForTimeout(200);
    const c1 = await g(p, () => window.game0f1ife.state.cells.size);
    check('Handy: Vorschau, dann setzen', c1 - c0 === n, `${c0} -> ${c1} (Muster ${n})`);
    await shot(p, 'handy-gesetzt');
    // Tippen neben das Modal
    await g(p, () => document.querySelector('.ctrl-life-more-link').click());
    await p.waitForTimeout(200);
    check('Handy: Suche bleibt beim Wiederoeffnen stehen', (await g(p, () => document.querySelector('.ctrl-life-search').value)) === 'copperhead');
    await p.fill('.ctrl-life-search', '');
    await p.waitForTimeout(400);
    // Wischen durch die Liste
    const sb = await g(p, () => { const r = document.querySelector('.ctrl-life-scroll').getBoundingClientRect(); return { x: r.x + r.width / 2, y0: r.bottom - 40, y1: r.top + 40 }; });
    const cdp = await mctx.newCDPSession(p);
    const touch = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: Math.round(sb.x), y: Math.round(y) }] });
    for (let k = 0; k < 6; k++) {
        await touch('touchStart', sb.y0);
        for (let s = 1; s <= 10; s++) { await touch('touchMove', sb.y0 - (sb.y0 - sb.y1) * s / 10); await p.waitForTimeout(8); }
        await touch('touchEnd');
        await p.waitForTimeout(30);
    }
    await p.waitForTimeout(400);
    const swipe = await g(p, () => ({ top: document.querySelector('.ctrl-life-scroll').scrollTop, rows: document.querySelectorAll('.ctrl-life-row').length }));
    check('Handy: Wischen scrollt, DOM bleibt klein', swipe.top > 1000 && swipe.rows < 60, JSON.stringify(swipe));
    await p.waitForTimeout(2500);   // Schwung auslaufen lassen: ein Tippen waehrend des Schwungs haelt ihn nur an
    await p.touchscreen.tap(206, 5);
    await p.waitForTimeout(200);
    check('Handy: Tippen neben das Modal schliesst es', !(await modalOpen(p)));
    await p.close();
    await mctx.close();

    await browser.close();
    if (failures.length) { console.log('ROT:\n  ' + failures.join('\n  ')); process.exit(1); }
    console.log('ALLE GRUEN');
})().catch(e => { console.error(e); process.exit(2); });
