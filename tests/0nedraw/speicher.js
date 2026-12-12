// Tests des lokalen Speichers von 0nedraw (IndexedDB, Uebernahme aus localStorage, sichtbare Speicherfehler).
// Aufruf: node tests/0nedraw/speicher.js <Basisadresse> [--gross]     z. B. http://127.0.0.1:8099
// Die Seite liegt unter <Basisadresse>/0nedraw.html. --gross: zusaetzlich 300k und 1 Mio Punkte.
"use strict";
const { chromium } = require("playwright");
const BASIS = (process.argv[2] || "").replace(/\/$/, "");
const GROSS = process.argv.includes("--gross") || process.env.GROSS === "1";
if (!BASIS) { console.error("Basisadresse fehlt"); process.exit(2); }
const URL = BASIS + "/0nedraw.html";
let fehler = 0, faelle = 0;
function pruefe(ok, text, extra) { faelle++; if (!ok) { fehler++; console.error("FEHLER: " + text + (extra !== undefined ? "  (" + JSON.stringify(extra) + ")" : "")); } else console.log("ok: " + text); }

// Hilfsfunktionen, die in der Seite laufen
const IN_SEITE = `
  window.T = {
    mulberry(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; },
    fnv(h, s) { for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h; },
    // n Striche mit je punkte Punkten nach Vorlage einer echten Zeichnung; Pruefsumme ueber alle Ops
    erzeuge(vorlage, ab, n, punkte, saat) {
      const r = T.mulberry(saat), ops = []; let h = 2166136261;
      for (let k = 0; k < n; k++) {
        let x = 0, y = 0, ang = r() * 6.28; const p = [], z = [];
        for (let j = 0; j < punkte; j++) { ang += (r() - 0.5) * 0.6; x += Math.round(Math.cos(ang) * 400); y += Math.round(Math.sin(ang) * 400); p.push(x, y, 128); z.push(0); }
        const op = { op: "strich", s: { id: "t" + saat + "-" + (ab + k), o: vorlage.o, L: vorlage.L, ax: String(BigInt(vorlage.ax) + BigInt(Math.round(r() * 1e6) - 5e5)), ay: String(BigInt(vorlage.ay) + BigInt(Math.round(r() * 1e6) - 5e5)), w: vorlage.w, c: vorlage.c, p, t: vorlage.t, z } };
        h = T.fnv(h, JSON.stringify(op)); ops.push(op);
      }
      return { ops, h };
    },
    idb(name) { return new Promise((ok, nein) => { const q = indexedDB.open(name); q.onsuccess = () => ok(q.result); q.onerror = () => nein(q.error); }); },
    async leseOps(name) {
      const db = await T.idb(name);
      if (!db.objectStoreNames.contains("ops")) { db.close(); return null; }
      const ops = await new Promise((ok, nein) => { const q = db.transaction("ops").objectStore("ops").getAll(); q.onsuccess = () => ok(q.result); q.onerror = () => nein(q.error); });
      db.close(); return ops;
    },
    async pruefsumme(name) {
      const ops = await T.leseOps(name); if (!ops) return null;
      let h = 2166136261, punkte = 0; for (const op of ops) { h = T.fnv(h, JSON.stringify(op)); if (op.s) punkte += op.s.p.length / 3; }
      return { n: ops.length, h, punkte };
    },
    warteGeladen() { return new Promise((ok) => { (function f() { const e = document.querySelector(".nulldraw"); if (e && e.dataset.geladen === "1") ok(true); else setTimeout(f, 50); })(); }); },
    warteGespeichert() { return new Promise((ok) => { (function f() { if (window.__zeichnen.ungespeichert() === 0) ok(true); else setTimeout(f, 50); })(); }); }
  };
`;

async function neueSeite(browser, opts) {
  const ctx = await browser.newContext({ viewport: { width: 800, height: 600 } });
  const p = await ctx.newPage();
  p.fehler = [];
  p.on("pageerror", (e) => p.fehler.push("pageerror " + e.message));
  p.on("console", (m) => { if (m.type() === "error") p.fehler.push(m.text()); });
  if (opts && opts.init) await p.addInitScript(opts.init);
  await p.addInitScript(IN_SEITE);
  await p.goto(URL);
  await p.waitForFunction(() => document.body.dataset.geladen === "1");
  return p;
}
async function neuLaden(p) { await p.reload(); await p.waitForFunction(() => document.body.dataset.geladen === "1"); }
async function echterStrich(p) {
  await p.mouse.move(200, 300); await p.mouse.down();
  for (let i = 1; i <= 20; i++) await p.mouse.move(200 + i * 8, 300 + Math.sin(i) * 20);
  await p.mouse.up();
}
// Ein echt gezeichneter Strich als Vorlage (eigener Browserkontext, damit er in keinem Testraum liegen bleibt)
async function vorlage(browser) {
  const p = await neueSeite(browser);
  await echterStrich(p);
  await p.waitForFunction(() => window.__zeichnen.ungespeichert() === 0);
  const v = await p.evaluate(async () => { const ops = await T.leseOps("0nedraw"); return ops.filter((o) => o.op === "strich")[0].s; });
  await p.context().close();
  return v;
}

(async () => {
  const browser = await chromium.launch();

  // --- 1. Echter Strich: speichern, neu laden, identisch ---
  {
    const p = await neueSeite(browser);
    await echterStrich(p); await echterStrich(p);
    await p.waitForFunction(() => window.__zeichnen.ungespeichert() === 0);
    const vorher = await p.evaluate(() => T.pruefsumme("0nedraw"));
    pruefe(vorher && vorher.n >= 2, "echte Striche liegen in IndexedDB", vorher);
    pruefe(await p.evaluate(() => localStorage.getItem("0nedraw-protokoll")) === null, "kein Protokoll mehr im localStorage");
    const an = await p.evaluate(() => window.__zeichnen.anzahl());
    await neuLaden(p);
    pruefe(await p.evaluate(() => window.__zeichnen.anzahl()) === an, "nach Neuladen gleiche Strichzahl", an);
    pruefe(JSON.stringify(await p.evaluate(() => T.pruefsumme("0nedraw"))) === JSON.stringify(vorher), "Pruefsumme nach Neuladen gleich");
    pruefe(p.fehler.length === 0, "keine Konsolenfehler (echt)", p.fehler);
    await p.context().close();
  }

  // --- 1b. Sehr langer Strich: jeder gespeicherte Strich bleibt klein genug fuer eine Serveranfrage (60 kB) ---
  {
    const p = await neueSeite(browser);
    await p.mouse.move(100, 100); await p.mouse.down();
    for (let i = 1; i <= 3000; i++) await p.mouse.move(100 + (i * 7) % 600, 100 + Math.round(Math.sin(i / 30) * 200 + i / 8) % 500);
    await p.mouse.up();
    await p.waitForFunction(() => window.__zeichnen.ungespeichert() === 0);
    const groesste = await p.evaluate(async () => Math.max(...(await T.leseOps("0nedraw")).map((o) => JSON.stringify(o).length)));
    pruefe(groesste < 45000, "langer Strich: groesster Eintrag unter 45 kB", groesste);
    await p.context().close();
  }

  // --- 2. Migration aus localStorage (Standardraum und benannter Raum) ---
  for (const raum of ["", "t1"]) {
    const p = await neueSeite(browser);
    const v = await vorlage(browser);
    const schluessel = (raum ? "0nedraw[" + raum + "]:" : "") + "0nedraw-protokoll";
    const dbName = "0nedraw" + (raum ? "[" + raum + "]" : "");
    // alten Stand in localStorage anlegen (so, wie ihn die alte Version geschrieben hat)
    await p.evaluate(([v, schluessel]) => {
      const a = T.erzeuge(v, 0, 40, 2500, 7);
      a.ops.push({ op: "weg", id: "t7-3" });
      localStorage.setItem(schluessel, JSON.stringify(a.ops));
    }, [v, schluessel]);
    if (raum) {
      await p.evaluate((r) => { window.Nulldraw.aktiv().unmount(); window.Nulldraw.mount({ speicher: r }); }, raum);
      await p.waitForFunction(() => { const e = document.querySelector(".nulldraw"); return e && e.dataset.geladen === "1"; });
    } else await neuLaden(p);
    await p.waitForFunction(() => window.__zeichnen.ungespeichert() === 0);
    pruefe(await p.evaluate(() => window.__zeichnen.anzahl()) === 39, "Migration [" + raum + "]: 40 Striche minus 1 weg = 39");
    pruefe(await p.evaluate((s) => localStorage.getItem(s), schluessel) === null, "Migration [" + raum + "]: alter Eintrag nach Rueckleseprobe geloescht");
    const sum = await p.evaluate((n) => T.pruefsumme(n), dbName);
    pruefe(sum && sum.n >= 1 && sum.punkte >= 97500, "Migration [" + raum + "]: alle Punkte in IndexedDB", sum);
    // alles identisch? Vergleich der Strich-Inhalte (id -> Pruefsumme) mit dem, was gesetzt wurde
    const gleich = await p.evaluate(async ([v, dbName]) => {
      const soll = T.erzeuge(v, 0, 40, 2500, 7).ops.filter((o) => o.s && o.s.id !== "t7-3");
      const ist = (await T.leseOps(dbName)).filter((o) => o.s);
      const m = new Map(ist.map((o) => [o.s.id, JSON.stringify(o)]));
      return soll.every((o) => m.get(o.s.id) === JSON.stringify(o)) && m.size === soll.length;
    }, [v, dbName]);
    pruefe(gleich, "Migration [" + raum + "]: Inhalt strich fuer strich identisch");
    if (!raum) { await neuLaden(p); pruefe(await p.evaluate(() => window.__zeichnen.anzahl()) === 39, "Migration: nach weiterem Neuladen 39 Striche"); }
    pruefe(p.fehler.length === 0, "Migration [" + raum + "]: keine Konsolenfehler", p.fehler);
    await p.context().close();
  }

  // --- 3. Unlesbarer alter Eintrag: sichtbar melden, nichts loeschen ---
  {
    const p = await neueSeite(browser);
    await p.evaluate(() => localStorage.setItem("0nedraw-protokoll", "{kaputt"));
    p.fehler.length = 0;
    await p.reload();
    await p.waitForFunction(() => !document.querySelector("#meldung").hidden);
    pruefe(/unlesbar|nicht/i.test(await p.textContent("#meldungtext")), "kaputter Eintrag: Meldung sichtbar", await p.textContent("#meldungtext"));
    pruefe(await p.evaluate(() => localStorage.getItem("0nedraw-protokoll")) === "{kaputt", "kaputter Eintrag bleibt erhalten");
    await p.context().close();
  }

  // --- 4. Speicherfehler (Quota) ist sichtbar, Retry rettet den Strich ---
  {
    const init = `(() => { window.__kaputt = false;
      for (const f of ["add", "put"]) { const o = IDBObjectStore.prototype[f];
        IDBObjectStore.prototype[f] = function () { if (window.__kaputt) throw new DOMException("simuliert voll", "QuotaExceededError"); return o.apply(this, arguments); }; } })();`;
    const p = await neueSeite(browser, { init });
    await p.evaluate(() => { window.__kaputt = true; });
    await echterStrich(p);
    await p.waitForFunction(() => !document.querySelector("#meldung").hidden);
    pruefe(/Zwischenspeichern|gespeichert/i.test(await p.textContent("#meldungtext")), "Speicherfehler sichtbar", await p.textContent("#meldungtext"));
    pruefe(!(await p.locator("#meldungknopf").isHidden()), "Retry-Knopf vorhanden");
    pruefe(await p.evaluate(() => window.__zeichnen.ungespeichert()) > 0, "Strich wartet im Speicher");
    await p.evaluate(() => { window.__kaputt = false; });
    await p.click("#meldungknopf");
    await p.waitForFunction(() => window.__zeichnen.ungespeichert() === 0);
    pruefe(await p.locator("#meldung").isHidden(), "Meldung nach erfolgreichem Retry weg");
    await neuLaden(p);
    pruefe(await p.evaluate(() => window.__zeichnen.anzahl()) === 1, "Strich nach Retry und Neuladen da");
    await p.context().close();
  }

  // --- 5. Migration bei Speicherfehler: alter Eintrag bleibt, Retry schliesst ab ---
  {
    const init = `(() => { window.__kaputt = false;
      for (const f of ["add", "put"]) { const o = IDBObjectStore.prototype[f];
        IDBObjectStore.prototype[f] = function () { if (window.__kaputt) throw new DOMException("simuliert voll", "QuotaExceededError"); return o.apply(this, arguments); }; } })();`;
    const p = await neueSeite(browser, { init });
    const v = await vorlage(browser);
    await p.evaluate((v) => { localStorage.setItem("0nedraw-protokoll", JSON.stringify(T.erzeuge(v, 100, 5, 500, 9).ops)); }, v);
    // Neustart mit kaputtem IndexedDB: nur ueber Seitenwechsel erreichbar, daher Flag per sessionStorage
    await p.addInitScript(() => { if (sessionStorage.getItem("kaputt")) window.__kaputt = true; });
    await p.evaluate(() => sessionStorage.setItem("kaputt", "1"));
    await p.reload();
    await p.waitForFunction(() => !document.querySelector("#meldung").hidden);
    pruefe(await p.evaluate(() => localStorage.getItem("0nedraw-protokoll")) !== null, "Migration scheitert: alter Eintrag bleibt");
    pruefe(!(await p.locator("#meldungknopf").isHidden()), "Migration scheitert: Retry-Knopf sichtbar");
    await p.evaluate(() => { window.__kaputt = false; sessionStorage.removeItem("kaputt"); });
    await p.click("#meldungknopf");
    await p.waitForFunction(() => localStorage.getItem("0nedraw-protokoll") === null);
    await p.waitForFunction(() => window.__zeichnen.anzahl() >= 5);
    pruefe(true, "Retry schliesst die Migration ab");
    await p.context().close();
  }

  // --- 6. Grosse Staende (nur mit --gross) ---
  if (GROSS) for (const [punkteGesamt, strichPunkte] of [[300000, 3000], [1000000, 3990]]) {
    const p = await neueSeite(browser);
    const v = await vorlage(browser);
    const nStriche = Math.round(punkteGesamt / strichPunkte);
    const t0 = Date.now();
    const erw = await p.evaluate(async ([v, n, pp]) => {
      let h = 2166136261, punkte = 0, summe = 0;
      const base = 1; let a = 0;
      // Stapelweise erzeugen und einspielen, damit nie alles doppelt im Speicher liegt
      for (let ab = 0; ab < n; ab += 50) {
        const m = Math.min(50, n - ab), g = T.erzeuge(v, ab, m, pp, 11);
        // erzeuge() startet die Pruefsumme je Aufruf neu; hier getrennt weiterfuehren
        for (const op of g.ops) { h = T.fnv(h, JSON.stringify(op)); punkte += op.s.p.length / 3; }
        window.__zeichnen.einspielen(g.ops);
      }
      await T.warteGespeichert();
      return { n, punkte, h };
    }, [v, nStriche, strichPunkte]);
    const tSpeichern = Date.now() - t0;
    pruefe(await p.evaluate(() => window.__zeichnen.anzahl()) === nStriche, punkteGesamt + " Punkte: gespeichert, Strichzahl", tSpeichern + " ms");
    const t1 = Date.now();
    await neuLaden(p);
    const tLaden = Date.now() - t1;
    pruefe(await p.evaluate(() => window.__zeichnen.anzahl()) === nStriche, punkteGesamt + " Punkte: nach Neuladen gleiche Strichzahl", tLaden + " ms");
    const ist = await p.evaluate(async () => {
      const ops = await T.leseOps("0nedraw"); let h = 2166136261, punkte = 0;
      for (const op of ops) { if (op.s && /^t11-/.test(op.s.id)) { h = T.fnv(h, JSON.stringify(op)); punkte += op.s.p.length / 3; } }
      return { punkte, h };
    });
    pruefe(ist.punkte === erw.punkte && ist.h === erw.h, punkteGesamt + " Punkte: Inhalt bitgleich nach Neuladen", { erw, ist });
    // nach dem Laden weiterzeichnen und erneut laden
    await echterStrich(p);
    await p.waitForFunction(() => window.__zeichnen.ungespeichert() === 0);
    await neuLaden(p);
    pruefe(await p.evaluate(() => window.__zeichnen.anzahl()) === nStriche + 1, punkteGesamt + " Punkte: weiterzeichnen und neu laden");
    pruefe(p.fehler.length === 0, punkteGesamt + " Punkte: keine Konsolenfehler", p.fehler.slice(0, 3));
    await p.context().close();
  }

  await browser.close();
  console.log(faelle + " Pruefungen, " + fehler + " Fehler");
  process.exit(fehler ? 1 : 0);
})().catch((e) => { console.error("Testlauf abgebrochen: " + (e && e.stack || e)); process.exit(2); });
