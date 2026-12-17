// Test: Rueckgaengig-/Wiederholen-Verlauf bleibt auch mit Server-Speicher (Cockpit, data-api) nach dem Neuladen erhalten.
// Der Server ist hier ein Nachbau im Test (page.route, faltet das Protokoll wie admin_zeichnen.laden()); kein Login noetig.
// Server:  node tests/0nedraw/zoom.js --server PORT [Wurzel]      Test: node tests/0nedraw/verlauf-cockpit.js http://127.0.0.1:PORT
"use strict";
const { chromium } = require(process.env.PLAYWRIGHT_PATH || "playwright");
const BASIS = (process.argv[2] || "").replace(/\/$/, "");
if (!BASIS) { console.error("Basisadresse fehlt"); process.exit(2); }
let fehler = 0, faelle = 0;
function pruefe(ok, text, extra) { faelle++; if (!ok) { fehler++; console.error("FEHLER: " + text + (extra !== undefined ? "  (" + JSON.stringify(extra) + ")" : "")); } else console.log("ok: " + text); }

// Nachbau des Servers: Protokoll anhaengen, beim Lesen falten
function neuerServer() {
  const s = { protokoll: [], aendern: 0 };
  s.stand = () => {
    const striche = new Map(), objekte = new Map();
    for (const op of s.protokoll) {
      if (op.op === "strich") { striche.delete(op.s.id); striche.set(op.s.id, op.s); }
      else if (op.op === "weg") striche.delete(op.id);
      else if (op.op === "objekt") objekte.set(op.o.id, op.o);
    }
    return { striche: [...striche.values()], objekte: [...objekte.values()] };
  };
  return s;
}
async function neueSeite(browser, ctx, server, api) {
  const p = await ctx.newPage();
  p.fehler = [];
  p.on("pageerror", (e) => p.fehler.push("pageerror " + e.message));
  p.on("console", (m) => { if (m.type() === "error") p.fehler.push(m.text()); });
  await p.route("**" + api + "/daten", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(server.stand()) }));
  await p.route("**" + api + "/aendern", (r) => {
    server.protokoll.push(...JSON.parse(r.request().postData()).ops); server.aendern++;
    r.fulfill({ status: 200, contentType: "application/json", body: '{"ok":true}' });
  });
  await p.goto(BASIS + "/0nedraw");
  await p.waitForFunction(() => document.body.dataset.geladen === "1");
  await einhaengen(p, api);
  return p;
}
async function einhaengen(p, api) {
  await p.evaluate((a) => { window.Nulldraw.aktiv().unmount(); window.Nulldraw.mount({ api: a, csrf: "t" }); }, api);
  await p.waitForFunction(() => { const e = document.querySelector(".nulldraw"); return e && e.dataset.geladen === "1" && e.dataset.verlauf === "1"; });
}
const gespeichert = (p) => p.waitForFunction(() => window.__zeichnen.ungespeichert() === 0);
const n = (p) => p.evaluate(() => window.__zeichnen.anzahl());
const aus = (p, id) => p.locator("#" + id).isDisabled();
async function neuLaden(p, api) {
  await gespeichert(p);
  await p.reload(); await p.waitForFunction(() => document.body.dataset.geladen === "1");
  await einhaengen(p, api);
}
async function strich(p, y) {
  await p.mouse.move(200, y); await p.mouse.down();
  for (let i = 1; i <= 20; i++) await p.mouse.move(200 + i * 8, y + Math.sin(i) * 10);
  await p.mouse.up();
}
async function radiere(p) {
  await p.click("#radierer"); await p.click("#radierobjekt");
  await p.mouse.move(280, 150); await p.mouse.down();
  for (let i = 1; i <= 40; i++) await p.mouse.move(280, 150 + i * 8);
  await p.mouse.up();
  await p.click("#radierer");
}
const meldung = async (p) => (await p.locator("#meldung").isVisible()) ? await p.locator("#meldungtext").textContent() : "";

(async () => {
  const browser = await chromium.launch();
  const API = "/testapi-a";

  // 1. Striche, Rueckgaengig, Neuladen: Verlauf beider Richtungen da
  {
    const ctx = await browser.newContext({ viewport: { width: 800, height: 600 } });
    const server = neuerServer();
    const p = await neueSeite(browser, ctx, server, API);
    await strich(p, 300); await strich(p, 400); await p.click("#rueck");
    await neuLaden(p, API);
    pruefe(await n(p) === 1, "1 Strich vom Server nach Neuladen");
    pruefe(!(await aus(p, "rueck")) && !(await aus(p, "vor")), "Rueckgaengig und Wiederholen sind nach Neuladen an");
    await p.click("#vor");
    pruefe(await n(p) === 2, "Wiederholen nach Neuladen stellt den Strich her");
    await p.click("#rueck"); await p.click("#rueck");
    pruefe(await n(p) === 0 && await aus(p, "rueck"), "beide Striche nach Neuladen zurueckgenommen");
    pruefe(await meldung(p) === "", "keine Meldung bei passendem Verlauf", await meldung(p));
    pruefe(p.fehler.length === 0, "1: keine Konsolenfehler", p.fehler);
    await ctx.close();
  }

  // 2. Radieren: die radierten Striche sind auf dem Server weg, der Verlauf bringt sie zurueck
  {
    const ctx = await browser.newContext({ viewport: { width: 800, height: 600 } });
    const server = neuerServer();
    const p = await neueSeite(browser, ctx, server, API);
    await strich(p, 300); await strich(p, 400); await radiere(p);
    pruefe(await n(p) === 0 && server.stand().striche.length === 0, "radiert: auch auf dem Server leer");
    await neuLaden(p, API);
    pruefe(await n(p) === 0 && !(await aus(p, "rueck")), "nach Neuladen: leer, Rueckgaengig an");
    await p.click("#rueck");
    pruefe(await n(p) === 2, "Radieren rueckgaengig nach Neuladen: beide Striche wieder da");
    await gespeichert(p);
    pruefe(server.stand().striche.length === 2, "und wieder auf dem Server");
    await neuLaden(p, API);
    pruefe(await n(p) === 2 && !(await aus(p, "vor")), "neu geladen: Striche da, Wiederholen (Radieren) an");
    await p.click("#vor");
    pruefe(await n(p) === 0, "Wiederholen radiert wieder");
    pruefe(p.fehler.length === 0, "2: keine Konsolenfehler", p.fehler);
    await ctx.close();
  }

  // 3. Server wurde woanders veraendert: nicht mehr passende Eintraege werden mit Meldung verworfen
  {
    const ctx = await browser.newContext({ viewport: { width: 800, height: 600 } });
    const server = neuerServer();
    const p = await neueSeite(browser, ctx, server, API);
    await strich(p, 300); await strich(p, 400);
    await gespeichert(p);
    const ids = server.stand().striche.map((s) => s.id);
    server.protokoll.push({ op: "weg", id: ids[1] });   // anderes Geraet hat den zweiten Strich entfernt
    await neuLaden(p, API);
    const text = await meldung(p);
    pruefe(await n(p) === 1, "Server-Stand gilt: 1 Strich");
    pruefe(/1 Eintrag .*verworfen/.test(text), "sichtbare Meldung ueber den verworfenen Eintrag", text);
    pruefe(p.fehler.some((f) => /Verlauf:.*verworfen/.test(f)), "Fehler in der Konsole");
    await p.click("#rueck");
    pruefe(await n(p) === 0 && await aus(p, "rueck"), "der passende Eintrag geht, danach ist Schluss");
    await p.click("#meldungknopf");
    pruefe(!(await p.locator("#meldung").isVisible()), "Meldung laesst sich schliessen");
    await neuLaden(p, API);
    pruefe(await meldung(p) === "", "nach dem Verwerfen keine Meldung mehr (zurueckgeschrieben)", await meldung(p));
    await ctx.close();
  }

  // 4. Server ganz leer (zurueckgesetzt): Rueckgaengig-Eintrag passt nicht mehr (Strich fehlt) und faellt weg, Wiederholen bleibt moeglich
  {
    const ctx = await browser.newContext({ viewport: { width: 800, height: 600 } });
    const server = neuerServer();
    const p = await neueSeite(browser, ctx, server, API);
    await strich(p, 300); await strich(p, 400); await p.click("#rueck");
    await gespeichert(p);
    server.protokoll.length = 0;
    await neuLaden(p, API);
    pruefe(await n(p) === 0 && await aus(p, "rueck") && !(await aus(p, "vor")), "leerer Server: Rueckgaengig weg, Wiederholen bleibt");
    pruefe(/^1 Eintrag /.test(await meldung(p)), "Meldung nennt 1 verworfenen Eintrag", await meldung(p));
    await p.click("#vor");
    pruefe(await n(p) === 1, "Wiederholen bringt den Strich aus dem Verlauf zurueck");
    await ctx.close();
  }

  // 5. Zwei Server-Adressen (zwei Cockpit-Zeichnungen) teilen keinen Verlauf
  {
    const ctx = await browser.newContext({ viewport: { width: 800, height: 600 } });
    const server = neuerServer(), server2 = neuerServer();
    const p = await neueSeite(browser, ctx, server, API);
    await p.route("**/testapi-b/daten", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(server2.stand()) }));
    await strich(p, 300); await gespeichert(p);
    await einhaengen(p, "/testapi-b");
    pruefe(await n(p) === 0 && await aus(p, "rueck"), "andere Zeichnung: leer, kein fremder Verlauf");
    await ctx.close();
  }

  await browser.close();
  console.log(faelle + " Pruefungen, " + fehler + " Fehler");
  process.exit(fehler ? 1 : 0);
})().catch((e) => { console.error("Testlauf abgebrochen: " + (e && e.stack || e)); process.exit(2); });
