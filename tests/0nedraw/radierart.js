// Umschalter am Radierer (ganze Striche / Pixel), Breite in fuenf Stufen, Radierer so breit wie der Stift, schnelle Zuege
// ohne Luecken, Teil-Neumalen nach dem Radieren. Aufruf: node tests/0nedraw/radierart.js <Basisadresse> [Ausgabeordner]
"use strict";
const { chromium } = require("playwright");
const BASIS = (process.argv[2] || "").replace(/\/$/, "");
const AUS = process.argv[3] || process.env.OUT_DIR || "";
let fehler = 0, faelle = 0;
function pruefe(ok, text, extra) { faelle++; if (!ok) { fehler++; console.error("FEHLER: " + text + (extra !== undefined ? " (" + JSON.stringify(extra) + ")" : "")); } else console.log("ok: " + text); }
(async () => {
  const b = await chromium.launch();
  for (const breite of [768, 320]) {
    const ctx = await b.newContext({ viewport: { width: breite, height: breite === 320 ? 640 : 1024 }, deviceScaleFactor: 2, hasTouch: true });
    const p = await ctx.newPage(); const errs = [];
    p.on("pageerror", (e) => errs.push(e.message));
    p.on("console", (m) => { if (m.type() === "error" && !/setPointerCapture/.test(m.text())) errs.push(m.text()); });
    await p.goto(BASIS + "/0nedraw.html"); await p.waitForFunction(() => document.body.dataset.geladen === "1");
    const HELFER = () => {
      window.stift = (typ, x, y, buttons) => {
        document.getElementById("vorschau").dispatchEvent(new PointerEvent(typ, { pointerId: 7, pointerType: "pen", isPrimary: true, clientX: x, clientY: y, buttons, button: typ === "pointermove" ? -1 : 0, pressure: 0.5, bubbles: true, cancelable: true }));
      };
      window.zug = (pkt, bt) => { pkt.forEach((q, i) => stift(i ? "pointermove" : "pointerdown", q[0], q[1], bt)); const l = pkt[pkt.length - 1]; stift("pointerup", l[0], l[1], 0); };
      // Pixel an einer Stelle der Basisebene (hell = gemalt)
      window.hell = (x, y) => { const c = document.getElementById("basis"), d = devicePixelRatio; return c.getContext("2d").getImageData(Math.round(x * d), Math.round(y * d), 1, 1).data[0]; };
    };
    await p.evaluate(HELFER);
    const t = "[" + breite + "] ";
    const sichtbar = (sel) => p.evaluate((s) => { const e = document.querySelector(s); return !!e && !e.hidden && e.getBoundingClientRect().width > 0; }, sel);
    const anzahl = () => p.evaluate(() => __zeichnen.anzahl());
    const frame = () => p.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))));

    // Leiste passt (nichts ragt hinaus)
    const ueber = await p.evaluate(() => { const l = document.getElementById("leiste"); return l.scrollWidth - l.clientWidth; });
    pruefe(ueber <= 0, t + "Leiste passt in die Breite", ueber);

    pruefe(!(await sichtbar("#radierart")), t + "Radierart verborgen, solange der Radierer aus ist");
    await p.click("#radierer");
    pruefe(await sichtbar("#radierart"), t + "Radierer an: Umschalter Pixel/Objekt direkt darunter");
    const lage = await p.evaluate(() => { const a = document.getElementById("radierer").getBoundingClientRect(), u = document.getElementById("radierart").getBoundingClientRect(); return { a: a.left + a.width / 2, u: u.left + u.width / 2, oben: u.top - a.bottom, rechts: u.right, w: innerWidth }; });
    pruefe(Math.abs(lage.a - lage.u) < 2 || lage.rechts <= lage.w - 7, t + "Umschalter sitzt unter dem Radierer (oder am Rand)", lage);
    const pille = await p.evaluate(() => { const t = (id) => document.getElementById(id), r = (id) => t(id).getBoundingClientRect(); return { o: t("radierobjekt").textContent.trim(), x: t("radierpixel").textContent.trim(), ho: r("radierobjekt").height, hx: r("radierpixel").height, wo: r("radierobjekt").width, wx: r("radierpixel").width }; });
    pruefe(pille.o === "Objekt" && pille.x === "Pixel", t + "Umschaltpille beschriftet: Objekt | Pixel", pille);
    pruefe(pille.ho >= 44 && pille.hx >= 44 && pille.wo >= 44 && pille.wx >= 44, t + "Pillen-Haelften mindestens 44 px gross", pille);
    if (AUS) await p.screenshot({ path: AUS + "/radierart-" + breite + "-objekt.png" });
    pruefe(await p.getAttribute("#radierobjekt", "aria-checked") === "true", t + "Standard: ganze Striche aktiv");
    await p.click("#radierpixel");
    pruefe(await p.getAttribute("#radierpixel", "aria-checked") === "true" && await p.getAttribute("#radierobjekt", "aria-checked") === "false", t + "Pixel gewaehlt");
    if (AUS) await p.screenshot({ path: AUS + "/radierart-" + breite + "-pixel.png" });
    await p.reload(); await p.waitForFunction(() => document.body.dataset.geladen === "1"); await p.evaluate(HELFER);
    await p.click("#radierer");
    pruefe(await p.getAttribute("#radierpixel", "aria-checked") === "true", t + "Wahl bleibt nach Neuladen");
    await p.click("#radierobjekt");
    await p.click("#radierer");
    pruefe(!(await sichtbar("#radierart")), t + "Radierer aus: Umschalter weg");

    // Breite: Knopf in der Leiste, fuenf Stufen
    await p.click("#breite");
    pruefe(await sichtbar("#breiten") && await p.locator("#breiten .wahl").count() === 5, t + "Breite: fuenf Stufen direkt unter dem Knopf");
    if (AUS) await p.screenshot({ path: AUS + "/breite-" + breite + ".png" });
    await p.click("#breiten .wahl >> nth=0");
    pruefe(!(await sichtbar("#breiten")), t + "Wahl schliesst die Breiten");
    await p.click("#breite");
    await p.mouse.click(5, breite === 320 ? 600 : 1000); // daneben tippen schliesst
    pruefe(!(await sichtbar("#breiten")), t + "Tipp daneben schliesst die Breiten");

    // Radierer so breit wie der Stift: duenn (1.6 px) trifft einen Strich in 6 px Abstand nicht, sehr breit (16 px) schon
    const y = breite === 320 ? 300 : 500, x0 = 40, x1 = breite - 40;
    const linie = (ya, n) => Array.from({ length: n + 1 }, (_, i) => [x0 + (x1 - x0) * i / n, ya]);
    await p.evaluate(([l]) => zug(l, 1), [linie(y, 40)]);
    const n0 = await anzahl();
    await p.click("#radierer");
    await p.evaluate(([l]) => zug(l, 1), [linie(y + 6, 40)]);
    pruefe(await anzahl() === n0, t + "duenner Radierer verfehlt einen Strich in 6 px Abstand", [n0, await anzahl()]);
    await p.click("#radierer");
    await p.click("#breite"); await p.click("#breiten .wahl >> nth=4"); await p.keyboard.press("Escape");
    await p.click("#radierer");
    await p.evaluate(([l]) => zug(l, 1), [linie(y + 6, 40)]);
    pruefe(await anzahl() === n0 - 1, t + "sehr breiter Radierer trifft ihn", [n0, await anzahl()]);
    await frame();
    pruefe(await p.evaluate(([a, b]) => hell(a, b), [Math.round((x0 + x1) / 2), y]) < 60, t + "der Strich ist auch im Bild weg (Teil-Neumalen)");
    await p.evaluate(() => document.getElementById("rueck").click());
    await frame();
    pruefe(await anzahl() === n0 && await p.evaluate(([a, b]) => hell(a, b), [Math.round((x0 + x1) / 2), y]) > 100, t + "Rueckgaengig: Strich wieder da und sichtbar");

    // Schneller Zug, Pixel-Radierer: zwei weit auseinanderliegende Ereignisse quer ueber den Strich teilen ihn trotzdem
    await p.click("#radierpixel");
    const xm = Math.round((x0 + x1) / 2);
    await p.evaluate(([a, b]) => { stift("pointerdown", a, b - 80, 1); stift("pointermove", a, b + 80, 1); stift("pointerup", a, b + 80, 0); }, [xm, y]);
    pruefe(await anzahl() === n0 + 1, t + "schneller Pixel-Zug ohne Zwischenpunkte teilt den Strich", [n0, await anzahl()]);
    await frame();
    pruefe(await p.evaluate(([a, b]) => hell(a, b), [xm, y]) < 60 && await p.evaluate(([a, b]) => hell(a, b), [x0 + 10, y]) > 100, t + "Luecke im Bild, Rest bleibt");
    await p.evaluate(() => document.getElementById("rueck").click());
    pruefe(await anzahl() === n0, t + "Rueckgaengig nach Pixel-Radieren");
    // Ring zeigt die Radierergroesse waehrend des Zugs
    const ring = await p.evaluate(([a, b]) => { stift("pointerdown", a, b + 150, 1); stift("pointermove", a + 2, b + 150, 1);
      const c = document.getElementById("live"), d = devicePixelRatio, px = c.getContext("2d").getImageData(Math.round((a + 2 + 8) * d), Math.round((b + 150) * d), 1, 1).data[3];
      stift("pointerup", a + 2, b + 150, 0); return px; }, [xm, y]);
    pruefe(ring > 0, t + "Ring in Radierergroesse waehrend des Radierens", ring);
    await p.click("#radierobjekt"); await p.click("#radierer");
    await p.click("#breite"); await p.click("#breiten .wahl >> nth=1"); await p.keyboard.press("Escape");
    pruefe(errs.length === 0, t + "keine Konsolenfehler", errs);
    await ctx.close();
  }
  await b.close();
  console.log(faelle + " Pruefungen, " + fehler + " Fehler"); process.exit(fehler ? 1 : 0);
})().catch((e) => { console.error("Testlauf abgebrochen: " + (e.stack || e)); process.exit(2); });
