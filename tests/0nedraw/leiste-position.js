// Test: Position der Leiste und des Zoom-Faktors von 0nedraw (eigene Seite) bei 1280, 600, 412 und 320 px.
// Ab 600 px liegt die Leiste in der Meta-Zeile zwischen Punkt und Menue, schmaler am unteren Rand; der Zoom-Faktor steht
// zwischen + und - und springt nie in der Breite. Aufruf: node tests/0nedraw/leiste-position.js <Basisadresse> (Seite: <Basis>/0nedraw)
"use strict";
const { chromium } = require(process.env.PLAYWRIGHT_PATH || "playwright");
const BASIS = (process.argv[2] || "").replace(/\/$/, "");
const OUT = process.env.OUT_DIR || ".";
let fehler = 0;
function pruefe(ok, text, extra) { if (!ok) { fehler++; console.error("FEHLER: " + text + (extra !== undefined ? " (" + JSON.stringify(extra) + ")" : "")); } else console.log("ok: " + text); }
(async () => {
  const b = await chromium.launch();
  for (const [w, h] of [[1280, 800], [600, 800], [412, 915], [320, 640]]) {
    const ctx = await b.newContext({ viewport: { width: w, height: h }, hasTouch: w < 800 });
    const p = await ctx.newPage();
    await p.goto(BASIS + "/0nedraw"); await p.waitForFunction(() => document.body.dataset.geladen === "1");
    const t = w + "px: ";
    const R = (sel) => p.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height }; }, sel);
    const leiste = await R("#leiste"), zk = await R("#zoomknoepfe");
    const rein = await R("#zoomrein"), zoom = await R("#zoom"), raus = await R("#zoomraus");
    pruefe(rein.b <= zoom.t + 0.5 && zoom.b <= raus.t + 0.5, t + "Zoom-Faktor steht zwischen + und -", [rein.b, zoom.t, zoom.b, raus.t]);
    pruefe(await p.evaluate(() => { const z = document.getElementById("zoom"); return z.scrollWidth <= z.clientWidth; }), t + "Zoom-Faktor nicht abgeschnitten");
    pruefe(zoom.h >= 24 && rein.h >= 44 && raus.h >= 44, t + "Tippziele + und - mindestens 44 px", [rein.h, raus.h]);
    const knoepfe = await p.evaluate(() => [...document.querySelectorAll("#leiste .knopf")].map((k) => { const r = k.getBoundingClientRect(); return [k.id, r.left, r.right, r.top, r.bottom]; }));
    pruefe(knoepfe.every((k) => k[1] >= 0 && k[2] <= w), t + "alle Leistenknoepfe im Bild");
    if (w >= 600) {
      const oben = await p.evaluate(() => parseFloat(getComputedStyle(document.querySelector(".nulldraw")).getPropertyValue("--oben")) * parseFloat(getComputedStyle(document.documentElement).fontSize));
      pruefe(leiste.t === 0 && Math.abs(leiste.h - oben) < 1, t + "Leiste in der Meta-Zeile", [leiste, oben]);
      pruefe(Math.abs(leiste.l - oben) < 1 && Math.abs(w - leiste.r - oben) < 1, t + "Leiste zwischen Punkt und Menue", leiste);
      const l = knoepfe[0][1], r = w - knoepfe[knoepfe.length - 1][2];
      pruefe(Math.abs(l - r) <= 1, t + "Knopfgruppe mittig (Symmetrie 1 px)", [l, r]);
    } else {
      pruefe(Math.abs(leiste.b - h) < 1 && leiste.l === 0 && leiste.r === w, t + "Leiste unten, volle Breite", leiste);
      pruefe(zk.b <= leiste.t, t + "Zoom-Knoepfe ueber der Leiste", [zk.b, leiste.t]);
    }
    // Breite des Zoom-Kastens bleibt gleich, auch bei grosser Zoomstufe (10^n)
    const w0 = zk.w;
    for (let i = 0; i < 25; i++) await p.click("#zoomrein", { delay: 0 });
    await p.waitForTimeout(1500);
    const z1 = await R("#zoomknoepfe");
    const text = await p.textContent("#zoom");
    pruefe(Math.abs(z1.w - w0) < 0.5 && Math.abs(z1.l - zk.l) < 0.5, t + "Zoom-Kasten springt nicht (\"" + text + "\")", [w0, z1.w]);
    pruefe(await p.evaluate(() => { const z = document.getElementById("zoom"); return z.scrollWidth <= z.clientWidth; }), t + "Zoom-Faktor auch bei " + text + " nicht abgeschnitten");
    await p.screenshot({ path: OUT + "/leiste-" + w + ".png" });
    // Auswahlfeld und Menue ueberdecken die Leiste nicht
    for (const [knopf, pop] of [["farbe", "palette"], ["menueknopf", "menue"]]) {
      await p.click("#" + knopf); await p.waitForTimeout(200);
      const pr = await R("#" + pop), lr = await R("#leiste");
      pruefe(pr.b <= lr.t + 1 || pr.t >= lr.b - 1, t + pop + " ueberdeckt die Leiste nicht", [pr, lr]);
      pruefe(pr.l >= 0 && pr.r <= w && pr.t >= 0 && pr.b <= h, t + pop + " liegt im Bild", pr);
      await p.keyboard.press("Escape"); await p.mouse.click(w / 2, h / 2); await p.waitForTimeout(150);
    }
    await ctx.close();
  }
  await b.close();
  if (fehler) { console.error(fehler + " Fehler"); process.exit(1); }
  console.log("alles ok");
})();
