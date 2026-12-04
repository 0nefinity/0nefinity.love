// Ziehen ans Ende eines wachsenden Reglers (adding-circles, Entstehung, Pixel-7-Profil, Touch).
// Regel: Erreicht der Daumen das Ende, waechst die Obergrenze sanft (hoechstens um den Faktor 1.25 des Werts),
// der Wert springt nie auf das Doppelte. Aufruf: node drag-end.js [baseUrl]
const { chromium, devices } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const base = process.argv.find(a => a.startsWith('http')) || 'https://dev.0nefinity.love';
const KEY = 'entstehung';
(async () => {
    const b = await (process.env.CHROME_PATH ? chromium.launch({ executablePath: process.env.CHROME_PATH }) : chromium.launch());
    const ctx = await b.newContext({ ...devices['Pixel 7'] });
    const p = await ctx.newPage();
    await p.goto(base + '/fun-with-circles/adding-circles', { waitUntil: 'load' });
    await p.waitForTimeout(1500);
    await p.touchscreen.tap(200, 350); await p.waitForTimeout(800);
    const cdp = await ctx.newCDPSession(p);
    const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    const st = () => p.evaluate((k) => { const row = document.querySelector(`[data-key="${k}"]`); row.scrollIntoView({ block: 'center' }); const r = row.querySelector('.ctrl-range'); const bb = r.getBoundingClientRect(); return { min: +r.min, max: +r.max, value: +r.value, left: bb.left, width: bb.width, mid: bb.top + bb.height / 2 }; }, KEY);
    let s = await st();
    const x0 = s.left + (s.value - s.min) / (s.max - s.min) * s.width;
    const x1 = s.left + s.width + 40;
    await touch('touchStart', x0, s.mid);
    let prev = s.value, prevMax = s.max, worst = 1;
    for (let i = 1; i <= 40; i++) {
        await touch('touchMove', x0 + (x1 - x0) * i / 40, s.mid);
        await p.waitForTimeout(30);
        const cur = await st();
        if (prev > s.value * 1.2 && cur.value > prev) worst = Math.max(worst, cur.value / prev);
        prev = cur.value; prevMax = cur.max;
    }
    await touch('touchEnd');
    const ok = worst <= 1.3 && prev > 30;
    console.log(`${ok ? 'ok' : 'x '} groesster Wertsprung je Schritt nach dem Anlauf x${worst.toFixed(2)} (max 1.30), Endwert ${prev}`);
    await b.close();
    process.exit(ok ? 0 : 1);
})();
