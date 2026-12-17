// Test: Rueckgaengig-/Wiederholen-Verlauf von 0nedraw bleibt im Browser erhalten (IndexedDB, Neuladen).
// Server:  node tests/0nedraw/zoom.js --server PORT [Wurzel]      Test: node tests/0nedraw/verlauf.js http://127.0.0.1:PORT
// Auf dem Blade: tower skript tests/0nedraw/verlauf.js http://127.0.0.1:PORT --port PORT --ausgabe ORDNER
"use strict";
const { chromium } = require(process.env.PLAYWRIGHT_PATH || "playwright");
const BASIS = (process.argv[2] || "").replace(/\/$/, "");
if (!BASIS) { console.error("Basisadresse fehlt"); process.exit(2); }
let fehler = 0, faelle = 0;
function pruefe(ok, text, extra) { faelle++; if (!ok) { fehler++; console.error("FEHLER: " + text + (extra !== undefined ? "  (" + JSON.stringify(extra) + ")" : "")); } else console.log("ok: " + text); }

async function neueSeite(browser) {
  const ctx = await browser.newContext({ viewport: { width: 800, height: 600 } });
  const p = await ctx.newPage();
  p.fehler = [];
  p.on("pageerror", (e) => p.fehler.push("pageerror " + e.message));
  p.on("console", (m) => { if (m.type() === "error") p.fehler.push(m.text()); });
  await p.goto(BASIS + "/0nedraw");
  await p.waitForFunction(() => document.body.dataset.geladen === "1");
  return p;
}
const gespeichert = (p) => p.waitForFunction(() => window.__zeichnen.ungespeichert() === 0);
async function neuLaden(p) { await gespeichert(p); await p.reload(); await p.waitForFunction(() => document.body.dataset.geladen === "1"); }
const n = (p) => p.evaluate(() => window.__zeichnen.anzahl());
const aus = (p, id) => p.locator("#" + id).isDisabled();
async function strich(p, y) {
  await p.mouse.move(200, y); await p.mouse.down();
  for (let i = 1; i <= 20; i++) await p.mouse.move(200 + i * 8, y + Math.sin(i) * 10);
  await p.mouse.up();
}
// Radierer quer durch die Mitte von x = 280
async function radiere(p, pixel) {
  await p.click("#radierer");
  await p.click(pixel ? "#radierpixel" : "#radierobjekt");
  await p.mouse.move(280, 150); await p.mouse.down();
  for (let i = 1; i <= 40; i++) await p.mouse.move(280, 150 + i * 8);
  await p.mouse.up();
  await p.click("#radierer");
}
const metaSetzen = (p, wert) => p.evaluate(async (w) => {
  const db = await new Promise((ok, no) => { const q = indexedDB.open("0nedraw"); q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error); });
  await new Promise((ok, no) => {
    const tx = db.transaction("meta", "readwrite");
    if (w === null) tx.objectStore("meta").delete("verlauf"); else tx.objectStore("meta").put(w, "verlauf");
    tx.oncomplete = ok; tx.onerror = () => no(tx.error);
  });
  db.close();
}, wert);
const metaLesen = (p, raum) => p.evaluate(async (r) => {
  const db = await new Promise((ok, no) => { const q = indexedDB.open(r); q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error); });
  const v = db.objectStoreNames.contains("meta") ? await new Promise((ok, no) => { const q = db.transaction("meta").objectStore("meta").get("verlauf"); q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error); }) : null;
  db.close(); return v || null;
}, raum);
const mountRaum = async (p, raum) => {
  await p.evaluate((r) => { window.Nulldraw.aktiv().unmount(); window.Nulldraw.mount({ speicher: r }); }, raum);
  await p.waitForFunction(() => { const e = document.querySelector(".nulldraw"); return e && e.dataset.geladen === "1"; });
};

(async () => {
  const browser = await chromium.launch();

  // 1. gezeichnet, neu geladen: Rueckgaengig geht weiter
  {
    const p = await neueSeite(browser);
    pruefe(await aus(p, "rueck") && await aus(p, "vor"), "leer: beide Knoepfe aus");
    await strich(p, 300); await strich(p, 400);
    await neuLaden(p);
    pruefe(await n(p) === 2, "2 Striche nach Neuladen");
    pruefe(!(await aus(p, "rueck")) && await aus(p, "vor"), "nach Neuladen: Rueckgaengig an, Wiederholen aus");
    await p.click("#rueck");
    pruefe(await n(p) === 1, "Rueckgaengig nach Neuladen entfernt den letzten Strich");
    await p.click("#rueck");
    pruefe(await n(p) === 0 && await aus(p, "rueck") && !(await aus(p, "vor")), "zweimal zurueck: leer, Wiederholen an");
    pruefe(p.fehler.length === 0, "1: keine Konsolenfehler", p.fehler);
    await p.context().close();
  }

  // 2. Rueckgaengig, neu laden: Wiederholen stellt den Strich her (auch nach zweitem Neuladen = Verdichtung des Protokolls)
  {
    const p = await neueSeite(browser);
    await strich(p, 300); await strich(p, 400);
    await p.click("#rueck");
    await neuLaden(p);
    pruefe(await n(p) === 1 && !(await aus(p, "vor")) && !(await aus(p, "rueck")), "1 Strich, Wiederholen und Rueckgaengig an");
    await neuLaden(p);
    pruefe(await n(p) === 1 && !(await aus(p, "vor")), "nach zweitem Neuladen (Verdichtung) Wiederholen noch da");
    await p.click("#vor");
    pruefe(await n(p) === 2, "Wiederholen stellt den Strich nach Neuladen wieder her");
    await neuLaden(p);
    pruefe(await n(p) === 2 && await aus(p, "vor") && !(await aus(p, "rueck")), "danach neu geladen: 2 Striche, Wiederholen aus");
    await p.click("#rueck"); await p.click("#rueck");
    pruefe(await n(p) === 0, "und beide wieder zurueck");
    pruefe(p.fehler.length === 0, "2: keine Konsolenfehler", p.fehler);
    await p.context().close();
  }

  // 3. neuer Strich nach Rueckgaengig verwirft Wiederholen, auch gespeichert
  {
    const p = await neueSeite(browser);
    await strich(p, 300); await p.click("#rueck"); await strich(p, 400);
    await neuLaden(p);
    pruefe(await n(p) === 1 && await aus(p, "vor"), "neuer Strich nach Rueckgaengig: Wiederholen bleibt nach Neuladen aus");
    await p.context().close();
  }

  // 4. Objekt-Radierer
  {
    const p = await neueSeite(browser);
    await strich(p, 300); await strich(p, 400);
    await radiere(p, false);
    pruefe(await n(p) === 0, "Objekt-Radierer nimmt beide Striche weg");
    await neuLaden(p);
    pruefe(await n(p) === 0 && !(await aus(p, "rueck")), "nach Neuladen: leer, Rueckgaengig an");
    await p.click("#rueck");
    pruefe(await n(p) === 2, "Radieren rueckgaengig nach Neuladen: beide Striche zurueck");
    await neuLaden(p);
    pruefe(await n(p) === 2 && !(await aus(p, "vor")), "wieder neu geladen: Striche da, Wiederholen (Radieren) an");
    await p.click("#vor");
    pruefe(await n(p) === 0, "Wiederholen radiert wieder");
    pruefe(p.fehler.length === 0, "4: keine Konsolenfehler", p.fehler);
    await p.context().close();
  }

  // 5. Pixel-Radierer (teilt Striche)
  {
    const p = await neueSeite(browser);
    await strich(p, 300);
    await radiere(p, true);
    const geteilt = await n(p);
    pruefe(geteilt === 2, "Pixel-Radierer teilt den Strich in 2 Teile", geteilt);
    await neuLaden(p);
    pruefe(await n(p) === 2 && !(await aus(p, "rueck")), "nach Neuladen: 2 Teile, Rueckgaengig an");
    await p.click("#rueck");
    pruefe(await n(p) === 1, "Pixel-Radieren rueckgaengig nach Neuladen: ganzer Strich zurueck");
    await neuLaden(p);
    pruefe(await n(p) === 1 && !(await aus(p, "vor")), "neu geladen: ganzer Strich, Wiederholen an");
    await p.click("#vor");
    pruefe(await n(p) === 2, "Wiederholen teilt wieder");
    pruefe(p.fehler.length === 0, "5: keine Konsolenfehler", p.fehler);
    await p.context().close();
  }

  // 6. Alter Stand ohne Verlauf: Zeichnung da, Knoepfe aus, Zeichnen danach normal
  {
    const p = await neueSeite(browser);
    await strich(p, 300); await gespeichert(p);
    await metaSetzen(p, null);
    await p.reload(); await p.waitForFunction(() => document.body.dataset.geladen === "1");
    pruefe(await n(p) === 1 && await aus(p, "rueck") && await aus(p, "vor"), "Stand ohne Verlauf: Strich da, Knoepfe aus");
    await strich(p, 400); await p.click("#rueck");
    pruefe(await n(p) === 1, "danach normal zeichnen und zurueck");
    pruefe(p.fehler.length === 0, "6: keine Konsolenfehler", p.fehler);
    await p.context().close();
  }

  // 7. Kaputter Verlauf (zeigt auf fehlenden Strich): laut melden, Zeichnung bleibt
  {
    const p = await neueSeite(browser);
    await strich(p, 300); await gespeichert(p);
    await metaSetzen(p, { v: 1, rueck: [{ a: "neu", id: "gibt-es-nicht" }], vor: [] });
    await p.reload(); await p.waitForFunction(() => document.body.dataset.geladen === "1");
    const meldung = await p.locator("#meldung").isVisible() ? await p.locator("#meldungtext").textContent() : "";
    pruefe(await n(p) === 1 && /Verlauf nicht wiederhergestellt/.test(meldung), "kaputter Verlauf: sichtbare Meldung, Zeichnung vollstaendig", meldung);
    pruefe(p.fehler.some((f) => /Verlauf laden/.test(f)), "kaputter Verlauf: Fehler in der Konsole");
    await p.context().close();
  }

  // 8. Eigener Raum (speicher): gleiches Verhalten, Standardraum unberuehrt
  {
    const p = await neueSeite(browser);
    await mountRaum(p, "vtest");
    await strich(p, 300); await strich(p, 400); await p.click("#rueck");
    await gespeichert(p);
    await mountRaum(p, "vtest");
    pruefe(await n(p) === 1 && !(await aus(p, "vor")) && !(await aus(p, "rueck")), "Raum vtest: nach neuem Einhaengen Verlauf da");
    await p.click("#vor");
    pruefe(await n(p) === 2, "Raum vtest: Wiederholen geht");
    pruefe(await metaLesen(p, "0nedraw") === null, "Standardraum hat keinen Verlauf von vtest");
    await p.context().close();
  }

  // 9. Viele Schritte: Verlauf bleibt vollstaendig
  {
    const p = await neueSeite(browser);
    for (let i = 0; i < 60; i++) await strich(p, 100 + (i % 20) * 20);
    const lat = await p.evaluate(() => window.__zeichnen.latenz().handler), soll = await n(p);
    await neuLaden(p);
    let k = 0;
    while (!(await aus(p, "rueck")) && k < 100) { await p.click("#rueck"); k++; }
    pruefe(soll > 50 && k === soll && await n(p) === 0, "alle " + soll + " Schritte nach Neuladen rueckgaengig", { k, soll, lat });
    await p.context().close();
  }

  await browser.close();
  console.log(faelle + " Pruefungen, " + fehler + " Fehler");
  process.exit(fehler ? 1 : 0);
})().catch((e) => { console.error("Testlauf abgebrochen: " + (e && e.stack || e)); process.exit(2); });
