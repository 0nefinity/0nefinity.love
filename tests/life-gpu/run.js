// WebGPU-Pfad von game0f1ife: Bitgleichheit gegen life-core, echte Grafikkarte, Rechenweg im Spiel. Aufruf:
//   node tests/life-gpu/run.js [baseUrl]            (Standard http://127.0.0.1:9137, z. B. tests/lib/serve.js)
// Auf dem Blade: WIN_CHROME=1 per `tower skript ... --port 9137 --env WIN_CHROME=1` (siehe tests/lib/browser.js).
// Ein Software-Adapter (SwiftShader, isFallbackAdapter) zaehlt als Fehler, ausser ALLOW_SOFTWARE=1: die Messwerte waeren CPU-Werte.
const { launch } = require('../lib/browser.js');
const base = process.argv.find(a => a.startsWith('http')) || 'http://127.0.0.1:9137';
const failures = [];
const check = (name, ok, info) => { console.log(`  ${ok ? 'ok' : 'x '} ${name}${info ? ': ' + info : ''}`); if (!ok) failures.push(name + (info ? ': ' + info : '')); };

(async () => {
    const browser = await launch();
    const ctx = await browser.newContext();
    const p = await ctx.newPage();
    p.on('pageerror', e => failures.push('pageerror: ' + e.message));
    await p.goto(base + '/tests/life-gpu/page.html');
    const info = await p.evaluate(async () => {
        if (!navigator.gpu) return { none: 'navigator.gpu fehlt' };
        // Windows-Chrome liefert beim ersten Aufruf nach dem Start gelegentlich null (Instanz noch nicht bereit), wie im Worker: wiederholen
        let a = null, tries = 0;
        while (!a && tries < 5) { a = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }); tries++; if (!a) await new Promise(r => setTimeout(r, 500)); }
        if (!a) return { none: 'requestAdapter liefert null (5 Versuche)' };
        const i = a.info;
        return { vendor: i.vendor, arch: i.architecture, fallback: a.isFallbackAdapter, tries };
    });
    console.log('Adapter:', JSON.stringify(info), 'Browser', await browser.version());
    if (info.none) { check('WebGPU-Adapter da', false, info.none); }
    else {
        const software = info.fallback || /swiftshader|google/i.test(info.vendor + ' ' + info.arch);
        check('Adapter ist Hardware (kein SwiftShader)', !software || process.env.ALLOW_SOFTWARE === '1', JSON.stringify(info));
        const r = await p.evaluate(() => window.runAll());
        for (const x of r.results) check('bitgleich: ' + x.name, x.ok, x.ok ? `${x.msCpu} ms CPU, ${x.msGpu} ms GPU` : (x.why || JSON.stringify(x)));
        check('alle Faelle gruen', r.ok && r.results.length >= 16, String(r.results.length) + ' Faelle');
        check('Mehrschritt-Durchgaenge liefen (fusedDispatches > 0)', r.fused > 0, String(r.fused));
        const d = await p.evaluate(() => window.runDensity());
        check('Dichtebild GPU gleich CPU', d.ok, JSON.stringify(d.res));

        const ed = await p.evaluate(() => window.runEdit());
        for (const x of ed.results) check('Bearbeiten auf der GPU: ' + x.name, x.ok, x.ok ? '' : (x.why || JSON.stringify(x)));
        check('Bearbeiten auf der GPU: alle gruen', ed.ok && ed.results.length >= 12, String(ed.results.length) + ' Pruefungen');

        const mk = await p.evaluate(() => window.runMask(24, 12345));
        for (const x of mk.results) check('Aktivitaetsmaske: ' + x.name, x.ok, x.ok ? '' : (x.why || JSON.stringify(x)));
        check('Aktivitaetsmaske: alle gruen, Kacheln wurden uebersprungen', mk.ok, JSON.stringify({ stats: mk.stats, fast: mk.fastD, sg: mk.subgroups }));

        const sp = await p.evaluate(() => window.runSpeed(4096, 400));
        console.log('Durchsatz Suppe 4096^2:', JSON.stringify(sp));
        check('Durchsatz Suppe 4096^2 gemessen', sp.genPerSec > 0, JSON.stringify(sp));
        const sizes = (process.env.SPEED_SIZES || '4096,8192,16384').split(',').map(Number);
        for (const sz of sizes) for (const fuse of [false, true, false, true]) {
            const r2 = await p.evaluate(([a, b, c]) => window.runSpeed(a, b, c), [sz, sz > 8192 ? 256 : 800, fuse]);
            console.log('Speed ' + sz + '^2 fuse=' + fuse + ':', JSON.stringify(r2));
        }

        // Rechenweg im Spiel: die dichte Suppe laeuft im Worker auf 'gpu'
        const g = await ctx.newPage();
        g.on('pageerror', e => failures.push('pageerror: ' + e.message));
        await g.addInitScript(() => {
            const m = window.__eng = {};
            const W = window.Worker;
            window.Worker = class extends W {
                constructor(...a) { super(...a); this.addEventListener('message', (e) => { const d = e.data; if (d && d.type === 'cells') m[d.engine] = (m[d.engine] || 0) + 1; }); }
            };
        });
        await g.goto(base + '/game0f1ife.html?speed=9999&spontaneousLife=0.3');
        await g.waitForFunction(() => window.game0f1ife && window.game0f1ife.state, null, { timeout: 15000 });
        await g.waitForTimeout(25000);
        const eng = await g.evaluate(() => ({ engines: window.__eng, now: window.game0f1ife.state.engine, gen: window.game0f1ife.state.generation, pop: window.game0f1ife.state.population }));
        console.log('Spiel:', JSON.stringify(eng));
        check('Spiel rechnet zeitweise auf der GPU', !!(eng.engines && eng.engines.gpu), JSON.stringify(eng));
    }
    await browser.close();
    if (failures.length) { console.log('ROT:\n  ' + failures.join('\n  ')); process.exit(1); }
    console.log('ALLE GRUEN');
})().catch(e => { console.error(e); process.exit(2); });
