// Rechenzeit je Radier-Ereignis bei einer grossen Zeichnung (Objekt- und Pixel-Radierer), mit gedrosselter CPU wie auf
// einem aelteren Tablet. Gemessen wird je Zeigerbewegung: Handler (synchron) plus Arbeit im naechsten Frame (rAF).
// Aufruf: node tests/0nedraw/radier-tempo.js <Basisadresse> [--drossel 6] [--striche 400] [--grenze 16]
"use strict";
const { chromium } = require("playwright");
const args = process.argv.slice(2);
const BASIS = (args[0] || "").replace(/\/$/, "");
const opt = (n, d) => { const i = args.indexOf("--" + n); return i >= 0 ? Number(args[i + 1]) : d; };
const DROSSEL = opt("drossel", 4), STRICHE = opt("striche", 200), GRENZE = opt("grenze", 0);
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 768, height: 1024 }, deviceScaleFactor: 2, hasTouch: true });
  const p = await ctx.newPage(); const errs = [];
  p.on("pageerror", (e) => errs.push(e.message));
  await p.goto(BASIS + "/0nedraw.html"); await p.waitForFunction(() => document.body.dataset.geladen === "1");
  await p.evaluate(() => {
    window.stift = (typ, x, y, buttons) => {
      document.getElementById("vorschau").dispatchEvent(new PointerEvent(typ, { pointerId: 7, pointerType: "pen", isPrimary: true, clientX: x, clientY: y, buttons, button: typ === "pointermove" ? -1 : 0, pressure: 0.5, bubbles: true, cancelable: true }));
    };
    // rAF-Arbeit mitzaehlen
    window.__rafMs = 0;
    const orig = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (fn) => orig((t) => { const a = performance.now(); try { fn(t); } finally { window.__rafMs += performance.now() - a; } });
  });
  // grosse Zeichnung: STRICHE Wellenlinien ueber die ganze Flaeche, je 150 Punkte
  await p.evaluate((n) => {
    for (let s = 0; s < n; s++) {
      const y0 = 80 + (s * 997) % 880, x0 = 20 + (s * 37) % 120;
      for (let i = 0; i <= 150; i++) stift(i ? "pointermove" : "pointerdown", x0 + i * 4, y0 + 18 * Math.sin(i / 7 + s), 1);
      stift("pointerup", x0 + 600, y0, 0);
    }
  }, STRICHE);
  console.log("gezeichnet: " + await p.evaluate(() => __zeichnen.anzahl()) + " Striche");
  await p.waitForFunction(() => __zeichnen.ungespeichert() === 0, null, { timeout: 60000 });
  const cdp = await ctx.newCDPSession(p);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: DROSSEL });
  async function messen(name) {
    const r = await p.evaluate(async () => {
      const zeiten = [], hz = [], rz = [], frame = () => new Promise((ok) => requestAnimationFrame(() => setTimeout(ok, 0)));
      const vorher = __zeichnen.anzahl();
      stift("pointerdown", 384, 60, 1); await frame();
      for (let i = 1; i <= 60; i++) {
        window.__rafMs = 0;
        const a = performance.now();
        stift("pointermove", 384 + 120 * Math.sin(i / 6), 60 + i * 15, 1);
        const h = performance.now() - a;
        await frame();
        zeiten.push(h + window.__rafMs); hz.push(h); rz.push(window.__rafMs);
      }
      window.__rafMs = 0; const e0 = performance.now(); stift("pointerup", 384, 960, 0); const eh = performance.now() - e0; await frame(); const ende = eh + window.__rafMs;
      const n0 = performance.now(); let nachMax = 0; while (__zeichnen.nachzugOffen && __zeichnen.nachzugOffen()) { window.__rafMs = 0; await frame(); nachMax = Math.max(nachMax, window.__rafMs); }
      const nachDauer = performance.now() - n0;
      zeiten.sort((x, y) => x - y); hz.sort((x, y) => x - y); rz.sort((x, y) => x - y);
      const q = (f) => zeiten[Math.min(zeiten.length - 1, Math.floor(f * zeiten.length))];
      return { nachMax, nachDauer, abw: __zeichnen.bildAbweichung ? __zeichnen.bildAbweichung() : -1, ende, h50: hz[30], r50: rz[30], p50: q(0.5), p95: q(0.95), max: zeiten[zeiten.length - 1], vorher, nachher: __zeichnen.anzahl() };
    });
    console.log(name + ": p50 " + r.p50.toFixed(1) + " ms, p95 " + r.p95.toFixed(1) + " ms, max " + r.max.toFixed(1) + " ms (Handler p50 " + r.h50.toFixed(1) + ", Frame p50 " + r.r50.toFixed(1) + "; Striche " + r.vorher + " -> " + r.nachher + ", Zugende " + r.ende.toFixed(1) + " ms, Nachzug " + r.nachDauer.toFixed(0) + " ms mit Frames bis " + r.nachMax.toFixed(1) + " ms, Bildabweichung " + (r.abw * 100).toFixed(3) + " %)");
    return r;
  }
  await p.click("#radierer");
  const obj = await messen("Objekt-Radierer");
  await p.evaluate(() => document.getElementById("rueck").click());
  const pixelUmschalten = async () => { await p.click("#menueknopf"); await p.click("#menue >> text=Pixel-Radierer"); };
  await pixelUmschalten();
  const pix = await messen("Pixel-Radierer");
  await pixelUmschalten();
  console.log("Drossel " + DROSSEL + "x, " + STRICHE + " Striche, Konsolenfehler: " + errs.length);
  await b.close();
  const zuLangsam = GRENZE > 0 && (obj.p95 > GRENZE || pix.p95 > GRENZE);
  const falschesBild = obj.abw > 0.002 || pix.abw > 0.002;
  if (falschesBild) console.error("FEHLER: Bild nach dem Radieren weicht vom frisch gemalten ab");
  if (zuLangsam) console.error("FEHLER: p95 ueber " + GRENZE + " ms");
  process.exit(zuLangsam || falschesBild || errs.length ? 1 : 0);
})().catch((e) => { console.error("Testlauf abgebrochen: " + (e.stack || e)); process.exit(2); });
