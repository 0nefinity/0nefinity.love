// Test des Menues von 0nedraw. Aufruf: node tests/0nedraw/menue.js <Basisadresse>   (Seite: <Basis>/0nedraw.html)
"use strict";
const { chromium } = require("playwright");
const BASIS = (process.argv[2] || "").replace(/\/$/, "");
let fehler = 0, faelle = 0;
function pruefe(ok, text, extra) { faelle++; if (!ok) { fehler++; console.error("FEHLER: " + text + (extra !== undefined ? " (" + JSON.stringify(extra) + ")" : "")); } else console.log("ok: " + text); }
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, acceptDownloads: true });
  const p = await ctx.newPage(); const errs = [];
  p.on("pageerror", (e) => errs.push(e.message)); p.on("console", (m) => { if (m.type() === "error") errs.push(m.text()); });
  await p.goto(BASIS + "/0nedraw.html"); await p.waitForFunction(() => document.body.dataset.geladen === "1");
  const strich = async (x, y) => { await p.mouse.move(x, y); await p.mouse.down(); for (let i = 1; i <= 15; i++) await p.mouse.move(x + i * 6, y + Math.sin(i) * 15); await p.mouse.up(); };
  await strich(100, 300); await strich(120, 500);
  pruefe(await p.evaluate(() => window.__zeichnen.anzahl()) === 2, "zwei Striche");
  // bestehende Knoepfe unveraendert da
  for (const id of ["farbe", "radierer", "rueck", "vor", "objekteknopf", "zoomrein", "zoomraus"]) pruefe(await p.locator("#" + id).count() === 1, "Knopf " + id + " noch da");
  // alle Leistenknoepfe passen auf 390 px
  const rechts = await p.evaluate(() => Math.max(...[...document.querySelectorAll("#leiste .knopf")].map((k) => k.getBoundingClientRect().right)));
  pruefe(rechts <= 390, "Leiste passt in 390 px", rechts);
  await p.click("#menueknopf");
  const eintraege = await p.locator("#menue .eintrag").allTextContents();
  pruefe(eintraege.join("|") === "Farbe und Breite|Radierer|Pixel-Radierer|R\u00fcckg\u00e4ngig|Wiederholen|Alles zeigen|Als PNG sichern|Neue Zeichnung", "Menue-Eintraege", eintraege);
  await p.screenshot({ path: (process.env.OUT_DIR || ".") + "/menue-offen.png" });
  await p.mouse.click(200, 700);   // Tipp daneben schliesst, malt nichts
  pruefe(await p.locator("#menue").isHidden(), "Tipp daneben schliesst das Menue");
  pruefe(await p.evaluate(() => window.__zeichnen.anzahl()) === 2, "Tipp zum Schliessen malt nichts");
  // Radierer ueber das Menue
  await p.click("#menueknopf"); await p.click("#menue >> text=Radierer");
  pruefe(await p.getAttribute("#radierer", "aria-pressed") === "true", "Radierer ueber Menue an");
  await p.click("#radierer");
  // Alles zeigen
  const stufe0 = await p.evaluate(() => window.__zeichnen.stufe());
  await p.evaluate(() => window.__zeichnen.zoome(64, -150, -150));
  await p.waitForTimeout(100);
  await p.click("#menueknopf"); await p.click("#menue >> text=Alles zeigen");
  await p.waitForFunction(() => !window.__zeichnen.fliegt(), null, { timeout: 15000 });
  const stufe1 = await p.evaluate(() => window.__zeichnen.stufe());
  pruefe(Math.abs(stufe1 - stufe0) < 1.5, "Alles zeigen kehrt zur Gesamtansicht zurueck", { stufe0, stufe1 });
  // PNG
  await p.click("#menueknopf");
  const [dl] = await Promise.all([p.waitForEvent("download"), p.click("#menue >> text=Als PNG sichern")]);
  pruefe(dl.suggestedFilename() === "0nedraw.png", "PNG-Download", dl.suggestedFilename());
  // Neue Zeichnung mit Rueckgaengig statt Rueckfrage
  await p.click("#menueknopf"); await p.click("#menue >> text=Neue Zeichnung");
  pruefe(await p.evaluate(() => window.__zeichnen.anzahl()) === 0, "Neue Zeichnung leert sofort, ohne Rueckfrage");
  pruefe(await p.locator("#meldungknopf").textContent() === "R\u00fcckg\u00e4ngig", "Rueckgaengig-Knopf in der Meldung");
  await p.click("#meldungknopf");
  pruefe(await p.evaluate(() => window.__zeichnen.anzahl()) === 2, "Rueckgaengig bringt beide Striche zurueck");
  await p.click("#menueknopf"); await p.click("#menue >> text=Neue Zeichnung"); await p.click("#rueck");
  pruefe(await p.evaluate(() => window.__zeichnen.anzahl()) === 2, "auch der normale Rueckgaengig-Knopf stellt alles her");
  await p.waitForFunction(() => window.__zeichnen.ungespeichert() === 0);
  await p.reload(); await p.waitForFunction(() => document.body.dataset.geladen === "1");
  pruefe(await p.evaluate(() => window.__zeichnen.anzahl()) === 2, "nach Neuladen weiter 2 Striche");
  pruefe(errs.length === 0, "keine Konsolenfehler", errs);
  await b.close();
  console.log(faelle + " Pruefungen, " + fehler + " Fehler"); process.exit(fehler ? 1 : 0);
})().catch((e) => { console.error("Testlauf abgebrochen: " + (e.stack || e)); process.exit(2); });
