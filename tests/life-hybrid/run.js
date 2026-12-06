// Hybrid aus HashLife und GPU (tools/life-hybrid.js) gegen reines HashLife, bitgleich, echte Grafikkarte. Aufruf:
//   node tests/life-hybrid/run.js [baseUrl]      (Standard http://127.0.0.1:9137; auf dem Blade WIN_CHROME=1, siehe tests/life-gpu/run.js)
const { launch } = require('../lib/browser.js');
const base = process.argv.find(a => a.startsWith('http')) || 'http://127.0.0.1:9137';
const failures = [];
const check = (name, ok, info) => { console.log(`  ${ok ? 'ok' : 'x '} ${name}${info ? ': ' + info : ''}`); if (!ok) failures.push(name + (info ? ': ' + info : '')); };

(async () => {
    const browser = await launch();
    const p = await (await browser.newContext()).newPage();
    p.on('pageerror', e => failures.push('pageerror: ' + e.message));
    await p.goto(base + '/tests/life-hybrid/page.html');
    const has = await p.evaluate(() => !!navigator.gpu);
    if (!has) check('WebGPU da', false, 'navigator.gpu fehlt');
    else {
        const r = await p.evaluate((o) => window.runAll(o), process.env.ONLY || null);
        if (r.fatal) check('Start', false, r.fatal);
        for (const x of r.results) check('bitgleich: ' + x.name, x.ok, x.ok ? `${x.hyb}/${x.steps} Spruenge hybrid` : (x.why || JSON.stringify(x.bad)));
        check('alle gruen', r.ok && r.results.length >= 15, String(r.results.length) + ' Faelle');
    }
    await browser.close();
    if (failures.length) { console.log('ROT:\n  ' + failures.join('\n  ')); process.exit(1); }
    console.log('ALLE GRUEN');
})().catch(e => { console.error(e); process.exit(2); });
