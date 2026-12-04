// game0f1ife: geteilte Welt (SharedArrayBuffer) und ruhige Kacheln im Browser (Playwright). Aufruf:
//   node tests/game0f1ife/geteilt.js [baseUrl]
// 1. Die Seite ist abgeschottet (crossOriginIsolated), sonst gibt es keinen SharedArrayBuffer.
// 2. Hilfs-Worker rechnen Streifen auf Sichten in den geteilten Speicher, mit Ruhe-Abkuerzung, ueber viele
//    Generationen: bitgenau gleich wie LifeCore.stepRows im Hauptthread ohne Abkuerzung.
// 3. Der Koordinator meldet shared=true und ueberspringt bei ruhiger Asche Kacheln (Zaehler im Worker).
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const base = process.argv.find(a => a.startsWith('http')) || 'http://127.0.0.1:9137';

const fail = (m) => { console.error('FEHLER', m); process.exitCode = 1; };

(async () => {
    const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const p = await ctx.newPage();
    const warns = [];
    p.on('console', m => { if (m.type() === 'warning' || m.type() === 'error') warns.push(m.text()); });
    // Koordinator-Nachrichten mitlesen (shared, quietSkipped)
    await p.addInitScript(() => {
        const m = window.__geteilt = { shared: null, skipped: 0, engines: {} };
        const W = window.Worker;
        window.Worker = class extends W {
            constructor(...a) {
                super(...a);
                this.addEventListener('message', (e) => {
                    const d = e.data;
                    if (!d || d.type !== 'cells') return;
                    m.shared = d.shared; m.skipped += d.quietSkipped || 0; m.engines[d.engine] = (m.engines[d.engine] || 0) + 1;
                });
            }
        };
    });
    await p.goto(base + '/game0f1ife.html?speed=9999&spontaneousLife=0', { waitUntil: 'load' });
    await p.waitForFunction(() => window.game0f1ife && window.LifeCore, null, { timeout: 15000 });

    const iso = await p.evaluate(() => self.crossOriginIsolated === true && typeof SharedArrayBuffer === 'function');
    if (!iso) fail('Seite nicht abgeschottet (crossOriginIsolated)'); else console.log('ok abgeschottet');

    // 2. Streifen auf Hilfs-Workern, geteilt, mit Ruhe, gegen den Hauptthread ohne Ruhe
    const r = await p.evaluate(async () => {
        const LC = window.LifeCore;
        const cfg = { birthCount: 3, survivalMin: 2, survivalMax: 3, spontaneousLife: 0, randomDeath: 0 };
        let s = 7;
        const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
        const st = new LC.CellStore();
        for (let i = 0; i < 40000; i++) st.add(Math.floor(rnd() * 600) - 300, Math.floor(rnd() * 600) - 300);
        let plain = st.normalized(), quiet = plain;
        const helpers = [0, 1, 2].map(() => new Worker('/tools/workers/game0f1ife-helper.js'));
        let seq = 0;
        const ask = (w, msg) => new Promise((res, rej) => {
            const id = ++seq;
            const on = (e) => { if (e.data.id !== id) return; w.removeEventListener('message', on); e.data.error ? rej(new Error(e.data.error)) : res(e.data); };
            w.addEventListener('message', on);
            w.postMessage({ ...msg, id });
        });
        const toShared = (a) => { const b = new a.constructor(new SharedArrayBuffer(a.byteLength)); b.set(a); return b; };
        const q = new LC.Quiet();
        let skipped = 0, sharedInputs = 0;
        const cuts = [-4, 0, 3];
        for (let g = 1; g <= 400; g++) {
            const p0 = LC.stepRows(plain.keys, plain.data, cfg, null, -Infinity, Infinity);
            plain = p0;
            if (!(quiet.keys.buffer instanceof SharedArrayBuffer)) quiet = { keys: toShared(quiet.keys), data: toShared(quiet.data), count: quiet.count };
            else sharedInputs++;
            const qin = q.prepare(quiet, cfg);
            const bounds = [-Infinity, ...cuts, Infinity];
            const n = quiet.keys.length / 2;
            const jobs = [];
            for (let c = 0; c + 1 < bounds.length; c++) {
                const tyA = c === 0 ? -Infinity : bounds[c], tyB = c + 2 === bounds.length ? Infinity : bounds[c + 1] - 1;
                const i0 = tyA === -Infinity ? 0 : LC.lowerBound(quiet.keys, tyA - 1, -Infinity);
                const i1 = tyB === Infinity ? n : LC.lowerBound(quiet.keys, tyB + 2, -Infinity);
                const part = LC.Quiet.slice(qin, i0, i1);
                const k = quiet.keys.subarray(i0 * 2, i1 * 2), d = quiet.data.subarray(i0 * 32, i1 * 32);
                if (c === 0) jobs.push(Promise.resolve(LC.stepRows(k, d, cfg, null, tyA, tyB, undefined, part)));
                else jobs.push(ask(helpers[c - 1], { keys: k, data: d, cfg, win: null, tyA, tyB, quiet: part }));
            }
            const res = LC.concatRows(await Promise.all(jobs), true);
            q.commit(quiet, res);
            quiet = res;
            skipped += res.skipped;
            if (res.count !== p0.count || res.keys.length !== p0.keys.length) return { bad: g, why: 'Anzahl' };
            for (let i = 0; i < p0.keys.length; i++) if (res.keys[i] !== p0.keys[i]) return { bad: g, why: 'Kacheln' };
            for (let i = 0; i < p0.data.length; i++) if (res.data[i] !== p0.data[i]) return { bad: g, why: 'Bits' };
        }
        helpers.forEach(w => w.terminate());
        return { skipped, sharedInputs, pop: plain.count };
    });
    if (r.bad) fail(`Streifen geteilt+ruhig weichen ab in Generation ${r.bad} (${r.why})`);
    else if (r.sharedInputs < 399) fail(`Eingaben nicht geteilt: ${r.sharedInputs}`);
    else if (r.skipped < 1000) fail(`zu wenig uebersprungen: ${r.skipped}`);
    else console.log('ok Hilfs-Worker geteilt + ruhig bitgenau, 400 Generationen,', r.skipped, 'Kacheln uebersprungen, Lebende', r.pop);

    // 3. Koordinator: Muster setzen und laufen lassen; meldet geteilt
    await p.evaluate(() => [...document.querySelectorAll('.ctrl-pattern-btn')].find(b => b.title === 'Glider Gun').click());
    await p.mouse.click(640, 240);
    await p.waitForTimeout(3000);
    const m = await p.evaluate(() => window.__geteilt);
    if (m.shared !== true) fail('Koordinator meldet shared=' + m.shared); else console.log('ok Koordinator geteilt', JSON.stringify(m));
    const bad = warns.filter(w => /abgeschottet|SharedArrayBuffer|crossOrigin/i.test(w));
    if (bad.length) fail('Warnungen: ' + bad.join(' | ')); else console.log('ok keine Abschottungs-Warnung');
    await browser.close();
    if (!process.exitCode) console.log('ALLE GRUEN');
})().catch(e => { console.error(e); process.exit(2); });
