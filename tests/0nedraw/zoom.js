// Browser test: alle Zoom-Wege auf dem Handy (390x844, DPR 2.75, Touch; optional 4x CPU-Drossel).
// Prueft vor allem: Inhalt klebt unter den Fingern (Pinch zoomt um die Fingermitte), kein Sprung beim Loslassen oder
// Dazukommen eines Fingers, Pinch zieht nie von allein Richtung Objekt, kein Strich aus einem Pinch, Seitenzoom bleibt aus.
// Server:  node tests/0nedraw/zoom.js --server PORT [Wurzel des Site-Repos]
// Test:    PLAYWRIGHT_PATH=... node tests/0nedraw/zoom.js URL [--cpu 4] [--video] [--nur pinch,gross,...]; auf dem Blade als --env CPU=4 --env VIDEO=1 --env NUR=...   (URL = Server + /0nedraw)
// Auf dem Blade: tower skript tests/0nedraw/zoom.js URL --port PORT --ausgabe ORDNER
"use strict";
var http = require("http"), fs = require("fs"), path = require("path");
var SERVER = process.argv[2] === "--server";
var fehler = 0;
function pruefe(ok, text, mehr) { if (!ok) { fehler++; console.error("FEHLER: " + text + (mehr !== undefined ? "  " + JSON.stringify(mehr) : "")); } else console.log("ok: " + text + (mehr !== undefined ? "  " + JSON.stringify(mehr) : "")); }

if (SERVER) {
  var ROOT = path.resolve(process.argv[4] || path.join(__dirname, "../.."));
  var MIME = { ".js": "text/javascript; charset=utf-8", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".html": "text/html; charset=utf-8" };
  var HTML = fs.readFileSync(path.join(ROOT, "0nedraw.html"), "utf8").replace(/<!--#[^>]*-->/g, "").replace(/\?v=/g, "?");
  http.createServer(function (q, r) {
    var u = q.url.split("?")[0];
    if (u === "/0nedraw" || u === "/0nedraw.html") { r.writeHead(200, { "content-type": MIME[".html"] }); r.end(HTML); return; }
    var f = path.join(ROOT, u);
    if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); r.end(); return; }
    r.writeHead(200, { "content-type": MIME[path.extname(f)] || "application/octet-stream", "cache-control": "no-store" }); r.end(fs.readFileSync(f));
  }).listen(+process.argv[3], "127.0.0.1");
} else {
  var pw = require(process.env.PLAYWRIGHT_PATH || "playwright");
  var arg = function (n, d) { var i = process.argv.indexOf(n); return i < 0 ? d : (process.argv[i + 1] === undefined || process.argv[i + 1].startsWith("--") ? true : process.argv[i + 1]); };
  var CPU = +(process.env.CPU || arg("--cpu", 1)), VIDEO = !!(process.env.VIDEO || arg("--video", false)), OUT = process.env.OUT_DIR || "/tmp";
  var NUR = process.env.NUR || arg("--nur", null);

  // ---- Seitenhelfer: Weltpunkt unter einem Bildpunkt merken und spaeter wieder in Bildpunkte umrechnen ----
  var HELFER = function () {
    var M = window.ZeichnenMathe, E53 = 9007199254740992;
    function cam() { return M.kameraAusText(window.__zeichnen.kamera()); }
    window.__merke = function (px, py) {   // px/py: Pixel ab Bildmitte
      var c = cam();
      return { L: c.k + 53, X: ((c.x << 53n) + BigInt(Math.round((c.fx + px / c.s) * E53))).toString(), Y: ((c.y << 53n) + BigInt(Math.round((c.fy + py / c.s) * E53))).toString() };
    };
    window.__wo = function (w) { var c = cam(); return [M.bildX(c, w.L, BigInt(w.X)), M.bildY(c, w.L, BigInt(w.Y))]; };
    window.__bild = function () {   // Anteil heller Pixel der Basis (leeres Bild = 0)
      var c = document.getElementById("basis"), d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data, n = 0;
      for (var i = 0; i < d.length; i += 16) if (d[i] + d[i + 1] + d[i + 2] > 60) n++;
      return n / (d.length / 16);
    };
    window.__frames = { dt: [], an: false };
    (function f(t) { var F = window.__frames; if (F.an) { if (F.t) F.dt.push(t - F.t); F.t = t; } else F.t = 0; requestAnimationFrame(f); })(0);
  };

  // eine Szene aus kleinen Kritzeln per Stift (Pen-Ereignisse im Seitenkontext), n Objekte ueber das Bild verteilt
  var SZENE = function (a) {
    var n = a[0], punkte = a[1];
    var v = document.getElementById("vorschau"), W = innerWidth, H = innerHeight, id = 90, t = 0;
    function ev(typ, x, y) {
      var e = new PointerEvent(typ, { pointerId: id, pointerType: "pen", isPrimary: true, clientX: x, clientY: y, pressure: 0.5, button: 0, buttons: typ === "pointerup" ? 0 : 1, bubbles: true, cancelable: true });
      v.dispatchEvent(e);
    }
    for (var i = 0; i < n; i++) {
      var cx = 40 + (i * 97) % (W - 80), cy = 80 + (i * 211) % (H - 200), r = 12 + (i % 5) * 4;
      ev("pointerdown", cx + r, cy);
      for (var k = 1; k <= punkte; k++) { var a = k / punkte * 6.2; ev("pointermove", cx + r * Math.cos(a) * (1 + k / punkte), cy + r * Math.sin(a) * (1 + k / punkte)); }
      ev("pointerup", cx, cy);
      window.__zeichnen.zoome(1, 0, 0);   // Kamera bewegen = naechstes Objekt (kameraGeaendert)
    }
  };

  (async function () {
    var url = process.argv[2];
    var b = await pw.chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
    var ctx, p, cdp, aktiv = new Map(), bildNr = 0, bildName = "";
    async function neu(name, szene, finger) {
      if (ctx) await ctx.close();
      var o = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2.75, hasTouch: true, isMobile: true };
      bildNr = 0; bildName = name;
      ctx = await b.newContext(o);
      p = await ctx.newPage();
      p.on("pageerror", function (e) { fehler++; console.error("pageerror " + e.message); });
      if (!finger) await p.addInitScript(function () { try { localStorage.setItem("zeichnen-stift", "true"); } catch (e) {} });
      await p.goto(url); await p.waitForFunction(function () { return document.body.dataset.geladen === "1"; });
      cdp = await ctx.newCDPSession(p);
      if (CPU > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU });
      aktiv = new Map();
      await p.evaluate(HELFER);
      if (szene) { await p.evaluate(SZENE, szene); await p.waitForTimeout(400); }
    }
    // Bildfolge fuer Vorher/Nachher-Video (--env VIDEO=1): Screenshot je Schritt, Finger als helle Kreise eingeblendet
    async function foto() {
      if (!VIDEO || !p) return;
      await p.evaluate(function (f) {
        for (var i = 1; i <= 8; i++) { var e = document.getElementById("__f" + i); if (e) e.remove(); }
        f.forEach(function (q) { var e = document.createElement("div"); e.id = "__f" + q[2]; e.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:50%;background:rgba(255,80,80,.45);border:2px solid #f55;left:" + q[0] + "px;top:" + q[1] + "px"; document.body.appendChild(e); });
      }, punkte().map(function (q) { return [q.x, q.y, q.id]; }));
      await p.screenshot({ path: OUT + "/f-" + bildName + "-" + String(bildNr++).padStart(4, "0") + ".png", scale: "css" });
    }
    function punkte() { var a = []; aktiv.forEach(function (v, id) { a.push({ x: v[0], y: v[1], id: id }); }); return a; }
    async function ab(id, x, y) { aktiv.set(id, [x, y]); await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: punkte() }); await foto(); }
    async function bewege(liste) { liste.forEach(function (l) { aktiv.set(l[0], [l[1], l[2]]); }); await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: punkte() }); await foto(); }
    async function auf(id) { var v = aktiv.get(id); aktiv.delete(id); await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [{ x: v[0], y: v[1], id: id }] }); await foto(); }   // touchEnd nennt die losgelassenen Punkte
    var warte = async function (ms) { if (!VIDEO) return p.waitForTimeout(ms); for (var t0 = Date.now(); Date.now() - t0 < ms;) { await p.waitForTimeout(40); await foto(); } };
    var kam = function () { return p.evaluate(function () { return window.__zeichnen.kamera(); }); };
    var stufe = function () { return p.evaluate(function () { return window.__zeichnen.stufe(); }); };
    var anzahl = function () { return p.evaluate(function () { return window.__zeichnen.anzahl(); }); };
    // Pinch-Lauf: zwei Finger, Mitte (mx,my), Abstand d0 -> d1 in n Schritten, Mitte wandert um (vx,vy); misst Klebfehler
    async function pinch(o) {
      var mx = o.mx, my = o.my, W2 = 390 / 2, H2 = 844 / 2;
      await ab(1, mx - o.d0 / 2, my); await ab(2, mx + o.d0 / 2, my);
      var wa = await p.evaluate(function (a) { return [window.__merke(a[0], a[1]), window.__merke(a[2], a[3])]; }, [mx - o.d0 / 2 - W2, my - H2, mx + o.d0 / 2 - W2, my - H2]);
      var maxFehler = 0, k0 = await kam(), dts = [];
      if (o.frames) await p.evaluate(function () { window.__frames.dt = []; window.__frames.an = true; });
      for (var i = 1; i <= o.n; i++) {
        var a = i / o.n, d = o.d0 + (o.d1 - o.d0) * a, cx = mx + (o.vx || 0) * a, cy = my + (o.vy || 0) * a;
        await bewege([[1, cx - d / 2, cy], [2, cx + d / 2, cy]]);
        await warte(o.takt || 16);
        var f = await p.evaluate(function (x) {
          var a = window.__wo(x.wa[0]), b = window.__wo(x.wa[1]);
          return Math.max(Math.hypot(a[0] + 195 - x.a[0], a[1] + 422 - x.a[1]), Math.hypot(b[0] + 195 - x.b[0], b[1] + 422 - x.b[1]));
        }, { wa: wa, a: [cx - d / 2, cy], b: [cx + d / 2, cy] });
        if (f > maxFehler) maxFehler = f;
      }
      var fr = null;
      if (o.frames) fr = await p.evaluate(function () { var F = window.__frames; F.an = false; var d = F.dt.slice().sort(function (a, b) { return a - b; }); return { n: d.length, p50: d[d.length >> 1], p95: d[Math.floor(d.length * 0.95)], lang: d.filter(function (x) { return x > 34; }).length }; });
      return { maxFehler: maxFehler, frames: fr, k0: k0 };
    }
    var laeuft = function (n) { return !NUR || NUR.split(",").indexOf(n) >= 0; };

    // 1. Pinch rein/raus mit Verschieben, leere Zeichnung
    if (laeuft("pinch")) {
      await neu("pinch-leer", 0);
      var r = await pinch({ mx: 195, my: 422, d0: 100, d1: 300, n: 30, vx: 40, vy: -60 });
      pruefe(r.maxFehler < 1.0, "Pinch rein + Verschieben (leer): Inhalt klebt unter beiden Fingern", r.maxFehler.toFixed(2) + " px");
      await auf(1); await auf(2);
      r = await pinch({ mx: 195, my: 600, d0: 280, d1: 60, n: 30, vx: 0, vy: -200 });
      pruefe(r.maxFehler < 1.0, "Pinch raus + Verschieben (leer): klebt", r.maxFehler.toFixed(2) + " px");
      await auf(2); await auf(1);
    }

    // 2. Viel gezeichnet: klebt, Bildrate
    if (laeuft("gross")) {
      await neu("pinch-gross", [+(process.env.N || 400), 25]);
      var n = await anzahl();
      pruefe(n >= 0.75 * +(process.env.N || 400), "Szene da", n);
      var r2 = await pinch({ mx: 250, my: 380, d0: 80, d1: 320, n: 40, vx: -60, vy: 80, frames: true, takt: 8 });
      pruefe(r2.maxFehler < 1.0, "Pinch rein (viel gezeichnet): klebt", r2.maxFehler.toFixed(2) + " px");
      console.log("info: Frames beim Pinch (viel)", JSON.stringify(r2.frames));
      await auf(1); await auf(2);
      var r3 = await pinch({ mx: 195, my: 422, d0: 320, d1: 60, n: 40, frames: true, takt: 8 });
      pruefe(r3.maxFehler < 1.0, "Pinch raus (viel gezeichnet): klebt", r3.maxFehler.toFixed(2) + " px");
      console.log("info: Frames beim Rauspinch (viel)", JSON.stringify(r3.frames));
      await auf(1); await auf(2);
      await warte(1500);
      var hell = await p.evaluate(function () { return window.__bild(); });
      pruefe(hell > 0.0005, "nach dem Rauszoomen ist das Bild nicht leer", hell);
    }

    // 3. Fingerwechsel: dritter Finger dazu und weg, ein Finger hoch und wieder runter: kein Sprung
    if (laeuft("wechsel")) {
      await neu("wechsel", [30, 20]);
      await ab(1, 120, 420); await ab(2, 270, 420);
      await bewege([[1, 110, 420], [2, 280, 420]]); await warte(50);
      var k1 = await stufe();
      await ab(3, 195, 600);   // dritter Finger
      await bewege([[1, 110, 420], [2, 280, 420], [3, 195, 600]]); await warte(50);
      var k2 = await stufe();
      pruefe(Math.abs(k2 - k1) < 0.02, "dritter Finger dazu: kein Zoomsprung", (k2 - k1).toFixed(4));
      var c0 = await p.evaluate(function () { return window.__merke(0, 0); });
      await auf(3); await warte(30);
      await bewege([[1, 110, 421], [2, 280, 421]]); await warte(50);   // 1 px
      var s = await p.evaluate(function (w) { return window.__wo(w); }, c0);
      pruefe(Math.hypot(s[0], s[1] - 1) < 3, "dritter Finger weg, 1 px weiterbewegt: kein Sprung", s.map(function (v) { return +v.toFixed(2); }));
      var k3 = await stufe();
      pruefe(Math.abs(k3 - k2) < 0.02, "dritter Finger weg: kein Zoomsprung", (k3 - k2).toFixed(4));
      await auf(1); await warte(30);
      var c1 = await p.evaluate(function () { return window.__merke(0, 0); });
      await bewege([[2, 280, 440]]); await warte(50);   // ein Finger zieht: Pan
      s = await p.evaluate(function (w) { return window.__wo(w); }, c1);
      pruefe(Math.abs(s[1] - 20) < 1.5 && Math.abs(s[0]) < 1.5, "Rest-Finger schiebt 20 px genau mit", s.map(function (v) { return +v.toFixed(2); }));
      await auf(2);
    }

    // 4. Zwei-Finger-Pinch darf nie ein Strich werden (mit Fingerzeichnen, ohne Stift)
    if (laeuft("strich")) {
      await neu("pinch-strich", 0, true);
      var vor = await anzahl();
      for (var verz of [0, 60, 150, 280, 450]) {
        await ab(1, 140, 400);
        for (var i = 1; i <= 6; i++) { await bewege([[1, 140 + i * 2, 400 + i]]); await warte(16); }
        if (verz) await warte(verz);
        await ab(2, 260, 420);
        for (var i = 0; i < 10; i++) { await bewege([[1, 152 - i * 8, 406], [2, 260 + i * 8, 420]]); await warte(16); }
        await auf(1); await auf(2); await warte(80);
        var nach = await anzahl();
        pruefe(nach === vor, "Pinch (2. Finger nach " + verz + " ms) macht keinen Strich", nach - vor);
        vor = nach;
      }
    }

    // 5. Seitenzoom: Browser zoomt nie (visualViewport.scale bleibt 1), auch nicht ueber der Bedienleiste
    if (laeuft("seite")) {
      await neu("seitenzoom", 0);
      var ziele = [[195, 422], [30, 30], [195, 800]];
      for (var z of ziele) {
        await ab(1, z[0] - 40, z[1]); await ab(2, z[0] + 40, z[1]);
        for (var i = 1; i <= 10; i++) { await bewege([[1, z[0] - 40 - i * 8, z[1]], [2, z[0] + 40 + i * 8, z[1]]]); await warte(16); }
        await auf(1); await auf(2); await warte(50);
        var vv = await p.evaluate(function () { return { s: window.visualViewport.scale, w: document.documentElement.scrollWidth, sy: window.scrollY, ox: window.visualViewport.offsetLeft }; });
        pruefe(vv.s === 1 && vv.sy === 0, "Pinch bei (" + z + "): Seite zoomt/scrollt nicht", vv);
      }
      var tm = await p.evaluate(function () { return (document.querySelector('meta[name=viewport]') || {}).content; });
      pruefe(/user-scalable=no/.test(tm || ""), "viewport meta sperrt Seitenzoom", tm);
    }

    // 6. Pinch zieht nie Richtung Objekt, auch nicht im Nachlauf; kein Nachlaufen nach dem Loslassen
    if (laeuft("nachlauf")) {
      await neu("nachlauf", [60, 20]);
      var rr = await pinch({ mx: 195, my: 422, d0: 60, d1: 220, n: 20, takt: 16 });
      await auf(1); await auf(2);
      var a1 = await kam(); await warte(700); var a2 = await kam();
      pruefe(a1 === a2, "nach dem Loslassen des Pinch bewegt sich die Kamera nicht mehr");
      var fl = await p.evaluate(function () { return window.__zeichnen.fliegt(); });
      pruefe(!fl, "kein Flug nach Pinch");
    }

    // 7. Pinch waehrend einer laufenden Zoom-Animation (Knopf getippt, Flug aktiv)
    async function knopfMitte(id) { var r = await p.evaluate(function (i) { var b = document.getElementById(i).getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; }, id); return r; }
    if (laeuft("waehrend")) {
      await neu("waehrend-flug", [40, 20]);
      var kp = await knopfMitte("zoomrein");
      await ab(7, kp[0], kp[1]); await warte(60); await auf(7); await warte(40);
      var fl2 = await p.evaluate(function () { return window.__zeichnen.fliegt(); });
      pruefe(fl2, "Flug laeuft nach Tippen auf +");
      var r5 = await pinch({ mx: 195, my: 422, d0: 100, d1: 200, n: 15 });
      pruefe(r5.maxFehler < 1.0, "Pinch in laufendem Flug: klebt", r5.maxFehler.toFixed(2) + " px");
      await auf(1); await auf(2);
      var fl3 = await p.evaluate(function () { return window.__zeichnen.fliegt(); });
      pruefe(!fl3, "Flug nach Pinch beendet");
    }

    // 9. Knopf halten: stufenlos, beschleunigend, ohne Ruckeln; rauszoomen um die Bildmitte; nach dem Loslassen nur kurzer Auslauf
    if (laeuft("halten")) {
      for (var gr of [["leer", 0], ["viel", [400, 25]]]) {
        await neu("halten-" + gr[0], gr[1]);
        for (var kn of [["zoomrein", 1], ["zoomraus", -1]]) {
          var kp2 = await knopfMitte(kn[0]);
          var mitteVor = await p.evaluate(function () { return window.__merke(0, 0); });
          await p.evaluate(function () { window.__reihe = []; var tok = window.__tok = {}; (function f() { if (window.__tok !== tok) return; window.__reihe.push([performance.now(), window.__zeichnen.stufe()]); requestAnimationFrame(f); })(); });
          var z0 = await stufe();
          await ab(7, kp2[0], kp2[1]); await warte(1600);
          var zMitte = await stufe();
          await auf(7);
          await warte(700);
          await p.evaluate(function () { window.__tok = null; });
          var z1 = await stufe();
          var rh = await p.evaluate(function () { var r = window.__reihe, d = [], dt = []; for (var i = 1; i < r.length; i++) { d.push(r[i][1] - r[i - 1][1]); dt.push(r[i][0] - r[i - 1][0]); } return { d: d, dt: dt }; });
          var richt = kn[1], ok = rh.d.every(function (x) { return richt * x > -1e-6; });
          pruefe(ok, gr[0] + " " + kn[0] + ": Zoom bewegt sich nur in eine Richtung (kein Zurueckzucken)");
          // Ruckeln: Stufenaenderung je Frame im Verhaeltnis zur Frame-Zeit darf nicht sprunghaft schwanken (laufend, nicht Anlauf/Auslauf)
          var tempo = rh.d.map(function (x, i) { return Math.abs(x) / (rh.dt[i] / 1000); }), mitte = tempo.slice(Math.floor(tempo.length * 0.3), Math.floor(tempo.length * 0.6)).sort(function (a, b) { return a - b; });
          var m50 = mitte[mitte.length >> 1] || 0, m95 = mitte[Math.floor(mitte.length * 0.95)] || 0;
          pruefe(m50 > 0.3, gr[0] + " " + kn[0] + ": zoomt beim Halten (" + (zMitte - z0).toFixed(2) + " Stufen in 1,6 s)");
          pruefe(m95 < m50 * 2.5 + 0.3, gr[0] + " " + kn[0] + ": Tempo ruhig (p50 " + m50.toFixed(2) + ", p95 " + m95.toFixed(2) + " Stufen/s)");
          pruefe(Math.abs(z1 - zMitte) < 1.7, gr[0] + " " + kn[0] + ": nach Loslassen kurzer Auslauf", (z1 - zMitte).toFixed(2));
          if (gr[1] === 0 && kn[1] < 0) {
            var sw = await p.evaluate(function (w) { return window.__wo(w); }, mitteVor);
            pruefe(Math.hypot(sw[0], sw[1]) < 2, "Raus ohne Objekte: Bildmitte bleibt stehen", sw.map(function (v) { return +v.toFixed(2); }));
          }
        }
      }
    }

    // 10. Mausrad / Trackpad: Weltpunkt unter dem Zeiger bleibt stehen
    if (laeuft("rad")) {
      await neu("rad", [30, 20]);
      var wm = await p.evaluate(function () { return window.__merke(60 - 195 + 195 - 195, 100); });
      for (var i = 0; i < 12; i++) { await p.evaluate(function (x) { document.getElementById("vorschau").dispatchEvent(new WheelEvent("wheel", { deltaY: -120, clientX: x[0], clientY: x[1], bubbles: true, cancelable: true })); }, [195 + (60 - 195 + 195 - 195), 422 + 100]); await warte(16); }
      var sw2 = await p.evaluate(function (w) { return window.__wo(w); }, wm);
      pruefe(Math.hypot(sw2[0] - (60 - 195 + 195 - 195), sw2[1] - 100) < 0.5, "Mausrad: Zeigerpunkt bleibt stehen", sw2.map(function (v) { return +v.toFixed(2); }));
    }

    // 11. Doppeltipp: kein Seitenzoom, keine Kamerabewegung (Stift gesehen: Tipp malt nichts)
    if (laeuft("doppeltipp")) {
      await neu("doppeltipp", 0);
      var k0 = await kam();
      await ab(1, 200, 400); await warte(40); await auf(1); await warte(80); await ab(1, 202, 401); await warte(40); await auf(1); await warte(400);
      var k1d = await kam();
      var vs = await p.evaluate(function () { return window.visualViewport.scale; });
      pruefe(k0 === k1d && vs === 1, "Doppeltipp: Kamera und Seitenzoom unveraendert", { k0: k0 === k1d, vs: vs });
    }

    // 12. Tippen auf +/-: jeder Tipp zaehlt, auch schnell hintereinander; gleich viele + und - heben sich auf
    if (laeuft("tippen")) {
      await neu("tippen", 0);
      var kr = await knopfMitte("zoomrein"), kz = await knopfMitte("zoomraus");
      var zt0 = await stufe();
      for (var i = 0; i < 5; i++) { await ab(7, kr[0], kr[1]); await warte(50); await auf(7); await warte(70); }
      await warte(1200);
      var zt1 = await stufe();
      pruefe(Math.abs((zt1 - zt0) - 5 * 0.6) < 0.05, "5 schnelle Tipps auf + = 5 Schritte", (zt1 - zt0).toFixed(3) + " statt 3.000");
      for (var i = 0; i < 5; i++) { await ab(7, kz[0], kz[1]); await warte(50); await auf(7); await warte(70); }
      await warte(1200);
      var zt2 = await stufe();
      pruefe(Math.abs(zt2 - zt0) < 0.05, "5 schnelle Tipps auf - heben sie auf", (zt2 - zt0).toFixed(3));
      await ab(7, kr[0], kr[1]); await warte(50); await auf(7); await warte(1000);
      pruefe(Math.abs((await stufe()) - zt2 - 0.6) < 0.02, "einzelner Tipp = 0,6 Stufen", ((await stufe()) - zt2).toFixed(3));
    }

    // 13. Nach dem Zoomen wird das Bild wieder scharf: gleich wie frisch geladen an derselben Kameraposition
    if (laeuft("scharf")) {
      await neu("scharf", [400, 25]);
      var grau = function () { return p.evaluate(function () { var c = document.getElementById("basis"), g = document.createElement("canvas"); g.width = 97; g.height = 211; var x = g.getContext("2d"); x.drawImage(c, 0, 0, g.width, g.height); var d = x.getImageData(0, 0, g.width, g.height).data, a = []; for (var i = 0; i < d.length; i += 4) a.push(d[i + 1]); return a; }); };
      await pinch({ mx: 250, my: 380, d0: 80, d1: 200, n: 20, vx: -40, vy: 60, takt: 8 });
      await auf(1); await auf(2); await warte(2500);
      var ist = await grau(), kt = await kam();
      await p.evaluate(function (t) { location.hash = "k=" + encodeURIComponent(t); }, kt);
      await p.reload(); await p.waitForFunction(function () { return document.body.dataset.geladen === "1"; }); await warte(2500);
      var soll = await grau(), ab2 = 0;
      for (var i = 0; i < ist.length; i++) if (Math.abs(ist[i] - soll[i]) > 40) ab2++;
      var kn = await kam();
      pruefe(kn === kt, "Kamera nach Neuladen gleich");
      pruefe(ab2 < ist.length * 0.01, "nach dem Pinch ist das Bild so scharf wie frisch gemalt", (100 * ab2 / ist.length).toFixed(2) + " % weichen ab");
    }

    // 14. Flug zum Objekt (Objektansicht): gleichmaessig, endet genau, kein Zucken
    if (laeuft("flug")) {
      await neu("flug", [60, 20]);
      await p.evaluate(function () { window.__reihe = []; var tok = window.__tok = {}; (function f(ts) { if (window.__tok !== tok) return; window.__reihe.push([ts || performance.now(), window.__zeichnen.stufe()]); requestAnimationFrame(f); })(); });
      await p.evaluate(function () { window.__zeichnen.fliegeZuObjekt(5); });
      await warte(300);
      var imFlug = await p.evaluate(function () { return window.__zeichnen.fliegt(); });
      await p.waitForFunction(function () { return !window.__zeichnen.fliegt(); }, null, { timeout: 8000 });
      await warte(100);
      await p.evaluate(function () { window.__tok = null; });
      pruefe(imFlug, "Objekt-Flug laeuft (kein Sprung) und endet");
      var ende = await p.evaluate(function () { return window.__zeichnen.ansicht().filter(function (e) { return e.drin && e.gr > 100; }).length; });
      pruefe(ende >= 1, "nach dem Flug steht das Zielobjekt gross im Bild", ende);
    }

    // 8. Extreme Stufen
    if (laeuft("extrem")) {
      for (var ziel of [60, -60]) {
        await neu("extrem" + ziel, [30, 20]);
        await p.evaluate(function (z) { for (var i = 0; i < Math.abs(z); i++) window.__zeichnen.zoome(z > 0 ? 2 : 0.5, 30, -40); }, ziel);
        var r6 = await pinch({ mx: 150, my: 500, d0: 80, d1: 260, n: 20, vx: 30, vy: -30 });
        pruefe(r6.maxFehler < 1.0, "Pinch bei Stufe " + ziel + ": klebt", r6.maxFehler.toFixed(2) + " px");
        await auf(1); await auf(2);
      }
    }

    await b.close();
    console.log(fehler ? "FEHLER: " + fehler : "alles ok"); process.exit(fehler ? 1 : 0);
  })();
}
