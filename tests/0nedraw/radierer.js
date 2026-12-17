// Test der Radierer von 0nedraw mit synthetischen Stift-Ereignissen (Seitentaste buttons&2 und &32, Wechsel mitten im Zug,
// Objekt- und Pixel-Radierer, Rueckgaengig, Speichern). Aufruf: node tests/0nedraw/radierer.js <Basisadresse>
"use strict";
const { chromium } = require("playwright");
const BASIS = (process.argv[2] || "").replace(/\/$/, "");
let fehler = 0, faelle = 0;
function pruefe(ok, text, extra) { faelle++; if (!ok) { fehler++; console.error("FEHLER: " + text + (extra !== undefined ? " (" + JSON.stringify(extra) + ")" : "")); } else console.log("ok: " + text); }
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 800, height: 600 }, hasTouch: true });
  const p = await ctx.newPage(); const errs = [];
  p.on("pageerror", (e) => errs.push(e.message));
  p.on("console", (m) => { if (m.type() === "error" && !/setPointerCapture/.test(m.text())) errs.push(m.text()); });
  await p.goto(BASIS + "/0nedraw.html"); await p.waitForFunction(() => document.body.dataset.geladen === "1");
  const HELFER = (() => {
    window.stift = (typ, id, x, y, buttons, druck, taste) => {
      const el = document.getElementById("vorschau");
      el.dispatchEvent(new PointerEvent(typ, { pointerId: 7, pointerType: "pen", isPrimary: true, clientX: x, clientY: y, buttons, button: taste !== undefined ? taste : typ === "pointermove" ? -1 : 0, pressure: druck || 0.5, bubbles: true, cancelable: true }));
    };
    window.zug = (pkt, buttons) => { pkt.forEach((q, i) => stift(i === 0 ? "pointerdown" : "pointermove", 7, q[0], q[1], buttons)); };
    window.hoch = (x, y) => stift("pointerup", 7, x, y, 0);
  });
  await p.evaluate(HELFER);
  const Z = (f) => p.evaluate(f);
  const linie = (x0, y0, x1, y1, n) => Array.from({ length: n + 1 }, (_, i) => [x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n]);
  async function zeichne(pkt, buttons) { await p.evaluate(([k, bt]) => { zug(k, bt); hoch(k[k.length - 1][0], k[k.length - 1][1]); }, [pkt, buttons]); }
  const anzahl = () => Z(() => __zeichnen.anzahl()), punkte = () => Z(() => __zeichnen.punkte());

  // Objekt-Radierer per Seitentaste (buttons & 2)
  await zeichne(linie(100, 300, 500, 300, 80), 1);
  pruefe(await anzahl() === 1, "Stift zeichnet einen Strich");
  await zeichne(linie(300, 250, 300, 350, 10), 2);
  pruefe(await anzahl() === 0, "Seitentaste (buttons&2) radiert den ganzen Strich");
  await p.click("#rueck"); pruefe(await anzahl() === 1, "Rueckgaengig bringt ihn zurueck");
  // buttons & 32 (Radierende / manche Geraete)
  await zeichne(linie(300, 250, 300, 350, 10), 32);
  pruefe(await anzahl() === 0, "buttons&32 radiert ebenso");
  await p.click("#rueck");
  // weitere Meldeweisen der Stifttaste: zweite Stifttaste (buttons&4), Taste zusammen mit Spitze (buttons 3 / 33)
  for (const [bt, taste, name] of [[4, 0, "buttons&4"], [3, 0, "buttons 3 (Spitze + Taste)"], [33, 0, "buttons 33 (Spitze + Radierende)"]]) {
    await p.evaluate(([b2, t2]) => { stift("pointerdown", 7, 300, 250, b2, 0.5, t2); for (let i = 1; i <= 10; i++) stift("pointermove", 7, 300, 250 + i * 10, b2); hoch(300, 350); }, [bt, taste]);
    pruefe(await anzahl() === 0, "Stifttaste radiert: " + name);
    await p.click("#rueck");
  }
  // ohne Taste (buttons 1) radiert nichts, Kontextmenue und Textmarkierung sind auch ausserhalb der Flaeche gesperrt
  await zeichne(linie(300, 250, 300, 350, 10), 1);
  pruefe(await anzahl() === 2, "ohne Taste zeichnet der Stift nur");
  await p.click("#rueck");
  const gesperrt = await p.evaluate(() => ["contextmenu", "selectstart", "dragstart"].map((t) => {
    const ev = new Event(t, { bubbles: true, cancelable: true }); document.querySelector("#leiste").dispatchEvent(ev); return ev.defaultPrevented; }));
  pruefe(gesperrt.every(Boolean), "Kontextmenue, Markieren und Ziehen sind in der Huelle gesperrt", gesperrt);

  // Pixel-Radierer
  const n0 = await punkte();
  await p.click("#menueknopf"); await p.click("#menue >> text=Pixel-Radierer");
  await zeichne(linie(300, 250, 300, 350, 10), 2);
  pruefe(await anzahl() === 2, "Pixel-Radierer teilt den Strich in zwei", await anzahl());
  const n1 = await punkte();
  pruefe(n1 < n0 && n1 > n0 - 30, "nur wenige Punkte fallen weg", [n0, n1]);
  await p.click("#rueck");
  pruefe(await anzahl() === 1 && await punkte() === n0, "Rueckgaengig stellt den Originalstrich mit allen Punkten her");
  await p.click("#vor");
  pruefe(await anzahl() === 2 && await punkte() === n1, "Wiederholen teilt wieder");
  await p.waitForFunction(() => __zeichnen.ungespeichert() === 0);
  await p.reload(); await p.waitForFunction(() => document.body.dataset.geladen === "1"); await p.evaluate(HELFER);
  pruefe(await anzahl() === 2 && await punkte() === n1, "nach Neuladen: gleicher Stand");
  // Wechsel mitten im Zug: zeichnen, Taste druecken (radiert den fremden Strich), Taste loslassen (zeichnet weiter)
  await p.click("#menueknopf"); await p.click("#menue >> text=Pixel-Radierer");   // zurueck auf ganze Striche
  await p.evaluate(() => { __zeichnen.einspielen([]); });
  const vorher = await anzahl();
  await p.evaluate(() => {
    const a = (y) => Array.from({ length: 11 }, (_, i) => [100 + i * 10, y]);
    zug(a(450), 1);                                        // eigener Zug, Stift gedrueckt, ohne Taste
    for (let i = 0; i < 6; i++) stift("pointermove", 7, 210 + i * 10, 450, 1);
    for (let i = 0; i < 6; i++) stift("pointermove", 7, 320, 450 - i * 30, 2);   // Taste: radiert ueber den rechten Teil der Linie y=300
    for (let i = 0; i < 6; i++) stift("pointermove", 7, 320 + i * 10, 200, 1);   // Taste los: neuer Strich
    hoch(380, 200);
  });
  const nach = await anzahl();
  pruefe(nach === vorher + 1, "Wechsel im Zug: eigener Strich bleibt, ein fremder faellt weg, danach neuer Strich (+2 -1)", [vorher, nach]);
  await p.click("#rueck"); await p.click("#rueck"); await p.click("#rueck");
  pruefe(await anzahl() === vorher, "drei Rueckgaengig-Schritte (Strich, Radieren, Strich) stellen den Ausgang her", [vorher, await anzahl()]);

  // ---- weitere Wege der Seitentaste ------------------------------------------------------------------------------------
  const B = await anzahl();
  const ev = (el, typ, o) => p.evaluate(([e, t, oo]) => document.querySelector(e).dispatchEvent(new PointerEvent(t, Object.assign({ bubbles: true, cancelable: true, isPrimary: true }, oo))), [el, typ, o]);
  const fl = async () => { await zeichne(linie(100, 300, 500, 300, 80), 1); };
  // 1) Rechtsklick-Emulation: Stift meldet sich als Maus mit buttons 2 (Stift wurde auf diesem Geraet schon gesehen)
  await fl();
  await p.evaluate(() => {
    const el = document.getElementById("vorschau");
    const m = (t, x, y, bs, bt) => el.dispatchEvent(new PointerEvent(t, { pointerId: 9, pointerType: "mouse", isPrimary: true, clientX: x, clientY: y, buttons: bs, button: bt, bubbles: true, cancelable: true }));
    m("pointerdown", 300, 250, 2, 2); for (let i = 1; i <= 10; i++) m("pointermove", 300, 250 + i * 10, 2, -1); m("pointerup", 300, 350, 0, 2);
  });
  pruefe(await anzahl() === B, "Stift als Maus mit buttons 2 (Rechtsklick-Emulation) radiert");
  await p.click("#rueck");
  // 2) nur contextmenu verraet die Taste: Zug beginnt ohne Taste, contextmenu kommt, weiter ohne buttons -> radiert
  await p.evaluate(() => {
    for (let i = 0; i <= 3; i++) stift(i ? "pointermove" : "pointerdown", 7, 300, 200 + i * 10, 1);
    document.getElementById("vorschau").dispatchEvent(new PointerEvent("contextmenu", { pointerType: "pen", pointerId: 7, bubbles: true, cancelable: true }));
    for (let i = 4; i <= 14; i++) stift("pointermove", 7, 300, 200 + i * 10, 1);
    hoch(300, 340);
  });
  pruefe(await anzahl() === B + 1, "contextmenu waehrend der Stift aufliegt gilt als Taste (bis zum Abheben): der Anfang bleibt, die Linie faellt weg", [B, await anzahl()]);
  await p.click("#rueck"); await p.click("#rueck");
  await p.evaluate(() => { for (let i = 0; i <= 8; i++) stift(i ? "pointermove" : "pointerdown", 7, 100 + i * 5, 500, 1); hoch(140, 500); });
  pruefe(await anzahl() === B + 2, "danach (neuer Zug) ohne Taste wieder Zeichnen: Haftung ist weg", await anzahl());
  await p.click("#rueck");
  // 2b) contextmenu trifft den Meta-Punkt (Link ueber der Flaeche, ausserhalb der Huelle): auch gesperrt, und mitten im Zug
  // aus dem Link heraus gilt es als Taste (Radieren); der Klick auf den Link bleibt moeglich
  const linkErg = await p.evaluate(() => {
    let a = document.querySelector("#meta-nav a.back-button");
    if (!a) { a = document.createElement("a"); a.href = "#"; a.className = "back-button"; a.textContent = "."; document.body.appendChild(a); }
    const pr = (el, init) => { const ev = new PointerEvent("contextmenu", Object.assign({ bubbles: true, cancelable: true }, init)); el.dispatchEvent(ev); return ev.defaultPrevented; };
    const out = { link: pr(a, { pointerType: "pen", pointerId: 7 }), linkTouch: pr(a, { pointerType: "touch", pointerId: 3 }), body: pr(document.body, { pointerType: "pen", pointerId: 7 }) };
    const inp = document.createElement("input"); document.body.appendChild(inp);
    out.eingabe = pr(inp, { pointerType: "mouse" }); inp.remove();
    for (let i = 0; i <= 3; i++) stift(i ? "pointermove" : "pointerdown", 7, 300, 200 + i * 10, 1);
    pr(a, { pointerType: "pen", pointerId: 7 });
    for (let i = 4; i <= 14; i++) stift("pointermove", 7, 300, 200 + i * 10, 1);
    hoch(300, 340);
    return out;
  });
  pruefe(linkErg.link && linkErg.linkTouch && linkErg.body, "contextmenu auf Meta-Punkt-Link und Seite ist gesperrt (Stift und Finger)", linkErg);
  pruefe(!linkErg.eingabe, "Eingabefelder behalten ihr Kontextmenue", linkErg);
  pruefe(await anzahl() === B + 1, "contextmenu vom Link waehrend der Stift aufliegt radiert (Haftung)", [B, await anzahl()]);
  await p.click("#rueck"); await p.click("#rueck");
  // 3) native Huelle meldet die Taste: Nulldraw.aktiv().stiftTaste(true/false)
  await p.evaluate(() => Nulldraw.aktiv().stiftTaste(true));
  await zeichne(linie(300, 250, 300, 350, 10), 1);
  pruefe(await anzahl() === B, "stiftTaste(true) von aussen: Stift radiert ohne buttons");
  await p.click("#rueck");
  await p.evaluate(() => Nulldraw.aktiv().stiftTaste(false));
  await zeichne(linie(300, 250, 300, 350, 10), 1);
  pruefe(await anzahl() === B + 2, "stiftTaste(false): Stift zeichnet wieder");
  await p.click("#rueck");
  // 3b) Taste schon im Schweben gedrueckt (Chrome: pointermove ohne Kontakt mit buttons != 0), danach setzt die Spitze mit buttons 1 auf
  await p.evaluate(() => { stift("pointermove", 7, 300, 240, 1, 0); stift("pointermove", 7, 300, 245, 1, 0); });
  await zeichne(linie(300, 250, 300, 350, 10), 1);
  pruefe(await anzahl() === B, "Taste im Schweben gedrueckt: Aufsetzen mit buttons 1 radiert trotzdem");
  await p.click("#rueck");
  // Taste im Schweben wieder los, oder Stift verlaesst die Flaeche: der naechste Zug zeichnet
  await p.evaluate(() => { stift("pointermove", 7, 300, 240, 1, 0); stift("pointermove", 7, 300, 245, 0, 0); });
  await zeichne(linie(300, 250, 300, 350, 10), 1);
  pruefe(await anzahl() === B + 2, "Taste im Schweben wieder los: Stift zeichnet");
  await p.click("#rueck");
  await p.evaluate(() => { stift("pointermove", 7, 300, 240, 1, 0); document.getElementById("vorschau").dispatchEvent(new PointerEvent("pointerleave", { pointerId: 7, pointerType: "pen" })); });
  await zeichne(linie(300, 250, 300, 350, 10), 1);
  pruefe(await anzahl() === B + 2, "Stift verlaesst die Flaeche mit Taste: Haftung faellt weg, naechster Zug zeichnet");
  await p.click("#rueck");
  // 4) pointercancel mitten im Strich und im Radierzug: nichts bleibt haengen, naechster Zug geht
  await p.evaluate(() => { for (let i = 0; i <= 10; i++) stift(i ? "pointermove" : "pointerdown", 7, 100 + i * 10, 520, 1); stift("pointercancel", 7, 200, 520, 0); });
  pruefe(await anzahl() === B + 2, "pointercancel nach genug Punkten behaelt den Strich", await anzahl());
  await p.evaluate(() => { for (let i = 0; i <= 10; i++) stift(i ? "pointermove" : "pointerdown", 7, 300, 250 + i * 10, 2); stift("pointercancel", 7, 300, 350, 0); });
  pruefe(await anzahl() === B + 1, "pointercancel im Radierzug beendet ihn sauber (Treffer bleibt weg)", await anzahl());
  await zeichne(linie(100, 560, 300, 560, 20), 1);
  pruefe(await anzahl() === B + 2, "nach pointercancel zeichnet der naechste Zug normal", await anzahl());
  // 5) Diagnose ?stift=log
  await p.goto(BASIS + "/0nedraw.html?stift=log"); await p.waitForFunction(() => document.body.dataset.geladen === "1"); await p.evaluate(HELFER);
  await p.evaluate(() => { stift("pointerdown", 7, 300, 250, 33, 0.7, 5); stift("pointermove", 7, 300, 260, 33); stift("pointermove", 7, 300, 270, 32); hoch(300, 270); });
  const log = await p.textContent(".stiftlog");
  pruefe(/down pen b5 bs33 p0\.70/.test(log) && /bs32/.test(log) && /up pen/.test(log), "?stift=log zeigt pointerType, button, buttons, Druck", log);
  pruefe(await p.locator(".stiftlog").evaluate((el) => getComputedStyle(el).pointerEvents) === "none", "Diagnoseanzeige faengt keine Eingabe");
  pruefe(errs.length === 0, "keine Konsolenfehler", errs);
  await b.close();
  console.log(faelle + " Pruefungen, " + fehler + " Fehler"); process.exit(fehler ? 1 : 0);
})().catch((e) => { console.error("Testlauf abgebrochen: " + (e.stack || e)); process.exit(2); });
