// Dichte Suppe auf dem Handy: die erste HashLife-Sonde darf die Anzeige nicht anhalten. Aufruf:
//   node tests/game0f1ife/suppe-sonde.js [baseUrl] [Durchlaeufe]
// Handy 412 px, CPU vierfach gedrosselt (CDP), frischer Kontext je Durchlauf (kalter Cache). Die Suppe entsteht aus
// spontaneousLife 0.3; wird es auf 0 gestellt, wird die Regel deterministisch und der Worker besucht HashLife zum
// ersten Mal ueber die dichte Welt. Gemessen wird die laengste Stille zwischen zwei Rechenergebnissen des Workers
// danach (ein nicht unterbrechbarer Sprung zeigt sich als Sekunden Stille, am Handy als 0 Gen/s) und die Rate.
const { chromium, devices } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const base = process.argv.find(a => a.startsWith('http')) || 'http://127.0.0.1:9137';
const RUNS = parseInt(process.argv.find(a => /^\d+$/.test(a)) || '3', 10);
const MAX_SILENCE_MS = 1500;
const SOUP_MS = parseInt(process.env.SOUP_MS || '20000', 10); // wie lange spontaneousLife das Feld fuellt
const failures = [];

const SPY = () => {
    const m = window.__sonde = { last: performance.now(), maxGap: 0, armed: false, engines: {} };
    const W = window.Worker;
    window.Worker = class extends W {
        constructor(...a) {
            super(...a);
            this.addEventListener('message', (e) => {
                const d = e.data;
                if (!d || d.type !== 'cells') return;
                const now = performance.now();
                if (m.armed) m.maxGap = Math.max(m.maxGap, now - m.last);
                m.last = now;
                m.engines[d.engine] = (m.engines[d.engine] || 0) + 1;
            });
        }
    };
};

(async () => {
    const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
    for (let i = 1; i <= RUNS; i++) {
        const ctx = await browser.newContext({ ...devices['Pixel 7'], viewport: { width: 412, height: 860 } });
        await ctx.addInitScript(SPY);
        const p = await ctx.newPage();
        const cdp = await ctx.newCDPSession(p);
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
        let r;
        try {
            await p.goto(base + '/game0f1ife.html?speed=9999&spontaneousLife=0.3', { waitUntil: 'load', timeout: 30000 });
            await p.waitForFunction(() => window.game0f1ife && window.game0f1ife.state, null, { timeout: 30000 });
            await p.waitForTimeout(SOUP_MS);
            r = await p.evaluate(() => new Promise(res => {
                const s = window.game0f1ife.state, m = window.__sonde;
                const inp = document.querySelector('[data-key="spontaneousLife"] .ctrl-value-input');
                const g0 = s.generation, t0 = performance.now();
                m.last = t0; m.maxGap = 0; m.armed = true;
                inp.value = '0'; inp.dispatchEvent(new Event('input', { bubbles: true })); inp.dispatchEvent(new Event('change', { bubbles: true }));
                setTimeout(() => {
                    const t1 = performance.now();
                    res({ genPerSec: Math.round((s.generation - g0) * 1000 / (t1 - t0)), maxGapMs: Math.round(Math.max(m.maxGap, t1 - m.last)), pop: s.population, engines: m.engines });
                }, 8000);
            }));
        } catch (e) { r = { error: e.message.split('\n')[0] }; }
        console.log('lauf ' + i, JSON.stringify(r));
        if (r.error) failures.push('lauf ' + i + ': ' + r.error);
        else {
            if (!(r.genPerSec > 0)) failures.push('lauf ' + i + ': 0 Gen/s');
            if (r.maxGapMs > MAX_SILENCE_MS) failures.push('lauf ' + i + ': Stille ' + r.maxGapMs + ' ms > ' + MAX_SILENCE_MS);
        }
        await ctx.close();
    }
    await browser.close();
    if (failures.length) { console.log('ROT:\n  ' + failures.join('\n  ')); process.exit(1); }
    console.log('ALLE GRUEN');
})().catch(e => { console.error(e); process.exit(2); });
