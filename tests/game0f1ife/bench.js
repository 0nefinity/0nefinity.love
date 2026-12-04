// game0f1ife messen (Playwright): Generationen/s, Bilder/s, Lebende. Aufruf:
//   node tests/game0f1ife/bench.js [baseUrl]
// Nur ueber die Oberflaeche (Regler, Muster, Zoom), damit dieselbe Messung alte und neue Fassung vergleicht.
// Zwei Geraete: Desktop 1280x720 und Handy 412 px mit vierfach gedrosselter CPU (CDP), die "Gurke".
const { chromium, devices } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const base = process.argv.find(a => a.startsWith('http')) || 'http://127.0.0.1:9137';
const SECONDS = 5;

const g = (p, fn, arg) => p.evaluate(fn, arg);
const pop = (p) => g(p, () => { const s = window.game0f1ife.state; return s.population !== undefined ? s.population : s.cells.size; });
const gen = (p) => g(p, () => window.game0f1ife.state.generation);
const setVal = (p, key, v) => g(p, ([key, v]) => {
    const inp = document.querySelector(`[data-key="${key}"] .ctrl-value-input`);
    inp.value = String(v); inp.dispatchEvent(new Event('input', { bubbles: true })); inp.dispatchEvent(new Event('change', { bubbles: true }));
}, [key, v]);

// ueber SECONDS: Generationen/s und Bilder/s gleichzeitig
const measure = (p) => p.evaluate((ms) => new Promise(res => {
    const s = window.game0f1ife.state;
    const g0 = s.generation; let n = 0; const t0 = performance.now();
    let worst = 0, last = t0;
    const f = () => {
        const now = performance.now(); worst = Math.max(worst, now - last); last = now; n++;
        if (now - t0 < ms) requestAnimationFrame(f);
        else res({ genPerSec: Math.round((s.generation - g0) * 1000 / (now - t0)), fps: +(n * 1000 / (now - t0)).toFixed(1), worstFrameMs: Math.round(worst) });
    };
    requestAnimationFrame(f);
}), SECONDS * 1000);

async function open(ctx, query) {
    const p = await ctx.newPage();
    await p.goto(base + '/game0f1ife.html' + query, { waitUntil: 'load' });
    // leere Welt zaehlt keine Generationen: nur warten, bis die Seite steht
    await p.waitForFunction(() => window.game0f1ife && window.game0f1ife.state, null, { timeout: 15000 });
    await p.waitForTimeout(300);
    return p;
}

// Koordinator-Nachrichten mitlesen: Rechenweg und uebersprungene ruhige Kacheln (aeltere Fassungen melden keine)
const SPY = () => {
    const m = window.__bench = { skipped: 0, engines: {} };
    const W = window.Worker;
    window.Worker = class extends W {
        constructor(...a) {
            super(...a);
            this.addEventListener('message', (e) => {
                const d = e.data;
                if (!d || d.type !== 'cells') return;
                m.skipped += d.quietSkipped || 0; m.engines[d.engine] = (m.engines[d.engine] || 0) + 1;
            });
        }
    };
};
const spy = (p) => g(p, () => window.__bench);

async function run(ctx, label, throttle) {
    await ctx.addInitScript(SPY);
    const out = {};
    const prep = async (p) => {
        if (!throttle) return;
        const cdp = await ctx.newCDPSession(p);
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
    };
    const vw = await (async () => { const p = await ctx.newPage(); const v = p.viewportSize(); await p.close(); return v; })();

    // Suppe: random life fuellt das Bild, dann Conway pur, so schnell es geht
    let p = await open(ctx, '?speed=9999&spontaneousLife=0.3');
    await prep(p);
    await p.waitForTimeout(3000);
    await setVal(p, 'spontaneousLife', 0);
    await p.waitForTimeout(1000);
    out.suppe = { ...(await measure(p)), lebende: await pop(p), ...(await spy(p)) };
    out.isoliert = await g(p, () => self.crossOriginIsolated === true);
    // dieselbe Suppe spaeter: Asche aus Stillleben und Blinkern (ruhige Kacheln)
    await p.waitForTimeout(20000);
    const s0 = (await spy(p)).skipped;
    out.asche = { ...(await measure(p)), lebende: await pop(p), gen: await gen(p) };
    out.asche.skipped = (await spy(p)).skipped - s0;
    await p.close();

    // Glider Gun, Speed 9999: periodisches Muster, waechst gleichmaessig
    p = await open(ctx, '?speed=9999&spontaneousLife=0');
    await prep(p);
    await g(p, () => [...document.querySelectorAll('.ctrl-pattern-btn')].find(b => b.title === 'Glider Gun').click());
    const cx = Math.round(vw.width / 2), cy = Math.round(vw.height / 3);
    if (ctx._isMobile) { await p.touchscreen.tap(cx, cy); await p.waitForTimeout(150); await p.touchscreen.tap(cx, cy); }
    else await p.mouse.click(cx, cy);
    await p.waitForTimeout(500);
    const gg0 = await gen(p);
    out.gun = { ...(await measure(p)), lebende: await pop(p), ...(await spy(p)) };
    out.gun.genIn5s = (await gen(p)) - gg0;
    await p.close();

    // Birth 0 ganz weit draussen: wie viel Leere rechnet das Geraet?
    p = await open(ctx, '?birthCount=0&survivalMin=0&survivalMax=8&spontaneousLife=0');
    await prep(p);
    await g(p, () => window.game0f1ife.zoom.setView({ scale: 1e-12, offsetX: innerWidth / 2, offsetY: innerHeight / 2 }, false));
    await p.waitForTimeout(4000);
    out.birth0 = { ...(await measure(p)), lebende: await pop(p) };
    await p.close();

    console.log(label, JSON.stringify(out));
    return out;
}

(async () => {
    const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
    const d = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    await run(d, 'desktop', 0);
    await d.close();
    const m = await browser.newContext({ ...devices['Pixel 7'], viewport: { width: 412, height: 860 } });
    m._isMobile = true;
    await run(m, 'handy-cpu4x', 4);
    await m.close();
    await browser.close();
})().catch(e => { console.error(e); process.exit(2); });
