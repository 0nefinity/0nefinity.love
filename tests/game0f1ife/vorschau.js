// game0f1ife: keine stehengebliebene Vorschau (Playwright). Aufruf:
//   node tests/game0f1ife/vorschau.js [baseUrl]   (Standard http://127.0.0.1:9137, z. B. tests/lib/serve.js)
// Anlass: am Handy blieben halbe 1en dort stehen, wo ein Muster gesetzt worden war, und liessen sich nicht wegtippen.
// Ursache: die Vorschau folgte jedem mousemove. Am Handy kommen mousemove/mouseup auch ohne Maus: Stift-Hover
// und die Kompatibilitaets-Mausereignisse nach einem Tippen. Die Vorschau blieb an der letzten Stelle stehen,
// mouseup setzte bzw. schaltete ein zweites Mal.
// Geprueft am Handy (412 px, Touch): Setzen per Tippen, Stift-Hover, Kompat-Maus nach Tippen, Loeschen per
// Tippen, Musterwechsel, Abwaehlen, Esc, Reset. Am Desktop: Maus-Vorschau folgt, verschwindet beim Verlassen,
// Klick setzt genau einmal.
const path = require('path');
const { chromium, devices } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const base = process.argv.find(a => a.startsWith('http')) || 'http://127.0.0.1:9137';
const OUT = process.env.OUT_DIR || null;
const failures = [];
const check = (name, ok, info) => { console.log(`  ${ok ? 'ok' : 'x '} ${name}${info ? ': ' + info : ''}`); if (!ok) failures.push(name + (info ? ': ' + info : '')); };
const shot = async (p, name) => { if (OUT) await p.screenshot({ path: path.join(OUT, name + '.png') }); };
const g = (p, fn, arg) => p.evaluate(fn, arg);
const wait = (ms) => new Promise(r => setTimeout(r, ms));

async function open(ctx) {
    const p = await ctx.newPage();
    p.on('pageerror', e => failures.push('pageerror: ' + e.message));
    p.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) failures.push('console.error: ' + m.text()); });
    await p.goto(base + '/game0f1ife.html?spontaneousLife=0', { waitUntil: 'load' });
    await p.waitForFunction(() => window.game0f1ife && window.game0f1ife.state.generation > 0, null, { timeout: 10000 });
    await pause(p, true);
    await g(p, () => window.game0f1ife.state.cells.clear());
    return p;
}
const pause = (p, want) => g(p, (want) => {
    if (window.game0f1ife.config.paused !== want) document.querySelector('.ctrl-header-btn[title="Play/Pause"]').click();
}, want);
const pick = (p, title) => g(p, (title) => {
    const b = [...document.querySelectorAll('.ctrl-pattern-picker[data-key="pattern"] .ctrl-pattern-btn')].find(b => b.title === title);
    if (!b) throw new Error('kein Knopf ' + title);
    b.click();
}, title);
const ghost = (p) => g(p, () => window.game0f1ife.ghost);
const mode = (p) => g(p, () => window.game0f1ife.state.placementMode && window.game0f1ife.state.placementMode.pattern.name);
const pop = (p) => g(p, () => window.game0f1ife.state.cells.size);
// Zellenmitte der Bildmitte in Bildschirm-Koordinaten (oberhalb des Panels)
const spot = (p) => g(p, () => {
    const { config, state } = window.game0f1ife;
    const cx = Math.floor(state.viewport.x + innerWidth / 2 / config.cellSize);
    const cy = Math.floor(state.viewport.y + innerHeight / 4 / config.cellSize);
    return { cell: { x: cx, y: cy }, x: (cx + 0.5 - state.viewport.x) * config.cellSize, y: (cy + 0.5 - state.viewport.y) * config.cellSize };
});
const alive = (p, c) => g(p, (c) => window.game0f1ife.state.cells.has(c.x, c.y), c);
// so feuert Chrome nach einem Tippen, wenn touchstart nicht verhindert wurde: Mausereignisse ohne Pointer-Ereignisse
const compatMouse = (p, s) => g(p, (s) => {
    const c = document.querySelector('canvas');
    for (const type of ['mousemove', 'mousedown', 'mouseup', 'click']) {
        c.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: s.x, clientY: s.y, button: 0 }));
    }
}, s);
const penHover = async (p, cdp, s) => {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: s.x, y: s.y, pointerType: 'pen' });
};

async function handy(browser) {
    console.log('handy');
    const ctx = await browser.newContext({ ...devices['Pixel 7'], viewport: { width: 412, height: 915 } });
    const p = await open(ctx);
    const cdp = await ctx.newCDPSession(p);
    const s = await spot(p);

    // 1. Setzen per Tippen: erstes Tippen Vorschau, zweites setzt, danach keine Vorschau mehr
    await pick(p, 'Glider');
    await p.touchscreen.tap(s.x, s.y);
    check('erstes Tippen zeigt Vorschau', !!(await ghost(p)));
    await p.touchscreen.tap(s.x, s.y);
    await wait(150);
    check('zweites Tippen setzt das Muster', (await pop(p)) === 5, 'Zellen ' + (await pop(p)));
    check('nach dem Setzen keine Vorschau', !(await ghost(p)), JSON.stringify(await ghost(p)));

    // 2. Kompat-Maus nach dem Tippen: keine Vorschau, kein zweites Setzen
    await compatMouse(p, s);
    await wait(100);
    check('Kompat-Maus: keine Vorschau', !(await ghost(p)), JSON.stringify(await ghost(p)));
    check('Kompat-Maus: nicht zweimal gesetzt', (await pop(p)) === 5, 'Zellen ' + (await pop(p)));

    // 3. Stift schwebt ueber der Stelle: keine Vorschau, die dort stehen bleibt
    await penHover(p, cdp, s);
    await wait(100);
    await pause(p, false);
    await wait(800);
    await pause(p, true);
    await shot(p, 'handy-nach-setzen');
    check('Stift-Hover: keine stehende Vorschau', !(await ghost(p)), JSON.stringify(await ghost(p)));

    // 4. Loeschen per Tippen (ohne Muster): Zelle geht weg und bleibt weg, auch wenn Kompat-Maus folgt
    await pick(p, 'Glider');            // abwaehlen: dasselbe Muster dreht nur, also ueber "kein Muster"
    await g(p, () => document.querySelector('.ctrl-pattern-picker[data-key="pattern"] .ctrl-pattern-btn').click());
    check('abgewaehlt', !(await mode(p)), await mode(p));
    await g(p, () => window.game0f1ife.state.cells.clear());
    await p.touchscreen.tap(s.x, s.y);
    await wait(100);
    check('Tippen setzt Zelle', await alive(p, s.cell));
    await p.touchscreen.tap(s.x, s.y);
    await compatMouse(p, s);
    await wait(100);
    check('Tippen loescht Zelle, bleibt geloescht', !(await alive(p, s.cell)));
    check('ohne Muster keine Vorschau nach Tippen', !(await ghost(p)), JSON.stringify(await ghost(p)));

    // 5. Vorschau verschwindet bei Musterwechsel, Abwaehlen, Esc, Reset
    await pick(p, 'Glider');
    await p.touchscreen.tap(s.x, s.y);
    check('Vorschau steht', !!(await ghost(p)));
    await pick(p, 'Blinker');
    check('Musterwechsel: Vorschau weg', !(await ghost(p)), JSON.stringify(await ghost(p)));
    await p.touchscreen.tap(s.x, s.y);
    await pick(p, 'Blinker');
    check('dasselbe Muster dreht, Vorschau bleibt', !!(await ghost(p)));
    await g(p, () => document.querySelector('.ctrl-pattern-picker[data-key="pattern"] .ctrl-pattern-btn').click());
    check('Abwaehlen: Vorschau weg', !(await ghost(p)), JSON.stringify(await ghost(p)));
    await pick(p, 'Glider');
    await p.touchscreen.tap(s.x, s.y);
    await p.keyboard.press('Escape');
    check('Esc: Vorschau weg', !(await ghost(p)), JSON.stringify(await ghost(p)));
    await pick(p, 'Glider');
    await p.touchscreen.tap(s.x, s.y);
    await g(p, () => document.querySelector('.ctrl-header-btn[title="Reset"], .ctrl-reset-btn, [data-action="reset"]').click());
    check('Reset: Vorschau weg', !(await ghost(p)), JSON.stringify(await ghost(p)));
    await ctx.close();
}

async function desktop(browser) {
    console.log('desktop');
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const p = await open(ctx);
    const s = await spot(p);
    await pick(p, 'Glider');
    await p.mouse.move(s.x, s.y);
    await wait(50);
    check('Maus: Vorschau folgt', JSON.stringify(await ghost(p)) === JSON.stringify(s.cell), JSON.stringify(await ghost(p)));
    await p.mouse.click(s.x, s.y);
    await wait(100);
    check('Klick setzt genau einmal', (await pop(p)) === 5, 'Zellen ' + (await pop(p)));
    await p.mouse.move(5, 790);                       // aus dem Bild ins Panel-freie Eck? Fenster verlassen:
    await g(p, () => document.querySelector('canvas').dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' })));
    check('Maus raus: Vorschau weg', !(await ghost(p)), JSON.stringify(await ghost(p)));
    await g(p, () => document.querySelector('.ctrl-pattern-picker[data-key="pattern"] .ctrl-pattern-btn').click());
    await g(p, () => window.game0f1ife.state.cells.clear());
    await p.mouse.click(s.x, s.y);
    await wait(100);
    check('Klick schaltet Zelle genau einmal', await alive(p, s.cell));
    await ctx.close();
}

(async () => {
    const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
    try {
        await handy(browser);
        await desktop(browser);
    } finally {
        await browser.close();
    }
    if (failures.length) { console.log('FEHLER:\n  ' + failures.join('\n  ')); process.exit(1); }
    console.log('alles ok');
})().catch(e => { console.error(e); process.exit(1); });
