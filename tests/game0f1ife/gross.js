// game0f1ife mit grossen Gebilden (Playwright): haengt die Seite?
//   node tests/game0f1ife/gross.js [baseUrl] [--muster "Name,Name"] [--sekunden N]
// Je Muster aus der kuratierten Auswahl: auswaehlen, mitten ins Bild setzen, schnell laufen lassen, rauszoomen.
// Gemessen auf der Seite: laengste Pause im Hauptthread (Long Tasks), Bilder/s, laengstes Warten auf den Worker,
// Heap der Seite. Desktop und Handy (412 px, CPU 4x gedrosselt). Grenzen am Ende: Exit 1, wenn eine reisst.
const { chromium, devices } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const args = process.argv.slice(2);
const base = args.find(a => a.startsWith('http')) || 'http://127.0.0.1:9137';
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const MUSTER = opt('--muster', 'OTCA metapixel,p1megacell,caterloopillar31c240').split(',');
const SEK = +opt('--sekunden', 6);
// Grenzen: die Seite darf nie laenger als LONG_MAX ms stehen, nie unter FPS_MIN fallen
const LIMIT = { desktop: { longMax: 250, fpsMin: 30 }, handy: { longMax: 600, fpsMin: 15 } };

// Vor jeder Seite: Long Tasks zaehlen, Worker-Auftraege und -Antworten mitschreiben
const INIT = () => {
    const m = window.__mess = { long: [], sent: new Map(), waits: [], open: 0 };
    new PerformanceObserver(l => { for (const e of l.getEntries()) m.long.push(Math.round(e.duration)); })
        .observe({ type: 'longtask', buffered: true });
    const W = window.Worker;
    window.Worker = class extends W {
        constructor(...a) {
            super(...a);
            this.addEventListener('message', (e) => {
                const s = e.data && e.data.seq;
                if (m.sent.has(s)) { m.waits.push(performance.now() - m.sent.get(s)); m.sent.delete(s); }
            });
        }
        postMessage(msg, t) {
            if (msg && msg.type === 'step') m.sent.set(msg.data.seq, performance.now());
            return super.postMessage(msg, t);
        }
    };
};

// Bilder/s und laengster Bildabstand ueber ms
const frames = (p, ms) => p.evaluate((ms) => new Promise(res => {
    let n = 0, worst = 0; const t0 = performance.now(); let last = t0;
    const f = () => {
        const now = performance.now(); worst = Math.max(worst, now - last); last = now; n++;
        if (now - t0 < ms) requestAnimationFrame(f); else res({ fps: +(n * 1000 / (now - t0)).toFixed(1), worstFrame: Math.round(worst) });
    };
    requestAnimationFrame(f);
}), ms);

async function einMuster(ctx, name, throttle) {
    const p = await ctx.newPage();
    const errs = [];
    p.on('pageerror', e => errs.push(String(e)));
    p.on('console', m => { if (m.type() === 'error' && !/Failed to load resource|ERR_NETWORK_CHANGED/.test(m.text())) errs.push(m.text()); });
    await p.addInitScript(INIT);
    // Laden darf einmal wackeln (Netz), Messen nicht
    for (let versuch = 1; ; versuch++) {
        try {
            await p.goto(base + '/game0f1ife.html?spontaneousLife=0&speed=10000', { waitUntil: 'load' });
            await p.waitForFunction(() => window.game0f1ife && window.game0f1ife.state.generation > 0, null, { timeout: 30000 });
            break;
        } catch (e) { if (versuch >= 2) throw e; }
    }
    const cdp = await ctx.newCDPSession(p);
    await cdp.send('Performance.enable');
    if (throttle) await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
    const vw = p.viewportSize();
    // Muster waehlen (grosse laden ihren Koerper nach), dann warten, bis es scharf ist
    await p.evaluate((name) => [...document.querySelectorAll('.ctrl-life-curated')].find(b => b.title === name).click(), name);
    await p.waitForFunction((name) => { const m = window.game0f1ife.state.placementMode; return m && m.pattern.name === name; }, name, { timeout: 30000 });
    await p.evaluate(() => { window.__mess.long.length = 0; window.__mess.waits.length = 0; });
    const cx = Math.round(vw.width / 2), cy = Math.round(vw.height / 3);
    const t0 = Date.now();
    if (ctx._isMobile) {
        // Erstes Tippen legt die Vorschau ab, das zweite muss eine Zelle der Vorschau treffen. Die Mitte kann leer sein
        // (caterloopillar: 622 x 647036, die naechste Zelle liegt 60 Zellen daneben): Vorschau so legen, dass sie unterm Finger liegt.
        await p.touchscreen.tap(cx, cy); await p.waitForTimeout(200);
        const z = await p.evaluate(({ cx, cy }) => {
            const g = window.game0f1ife, s = g.state, cs = g.config.cellSize, c = s.placementMode.pattern.cells;
            let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
            for (const [x, y] of c) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
            const ox = Math.floor((x1 - x0 + 1) / 2) + x0, oy = Math.floor((y1 - y0 + 1) / 2) + y0;
            let best = null, bd = Infinity;
            for (const [x, y] of c) { const d = (x - ox) ** 2 + (y - oy) ** 2; if (d < bd) { bd = d; best = [x - ox, y - oy]; } }
            const hx = Math.floor(s.viewport.x + cx / cs), hy = Math.floor(s.viewport.y + cy / cs);
            s.touchAnchor = { x: hx - best[0], y: hy - best[1] };
            return { x: (hx - s.viewport.x + 0.5) * cs, y: (hy - s.viewport.y + 0.5) * cs };
        }, { cx, cy });
        await p.touchscreen.tap(z.x, z.y);
    }
    else { await p.mouse.move(cx - 40, cy); await p.mouse.move(cx, cy, { steps: 5 }); await p.mouse.click(cx, cy); }
    const klick = Date.now() - t0;
    await p.waitForFunction(() => window.game0f1ife.state.population > 1000, null, { timeout: 30000 }).catch(() => errs.push('Muster kam nicht an'));
    const laufen = await frames(p, SEK * 1000);
    // rauszoomen, bis die Welt ein Dichtebild ist, und dort weiterlaufen
    await p.evaluate(() => window.game0f1ife.zoom.setView({ scale: 0.01, offsetX: innerWidth / 2, offsetY: innerHeight / 3 }, false));
    const draussen = await frames(p, SEK * 1000);
    const r = await p.evaluate(() => {
        const m = window.__mess, s = window.game0f1ife.state;
        const open = [...m.sent.values()].map(t => performance.now() - t);
        return {
            longMax: Math.max(0, ...m.long), longSum: m.long.reduce((a, b) => a + b, 0),
            workerMax: Math.round(Math.max(0, ...m.waits, ...open)), gen: s.generation, lebende: s.population,
        };
    });
    const met = await cdp.send('Performance.getMetrics');
    const heap = met.metrics.find(x => x.name === 'JSHeapUsedSize').value;
    await p.close();
    return { name, klickMs: klick, ...r, fps: laufen.fps, worstFrame: Math.max(laufen.worstFrame, draussen.worstFrame),
        fpsDraussen: draussen.fps, heapMB: Math.round(heap / 2 ** 20), fehler: errs.slice(0, 3) };
}

(async () => {
    const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
    let ok = true;
    for (const [label, ctxOpt, throttle] of [['desktop', { viewport: { width: 1280, height: 720 } }, 0],
        ['handy', { ...devices['Pixel 7'], viewport: { width: 412, height: 915 } }, 4]]) {
        const ctx = await browser.newContext(ctxOpt);
        ctx._isMobile = !!ctxOpt.isMobile;
        for (const name of MUSTER) {
            const r = await einMuster(ctx, name, throttle);
            const lim = LIMIT[label];
            const bad = r.longMax > lim.longMax || r.worstFrame > lim.longMax || r.fps < lim.fpsMin || r.fpsDraussen < lim.fpsMin || r.fehler.length;
            if (bad) ok = false;
            console.log((bad ? 'FAIL ' : 'ok   ') + label, JSON.stringify(r));
        }
        await ctx.close();
    }
    await browser.close();
    process.exit(ok ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
