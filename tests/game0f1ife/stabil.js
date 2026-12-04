// game0f1ife: nichts springt, nichts verschwindet (Playwright). Aufruf:
//   node tests/game0f1ife/stabil.js [baseUrl]   (Standard http://127.0.0.1:9137, z. B. tests/lib/serve.js)
// 1. Nullen beim Aendern der Panelhoehe: ein resize ohne neue Groesse (so meldet das Panel am Handy jede
//    Hoehenaenderung) laesst das Bild stehen; eine echte Groessenaenderung hat schon im resize-Ereignis ein Bild.
// 2. Nullen beim Rauszoomen: von 16 px je Zelle bis weit ins Dichtebild ist das leere Feld nie schwarz, und die
//    Helligkeit aendert sich von Stufe zu Stufe nur sanft (kein Sprung an der Schwelle).
// 3. Scroll-Position im Panel: Panel ein Stueck gescrollt, dann Laden der Auswahl (verzoegert), Antippen, Modal
//    auf/zu, Auswahl im Modal, Hoehe aendern. Gemessen je Frame: scrollTop und Lage des Links "more patterns"
//    bleiben stehen (Toleranz 1 px).
// OUT_DIR: Screenshots je Zoomstufe und beim Ziehen der Hoehe.
const path = require('path');
const { chromium, devices } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const base = process.argv.find(a => a.startsWith('http')) || 'http://127.0.0.1:9137';
const OUT = process.env.OUT_DIR || null;
const failures = [];
const check = (name, ok, info) => { console.log(`  ${ok ? 'ok' : 'x '} ${name}${info ? ': ' + info : ''}`); if (!ok) failures.push(name + (info ? ': ' + info : '')); };
const shot = async (p, name) => { if (OUT) await p.screenshot({ path: path.join(OUT, name + '.png') }); };
const g = (p, fn, arg) => p.evaluate(fn, arg);

async function open(ctx, { delayCurated = 0 } = {}) {
    const p = await ctx.newPage();
    p.on('pageerror', e => failures.push('pageerror: ' + e.message));
    p.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) failures.push('console.error: ' + m.text()); });
    if (delayCurated) await p.route('**/curated.json', async (r) => { await new Promise(res => setTimeout(res, delayCurated)); await r.continue(); });
    await p.goto(base + '/game0f1ife.html?spontaneousLife=0', { waitUntil: 'load' });
    await p.waitForFunction(() => window.game0f1ife && window.game0f1ife.state.generation > 0, null, { timeout: 10000 });
    await g(p, () => document.querySelector('.ctrl-header-btn[title="Play/Pause"]').click());
    return p;
}

// mittlere Helligkeit des Spielfelds (0..255), ohne den Bereich unter dem Panel
const brightness = (p) => g(p, () => {
    const c = document.querySelector('canvas');
    const ctx = c.getContext('2d');
    const panel = document.querySelector('.ctrl-panel').getBoundingClientRect();
    const dpr = c.width / innerWidth;
    // Desktop: rechts vom Panel; Handy (Panel unten ueber die volle Breite): ueber dem Panel
    const side = panel.width < innerWidth * 0.8;
    const x0 = side ? Math.floor((panel.right + 10) * dpr) : 0;
    const w = Math.max(1, (side ? c.width : Math.floor(innerWidth * dpr)) - x0);
    const h = Math.max(1, Math.floor((side ? innerHeight : panel.top - 10) * dpr));
    const d = ctx.getImageData(x0, 0, w, Math.min(h, c.height)).data;
    let s = 0;
    for (let i = 0; i < d.length; i += 4) s += (d[i] + d[i + 1] + d[i + 2]) / 3 * (d[i + 3] / 255);
    return s / (d.length / 4);
});

const settle = (p, ms = 350) => g(p, (ms) => new Promise(r => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(r)), ms)), ms);

async function zeros(p, label) {
    // leeres Feld: alles weg, dann zoomen
    await g(p, () => document.querySelector('.ctrl-reset-btn').click());
    await settle(p, 300);
    check(`${label}: Feld leer`, (await g(p, () => window.game0f1ife.state.cells.size)) === 0);
    const base0 = await g(p, () => window.game0f1ife.config.cellSize / window.game0f1ife.zoom.getState().scale);
    const sizes = [16, 12, 10, 9, 7, 5, 4.2, 3.8, 3, 2.2, 1.8, 1.2, 0.6, 0.2, 0.01];
    const seen = [];
    for (const cs of sizes) {
        await g(p, ({ s }) => window.game0f1ife.zoom.setView({ scale: s, offsetX: innerWidth / 3, offsetY: innerHeight / 3 }, false), { s: cs / base0 });
        await settle(p);
        const b = await brightness(p);
        seen.push([cs, Math.round(b * 10) / 10]);
        await shot(p, `${label}-zoom-${String(cs).replace('.', '_')}`);
    }
    const dark = seen.filter(([, b]) => b < 2);
    check(`${label}: Nullen auf jeder Zoomstufe sichtbar`, dark.length === 0, JSON.stringify(seen));
    let worst = 1;
    for (let i = 1; i < seen.length; i++) {
        const a = seen[i - 1][1], b = seen[i][1];
        worst = Math.max(worst, Math.max(a, b) / Math.max(0.1, Math.min(a, b)));
    }
    check(`${label}: Uebergang ohne Sprung (Helligkeit je Stufe hoechstens x2)`, worst <= 2, worst.toFixed(2));
}

async function resizeKeepsImage(p, label) {
    await g(p, () => window.game0f1ife.zoom.setView({ scale: 0.4, offsetX: 0, offsetY: 0 }, false));
    await settle(p);
    const b0 = await brightness(p);
    // resize ohne Groessenaenderung (Panel am Handy): Bild direkt danach messen
    const same = await g(p, () => {
        window.dispatchEvent(new Event('resize'));
        const c = document.querySelector('canvas');
        const d = c.getContext('2d').getImageData(0, 0, Math.min(200, c.width), Math.min(200, c.height)).data;
        let lit = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) lit++;
        return lit / (d.length / 4);
    });
    check(`${label}: resize ohne neue Groesse loescht nichts`, same > 0.99, String(same));
    // echte Groessenaenderung: im resize-Ereignis (nach dem Spiel) steht schon ein Bild
    await g(p, () => {
        window.__resizeLit = [];
        addEventListener('resize', () => {
            const c = document.querySelector('canvas');
            const d = c.getContext('2d').getImageData(0, 0, Math.min(200, c.width), Math.min(200, c.height)).data;
            let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i];
            window.__resizeLit.push(s);
        });
    });
    const vp = p.viewportSize();
    for (const dh of [-80, -160, -40, 0]) {
        await p.setViewportSize({ width: vp.width, height: vp.height + dh });
        await settle(p, 60);
        await shot(p, `${label}-hoehe-${vp.height + dh}`);
    }
    const lit = await g(p, () => window.__resizeLit);
    check(`${label}: echte Groessenaenderung zeigt sofort die Nullen`, lit.length > 0 && lit.every(s => s > 0), JSON.stringify(lit));
    const b1 = await brightness(p);
    check(`${label}: danach gleiches Bild`, Math.abs(b1 - b0) < Math.max(2, b0 * 0.2), `${b0.toFixed(1)} -> ${b1.toFixed(1)}`);
}

async function scrollStays(p, label, mobile, bottom = false) {
    // Panel so weit scrollen, dass der Link "more patterns" in der Mitte steht (bottom: ganz nach unten)
    const setup = await g(p, (bottom) => {
        const body = document.querySelector('.ctrl-panel-body');
        const link = document.querySelector('.ctrl-life-more-link');
        const want = body.scrollTop + link.getBoundingClientRect().top - body.getBoundingClientRect().top - body.clientHeight / 2;
        body.scrollTop = bottom ? body.scrollHeight : Math.max(0, want);
        return { top: body.scrollTop, max: body.scrollHeight - body.clientHeight };
    }, bottom);
    await settle(p, 100);
    await g(p, () => {
        const body = document.querySelector('.ctrl-panel-body');
        const link = document.querySelector('.ctrl-life-more-link');
        window.__jump = { top0: body.scrollTop, link0: link.getBoundingClientRect().top, worst: 0, worstLink: 0, at: [] };
        const tick = () => {
            const j = window.__jump;
            const dt = Math.abs(body.scrollTop - j.top0), dl = Math.abs(link.getBoundingClientRect().top - j.link0);
            if (dt > j.worst) { j.worst = dt; j.at.push([Math.round(performance.now()), 'scrollTop', Math.round(body.scrollTop)]); }
            if (dl > j.worstLink) { j.worstLink = dl; j.at.push([Math.round(performance.now()), 'link', Math.round(link.getBoundingClientRect().top)]); }
            if (!j.stop) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
    });
    const tap = async (sel) => {
        const b = await g(p, (sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, sel);
        const body = await g(p, () => document.querySelector('.ctrl-panel-body').getBoundingClientRect());
        const inPanel = await g(p, (sel) => !!document.querySelector('.ctrl-panel-body').contains(document.querySelector(sel)), sel);
        if (inPanel && (b.y < body.top || b.y > body.bottom)) await g(p, (sel) => document.querySelector(sel).click(), sel);
        else if (mobile) await p.touchscreen.tap(b.x, b.y); else await p.mouse.click(b.x, b.y);
    };
    await p.waitForFunction(() => document.querySelector('.ctrl-life-curated[data-id]'), null, { timeout: 8000 });
    await settle(p, 300);
    await tap('.ctrl-life-curated[title="Copperhead"]');
    await settle(p, 300);
    await tap('.ctrl-life-curated[title="caterloopillar31c240"]');
    await p.waitForFunction(() => window.game0f1ife.state.placementMode && window.game0f1ife.state.placementMode.pattern.cells.length > 300000, null, { timeout: 15000 });
    await settle(p, 300);
    await tap('.ctrl-life-more-link');
    await p.waitForFunction(() => document.querySelectorAll('.ctrl-life-row').length > 0, null, { timeout: 8000 });
    await settle(p, 300);
    await g(p, () => { document.querySelector('.ctrl-life-scroll').scrollTop = 30000; });
    await settle(p, 300);
    await p.keyboard.press('Escape');
    await settle(p, 300);
    await tap('.ctrl-life-more-link');
    await p.waitForFunction(() => document.querySelectorAll('.ctrl-life-row').length > 0, null, { timeout: 8000 });
    await p.fill('.ctrl-life-search', 'pulsar');
    await settle(p, 500);
    await tap('.ctrl-life-row');
    await settle(p, 500);
    await tap('.ctrl-pattern-btn[title="Glider"]');
    await settle(p, 1200);
    const j = await g(p, () => { window.__jump.stop = true; return window.__jump; });
    check(`${label}${bottom ? ' (Panel ganz unten)' : ''}: Panel-Scroll bleibt stehen`, j.worst <= 1 && j.worstLink <= 1, JSON.stringify({ setup, worst: j.worst, worstLink: j.worstLink, at: j.at.slice(0, 6) }));
}

(async () => {
    const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});

    console.log('desktop 1280x720');
    let ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    let p = await open(ctx, { delayCurated: 900 });
    await scrollStays(p, 'desktop', false);
    await p.close();
    p = await open(ctx, { delayCurated: 900 });
    await scrollStays(p, 'desktop', false, true);
    await p.close();
    p = await open(ctx);
    await zeros(p, 'desktop');
    await resizeKeepsImage(p, 'desktop');
    await p.close();
    await ctx.close();

    console.log('Handy 412 px');
    ctx = await browser.newContext({ ...devices['Pixel 7'], viewport: { width: 412, height: 860 } });
    p = await open(ctx, { delayCurated: 900 });
    await scrollStays(p, 'handy', true);
    await p.close();
    p = await open(ctx, { delayCurated: 900 });
    await scrollStays(p, 'handy', true, true);
    await p.close();
    p = await open(ctx);
    await zeros(p, 'handy');
    await resizeKeepsImage(p, 'handy');
    await p.close();
    await ctx.close();

    await browser.close();
    if (failures.length) { console.log('ROT:\n  ' + failures.join('\n  ')); process.exit(1); }
    console.log('ALLE GRUEN');
})().catch(e => { console.error(e); process.exit(2); });
