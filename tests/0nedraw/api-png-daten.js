// Test der API z.png() und z.daten() von 0nedraw: ganze Zeichnung unabhaengig vom Bildausschnitt, leere Zeichnung,
// Round-Trip daten -> Cockpit-Format (GET <api>/daten) -> Laden -> identisch.
// Server:  node tests/0nedraw/api-png-daten.js --server PORT [Wurzel des Site-Repos]
// Test:    PLAYWRIGHT_PATH=... node tests/0nedraw/api-png-daten.js URL     (URL = Server + /0nedraw)
// Auf dem Blade: tower skript tests/0nedraw/api-png-daten.js URL --port PORT --ausgabe ORDNER
"use strict";
var http = require("http"), fs = require("fs"), path = require("path");
var fehler = 0;
function pruefe(ok, text, mehr) { if (!ok) { fehler++; console.error("FEHLER: " + text + (mehr !== undefined ? "  " + JSON.stringify(mehr) : "")); } else console.log("ok: " + text + (mehr !== undefined ? "  " + JSON.stringify(mehr) : "")); }

if (process.argv[2] === "--server") {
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
  var URL_ = process.argv[2];
  if (!URL_) { console.error("URL fehlt"); process.exit(2); }

  // In der Seite: PNG-Blob lesen, Spalten/Zeilen mit Tinte (irgendein Kanal > 40) zaehlen
  var LIES_PNG = async function (blob) {
    var bmp = await createImageBitmap(blob), c = document.createElement("canvas");
    c.width = bmp.width; c.height = bmp.height;
    var x = c.getContext("2d"); x.drawImage(bmp, 0, 0);
    var d = x.getImageData(0, 0, c.width, c.height).data, spalten = new Array(c.width).fill(0), zeilen = new Array(c.height).fill(0), n = 0;
    for (var j = 0; j < c.height; j++) for (var i = 0; i < c.width; i++) {
      var o = (j * c.width + i) * 4;
      if (d[o] > 40 || d[o + 1] > 40 || d[o + 2] > 40) { spalten[i]++; zeilen[j]++; n++; }
    }
    return { typ: blob.type, w: c.width, h: c.height, n: n, spalten: spalten, zeilen: zeilen };
  };
  var stricheMaus = async function (p, pts) {
    await p.mouse.move(pts[0][0], pts[0][1]); await p.mouse.down();
    for (var i = 1; i < pts.length; i++) await p.mouse.move(pts[i][0], pts[i][1], { steps: 2 });
    await p.mouse.up();
  };
  var bereich = function (a) { var i0 = a.findIndex(function (v) { return v > 0; }), i1 = a.length - 1 - a.slice().reverse().findIndex(function (v) { return v > 0; }); return [i0, i1]; };

  (async function () {
    var b = await pw.chromium.launch();
    async function neueSeite() {
      var ctx = await b.newContext({ viewport: { width: 800, height: 600 } }), p = await ctx.newPage(); p.fehler = [];
      p.on("pageerror", function (e) { p.fehler.push(e.message); });
      p.on("console", function (m) { if (m.type() === "error") p.fehler.push(m.text()); });
      await p.addInitScript("window.__lies = " + LIES_PNG.toString());
      await p.goto(URL_);
      await p.waitForFunction(function () { return document.body.dataset.geladen === "1"; });
      return p;
    }

    // --- 1. leere Zeichnung ---
    var p = await neueSeite();
    var leer = await p.evaluate(async function () {
      var z = window.Nulldraw.aktiv(); var blob = await z.png(); var i = await window.__lies(blob); var d = await z.daten();
      return { typ: i.typ, w: i.w, h: i.h, n: i.n, d: d };
    });
    pruefe(leer.typ === "image/png" && leer.w === 64 && leer.h === 64 && leer.n === 0, "leer: kleines schwarzes PNG 64x64", { typ: leer.typ, w: leer.w, h: leer.h, tinte: leer.n });
    pruefe(JSON.stringify(leer.d) === '{"striche":[],"objekte":[]}', "leer: daten() = leere Listen", leer.d);

    // --- 2. Strich A in der Mitte, dann hineinzoomen, Strich B woanders: A liegt ausserhalb des Ausschnitts ---
    await stricheMaus(p, [[300, 300], [340, 280], [380, 320], [420, 290]]);
    await p.evaluate(function () { window.__zeichnen.zoome(8, 300, 0); });
    await p.waitForTimeout(300);
    await stricheMaus(p, [[500, 200], [540, 240], [580, 200], [620, 250]]);
    await p.waitForFunction(function () { return window.__zeichnen.ungespeichert() === 0; });
    var ansicht = await p.evaluate(function () { return window.__zeichnen.ansicht(); });
    pruefe(ansicht.length === 2 && ansicht.some(function (e) { return !e.drin; }) && ansicht.some(function (e) { return e.drin; }), "Vorbedingung: ein Objekt im Ausschnitt, eins ausserhalb", ansicht.map(function (e) { return e.drin; }));
    var ink = await p.evaluate(async function () { var i = await window.__lies(await window.Nulldraw.aktiv().png()); return i; });
    var sp = bereich(ink.spalten), ze = bereich(ink.zeilen);
    pruefe(ink.typ === "image/png" && ink.w === 2048 && ink.h === 2048, "png: 2048x2048 image/png", { w: ink.w, h: ink.h });
    pruefe(ink.n > 500, "png: Tinte vorhanden", ink.n);
    // zwei getrennte Gruppen (Luecke > 5 % der Breite) und nichts am Rand abgeschnitten (>= 2 % Rand)
    var luecke = 0, lauf = 0;
    for (var i = sp[0]; i <= sp[1]; i++) { if (ink.spalten[i] === 0) { lauf++; luecke = Math.max(luecke, lauf); } else lauf = 0; }
    pruefe(luecke > 0.05 * ink.w, "png: beide Striche (auch der ausserhalb des Ausschnitts) als getrennte Gruppen", { luecke: luecke });
    pruefe(sp[0] >= 0.02 * ink.w && sp[1] <= 0.98 * ink.w && ze[0] >= 0.02 * ink.h && ze[1] <= 0.98 * ink.h, "png: alles eingepasst mit Rand", { sp: sp, ze: ze });
    pruefe(sp[1] - sp[0] > 0.6 * ink.w || ze[1] - ze[0] > 0.6 * ink.h, "png: Zeichnung fuellt den Rahmen (kein winziger Ausschnitt)", { sp: sp, ze: ze });

    // --- 3. daten(): Format und Round-Trip ueber das Cockpit-Format ---
    var daten = await p.evaluate(function () { return window.Nulldraw.aktiv().daten(); });
    pruefe(daten.striche.length === 2 && daten.objekte.length === 2, "daten: 2 Striche, 2 Objekte", [daten.striche.length, daten.objekte.length]);
    var KEYS = "L,ax,ay,c,id,o,p,t,w,z";
    pruefe(daten.striche.every(function (s) { return Object.keys(s).sort().join() === KEYS && typeof s.ax === "string" && typeof s.ay === "string" && Array.isArray(s.z) && s.z.length === s.p.length / 3; }), "daten: Strichfelder wie GET /api/daten (id,o,L,ax,ay,w,c,p,t,z; ax/ay Text; z je Punkt)");
    pruefe(daten.objekte.every(function (o) { return Object.keys(o).sort().join() === "id,kamera,t" && /^-?\d+,-?\d+,-?\d+,[0-9.e+-]+,[0-9.e+-]+,[0-9.e+-]+$/.test(o.kamera); }), "daten: Objektfelder id,kamera,t; kamera passt zum Server-Muster");
    var ctx2 = await b.newContext({ viewport: { width: 800, height: 600 } }), q = await ctx2.newPage(); q.fehler = [];
    q.on("pageerror", function (e) { q.fehler.push(e.message); });
    q.on("console", function (m) { if (m.type() === "error") q.fehler.push(m.text()); });
    await q.route("**/mockapi/daten", function (r) { r.fulfill({ contentType: "application/json", body: JSON.stringify(daten) }); });
    await q.route("**/mockapi/aendern", function (r) { r.fulfill({ contentType: "application/json", body: "{}" }); });
    await q.addInitScript("window.__lies = " + LIES_PNG.toString());
    await q.goto(URL_);
    await q.waitForFunction(function () { return document.body.dataset.geladen === "1"; });
    var zweit = await q.evaluate(async function () {
      window.Nulldraw.aktiv().unmount();
      var z = window.Nulldraw.mount({ api: "/mockapi", csrf: "x" });
      var d = await z.daten(), i = await window.__lies(await z.png());
      return { d: d, n: i.n, sp: i.spalten };
    });
    pruefe(JSON.stringify(zweit.d) === JSON.stringify(daten), "round-trip: daten -> Cockpit-Format -> laden -> daten identisch");
    pruefe(zweit.n === ink.n && JSON.stringify(zweit.sp) === JSON.stringify(ink.spalten), "round-trip: png der geladenen Zeichnung identisch", { vorher: ink.n, nachher: zweit.n });
    pruefe(p.fehler.length === 0 && q.fehler.length === 0, "keine Konsolenfehler", p.fehler.concat(q.fehler));
    await b.close();
    console.log(fehler ? fehler + " FEHLER" : "alles ok");
    process.exit(fehler ? 1 : 0);
  })().catch(function (e) { console.error("Testabbruch: " + (e && e.stack || e)); process.exit(1); });
}
