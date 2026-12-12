// Tests der 0nedraw-Mathematik (tools/0nedraw/0nedraw-mathe.js). Aufruf: node tests/0nedraw/mathe.js
"use strict";
var M = require("../../tools/0nedraw/0nedraw-mathe.js");
var fehler = 0, faelle = 0;
function pruefe(ok, text) { faelle++; if (!ok) { fehler++; console.error("FEHLER: " + text); } }
function nah(a, b, tol, text) { pruefe(Math.abs(a - b) <= tol, text + ": " + a + " statt " + b + " (Toleranz " + tol + ")"); }
function test(name, f) { try { f(); } catch (e) { fehler++; console.error("FEHLER in " + name + ": " + (e && e.stack || e)); } }

function sammle(c, W, H, st) {
  var s = { kreise: [], polys: [] };
  s.modus = M.strichZeichnen(c, W, H, st, { kreis: function (x, y, r) { s.kreise.push([x, y, r]); }, poly: function (q) { s.polys.push(q); } });
  return s;
}
function drin(s, x, y) {
  for (var i = 0; i < s.kreise.length; i++) { var k = s.kreise[i]; if ((x - k[0]) * (x - k[0]) + (y - k[1]) * (y - k[1]) <= k[2] * k[2]) return true; }
  for (i = 0; i < s.polys.length; i++) {
    var q = s.polys[i], inn = false;
    for (var a = 0, b = q.length - 2; a < q.length; b = a, a += 2) {
      if ((q[a + 1] > y) !== (q[b + 1] > y) && x < (q[b] - q[a]) * (y - q[a + 1]) / (q[b + 1] - q[a + 1]) + q[a]) inn = !inn;
    }
    if (inn) return true;
  }
  return false;
}
var W = 412, H = 900, ZEHN100 = Math.log2(10) * 100;   // 10^100 = 2^332,19...

test("helfer", function () {
  pruefe(M.bitlen(0n) === 0 && M.bitlen(1n) === 1 && M.bitlen(255n) === 8 && M.bitlen(-256n) === 9, "bitlen");
  nah(M.zuZahl(3n << 400n, 401), 1.5, 0, "zuZahl gross");
  nah(M.zuZahl(-5n, -3), -40, 0, "zuZahl negativ");
  nah(M.quotient(1n << 700n, 3n << 700n), 1 / 3, 1e-16, "quotient");
  var n = (1n << 500n) + 12345n, r = M.isqrt(n);
  pruefe(r * r <= n && (r + 1n) * (r + 1n) > n, "isqrt");
});

test("normieren ist exakt", function () {
  var c = M.kamera(0, 5n, -7n, 0.375, 0.625, 300), m0 = M.mitteExakt(c);
  M.zoome(c, Math.pow(2, 50), 0, 0);   // Zoom um die Mitte: Mitte muss bitgenau bleiben
  var m1 = M.mitteExakt(c);
  pruefe((m0.X << BigInt(m1.L - m0.L)) === m1.X && (m0.Y << BigInt(m1.L - m0.L)) === m1.Y, "Mitte nach 2^50-Zoom exakt");
  M.zoome(c, Math.pow(2, -50), 0, 0);
  pruefe(M.gleich(c, M.kamera(0, 5n, -7n, 0.375, 0.625, 300)), "Zoom hin und zurueck bitgleich");
});

test("10^100 hinein, zeichnen, hinaus", function () {
  var c = M.kamera(0, 0n, 0n, 0.3, 0.7, 300), z0 = M.stufe(c);
  // Strich A auf Startebene
  var A = M.strichAnfang(c, -120, 40, 128, 4);
  [[-80, 60], [-20, 30], [40, 80], [100, 20]].forEach(function (p) { M.strichPunkt(c, A, p[0], p[1], 128); });
  var vorher = sammle(c, W, H, A);
  pruefe(vorher.modus === "float" && vorher.kreise.length === 5, "Strich A sichtbar");
  var RAST = 300 / 65536 / 2 + 1e-9; nah(vorher.kreise[0][0], -120, RAST, "A Punkt 0 x"); nah(vorher.kreise[4][1], 20, RAST, "A Punkt 4 y");
  // hinein zoomen, Zeiger bei (37.25, -12.5), in 1,07er-Schritten wie ein Mausrad
  var cur = [37.25, -12.5], schritte = 0, Pz = M.strichAnfang(c, cur[0], cur[1], 128, 1);
  while (M.stufe(c) - z0 < ZEHN100 + 3) { M.zoome(c, 1.07, cur[0], cur[1]); schritte++; }
  pruefe(c.k > 330, "Kameraebene tief: " + c.k);
  // Weltpunkt unter dem Zeiger steht still (bis auf Rasterung 1/65536 Einheit der Startebene, also ~0 bei Tiefe)
  var tiefC = M.kopie(c);
  var B = M.strichAnfang(c, -30, -30, 200, 3), punkte = [[-30, -30], [0, 10], [25, -5], [60, 45]];
  punkte.slice(1).forEach(function (p) { M.strichPunkt(c, B, p[0], p[1], 200); });
  var b1 = sammle(c, W, H, B);
  pruefe(b1.modus === "float", "B in der Tiefe float-Modus: " + b1.modus);
  punkte.forEach(function (p, i) { nah(b1.kreise[i][0], p[0], c.s / 65536 / 2 + 1e-9, "B Punkt " + i + " x"); nah(b1.kreise[i][1], p[1], c.s / 65536 / 2 + 1e-9, "B Punkt " + i + " y"); });
  // Zittern: 1000 Mini-Verschiebungen um 0,01 px, Lage muss linear folgen
  for (var i = 0; i < 1000; i++) M.verschiebe(c, 0.01, -0.01);
  var b2 = sammle(c, W, H, B);
  nah(b2.kreise[0][0], b1.kreise[0][0] + 10, 1e-6, "B nach 1000 x 0,01 px x");
  nah(b2.kreise[0][1], b1.kreise[0][1] - 10, 1e-6, "B nach 1000 x 0,01 px y");
  M.verschiebe(c, -10, 10);
  var b3 = sammle(c, W, H, B);
  nah(b3.kreise[2][0], b1.kreise[2][0], 1e-9, "B zurueck x");
  // Zeigerpunkt der Startebene liegt noch unter dem Zeiger (Abstand in Startpixeln winzig)
  var pz = sammle(c, W, H, M.vorbereiten(Pz));
  pruefe(pz.modus === "bigint", "Startpunkt ist in der Tiefe riesig (BigInt-Modus): " + pz.modus);
  pruefe(drin(pz, cur[0], cur[1]), "Zeigerpunkt bedeckt weiter den Zeiger");
  // hinaus
  for (i = 0; i < schritte; i++) M.zoome(c, 1 / 1.07, cur[0], cur[1]);
  nah(M.stufe(c), z0, 1e-9, "Stufe zurueck");
  var nachher = sammle(c, W, H, A);
  for (i = 0; i < 5; i++) { nah(nachher.kreise[i][0], vorher.kreise[i][0], 1e-6, "A Punkt " + i + " x unveraendert"); nah(nachher.kreise[i][1], vorher.kreise[i][1], 1e-6, "A Punkt " + i + " y unveraendert"); }
  pruefe(sammle(c, W, H, B).modus === "winzig", "B aus der Startsicht unsichtbar klein");
  // wieder hinein per Flug auf B: B muss wieder exakt erscheinen
  var mx2 = 2n * B.ax + BigInt(B.bb[0] + B.bb[2]), my2 = 2n * B.ay + BigInt(B.bb[1] + B.bb[3]);
  var ziel = M.kameraFuer(B.L, mx2, my2, B.ext, W, H, 0.6), f = M.flug(c, ziel, W);
  var letzte = M.stufe(c), maxSprung = 0;
  for (i = 1; i <= 200; i++) {
    var k = f.bei(i / 200), st = M.stufe(k);
    pruefe(isFinite(st) && isFinite(k.fx) && isFinite(k.fy), "Flug endlich bei " + i);
    maxSprung = Math.max(maxSprung, Math.abs(st - letzte)); letzte = st;
  }
  pruefe(maxSprung < 6, "Flug ohne Zoomsprung (max " + maxSprung.toFixed(2) + " Zweierpotenzen je 1/200)");
  var bz = sammle(ziel, W, H, B);
  pruefe(bz.modus === "float", "B am Flugziel sichtbar");
  var bbx = Math.max.apply(null, bz.kreise.map(function (k) { return k[0]; })) - Math.min.apply(null, bz.kreise.map(function (k) { return k[0]; }));
  nah(bbx, 0.6 * W, 1, "B passt auf 60 % der Breite");
  // relative Form identisch zur Zeichnung: Abstand Punkt0-Punkt3 skaliert exakt mit dem Zoomverhaeltnis
  var skal = Math.pow(2, M.stufe(ziel) - M.stufe(tiefC));
  nah(bz.kreise[3][0] - bz.kreise[0][0], (60 - -30) * skal, skal * tiefC.s / 65536 + 1e-9, "Form von B exakt");
});

test("Rand eines Strichs bei 2^60, 2^200, 2^340", function () {
  var c0 = M.kamera(0, 0n, 0n, 0, 0, 256);
  var A = M.strichAnfang(c0, -100, 0, 128, 20);   // Radius 10 px
  M.strichPunkt(c0, A, 100, 0, 128);
  [60, 200, 340].forEach(function (e) {
    var c = M.kopie(c0);
    // in Schritten von 2^30, Zeiger genau auf dem Rand (0, 10)
    var rest = e;
    while (rest > 0) { var s = Math.min(30, rest); M.zoome(c, Math.pow(2, s), 0, 10); rest -= s; }
    var g = sammle(c, W, H, A);
    pruefe(g.modus === (e > 30 ? "bigint" : "float"), "Modus bei 2^" + e + ": " + g.modus);
    pruefe(drin(g, 0, 9.5) && drin(g, -150, 9.5) && drin(g, 150, -400), "innen bedeckt bei 2^" + e);
    pruefe(!drin(g, 0, 10.5) && !drin(g, 150, 10.5) && !drin(g, -150, 400), "aussen frei bei 2^" + e);
  });
});

test("Flug ueber 10^100 bei reinem Zoom und weitem Weg", function () {
  var a = M.kamera(0, 0n, 0n, 0.5, 0.5, 300), b = M.kopie(a);
  M.zoome(b, Math.pow(2, 333), 13, 17);
  [[a, b], [b, a]].forEach(function (ab) {
    var f = M.flug(ab[0], ab[1], W), z = [];
    for (var i = 0; i <= 100; i++) z.push(M.stufe(f.bei(i / 100)));
    pruefe(isFinite(f.weg) && f.weg > 100, "Weglaenge " + f.weg);
    for (i = 1; i <= 100; i++) pruefe(Math.abs(z[i] - z[i - 1]) < 6, "kein Sprung bei " + i);
    nah(z[100], M.stufe(ab[1]), 1e-9, "Endstufe");
  });
  var weit = M.kamera(0, 1n << 400n, -(1n << 399n), 0.1, 0.9, 400), f2 = M.flug(a, weit, W);
  var mitte = f2.bei(0.5);
  pruefe(M.stufe(mitte) < -390, "weiter Weg zoomt zuerst hinaus: " + M.stufe(mitte));
  pruefe(M.gleich(f2.bei(1), weit) && M.gleich(f2.bei(0), a), "Endpunkte exakt");
  // Anfang des Flugs: Mitte bewegt sich am Start nur um Pixel, nicht um Weltweiten
  var k1 = f2.bei(0.002), dx = M.bildX(a, M.mitteExakt(k1).L, M.mitteExakt(k1).X);
  pruefe(Math.abs(dx) < 50, "Start weich: " + dx + " px");
});

test("Text und Gitter", function () {
  var c = M.kamera(-5, 123456789012345678901234567890n, -42n, 0.25, 0.5, 333.5);
  pruefe(M.gleich(M.kameraAusText(M.kameraText(c)), c), "kameraText rundlaufend");
  pruefe(M.kameraAusText("1,2,x,0,0,300") === null && M.kameraAusText("") === null, "kaputter Text abgelehnt");
  var gi = M.gitter(c);
  pruefe(gi.length >= 2 && gi.every(function (e) { return isFinite(e.x0) && e.abstand >= 14; }), "Gitter");
  var t = M.zoomText(M.kamera(0, 0n, 0n, 0, 0, 256));
  pruefe(t.basis === "1x" && t.hoch === "", "Zoomtext 1x: " + JSON.stringify(t));
  var tief = M.kamera(0, 0n, 0n, 0, 0, 256); M.zoome(tief, Math.pow(2, 333), 0, 0);
  pruefe(M.zoomText(tief).hoch === "100", "Zoomtext 10^100: " + JSON.stringify(M.zoomText(tief)));
});

// ---- Objektansicht und Zoom-Knoepfe ------------------------------------------------
function objektStrich(c, id, sx, sy, len, w) {
  var st = M.strichAnfang(c, sx, sy, 128, w || 3);
  M.strichPunkt(c, st, sx + len, sy + len * 0.5, 128);
  st.o = id; return st;
}
test("Rahmen, Ansicht, Ring fuer Kleines, Rand fuer Draussen", function () {
  var c = M.kamera(0, 0n, 0n, 0.5, 0.5, 300), striche = [];
  striche.push(objektStrich(c, "gross", -200, -150, 300, 6));   // ~300 px, gut sichtbar
  striche.push(objektStrich(c, "klein", 150, 120, 4, 1));       // ~5 px
  var weit = M.kopie(c); M.verschiebe(weit, -5000, 0);           // Objekt 5000 px rechts ausserhalb
  striche.push(objektStrich(weit, "draussen", 0, 0, 40, 3));
  var tief = M.kopie(c); M.zoome(tief, Math.pow(2, 200), -100, 50); // Objekt 10^60 kleiner bei (-100, 50)
  striche.push(objektStrich(tief, "tief", 0, 0, 200, 3));
  var R = M.rahmenAlle(striche);
  pruefe(R.size === 4, "4 Rahmen");
  var b = M.objektBild(c, R.get("gross"));
  nah(b.gr, 300 + 6 * M.druckFaktor(128), 2, "Groesse gross");
  var A = M.ansicht(c, R, 1280, 800, 56), byId = {};
  A.forEach(function (e) { byId[e.id] = e; });
  pruefe(byId.gross.drin && !byId.gross.klein, "gross: drin, kein Ring-Klein");
  pruefe(byId.klein.drin && byId.klein.klein, "klein: drin, klein");
  pruefe(byId.tief.drin && byId.tief.klein && byId.tief.gr < 1e-50, "tief: drin, winzig " + byId.tief.gr);
  nah(byId.tief.x, -100, 1e-6, "tief liegt exakt unter dem Zoompunkt x");
  pruefe(!byId.draussen.drin && Math.abs(byId.draussen.rx - (640 - 56)) < 1e-6 && Math.abs(byId.draussen.ry) < 60, "draussen am rechten Rand: " + byId.draussen.rx + "," + byId.draussen.ry);
  pruefe(A[A.length - 1].id === "draussen", "draussen zuletzt");
  // im Objekt drinstecken (Bild ganz im Objekt): fehlt in der Ansicht
  var innen = M.kopie(c); M.zoome(innen, 1000, -50, -75);
  pruefe(!M.ansicht(innen, R, 1280, 800, 56).some(function (e) { return e.id === "gross"; }), "umschliessendes Objekt fehlt");
});
test("randPunkt mit unendlicher Richtung", function () {
  var p = M.randPunkt(-Infinity, 3, 100, 50, 10);
  nah(p[0], -90, 1e-9, "links"); nah(p[1], 0, 1e-9, "mittig");
  p = M.randPunkt(1e308, 1e308, 100, 50, 10);
  nah(p[1], 40, 1e-9, "Ecke y"); nah(p[0], 40, 1e-9, "Ecke x diagonal");
});
test("Plus zoomt auf naechstes Objekt, passt am Ende ein", function () {
  var W2 = 1280, H2 = 800, c = M.kamera(0, 0n, 0n, 0.5, 0.5, 300), striche = [];
  striche.push(objektStrich(c, "nah", 60, 40, 6, 1));
  striche.push(objektStrich(c, "fern", -500, -300, 6, 1));
  var R = M.rahmenAlle(striche);
  pruefe(M.zielWaehlen(c, R, W2, H2) === "nah", "naechstes gewaehlt");
  var z0 = M.stufe(c), schritte = 0, k = c;
  while (schritte < 20) {
    var id = M.zielWaehlen(k, R, W2, H2);
    if (id !== "nah") break;
    k = M.zoomRein(k, R.get("nah"), W2, H2, 4); schritte++;
  }
  var b = M.objektBild(k, R.get("nah"));
  nah(b.x, 0, 1e-6, "Ziel in der Mitte x"); nah(b.y, 0, 1e-6, "Ziel in der Mitte y");
  nah(b.gr, 0.6 * H2, 1e-6, "am Ende eingepasst");
  pruefe(schritte >= 2 && schritte <= 5, "wenige Schritte: " + schritte);
  pruefe(M.stufe(k) > z0, "naeher");
  // ohne Objekt: 2x um die Mitte; raus: 4x
  var leer = M.zoomRein(c, null, W2, H2, 4);
  nah(M.stufe(leer) - z0, 1, 1e-12, "leer: 2x"); nah(M.stufe(M.zoomRaus(c, 4)) - z0, -2, 1e-12, "raus: 4x");
  // in 10^100 Tiefe dasselbe
  var tief = M.kopie(c); M.zoome(tief, Math.pow(2, 333), 0, 0);
  var T = M.rahmenAlle([objektStrich(tief, "t", 30, 30, 8, 1)]);
  var kt = M.zoomRein(tief, T.get("t"), W2, H2, 4), bt = M.objektBild(kt, T.get("t"));
  nah(bt.x, 0, 1e-6, "tief: Mitte"); nah(M.stufe(kt) - M.stufe(tief), 2, 1e-9, "tief: 4x");
  // Flug dorthin endet exakt am Ziel
  var f = M.flug(c, kt, 800);
  pruefe(M.gleich(f.bei(1), kt), "Flugende = Ziel");
});

test("jeder Eingabepunkt bleibt, auch nah beieinander", function () {
  var c = M.kamera(0, 0n, 0n, 0.5, 0.5, 300);
  var st = M.strichAnfang(c, 0, 0, 128, 4);
  [[0.1, 0], [0.1, 0], [0.2, 0.05], [5, 5]].forEach(function (p) { M.strichPunkt(c, st, p[0], p[1], 128); });
  pruefe(st.p.length === 15, "5 Punkte gespeichert: " + st.p.length / 3);
});

test("Kurve: geht durch jeden Punkt, Live-Bild = Endbild, Kreis ohne Ecken", function () {
  var c = M.kamera(0, 0n, 0n, 0.5, 0.5, 300);
  // schneller Kreis, nur 12 Punkte (30 Grad Abstand, Sehnen ~78 px): als Polygon waeren die Ecken 10 px tief
  var R0 = 150, n = 13, pts = [];
  for (var i = 0; i < n; i++) pts.push([R0 * Math.cos(i * Math.PI / 6), R0 * Math.sin(i * Math.PI / 6)]);
  var st = M.strichAnfang(c, pts[0][0], pts[0][1], 128, 4);
  pts.slice(1).forEach(function (p) { M.strichPunkt(c, st, p[0], p[1], 128); });
  var ende = sammle(c, W, H, st);
  // Mittellinie der Vierecke (Mitte der beiden Kanten) liegt nah am echten Kreis 
  var maxAbw = 0, letzteSehne = 0;
  ende.polys.forEach(function (q) {
    var mx = (q[0] + q[6]) / 2, my = (q[1] + q[7]) / 2, w = Math.atan2(my, mx);
    if (w < 0) w += 2 * Math.PI;
    if (w < Math.PI / 3) return;   // die ersten zwei Stuecke (zu wenig Vorgaenger fuer die Tangente) aussen vor
    maxAbw = Math.max(maxAbw, Math.abs(Math.hypot(mx, my) - R0));
  });
  pruefe(maxAbw < 1.5, "Kurve weicht hoechstens 1,5 px vom Kreis ab: " + maxAbw.toFixed(2));
  // Live: dieselben Aufrufe in der Reihenfolge des Zeichnens (fest gemalt + zuletzt das gerade juengste Stueck)
  var X = [], Y = [], Rr = [], live = [];
  var senke = { kreis: function () {}, poly: function (q) { live.push(q); } };
  ende.kreise.forEach(function (k, j) {
    X.push(k[0]); Y.push(k[1]); Rr.push(k[2]);
    if (j >= 1) M.kurvenStueck(X, Y, Rr, j, false, senke);
  });
  pruefe(live.length === ende.polys.length, "Live und Ende gleich viele Flaechen: " + live.length + " / " + ende.polys.length);
  var diff = 0;
  for (i = 0; i < Math.min(live.length, ende.polys.length); i++) for (var j = 0; j < live[i].length; j++) diff = Math.max(diff, Math.abs(live[i][j] - ende.polys[i][j]));
  pruefe(diff < 1e-9, "Live-Bild = Endbild (max Abweichung " + diff + ")");
  // Kurve geht durch die Eingabepunkte: jeder Punkt ist Ecke eines Vierecks-Mittelpunkts
  pts.forEach(function (p, k) {
    var best = 1e9;
    ende.polys.forEach(function (q) { best = Math.min(best, Math.hypot((q[0] + q[6]) / 2 - p[0], (q[1] + q[7]) / 2 - p[1]), Math.hypot((q[2] + q[4]) / 2 - p[0], (q[3] + q[5]) / 2 - p[1])); });
    pruefe(best < 0.01, "Punkt " + k + " liegt auf der Kurve: " + best);
  });
});

test("Halten: Tempo laeuft weich an, beschleunigt, bleibt begrenzt", function () {
  pruefe(M.halteTempo(0) === 0, "Start bei 0");
  var alt = 0, sprung = 0;
  for (var t = 0.005; t < 5; t += 0.005) {
    var v = M.halteTempo(t);
    pruefe(v >= alt - 1e-12, "steigt monoton bei " + t);
    sprung = Math.max(sprung, v - alt); alt = v;
  }
  pruefe(sprung < 0.1, "kein Sprung je 5 ms: " + sprung);
  pruefe(M.halteTempo(0.1) < 1, "am Anfang fein: " + M.halteTempo(0.1));
  nah(M.halteTempo(10), M.HALTE_VMAX, 1e-9, "Hoechsttempo");
});
test("Zoom-Schritt: Stuecke ergeben das Ganze, Ziel wandert zur Mitte", function () {
  var W2 = 1280, H2 = 800, c = M.kamera(0, 0n, 0n, 0.5, 0.5, 300);
  var R = M.rahmenAlle([objektStrich(c, "o", 200, -100, 4, 1)]), r = R.get("o");
  var b0 = M.objektBild(c, r), k = c;
  for (var i = 0; i < 100; i++) k = M.zoomSchritt(k, r, 0.01);
  var g = M.zoomSchritt(c, r, 1), bk = M.objektBild(k, r), bg = M.objektBild(g, r);
  nah(M.stufe(k) - M.stufe(c), 1, 1e-9, "100 x 0,01 = 1 Stufe");
  nah(bk.x, bg.x, 1e-6, "Stuecke = Ganzes x"); nah(bk.y, bg.y, 1e-6, "Stuecke = Ganzes y");
  nah(bk.x, b0.x * Math.pow(2, -0.7), 1e-6, "Ziel ruckt nach Plan zur Mitte");
  pruefe(Math.abs(bk.gr - 2 * b0.gr) < 1e-6, "Ziel doppelt so gross");
  var raus = M.zoomSchritt(c, r, -1);
  nah(M.stufe(raus) - M.stufe(c), -1, 1e-12, "raus 1 Stufe um die Mitte");
  nah(M.objektBild(raus, r).x, b0.x / 2, 1e-6, "raus: um die Bildmitte");
  // Tippen passt ein, wenn das Ziel zu gross wuerde
  var nahC = M.kopie(c); M.zoome(nahC, 0.6 * H2 / b0.gr * 0.9, b0.x, b0.y);
  var tp = M.zoomTippen(nahC, r, 0.6, W2, H2), bt = M.objektBild(tp, r);
  nah(bt.gr, 0.6 * H2, 1e-6, "Tippen passt ein"); nah(bt.x, 0, 1e-6, "eingepasst mittig");
  // in 10^100 Tiefe
  var tief = M.kopie(c); M.zoome(tief, Math.pow(2, 333), 0, 0);
  var T = M.rahmenAlle([objektStrich(tief, "t", 30, 30, 8, 1)]), kt = tief;
  for (i = 0; i < 50; i++) kt = M.zoomSchritt(kt, T.get("t"), 0.02);
  nah(M.stufe(kt) - M.stufe(tief), 1, 1e-9, "tief: 1 Stufe");
  pruefe(Math.abs(M.objektBild(kt, T.get("t")).x) < Math.abs(M.objektBild(tief, T.get("t")).x), "tief: Ziel naeher zur Mitte");
});

test("Detailstufe nur fuer die Anzeige", function () {
  var c = M.kamera(0, 0, 0, 0, 0, 256);
  var st = M.strichAnfang(c, 0, 0, 128, 4);
  for (var i = 1; i <= 400; i++) M.strichPunkt(c, st, i * 0.05, Math.sin(i / 40) * 3, 128);   // 0,05 px Abstand
  var roh = st.p.slice(), kreise = [];
  M.strichZeichnen(c, 800, 600, st, { kreis: function (x, y, r) { kreise.push([x, y]); }, poly: function () {} });
  pruefe(st.p.length === roh.length && st.p.every(function (v, j) { return v === roh[j]; }), "Detailstufe laesst gespeicherte Punkte unberuehrt");
  pruefe(kreise.length < 80, "dichte Punkte werden beim Malen zusammengefasst: " + kreise.length);
  var letzt = kreise[kreise.length - 1];
  nah(letzt[0], 20, 0.01, "letzter Punkt wird immer gemalt");
  var kept = [[0, 0]], gleichLive = true;
  for (var q = 1; q <= 400; q++) { var k = kept[kept.length - 1], xx = q * 0.05, yy = Math.sin(q / 40) * 3; if (M.behalten(k[0], k[1], 4, xx, yy, 4)) kept.push([xx, yy]); }
  pruefe(Math.abs(kept.length - kreise.length) <= 1, "Live-Regel behaelt gleich viele Punkte wie die Basis: " + kept.length + " / " + kreise.length);
  var weit = M.kopie(c); M.zoome(weit, 64, 0, 0); kreise = [];
  M.strichZeichnen(weit, 80000, 60000, st, { kreis: function (x, y) { kreise.push([x, y]); }, poly: function () {} });
  pruefe(kreise.length === 401, "hineingezoomt erscheint jeder Punkt: " + kreise.length);
});

test("Kurve: gemaltes Stueck aendert sich nie, wenn ein Punkt dazukommt (kein Flattern)", function () {
  var c = M.kamera(0, 0n, 0n, 0.5, 0.5, 300);
  var pts = [], i;
  for (i = 0; i < 60; i++) pts.push([i * 3.1 + 7 * Math.sin(i / 3), 40 * Math.sin(i / 9) + (i % 5 === 0 ? 2.3 : 0)]);
  var st = M.strichAnfang(c, pts[0][0], pts[0][1], 128, 4), vorher = null;
  for (i = 1; i < pts.length; i++) {
    M.strichPunkt(c, st, pts[i][0], pts[i][1], 128);
    var jetzt = sammle(c, W, H, st);
    if (vorher) {
      var gleich = true;
      vorher.polys.forEach(function (q, k) { if (JSON.stringify(q) !== JSON.stringify(jetzt.polys[k])) gleich = false; });
      pruefe(gleich && jetzt.polys.length >= vorher.polys.length, "Punkt " + i + ": alle schon gemalten Flaechen unveraendert");
    }
    vorher = jetzt;
  }
});

// ---- Pixel-Radierer: Striche teilen, nie veraendern ----
function linie(c, n, dx) {
  var st = M.strichAnfang(c, 0, 0, 128, 4);
  for (var i = 1; i < n; i++) M.strichPunkt(c, st, i * dx, 0, 128);
  st.id = "a"; st.o = "o"; st.c = "#fff"; st.t = 1; st.z = []; for (i = 0; i < n; i++) st.z.push(i * 10);
  delete st.rx0; delete st.ry0;
  return st;
}
test("radierTreffer: Punkte unter dem Radierer fallen weg, Rest bleibt", function () {
  var c = M.kamera(0, 0n, 0n, 0, 0, 1), st = linie(c, 21, 10);   // x = 0..200 (Bildmitte = 0)
  var t = M.radierTreffer(c, 800, 600, st, 100, 0, 100, 0, 6);
  pruefe(t && t.weg.filter(Boolean).length === 1 && t.weg[10], "genau Punkt 10 weg: " + JSON.stringify(t && t.weg));
  pruefe(M.radierTreffer(c, 800, 600, st, 100, 50, 100, 50, 6) === null, "weit daneben: kein Treffer");
});
test("strichTeilen: zwei Teile, Anker exakt, Eingabepunkte unveraendert", function () {
  var c = M.kamera(0, 0n, 0n, 0, 0, 1), st = linie(c, 21, 10), orig = st.p.slice();
  var weg = []; for (var i = 0; i < 21; i++) weg.push(i === 10);
  var teile = M.strichTeilen(st, weg, []);
  pruefe(teile.length === 2, "zwei Teile");
  pruefe(teile[0].p.length / 3 === 10 && teile[1].p.length / 3 === 10, "je 10 Punkte");
  pruefe(JSON.stringify(st.p) === JSON.stringify(orig), "Original unveraendert");
  var o = 11 * 10 * 256;   // Raster FEIN? nicht raten: Punkt 11 absolut = ax + p[33]
  pruefe(teile[1].ax === st.ax + BigInt(st.p[33]) && teile[1].ay === st.ay + BigInt(st.p[34]), "Anker des 2. Teils = Punkt 11 absolut");
  pruefe(teile[1].p[0] === 0 && teile[1].p[3] === st.p[36] - st.p[33], "relative Punkte");
  pruefe(teile[1].z.length === 10 && teile[1].z[0] === 110, "Zeitstempel mitgeteilt");
  pruefe(teile[0].w === st.w && teile[0].L === st.L && teile[0].bb && teile[1].bb, "Breite, Stufe, bb");
});
test("strichTeilen: Schnitt zwischen Punkten, nichts weg = ein Teil, alles weg = leer", function () {
  var c = M.kamera(0, 0n, 0n, 0, 0, 1), st = linie(c, 5, 10), keine = [false, false, false, false, false];
  pruefe(M.strichTeilen(st, keine, [false, true, false, false]).length === 2, "Schnitt teilt");
  pruefe(M.strichTeilen(st, [true, true, true, true, true], []).length === 0, "alles weg");
  pruefe(M.strichTeilen(st, [false, true, false, true, false], []).length === 3, "Punkte einzeln bleiben als Teile");
});
test("radierTreffer: schneller Strich, Radierer kreuzt nur die Strecke", function () {
  var c = M.kamera(0, 0n, 0n, 0, 0, 1), st = linie(c, 3, 100);   // Punkte bei 0, 100, 200
  var t = M.radierTreffer(c, 800, 600, st, 50, -20, 50, 20, 4);
  pruefe(t && !t.weg.some(Boolean) && t.schnitt[0] && !t.schnitt[1], "Schnitt zwischen Punkt 0 und 1: " + JSON.stringify(t));
});

console.log(JSON.stringify({ faelle: faelle, fehler: fehler }));
process.exit(fehler ? 1 : 0);
