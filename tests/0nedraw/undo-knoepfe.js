// Test der Rueckgaengig/Wiederholen-Knoepfe von 0nedraw bei 1280, 390 und 320 px.
// Aufruf: node tests/0nedraw/undo-knoepfe.js <Basisadresse>   (Server: node tests/0nedraw/zoom.js --server PORT; Seite: <Basis>/0nedraw)
"use strict";
const { chromium } = require(process.env.PLAYWRIGHT_PATH || "playwright");
const BASIS = (process.argv[2] || "").replace(/\/$/, "");
const OUT = process.env.OUT_DIR || ".";
let fehler = 0;
function pruefe(ok, text, extra) { if (!ok) { fehler++; console.error("FEHLER: " + text + (extra !== undefined ? " (" + JSON.stringify(extra) + ")" : "")); } else console.log("ok: " + text); }
(async () => {
  const b = await chromium.launch();
  for (const [w, h] of [[1280, 800], [390, 844], [320, 640]]) {
    const ctx = await b.newContext({ viewport: { width: w, height: h }, hasTouch: w < 800 });
    const p = await ctx.newPage(); const errs = [];
    p.on("pageerror", (e) => errs.push(e.message)); p.on("console", (m) => { if (m.type() === "error") errs.push(m.text()); });
    await p.goto(BASIS + "/0nedraw"); await p.waitForFunction(() => document.body.dataset.geladen === "1");
    const t = w + "px: ";
    const box = (id) => p.locator("#" + id).boundingBox();
    const anzahl = () => p.evaluate(() => window.__zeichnen.anzahl());
    pruefe(await p.locator("#rueck").isDisabled() && await p.locator("#vor").isDisabled(), t + "beide anfangs deaktiviert");
    await p.screenshot({ path: OUT + "/undo-" + w + "-leer.png" });
    await p.mouse.move(w / 2 - 40, h / 2); await p.mouse.down();
    for (let i = 1; i <= 12; i++) await p.mouse.move(w / 2 - 40 + i * 7, h / 2 + Math.sin(i) * 20);
    await p.mouse.up();
    pruefe(await anzahl() === 1, t + "ein Strich");
    pruefe(!(await p.locator("#rueck").isDisabled()) && await p.locator("#vor").isDisabled(), t + "nach Strich: rueck an, vor aus");
    await p.screenshot({ path: OUT + "/undo-" + w + "-strich.png" });
    for (const id of ["rueck", "vor"]) { const r = await box(id); pruefe(r.width >= 44 && r.height >= 44, t + id + " mindestens 44 px", r); }
    // keine Ueberlappung benachbarter Leistenknoepfe, nichts ueber den Rand
    const rs = await p.evaluate(() => [...document.querySelectorAll("#leiste .knopf")].map((k) => { const r = k.getBoundingClientRect(); return [k.id, r.left, r.right]; }));
    let ok = true; for (let i = 1; i < rs.length; i++) if (rs[i][1] < rs[i - 1][2] - 0.5) ok = false;
    pruefe(ok && rs[rs.length - 1][2] <= w && rs[0][1] >= 0, t + "keine Ueberlappung, passt in die Breite", rs);
    await p.click("#rueck");
    pruefe(await anzahl() === 0 && !(await p.locator("#vor").isDisabled()) && await p.locator("#rueck").isDisabled(), t + "Klick Rueckgaengig: Strich weg, vor an, rueck aus");
    await p.screenshot({ path: OUT + "/undo-" + w + "-zurueck.png" });
    await p.click("#vor");
    pruefe(await anzahl() === 1 && await p.locator("#vor").isDisabled(), t + "Klick Wiederholen: Strich da, vor aus");
    await p.keyboard.press("Control+z");
    pruefe(await anzahl() === 0, t + "Strg+Z geht weiter");
    await p.keyboard.press("Control+Shift+z");
    pruefe(await anzahl() === 1, t + "Strg+Umschalt+Z geht weiter");
    pruefe(errs.length === 0, t + "keine Konsolenfehler", errs);
    await ctx.close();
  }
  await b.close();
  console.log(fehler ? fehler + " FEHLER" : "alles gruen"); process.exit(fehler ? 1 : 0);
})();
