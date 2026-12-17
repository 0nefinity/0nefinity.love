// Messung: Bildraten beim Zoomen (Pinch rein/raus, +/- halten) mit viel Gezeichnetem, Handy 390x844, DPR 2.75, Touch.
// Server:  node tests/0nedraw/zoom.js --server PORT [Wurzel]     (derselbe wie bei zoom.js)
// Messung: PLAYWRIGHT_PATH=... node tests/0nedraw/zoom-fps.js URL [--cpu 4] [--n 3000] [--max-p95 MS]   (URL = Server + /0nedraw)
// Auf dem Blade: tower skript tests/0nedraw/zoom-fps.js URL --port PORT --ausgabe ORDNER --env CPU=4 --env N=3000
// Ausgabe je Lauf: Frames, fps (aus dem mittleren Frameabstand), p50/p95/max, Anteil Frames > 20 ms. Mit MAXP95 (ms) wird p95 geprueft.
"use strict";
var pw = require(process.env.PLAYWRIGHT_PATH || "playwright");
var arg = function (n, d) { var i = process.argv.indexOf(n); return i < 0 ? d : process.argv[i + 1]; };
var CPU = +(process.env.CPU || arg("--cpu", 1)), N = +(process.env.N || arg("--n", 3000)), MAXP95 = +(process.env.MAXP95 || arg("--max-p95", 0));
var fehler = 0;

var SZENE = function (a) {
  var n = a[0], punkte = a[1], v = document.getElementById("vorschau"), W = innerWidth, H = innerHeight, id = 90;
  function ev(typ, x, y) {
    v.dispatchEvent(new PointerEvent(typ, { pointerId: id, pointerType: "pen", isPrimary: true, clientX: x, clientY: y, pressure: 0.5, button: 0, buttons: typ === "pointerup" ? 0 : 1, bubbles: true, cancelable: true }));
  }
  for (var i = 0; i < n; i++) {
    var cx = 20 + (i * 97) % (W - 40), cy = 60 + (i * 211) % (H - 160), r = 6 + (i % 5) * 3;
    ev("pointerdown", cx + r, cy);
    for (var k = 1; k <= punkte; k++) { var t = k / punkte * 6.2; ev("pointermove", cx + r * Math.cos(t) * (1 + k / punkte), cy + r * Math.sin(t) * (1 + k / punkte)); }
    ev("pointerup", cx, cy);
    if (i % 10 === 9) window.__zeichnen.zoome(1, 0, 0);   // neues Objekt je 10 Striche
  }
};
var FRAMES = function () {
  window.__fr = { dt: [], an: false, t: 0 };
  (function f(t) { var F = window.__fr; if (F.an) { if (F.t) F.dt.push(t - F.t); F.t = t; } else F.t = 0; requestAnimationFrame(f); })(0);
};

(async function () {
  var url = process.argv[2];
  var b = await pw.chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  var ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2.75, hasTouch: true, isMobile: true });
  var p = await ctx.newPage();
  p.on("pageerror", function (e) { fehler++; console.error("pageerror " + e.message); });
  await p.addInitScript(function () { try { localStorage.setItem("zeichnen-stift", "true"); } catch (e) {} });
  await p.goto(url); await p.waitForFunction(function () { return document.body.dataset.geladen === "1"; });
  var cdp = await ctx.newCDPSession(p);
  await p.evaluate(FRAMES); if (process.env.KEINNACH) await p.evaluate(function () { window.__keinNach = true; });
  var tS = Date.now(); await p.evaluate(SZENE, [N, 25]); await p.waitForTimeout(500); console.log("Szene gebaut in", Date.now() - tS, "ms");
  if (CPU > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU });
  console.log("Striche:", await p.evaluate(function () { return window.__zeichnen.anzahl(); }));
  var pts = new Map();
  function tp() { var a = []; pts.forEach(function (v, id) { a.push({ x: v[0], y: v[1], id: id }); }); return a; }
  async function messen(name, lauf) {
    await p.waitForTimeout(800);
    await p.evaluate(function () { window.__fr.dt = []; window.__fr.an = true; });
    if (process.env.PROFIL) { await cdp.send("Profiler.enable"); await cdp.send("Profiler.setSamplingInterval", { interval: 200 }); await cdp.send("Profiler.start"); }
    var tr = null;
    if (process.env.TRACE) { tr = []; cdp.on("Tracing.dataCollected", function (d) { tr.push.apply(tr, d.value); }); await cdp.send("Tracing.start", { categories: "devtools.timeline,gpu,cc,viz,disabled-by-default-devtools.timeline", transferMode: "ReportEvents" }); }
    await lauf();
    if (tr) {
      var fin = new Promise(function (ok) { cdp.once("Tracing.tracingComplete", ok); }); await cdp.send("Tracing.end"); await fin;
      var thr = {}; tr.forEach(function (e) { if (e.ph === "M" && e.name === "thread_name") thr[e.pid + ":" + e.tid] = e.args.name; });
      var agg = {};
      tr.forEach(function (e) { if (e.ph !== "X" || !e.dur) return; var t = thr[e.pid + ":" + e.tid] || "?"; var k = t + " | " + e.name; var a = agg[k] || (agg[k] = { n: 0, ms: 0, max: 0 }); a.n++; a.ms += e.dur / 1000; a.max = Math.max(a.max, e.dur / 1000); });
      console.log("   trace (Thread | Ereignis: Summe ms, n, max ms):");
      Object.keys(agg).sort(function (a, b) { return agg[b].ms - agg[a].ms; }).slice(0, 22).forEach(function (k) { console.log("     " + k + ": " + agg[k].ms.toFixed(0) + " ms, n=" + agg[k].n + ", max " + agg[k].max.toFixed(0)); });
    }
    if (process.env.PROFIL) {
      var pr = (await cdp.send("Profiler.stop")).profile, self = new Map(), byId = new Map();
      pr.nodes.forEach(function (n) { byId.set(n.id, n); });
      var dts = pr.timeDeltas, tot = 0;
      pr.samples.forEach(function (id, i) { var n = byId.get(id), k = n.callFrame.functionName + ":" + n.callFrame.lineNumber; self.set(k, (self.get(k) || 0) + (dts[i] || 0)); tot += dts[i] || 0; });
      console.log("   profil (ms, Selbstzeit):", Array.from(self.entries()).sort(function (a, b) { return b[1] - a[1]; }).slice(0, 8).map(function (e) { return e[0] + "=" + (e[1] / 1000).toFixed(0); }).join("  "));
    }
    await p.waitForTimeout(200);
    var d = await p.evaluate(function () { window.__fr.an = false; return window.__fr.dt; });
    d.sort(function (a, b) { return a - b; });
    var mean = d.reduce(function (s, x) { return s + x; }, 0) / d.length, q = function (x) { return d[Math.min(d.length - 1, Math.floor(d.length * x))]; };
    var r = { frames: d.length, fps: +(1000 / mean).toFixed(1), p50: +q(0.5).toFixed(1), p95: +q(0.95).toFixed(1), max: +d[d.length - 1].toFixed(1), ueber20: +(d.filter(function (x) { return x > 20; }).length / d.length * 100).toFixed(0) + "%" };
    console.log(name, JSON.stringify(r));
    var zb = await p.evaluate(function () { var Z = window.__zb; if (!Z) return null; var l = Z.l.slice().sort(function (a, b) { return a - b; }); window.__zb = null; return { n: l.length, p50: +l[l.length >> 1].toFixed(1), p95: +l[Math.floor(l.length * .95)].toFixed(1), max: +l[l.length - 1].toFixed(1) }; });
    if (zb) console.log("   zeichneBasis ms", JSON.stringify(zb));
    if (MAXP95 && r.p95 > MAXP95) { fehler++; console.error("FEHLER: " + name + " p95 " + r.p95 + " > " + MAXP95); }
    return r;
  }
  async function pinch(d0, d1, mx, my, steps) {
    pts.set(1, [mx - d0 / 2, my]); pts.set(2, [mx + d0 / 2, my]);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: tp() });
    for (var i = 1; i <= steps; i++) {
      var d = d0 + (d1 - d0) * i / steps;
      pts.set(1, [mx - d / 2, my]); pts.set(2, [mx + d / 2, my]);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: tp() });
      await p.waitForTimeout(8);
    }
    for (var id of [1, 2]) { var v = pts.get(id); pts.delete(id); await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [{ x: v[0], y: v[1], id: id }] }); }
  }
  async function halten(knopf, ms) {
    var r = await p.evaluate(function (i) { var q = document.getElementById(i).getBoundingClientRect(); return [q.left + q.width / 2, q.top + q.height / 2]; }, knopf);
    pts.set(7, r); await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: tp() });
    await p.waitForTimeout(ms);
    pts.delete(7); await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [{ x: r[0], y: r[1], id: 7 }] });
  }
  await messen("pinch rein ", function () { return pinch(80, 320, 250, 380, 120); });
  await messen("pinch raus ", function () { return pinch(320, 60, 195, 422, 120); });
  await messen("halten rein", function () { return halten("zoomrein", 2500); });
  await messen("halten raus", function () { return halten("zoomraus", 2500); });
  await b.close();
  process.exit(fehler ? 1 : 0);
})().catch(function (e) { console.error(e); process.exit(2); });
