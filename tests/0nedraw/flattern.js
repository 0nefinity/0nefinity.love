// Browser test: was einmal auf dem Bildschirm steht, aendert sich beim Zeichnen nie mehr (Tim, 12.12.2026: "da flattert so
// eine Linie rum"). Zeichnet synthetische Striche per Maus, liest nach jedem Ereignis die Live-Ebene und prueft:
// 1. kein Pixel wird je blasser oder wechselt die Deckkraft (monoton), 2. das gespeicherte Bild (Basis nach dem
// Absetzen) entspricht dem Live-Bild bis auf Randpixel.
// Server:  node tests/0nedraw/flattern.js --server PORT [Wurzel des Site-Repos]
// Test:    PLAYWRIGHT_PATH=... node tests/0nedraw/flattern.js URL   (URL = Adresse des Servers + /0nedraw)
// Auf dem Blade: tower skript tests/0nedraw/flattern.js URL --port PORT
"use strict";
var http = require("http"), fs = require("fs"), path = require("path");
var SERVER = process.argv[2] === "--server";
var fehler = 0;
function pruefe(ok, text) { if (!ok) { fehler++; console.error("FEHLER: " + text); } else console.log("ok: " + text); }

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
  var strich = function (t, n) {
    var pts = [];
    for (var i = 0; i <= n; i++) {
      var a = i / n;
      if (t === "kreis") pts.push([200 + 120 * Math.cos(a * 5), 420 + 120 * Math.sin(a * 5)]);
      else if (t === "zittern") pts.push([60 + a * 280, 300 + 60 * Math.sin(a * 9) + ((i * 7919) % 11 - 5) * 0.6]);
      else pts.push([60 + a * 280, 600 + 80 * Math.sin(a * 6)]);
    }
    return pts;
  };
  (async function () {
    var url = process.argv[2];
    var b = await pw.chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
    var ctx, p;
    // Vergleich im Seitenkontext (kein Uebertragen der Pixel): liefert { blasser, wechsel } gegen den Stand des vorigen Aufrufs
    var schritt = function () { return p.evaluate(function () {
      // sichtbar ist die Summe aus Live-Ebene und Vorschau-Ebene (Vorhersage/Spitze); Basis steht darunter
      var c = document.getElementById("live"), n = c.width * c.height, d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      var v = document.getElementById("vorschau").getContext("2d").getImageData(0, 0, c.width, c.height).data;
      var vor = window.__vor, blasser = 0, wechsel = 0, jetzt = new Uint8Array(n);
      for (var i = 0; i < n; i++) {
        jetzt[i] = Math.max(d[4 * i + 3], v[4 * i + 3]);
        if (vor) { if (jetzt[i] < vor[i]) blasser++; else if (vor[i] === 255 && jetzt[i] !== 255) wechsel++; }
      }
      window.__vor = jetzt; return { blasser: blasser, wechsel: wechsel };
    }); };
    for (var art of ["kreis", "zittern", "weich"]) {
      if (ctx) await ctx.close();
      ctx = await b.newContext({ viewport: { width: 400, height: 800 }, deviceScaleFactor: 1 });   // frischer Speicher je Strich
      p = await ctx.newPage();
      p.on("pageerror", function (e) { fehler++; console.error("pageerror " + e.message); });
      await p.goto(url); await p.waitForFunction(function () { return document.body.dataset.geladen === "1"; });
      var pts = strich(art, art === "kreis" ? 40 : 90), blasser = 0, wechsel = 0, k;
      await p.mouse.move(pts[0][0], pts[0][1]); await p.mouse.down();
      for (var i = 1; i < pts.length; i++) {
        await p.mouse.move(pts[i][0], pts[i][1]);
        var r = await schritt(); blasser += r.blasser; wechsel += r.wechsel;
      }
      if (process.env.OUT_DIR) await p.screenshot({ path: process.env.OUT_DIR + "/" + art + "-live.png" });
      await p.mouse.up(); await p.waitForTimeout(300);
      if (process.env.OUT_DIR) await p.screenshot({ path: process.env.OUT_DIR + "/" + art + "-basis.png" });
      var e = await p.evaluate(function () {
        var c = document.getElementById("basis"), d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data, vor = window.__vor, abw = 0, innen = 0;
        for (var i = 0; i < vor.length; i++) {
          if (vor[i] === 255) { innen++; if (d[4 * i + 1] < 150) abw++; }
          else if (vor[i] === 0 && d[4 * i + 1] > 150) abw++;
        }
        return { abw: abw, innen: innen };
      });
      var abw = e.abw, innen = e.innen;
      pruefe(blasser === 0, art + ": kein bereits gemaltes Pixel wird blasser (" + blasser + ")");
      pruefe(wechsel === 0, art + ": volle Pixel wechseln nie (" + wechsel + ")");
      pruefe(innen > 500 && abw <= innen * 0.02, art + ": Basis nach Absetzen = Live-Bild (" + abw + " abweichend von " + innen + " vollen Pixeln)");
    }
    await b.close();
    console.log(fehler ? "FEHLER: " + fehler : "alles ok"); process.exit(fehler ? 1 : 0);
  })();
}
