// game0f1ife Tempo messen (Playwright): Generationen/s und Bilder/s je Muster und Speed. Aufruf:
//   node tests/game0f1ife/hyper.js [baseUrl] [--muster "Name,Name"] [--speed "2^20,2^40"] [--sekunden N] [--handy]
// Die Generation kann BigInt sein (ueber 2^53): gemessen wird exakt, als Dezimalzeichenkette.
// Standard: Breeder 1, Simkin glider gun, OTCA metapixel, caterloopillar31c240.
const { chromium, devices } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const args = process.argv.slice(2);
const base = args.find(a => a.startsWith('http')) || 'http://127.0.0.1:9137';
const opt = (k, d) => { const i = args.indexOf(k); if (i >= 0) return args[i + 1]; const e = process.env['HYPER_' + k.slice(2).toUpperCase()]; return e !== undefined ? e : d; };
const MUSTER = opt('--muster', 'Breeder 1,Simkin glider gun,OTCA metapixel,caterloopillar31c240').split(',');
const SPEEDS = opt('--speed', '2^16,2^30,2^50').split(',');
const SEK = +opt('--sekunden', 5);
const HANDY = args.includes('--handy') || process.env.HYPER_HANDY === '1';
const speedValue = (s) => { const m = /^2\^(\d+)$/.exec(s); return m ? 2 ** +m[1] - 1 : +s; };

async function frames(p, ms) {
    return p.evaluate((ms) => new Promise(res => {
        const s = window.game0f1ife.state;
        const g0 = BigInt(s.generation); let n = 0, worst = 0; const t0 = performance.now(); let last = t0;
        const f = () => {
            const now = performance.now(); worst = Math.max(worst, now - last); last = now; n++;
            if (now - t0 < ms) requestAnimationFrame(f);
            else res({ g0: String(g0), g1: String(BigInt(s.generation)), dt: now - t0, fps: +(n * 1000 / (now - t0)).toFixed(1), worst: Math.round(worst), pop: s.population, engine: s.engine });
        };
        requestAnimationFrame(f);
    }), ms);
}

async function one(ctx, name, speed, throttle) {
    const p = await ctx.newPage();
    const errs = [];
    p.on('pageerror', e => errs.push(String(e)));
    p.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errs.push(m.text()); });
    await p.goto(base + '/game0f1ife.html?spontaneousLife=0&speed=' + speedValue(speed), { waitUntil: 'load' });
    await p.waitForFunction(() => window.game0f1ife && window.game0f1ife.state, null, { timeout: 30000 });
    const cdp = await ctx.newCDPSession(p);
    if (throttle) await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
    const vw = p.viewportSize();
    await p.evaluate((name) => { window.game0f1ife.config.paused = true; }, name);
    await p.evaluate((name) => [...document.querySelectorAll('.ctrl-life-curated')].find(b => b.title === name).click(), name);
    await p.waitForFunction((name) => { const m = window.game0f1ife.state.placementMode; return m && m.pattern.name === name; }, name, { timeout: 30000 });
    const cx = Math.round(vw.width / 2), cy = Math.round(vw.height / 3);
    if (ctx._isMobile) {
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
    } else { await p.mouse.move(cx - 40, cy); await p.mouse.move(cx, cy, { steps: 5 }); await p.mouse.click(cx, cy); }
    await p.waitForFunction(() => window.game0f1ife.state.population > 3, null, { timeout: 30000 }).catch(() => errs.push('Muster kam nicht an'));
    await p.evaluate(() => { window.game0f1ife.config.paused = false; });
    await p.waitForTimeout(1500);                       // Anlauf
    await p.evaluate(() => window.game0f1ife.zoom.setView({ scale: 0.01, offsetX: innerWidth / 2, offsetY: innerHeight / 3 }, false));
    await p.waitForTimeout(500);
    const r = await frames(p, SEK * 1000);
    const dg = BigInt(r.g1) - BigInt(r.g0);
    const rate = Number(dg) * 1000 / r.dt;
    const paused = await p.evaluate(() => window.game0f1ife.config.paused);
    await p.close();
    return { name, speed, genPerSec: rate.toExponential(2), fps: r.fps, worstMs: r.worst, engine: r.engine, pop: r.pop, gen: r.g1, paused, fehler: errs.slice(0, 2) };
}

(async () => {
    const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
    const ctxOpt = HANDY ? { ...devices['Pixel 7'], viewport: { width: 412, height: 915 } } : { viewport: { width: 1280, height: 720 } };
    const ctx = await browser.newContext(ctxOpt);
    ctx._isMobile = HANDY;
    for (const name of MUSTER) for (const s of SPEEDS) console.log(HANDY ? 'handy' : 'desktop', JSON.stringify(await one(ctx, name, s, HANDY ? 4 : 0)));
    await browser.close();
})().catch(e => { console.error(e); process.exit(2); });
