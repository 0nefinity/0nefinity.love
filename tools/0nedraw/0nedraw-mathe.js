/* 0nedraw: Mathematik des unendlichen Raums (Kamera, exakte Koordinaten, Strich-Geometrie, Flug, Objektansicht).
   Ohne DOM: laeuft im Browser (window.ZeichnenMathe) und in node (tests/0nedraw/mathe.js).
   Kurz: es gibt keine globalen Float-Koordinaten. Jede Lage ist
   eine ganze Zahl (BigInt) auf einer Ebene L, gemeint ist X * 2^-L. Float kommt erst ganz am Ende vor, als
   kleiner Abstand zur Bildmitte in Pixeln. Deshalb gibt es keine Tiefe, ab der etwas zittert. */
(function (wurzel) {
  "use strict";

  var S0 = 256;            // Pixel je Kamera-Einheit: s liegt immer in [S0, 2*S0)
  var LOG2_S0 = 8;
  var FEIN = 16;           // Strichpunkte liegen auf Ebene k+FEIN der Kamera beim Zeichnen (1/65536 Einheit)
  var FEIN_F = 65536;
  var BF = 24;             // Nachkommabits im BigInt-Modus
  var BOX = 4096;          // Geometrie wird auf +-BOX px um die Bildmitte beschnitten (Canvas rechnet intern float32)
  var FLOAT_GRENZE = 1e12; // bis hierhin reicht float64 fuer Bruchteile eines Pixels

  // ---- BigInt-Helfer ---------------------------------------------------------------
  function bitlen(n) {
    if (n < 0n) n = -n;
    if (n === 0n) return 0;
    var h = n.toString(16);
    return (h.length - 1) * 4 + (32 - Math.clz32(parseInt(h[0], 16)));
  }
  function pow2(e) { return Math.pow(2, e); }
  // n * 2^-e als Zahl (n BigInt, e ganze Zahl beliebigen Vorzeichens)
  function zuZahl(n, e) {
    if (n === 0n) return 0;
    var sh = bitlen(n) - 64;
    if (sh > 0) { n = n >> BigInt(sh); e -= sh; }
    var m = Number(n);
    // zweistufig, damit Zwischenwerte nicht vorzeitig unter- oder ueberlaufen
    if (e > 1000) return m * pow2(-1000) * pow2(-(e - 1000));
    if (e < -1000) return m * pow2(1000) * pow2(-(e + 1000));
    return m * pow2(-e);
  }
  // n / d als Zahl
  function quotient(n, d) {
    if (d < 0n) { n = -n; d = -d; }
    var sh = bitlen(d) - 64;
    if (sh > 0) { var S = BigInt(sh); n = n >> S; d = d >> S; }
    return zuZahl(n, 0) / Number(d);
  }
  function isqrt(n) {
    if (n < 2n) return n;
    var x = 1n << BigInt((bitlen(n) >> 1) + 1);
    for (;;) { var y = (x + n / x) >> 1n; if (y >= x) return x; x = y; }
  }
  function shl(n, e) { return e >= 0 ? n << BigInt(e) : n >> BigInt(-e); }
  function log2Big(n) {   // log2 |n|
    if (n < 0n) n = -n;
    var b = bitlen(n);
    if (b <= 53) return Math.log2(Number(n));
    return (b - 53) + Math.log2(Number(n >> BigInt(b - 53)));
  }

  // ---- Kamera ----------------------------------------------------------------------
  // Bildmitte = (x + fx, y + fy) * 2^-k, s = Pixel je Einheit 2^-k. fx, fy in [0, 1).
  function kamera(k, x, y, fx, fy, s) {
    return normiere({ k: k | 0, x: BigInt(x), y: BigInt(y), fx: +fx || 0, fy: +fy || 0, s: +s || S0 });
  }
  function kopie(c) { return { k: c.k, x: c.x, y: c.y, fx: c.fx, fy: c.fy, s: c.s }; }
  function gleich(a, b) { return a.k === b.k && a.x === b.x && a.y === b.y && a.fx === b.fx && a.fy === b.fy && a.s === b.s; }
  function uebertrag(c) {
    var ix = Math.floor(c.fx), iy = Math.floor(c.fy);
    if (ix) { c.x += BigInt(ix); c.fx -= ix; }
    if (iy) { c.y += BigInt(iy); c.fy -= iy; }
  }
  function normiere(c) {
    if (!(c.s > 0) || !isFinite(c.s) || !isFinite(c.fx) || !isFinite(c.fy)) throw new Error("Kamera ungueltig: s=" + c.s + " fx=" + c.fx + " fy=" + c.fy);
    uebertrag(c);
    while (c.s >= 2 * S0) { c.k++; c.s /= 2; c.x <<= 1n; c.y <<= 1n; c.fx *= 2; c.fy *= 2; uebertrag(c); }
    while (c.s < S0) {
      c.k--; c.s *= 2;
      var bx = c.x & 1n, by = c.y & 1n;
      c.x >>= 1n; c.y >>= 1n;
      c.fx = (c.fx + Number(bx)) / 2; c.fy = (c.fy + Number(by)) / 2;
    }
    return c;
  }
  // Inhalt um (dx, dy) Pixel verschieben
  function verschiebe(c, dx, dy) { c.fx -= dx / c.s; c.fy -= dy / c.s; return normiere(c); }
  // um Faktor f zoomen; der Weltpunkt unter (px, py) (Pixel ab Bildmitte) bleibt stehen
  function zoome(c, f, px, py) {
    var ux = px / c.s, uy = py / c.s;
    c.fx += ux - ux / f; c.fy += uy - uy / f; c.s *= f;
    return normiere(c);
  }
  function stufe(c) { return c.k + Math.log2(c.s); }   // log2(Pixel je Welteinheit)

  // exakte Mitte der Kamera auf Ebene k+53
  function mitteExakt(c) {
    return { L: c.k + 53, X: (c.x << 53n) + BigInt(Math.round(c.fx * 9007199254740992)), Y: (c.y << 53n) + BigInt(Math.round(c.fy * 9007199254740992)) };
  }
  // Kamera aus exakter Mitte (Ebene L) und Stufe z
  function kameraAus(L, X, Y, z) {
    var k = Math.floor(z - LOG2_S0), s = pow2(z - k);
    if (s >= 2 * S0) { k++; s /= 2; }
    var e = L - k;
    if (e < 0) { X <<= BigInt(-e); Y <<= BigInt(-e); e = 0; }
    var E = BigInt(e), x = X >> E, y = Y >> E;
    return normiere({ k: k, x: x, y: y, fx: zuZahl(X - (x << E), e), fy: zuZahl(Y - (y << E), e), s: s });
  }

  // Bildposition (Pixel ab Bildmitte) einer exakten Koordinate X auf Ebene L, eine Achse
  function achse(k, cx, cf, s, L, X) {
    var e = L - k;
    var v = e >= 0 ? zuZahl(X - (cx << BigInt(e)), e) : zuZahl((X << BigInt(-e)) - cx, 0);
    return (v - cf) * s;
  }
  function bildX(c, L, X) { return achse(c.k, c.x, c.fx, c.s, L, X); }
  function bildY(c, L, Y) { return achse(c.k, c.y, c.fy, c.s, L, Y); }
  // Rasterwert eines Bildpunkts auf Ebene k+FEIN, relativ zu x<<FEIN (fuer Strichpunkte, Kamera steht still)
  function rasterX(c, sx) { return Math.round((c.fx + sx / c.s) * FEIN_F); }
  function rasterY(c, sy) { return Math.round((c.fy + sy / c.s) * FEIN_F); }

  // ---- Striche ---------------------------------------------------------------------
  // Strich: { L, ax, ay (BigInt), w (Breite in L-Einheiten), p: [x0, y0, d0, x1, y1, d1, ...] ganzzahlig relativ zu (ax, ay),
  //           Druck d in 0..255 }. bb/ext rechnet vorbereiten() einmal aus.
  function druckFaktor(d) { return 0.3 + d * (0.7 / 128); }   // 128 (Maus, Finger) = 1
  function vorbereiten(st) {
    var p = st.p, minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity, dmax = 0;
    for (var i = 0; i < p.length; i += 3) {
      if (p[i] < minx) minx = p[i]; if (p[i] > maxx) maxx = p[i];
      if (p[i + 1] < miny) miny = p[i + 1]; if (p[i + 1] > maxy) maxy = p[i + 1];
      if (p[i + 2] > dmax) dmax = p[i + 2];
    }
    st.bb = [minx, miny, maxx, maxy];
    st.ext = Math.max(maxx - minx, maxy - miny);
    st.rmax = st.w * druckFaktor(dmax) / 2;
    return st;
  }

  // Neuer Strich unter der stehenden Kamera c: Anker = erster Punkt (exakt), weitere Punkte relativ dazu.
  function strichAnfang(c, sx, sy, d, breitePx) {
    var rx = rasterX(c, sx), ry = rasterY(c, sy);
    var st = { L: c.k + FEIN, ax: (c.x << BigInt(FEIN)) + BigInt(rx), ay: (c.y << BigInt(FEIN)) + BigInt(ry),
               w: breitePx / c.s * FEIN_F, p: [0, 0, d], rx0: rx, ry0: ry };
    return vorbereiten(st);
  }
  // Jeder Eingabepunkt wird aufgenommen, auch ein doppelter (Tim, 11.12.2026: "maximale Stiftpunkte natürlich mitschreiben").
  function strichPunkt(c, st, sx, sy, d) {
    var x = rasterX(c, sx) - st.rx0, y = rasterY(c, sy) - st.ry0, p = st.p;
    p.push(x, y, d);
    if (x < st.bb[0]) st.bb[0] = x; if (x > st.bb[2]) st.bb[2] = x;
    if (y < st.bb[1]) st.bb[1] = y; if (y > st.bb[3]) st.bb[3] = y;
    st.ext = Math.max(st.bb[2] - st.bb[0], st.bb[3] - st.bb[1]);
    st.rmax = Math.max(st.rmax, st.w * druckFaktor(d) / 2);
    return true;
  }

  // Ausgabe geht an eine Senke { kreis(x, y, r), poly([x0, y0, x1, y1, ...]) } in Pixeln ab Bildmitte.
  // Liefert den Modus ("unsichtbar", "winzig", "float", "bigint") fuer Tests und Messung.
  function strichZeichnen(c, W, H, st, senke) {
    var L = st.L, g = c.s * pow2(c.k - L);
    var ax = bildX(c, L, st.ax), ay = bildY(c, L, st.ay);
    var bb = st.bb, rm = st.rmax * g;
    var x0 = ax + bb[0] * g - rm, x1 = ax + bb[2] * g + rm, y0 = ay + bb[1] * g - rm, y1 = ay + bb[3] * g + rm;
    var gross = Math.max(Math.abs(x0), Math.abs(x1), Math.abs(y0), Math.abs(y1));
    var rand = 2 + (isFinite(gross) ? gross * 1e-12 : 0);
    var hw = W / 2 + rand, hh = H / 2 + rand;
    if (isFinite(gross) && (x1 < -hw || x0 > hw || y1 < -hh || y0 > hh)) return "unsichtbar";
    if (st.ext * g + 2 * rm < 0.15) return "winzig";
    if (isFinite(gross) && gross < FLOAT_GRENZE) { floatStrich(st, ax, ay, g, gross > BOX, senke); return "float"; }
    return bigStrich(c, st, senke) ? "bigint" : "unsichtbar";
  }

  // Detailstufe nur fuer die Anzeige: Punkte, die im Bild weniger als DETAIL_PX vom zuletzt gemalten liegen und deren
  // Breite sich kaum aendert, fallen beim Malen weg. Die gespeicherten Punkte bleiben unberuehrt (ND-01), der Unterschied
  // liegt unter einem halben Pixel. Der letzte Punkt wird immer gemalt.
  var DETAIL_PX = 0.5, DETAIL_R = 0.25;
  // Dieselbe Regel malt das Live-Bild: ein Punkt zaehlt nur, wenn er weit genug vom zuletzt gemalten liegt.
  function behalten(px, py, pr, x, y, r) {
    var dx = x - px, dy = y - py;
    return dx * dx + dy * dy >= DETAIL_PX * DETAIL_PX || Math.abs(r - pr) >= DETAIL_R;
  }
  function floatStrich(st, ax, ay, g, schneiden, senke) {
    var p = st.p, roh = p.length / 3, hw = st.w * g / 2;
    var X = [], Y = [], R = [], n = 0;
    for (var i = 0; i < roh; i++) {
      var x = ax + p[3 * i] * g, y = ay + p[3 * i + 1] * g, r = hw * druckFaktor(p[3 * i + 2]);
      if (n > 0 && i < roh - 1) {
        if (!behalten(X[n - 1], Y[n - 1], R[n - 1], x, y, r)) continue;
      }
      X.push(x); Y.push(y); R.push(r); n++;
    }
    for (i = 0; i < n; i++) {
      if (schneiden) kreisGeschnitten(X[i], Y[i], R[i], senke); else senke.kreis(X[i], Y[i], R[i]);
      if (i > 0) kurvenStueck(X, Y, R, i, schneiden, senke);
    }
  }

  // Zwischen den Eingabepunkten: Hermite-Kurve, die durch jeden Punkt geht. Die Tangente an einem Punkt entsteht nur aus
  // diesem und den zwei Punkten davor, nie aus einem Folgepunkt. Darum steht ein Stueck fest, sobald sein Endpunkt da ist,
  // und aendert sich danach nie mehr (Tim, 12.12.2026: "da flattert so eine Linie rum"). Das Live-Bild ruft genau diese
  // Funktion mit denselben Punkten, also entsteht der Strich so, wie er bleibt. Stueck i-1 -> i.
  var KURVE_PX = 2, KURVE_MAX = 64;
  function rueckTangente(X, Y, k, l, ex, ey) {
    // Richtung am Punkt k aus den letzten Sehnen (k-1 -> k, k-2 -> k-1), auf Laenge l; ex/ey = Sehne des Stuecks als Rueckfall
    var dx = X[k] - X[k - 1], dy = Y[k] - Y[k - 1], tx = dx, ty = dy;
    if (k >= 2) {
      var ex2 = X[k - 1] - X[k - 2], ey2 = Y[k - 1] - Y[k - 2];
      tx = dx + 0.5 * (dx - ex2); ty = dy + 0.5 * (dy - ey2);
      var tl = Math.sqrt(tx * tx + ty * ty), dl = Math.sqrt(dx * dx + dy * dy);
      // spitze Knicke (>60 Grad zur eigenen Sehne): Sehne nehmen, sonst Schleifen
      if (!(tl > 0) || (tx * dx + ty * dy) / (tl * dl) < 0.5) { tx = dx; ty = dy; }
    }
    var n = Math.sqrt(tx * tx + ty * ty);
    if (!(n > 0)) return [ex, ey];
    return [tx / n * l, ty / n * l];
  }
  function kurvenStueck(X, Y, R, i, schneiden, senke) {
    var a = i - 1, x1 = X[a], y1 = Y[a], x2 = X[i], y2 = Y[i];
    var l = Math.sqrt((x2 - x1) * (x2 - x1) + (y2 - y1) * (y2 - y1));
    if (!(l > 0)) return;
    var m = Math.min(KURVE_MAX, Math.ceil(l / KURVE_PX));
    if (m < 2) { segment(x1, y1, R[a], x2, y2, R[i], schneiden, senke); return; }
    var sx = x2 - x1, sy = y2 - y1;
    var t1 = a >= 1 ? rueckTangente(X, Y, a, l, sx, sy) : [sx, sy];
    var t2 = rueckTangente(X, Y, i, l, sx, sy);
    var t1x = t1[0], t1y = t1[1], t2x = t2[0], t2y = t2[1];
    var qx = new Array(m + 1), qy = new Array(m + 1), qr = new Array(m + 1);
    for (var j = 0; j <= m; j++) {
      var t = j / m, t2_ = t * t, t3 = t2_ * t;
      var h00 = 2 * t3 - 3 * t2_ + 1, h10 = t3 - 2 * t2_ + t, h01 = -2 * t3 + 3 * t2_, h11 = t3 - t2_;
      qx[j] = h00 * x1 + h10 * t1x + h01 * x2 + h11 * t2x;
      qy[j] = h00 * y1 + h10 * t1y + h01 * y2 + h11 * t2y;
      qr[j] = R[a] + (R[i] - R[a]) * t;
    }
    // Normalen an den Gelenken gemittelt: benachbarte Vierecke teilen ihre Kante, die Kontur bleibt dicht
    var nx = new Array(m + 1), ny = new Array(m + 1);
    for (j = 0; j <= m; j++) {
      var u = Math.max(0, j - 1), v = Math.min(m, j + 1), dx = qx[v] - qx[u], dy = qy[v] - qy[u], dl = Math.sqrt(dx * dx + dy * dy);
      if (dl > 0) { nx[j] = -dy / dl; ny[j] = dx / dl; } else { nx[j] = -(y2 - y1) / l; ny[j] = (x2 - x1) / l; }
    }
    // an den Enden die Tangente: benachbarte Stuecke teilen dieselbe Kante, ohne Luecke und ohne Nachbarn zu kennen
    var l1 = Math.sqrt(t1x * t1x + t1y * t1y), l2 = Math.sqrt(t2x * t2x + t2y * t2y);
    if (l1 > 0) { nx[0] = -t1y / l1; ny[0] = t1x / l1; }
    if (l2 > 0) { nx[m] = -t2y / l2; ny[m] = t2x / l2; }
    for (j = 0; j < m; j++) {
      var q = [qx[j] + nx[j] * qr[j], qy[j] + ny[j] * qr[j], qx[j + 1] + nx[j + 1] * qr[j + 1], qy[j + 1] + ny[j + 1] * qr[j + 1],
               qx[j + 1] - nx[j + 1] * qr[j + 1], qy[j + 1] - ny[j + 1] * qr[j + 1], qx[j] - nx[j] * qr[j], qy[j] - ny[j] * qr[j]];
      if (schneiden) { q = boxSchnitt(q); if (q.length < 6) continue; }
      senke.poly(positiv(q));
    }
  }
  function segment(ax, ay, ra, bx, by, rb, schneiden, senke) {
    var dx = bx - ax, dy = by - ay, l = Math.sqrt(dx * dx + dy * dy);
    if (!(l > 0)) return;
    var nx = -dy / l, ny = dx / l;
    var q = [ax + nx * ra, ay + ny * ra, bx + nx * rb, by + ny * rb, bx - nx * rb, by - ny * rb, ax - nx * ra, ay - ny * ra];
    if (schneiden) { q = boxSchnitt(q); if (q.length < 6) return; }
    senke.poly(positiv(q));
  }
  function flaeche(q) {
    var a = 0, n = q.length;
    for (var i = 0; i < n; i += 2) { var j = (i + 2) % n; a += q[i] * q[j + 1] - q[j] * q[i + 1]; }
    return a;
  }
  function positiv(q) {
    if (flaeche(q) >= 0) return q;
    var r = [];
    for (var i = q.length - 2; i >= 0; i -= 2) r.push(q[i], q[i + 1]);
    return r;
  }
  // Sutherland-Hodgman: behaelt n . p <= h
  function halbebene(q, nx, ny, h) {
    var out = [], n = q.length;
    for (var i = 0; i < n; i += 2) {
      var j = (i + 2) % n, ax = q[i], ay = q[i + 1], bx = q[j], by = q[j + 1];
      var da = nx * ax + ny * ay - h, db = nx * bx + ny * by - h;
      if (da <= 0) out.push(ax, ay);
      if ((da < 0 && db > 0) || (da > 0 && db < 0)) { var t = da / (da - db); out.push(ax + (bx - ax) * t, ay + (by - ay) * t); }
    }
    return out;
  }
  function boxSchnitt(q) {
    q = halbebene(q, 1, 0, BOX); if (q.length < 6) return q;
    q = halbebene(q, -1, 0, BOX); if (q.length < 6) return q;
    q = halbebene(q, 0, 1, BOX); if (q.length < 6) return q;
    return halbebene(q, 0, -1, BOX);
  }
  var BOXPOLY = [-BOX, -BOX, BOX, -BOX, BOX, BOX, -BOX, BOX];
  // Kreis mit Mittelpunkt/Radius bis 1e12 px: klein direkt, gross als Sektor-Polygon im Bildausschnitt
  function kreisGeschnitten(x, y, r, senke) {
    if (!(r > 0)) return;
    if (x + r < -BOX || x - r > BOX || y + r < -BOX || y - r > BOX) return;
    if (r <= 2e4 && Math.abs(x) <= 1e5 && Math.abs(y) <= 1e5) { senke.kreis(x, y, r); return; }
    var d = Math.sqrt(x * x + y * y), rho = BOX * Math.SQRT2;
    if (d + rho <= r) { senke.poly(BOXPOLY.slice()); return; }   // ganzer Ausschnitt liegt im Kreis
    if (d - r > rho) return;
    var phi0 = d > 0 ? Math.atan2(-y, -x) : 0;
    var cosv = d > 0 ? (d * d + r * r - rho * rho) / (2 * d * r) : -1;
    var halb = Math.min(Math.PI, Math.acos(Math.max(-1, Math.min(1, cosv))) * 1.05 + 1e-12);
    var schritt = Math.sqrt(0.4 / r), n = Math.max(2, Math.min(4000, Math.ceil(2 * halb / schritt)));
    var q = halb >= Math.PI ? [] : [x, y];
    for (var i = 0; i <= n; i++) { var a = phi0 - halb + 2 * halb * i / n; q.push(x + r * Math.cos(a), y + r * Math.sin(a)); }
    q = boxSchnitt(q);
    if (q.length >= 6) senke.poly(positiv(q));
  }

  // BigInt-Modus: Strich ist riesig (tief hineingezoomt). Rechnet in Einheiten 2^-(k+BF) relativ zur Bildmitte.
  function bigStrich(c, st, senke) {
    var e = c.k + BF - st.L;
    if (e < 20) return false;   // dann waere der Strich nicht riesig; kann nur bei Unsichtbarem auftreten
    var E = BigInt(e), E20 = BigInt(e - 20);
    var ox = (c.x << BigInt(BF)) + BigInt(Math.round(c.fx * pow2(BF))), oy = (c.y << BigInt(BF)) + BigInt(Math.round(c.fy * pow2(BF)));
    var bU = BigInt(Math.ceil(BOX / c.s * pow2(BF))) + 1n;
    var skal = c.s * pow2(-BF);
    var p = st.p, n = p.length / 3, gezeichnet = false;
    var P = new Array(n), R = new Array(n);
    for (var i = 0; i < n; i++) {
      P[i] = [((st.ax + BigInt(p[3 * i])) << E) - ox, ((st.ay + BigInt(p[3 * i + 1])) << E) - oy];
      R[i] = BigInt(Math.round(st.w * druckFaktor(p[3 * i + 2]) / 2 * 1048576)) << E20;
    }
    function zuPx(v) { return zuZahl(v, 0) * skal; }
    function polyPx(q) {
      if (q.length < 3) return;
      var f = [];
      for (var j = 0; j < q.length; j++) f.push(zuPx(q[j][0]), zuPx(q[j][1]));
      senke.poly(positiv(f)); gezeichnet = true;
    }
    function trifft(minx, miny, maxx, maxy) { return !(maxx < -bU || minx > bU || maxy < -bU || miny > bU); }
    for (i = 0; i < n; i++) {
      var A = P[i], ra = R[i];
      if (trifft(A[0] - ra, A[1] - ra, A[0] + ra, A[1] + ra)) bigKreis(A[0], A[1], ra);
      if (i === 0) continue;
      var B = P[i - 1], rb = R[i - 1], rr = ra > rb ? ra : rb;
      var mnx = A[0] < B[0] ? A[0] : B[0], mxx = A[0] > B[0] ? A[0] : B[0], mny = A[1] < B[1] ? A[1] : B[1], mxy = A[1] > B[1] ? A[1] : B[1];
      if (!trifft(mnx - rr, mny - rr, mxx + rr, mxy + rr)) continue;
      var dx = A[0] - B[0], dy = A[1] - B[1], l = isqrt(dx * dx + dy * dy);
      if (l === 0n) continue;
      var nx = -dy, ny = dx;
      var oxb = nx * rb / l, oyb = ny * rb / l, oxa = nx * ra / l, oya = ny * ra / l;
      polyPx(boxSchnittBig([[B[0] + oxb, B[1] + oyb], [A[0] + oxa, A[1] + oya], [A[0] - oxa, A[1] - oya], [B[0] - oxb, B[1] - oyb]], bU));
    }
    function bigKreis(cx, cy, r) {
      var rpx = zuPx(r), dpx = Math.max(Math.abs(zuPx(cx)), Math.abs(zuPx(cy)));
      if (rpx < FLOAT_GRENZE && dpx < FLOAT_GRENZE) { kreisGeschnitten(zuPx(cx), zuPx(cy), rpx, { kreis: senke.kreis, poly: function (q) { senke.poly(q); gezeichnet = true; } }); gezeichnet = true; return; }
      // Radius ueber 1e12 px: Rand ist im Ausschnitt eine Gerade (Abweichung < 1e-6 px). Halbebene p.u >= |c| - r.
      var cl = isqrt(cx * cx + cy * cy), h = cl - r;
      if (cl === 0n) { senke.poly(BOXPOLY.slice()); gezeichnet = true; return; }
      var ux = quotient(cx, cl), uy = quotient(cy, cl), hpx = zuPx(h);
      if (hpx > BOX * Math.SQRT2) return;
      var q = halbebene(BOXPOLY.slice(), -ux, -uy, -hpx);
      if (q.length >= 6) { senke.poly(positiv(q)); gezeichnet = true; }
    }
    return gezeichnet;
  }
  function achsSchnittBig(q, a, vz, B) {   // behaelt vz * p[a] <= B (Ecken als [x, y] BigInt)
    var out = [], n = q.length, o = 1 - a;
    for (var i = 0; i < n; i++) {
      var P = q[i], Q = q[(i + 1) % n];
      var pin = vz * P[a] <= B, qin = vz * Q[a] <= B;
      if (pin) out.push(P);
      if (pin !== qin) {
        var G = vz * B, v = [0n, 0n];
        v[a] = G; v[o] = P[o] + (Q[o] - P[o]) * (G - P[a]) / (Q[a] - P[a]);
        out.push(v);
      }
    }
    return out;
  }
  function boxSchnittBig(q, B) {
    q = achsSchnittBig(q, 0, 1n, B); if (q.length < 3) return q;
    q = achsSchnittBig(q, 0, -1n, B); if (q.length < 3) return q;
    q = achsSchnittBig(q, 1, 1n, B); if (q.length < 3) return q;
    return achsSchnittBig(q, 1, -1n, B);
  }

  // ---- Raster-Punkte (Orientierung im leeren Raum) ---------------------------------
  // Liefert Ebenen [{abstand, alpha, x0, y0}] fuer Punktgitter mit Weltabstand 4^-j; x0/y0 = Bildlage eines Gitterpunkts.
  function gitter(c) {
    var out = [];
    for (var t = -2; t <= 7; t++) {
      if (((c.k + t) % 2 + 2) % 2) continue;        // nur Ebenen mit Weltabstand 4^j, ueberall gleich verankert
      var q = c.s * pow2(-t);
      if (q < 14 || q > 1200) continue;
      var alpha = 0.22 * Math.max(0, Math.min(1, (Math.log2(q) - Math.log2(14)) / 3));
      var phx, phy;
      if (t >= 0) { phx = (c.fx * pow2(t)) % 1; phy = (c.fy * pow2(t)) % 1; }
      else {
        var m = (1n << BigInt(-t)) - 1n, d = pow2(-t);
        phx = (Number(c.x & m) + c.fx) / d; phy = (Number(c.y & m) + c.fy) / d;
      }
      out.push({ abstand: q, alpha: alpha, x0: -phx * q, y0: -phy * q });
    }
    return out;
  }

  // ---- Ziele und Flug --------------------------------------------------------------
  // Kamera, die ein Rechteck (Ebene L, exakte Mitte X/Y in 2^-(L+1), Ausdehnung ext in L-Einheiten) passend zeigt
  function kameraFuer(L, mx2, my2, ext, W, H, anteil) {
    var z = L + Math.log2((anteil || 0.6) * Math.min(W, H) / Math.max(ext, 1));
    return kameraAus(L + 1, mx2, my2, z);
  }
  function lncosh(x) { x = Math.abs(x); return x + Math.log1p(Math.exp(-2 * x)) - Math.LN2; }
  function lnsinh(x) { return x + Math.log1p(-Math.exp(-2 * x)) - Math.LN2; }   // x > 0
  function asinhLog(vz, lnAbs) { return lnAbs > 30 ? vz * (lnAbs + Math.LN2) : vz * Math.asinh(Math.exp(lnAbs)); }

  // Weicher Flug nach van Wijk und Nuij (2003), komplett in Logarithmen, damit 10^100 und mehr gehen.
  // Liefert { dauer (Weglaenge), bei(t in [0,1]) -> Kamera }.
  function flug(von, nach, W) {
    var RHO = Math.SQRT2, R2 = 2, LN2 = Math.LN2;
    var a = mitteExakt(von), b = mitteExakt(nach), M = Math.max(a.L, b.L);
    var ax = shl(a.X, M - a.L), ay = shl(a.Y, M - a.L), bx = shl(b.X, M - b.L), by = shl(b.Y, M - b.L);
    var dX = bx - ax, dY = by - ay;
    var dd = dX * dX + dY * dY;
    var z0 = stufe(von), z1 = stufe(nach), lw = Math.log2(W);
    var lw0 = lw - z0, lw1 = lw - z1;                     // log2 Breite in Welteinheiten
    var ld = dd === 0n ? -Infinity : log2Big(dd) / 2 - M;
    var m = Math.max(lw0, lw1, ld);
    var w0 = pow2(lw0 - m), w1 = pow2(lw1 - m), d = pow2(ld - m);
    var lnw0 = (lw0 - m) * LN2, lnw1 = (lw1 - m) * LN2, lnd = (ld - m) * LN2;
    var reinZoom = !(ld - Math.max(lw0, lw1) > -30);
    var S, r0, r1;
    if (reinZoom) S = Math.abs(lnw1 - lnw0) / RHO;
    else {
      var N0 = w1 * w1 - w0 * w0 + R2 * R2 * d * d, N1 = w1 * w1 - w0 * w0 - R2 * R2 * d * d;
      r0 = -asinhLog(Math.sign(N0) || 1, Math.log(Math.abs(N0)) - Math.log(2 * R2) - lnw0 - lnd);
      r1 = -asinhLog(Math.sign(N1) || 1, Math.log(Math.abs(N1)) - Math.log(2 * R2) - lnw1 - lnd);
      S = (r1 - r0) / RHO;
    }
    function bei(t) {
      if (t <= 0) return kopie(von);
      if (t >= 1) return kopie(nach);
      var s = S * t, lnw, lnf, lnr;   // lnf = ln(u/d) vom Start, lnr = ln((d-u)/d) vom Ziel
      if (reinZoom) {
        lnw = lnw0 + (lnw1 - lnw0) * t; lnf = Math.log(t); lnr = Math.log(1 - t);
      } else {
        lnw = lnw0 + lncosh(r0) - lncosh(RHO * s + r0);
        lnf = lnw0 - Math.log(R2) + lnsinh(RHO * s) - lncosh(RHO * s + r0) - lnd;
        lnr = lnw1 - Math.log(R2) + lnsinh(RHO * (S - s)) - lncosh(RHO * (S - s) - r1) - lnd;
      }
      var z = lw - (lnw / LN2 + m);
      var Lp = Math.max(M, Math.ceil(z) + 80);
      var vonStart = lnf <= lnr, l2 = (vonStart ? lnf : lnr) / LN2;
      var X, Y;
      if (dd === 0n || !isFinite(l2)) { X = shl(ax, Lp - M); Y = shl(ay, Lp - M); if (!vonStart) { X = shl(bx, Lp - M); Y = shl(by, Lp - M); } }
      else {
        var ex = Math.floor(l2) - 52, mant = BigInt(Math.round(pow2(l2 - ex)));
        var sx = shl(dX * mant, ex + Lp - M), sy = shl(dY * mant, ex + Lp - M);
        if (vonStart) { X = shl(ax, Lp - M) + sx; Y = shl(ay, Lp - M) + sy; }
        else { X = shl(bx, Lp - M) - sx; Y = shl(by, Lp - M) - sy; }
      }
      return kameraAus(Lp, X, Y, z);
    }
    return { weg: S, bei: bei };
  }

  // ---- Anzeige der Zoomstufe -------------------------------------------------------
  function zoomText(c) {
    var z = stufe(c) - LOG2_S0, dek = z * Math.LOG10E * Math.LN2;
    if (Math.abs(dek) < 3) { var f = Math.pow(10, dek); return { basis: (f >= 10 ? Math.round(f) : f >= 1 ? Math.round(f * 10) / 10 : Math.round(f * 1000) / 1000).toLocaleString("de-DE") + "x", hoch: "" }; }
    return { basis: "10", hoch: String(Math.round(dek)) };
  }

  // ---- Serialisierung --------------------------------------------------------------
  function kameraText(c) { return [c.k, c.x.toString(), c.y.toString(), c.fx, c.fy, c.s].join(","); }
  function kameraAusText(t) {
    var a = String(t || "").split(",");
    if (a.length !== 6 || !/^-?\d+$/.test(a[0]) || !/^-?\d+$/.test(a[1]) || !/^-?\d+$/.test(a[2])) return null;
    var fx = +a[3], fy = +a[4], s = +a[5];
    if (!isFinite(fx) || !isFinite(fy) || !(s > 0) || !isFinite(s)) return null;
    return kamera(+a[0], BigInt(a[1]), BigInt(a[2]), fx, fy, s);
  }

  // ---- Objektansicht und Zoom-Knoepfe --------------------------------------------
  // Rahmen je Objekt aus seinen Strichen: { L, mx2, my2 (exakte Mitte auf Ebene L+1), ext (L-Einheiten), n }.
  // striche: iterierbar ueber Strich-Objekte mit o (Objekt-id). Ein Objekt entsteht in einer Ansicht, also auf einer Ebene.
  function rahmenAlle(striche) {
    var acc = new Map();
    striche.forEach(function (st) {
      var a = acc.get(st.o);
      if (!a) { a = { erst: st, mnx: Infinity, mny: Infinity, mxx: -Infinity, mxy: -Infinity, n: 0 }; acc.set(st.o, a); }
      if (st.L !== a.erst.L) return;
      var dx = Number(st.ax - a.erst.ax), dy = Number(st.ay - a.erst.ay), r = st.rmax;
      a.mnx = Math.min(a.mnx, dx + st.bb[0] - r); a.mxx = Math.max(a.mxx, dx + st.bb[2] + r);
      a.mny = Math.min(a.mny, dy + st.bb[1] - r); a.mxy = Math.max(a.mxy, dy + st.bb[3] + r);
      a.n++;
    });
    var out = new Map();
    acc.forEach(function (a, id) {
      var fl = function (v) { return BigInt(Math.round(v)); };
      out.set(id, { L: a.erst.L, mx2: 2n * a.erst.ax + fl(a.mnx + a.mxx), my2: 2n * a.erst.ay + fl(a.mny + a.mxy),
                    ext: Math.max(a.mxx - a.mnx, a.mxy - a.mny), n: a.n });
    });
    return out;
  }
  // Gemeinsamer Rahmen aller Objekte (fuer "Alles zeigen"): auf die groebste Ebene umgerechnet, exakte Mitte.
  function rahmenGesamt(rahmen) {
    var Lmin = Infinity;
    rahmen.forEach(function (r) { if (r.L < Lmin) Lmin = r.L; });
    if (!isFinite(Lmin)) return null;
    var mnx = null, mny = null, mxx = null, mxy = null;
    rahmen.forEach(function (r) {
      var d = BigInt(r.L - Lmin), h = BigInt(Math.ceil(r.ext * pow2(Lmin - r.L)));
      var cx = r.mx2 >> d, cy = r.my2 >> d;
      if (mnx === null || cx - h < mnx) mnx = cx - h;
      if (mxx === null || cx + h > mxx) mxx = cx + h;
      if (mny === null || cy - h < mny) mny = cy - h;
      if (mxy === null || cy + h > mxy) mxy = cy + h;
    });
    var ext = Math.max(Number(mxx - mnx), Number(mxy - mny)) / 2;
    return { L: Lmin, mx2: (mnx + mxx) >> 1n, my2: (mny + mxy) >> 1n, ext: ext };
  }
  // Lage eines Objekts im Bild: Mitte (px ab Bildmitte, kann +-Infinity sein) und Groesse (px).
  function objektBild(c, r) {
    var x = bildX(c, r.L + 1, r.mx2), y = bildY(c, r.L + 1, r.my2);
    return { x: x, y: y, gr: r.ext * c.s * pow2(c.k - r.L) };
  }
  // Punkt am Bildrand (Abstand rand) in Richtung (x, y) von der Mitte aus; Richtung darf unendlich lang sein.
  function randPunkt(x, y, hw, hh, rand) {
    var m = Math.max(Math.abs(x), Math.abs(y));
    if (!isFinite(m)) { x = isFinite(x) ? 0 : Math.sign(x); y = isFinite(y) ? 0 : Math.sign(y); }
    else if (m > 0) { x /= m; y /= m; }
    else return [0, 0];
    var bx = hw - rand, by = hh - rand;
    var t = Math.min(x ? bx / Math.abs(x) : Infinity, y ? by / Math.abs(y) : Infinity);
    return [x * t, y * t];
  }
  var KLEIN = 48, PASSEND = 0.6;
  // Objektansicht: welche Objekte wie gezeigt werden. Liefert [{id, x, y, gr, drin, klein, rx, ry}] nach Vorrang sortiert.
  // drin = Mitte im Bild; klein = unter KLEIN px (bekommt Ring + vergroesserte Vorschau). Objekte, die das Bild ganz
  // umschliessen (man ist in ihnen), fehlen. rx/ry = Ankerpunkt (bei Objekten ausserhalb: am Rand).
  function ansicht(c, rahmen, W, H, rand) {
    var hw = W / 2, hh = H / 2, out = [];
    rahmen.forEach(function (r, id) {
      var b = objektBild(c, r);
      if (!(b.gr >= 0)) return;
      var drin = isFinite(b.x) && isFinite(b.y) && Math.abs(b.x) <= hw && Math.abs(b.y) <= hh;
      if (drin && b.gr > 2.2 * Math.max(W, H)) return;
      var e = { id: id, x: b.x, y: b.y, gr: b.gr, drin: drin, klein: b.gr < KLEIN, rx: b.x, ry: b.y };
      if (!drin) { var p = randPunkt(b.x, b.y, hw, hh, rand); e.rx = p[0]; e.ry = p[1]; }
      // Vorrang: drin vor draussen, dann Naehe zur Mitte (draussen: log-Abstand, damit 10^50 px nicht alles schlucken)
      var d = Math.hypot(isFinite(b.x) ? b.x : 1e300, isFinite(b.y) ? b.y : 1e300);
      e.rang = (drin ? 0 : 1e6) + (drin ? d : Math.log2(1 + d));
      out.push(e);
    });
    out.sort(function (a, b) { return a.rang - b.rang; });
    return out;
  }
  // Zoom-Knopf "+": Zielobjekt = naechstes Objekt (Mitte im Bild oder bis 1/4 Bild daneben), das noch kleiner ist als
  // PASSEND der kurzen Bildseite. Liefert die id oder null.
  function zielWaehlen(c, rahmen, W, H) {
    var best = null, bd = Infinity, hw = W * 0.75, hh = H * 0.75, m = Math.min(W, H);
    rahmen.forEach(function (r, id) {
      var b = objektBild(c, r);
      if (!isFinite(b.x) || !isFinite(b.y) || Math.abs(b.x) > hw || Math.abs(b.y) > hh) return;
      if (!(b.gr < PASSEND * m)) return;
      var d = Math.hypot(b.x, b.y);
      if (d < bd) { bd = d; best = id; }
    });
    return best;
  }
  // Kamera nach "+" (faktor 4): Mitte auf das Ziel, um faktor naeher; wuerde das Ziel dabei zu gross, genau eingepasst.
  // Ohne Ziel: halber Faktor um die Bildmitte.
  function zoomRein(c, r, W, H, faktor) {
    faktor = faktor || 4;
    if (!r) { var k = kopie(c); return zoome(k, faktor / 2, 0, 0); }
    var b = objektBild(c, r), m = Math.min(W, H);
    if (b.gr * faktor >= PASSEND * m) return kameraFuer(r.L, r.mx2, r.my2, r.ext, W, H, PASSEND);
    return kameraAus(r.L + 1, r.mx2, r.my2, stufe(c) + Math.log2(faktor));
  }
  function zoomRaus(c, faktor) { var k = kopie(c); return zoome(k, 1 / (faktor || 4), 0, 0); }

  // Zoom-Knopf gedrueckt halten: Tempo in Zoomstufen (log2) je Sekunde nach t Sekunden. Laeuft weich an (quadratisch
  // bis HALTE_V0) und beschleunigt dann weich bis HALTE_VMAX, damit man fein anfangen und weit reisen kann.
  var HALTE_V0 = 1.6, HALTE_VMAX = 7, HALTE_ANLAUF = 0.18, HALTE_BESCHL = 2.4, ZIEHEN = 0.7;
  function glatt(x) { x = Math.max(0, Math.min(1, x)); return x * x * (3 - 2 * x); }
  function halteTempo(t) {
    if (!(t > 0)) return 0;
    var a = Math.min(1, t / HALTE_ANLAUF);
    return HALTE_V0 * a * a + (HALTE_VMAX - HALTE_V0) * glatt((t - HALTE_ANLAUF) / HALTE_BESCHL);
  }
  // Ein Stueck Zoom um d Stufen (d < 0: heraus, um die Bildmitte). Hinein mit Zielobjekt: um das Objekt herum, und das
  // Objekt wandert dabei sanft zur Bildmitte (nach 1/ZIEHEN Stufen halber Weg). Viele kleine Stuecke = ein grosses.
  function zoomSchritt(c, r, d) {
    var k = kopie(c);
    if (!(d > 0) || !r) return zoome(k, pow2(d), 0, 0);
    var b = objektBild(k, r);
    if (!isFinite(b.x) || !isFinite(b.y)) return zoome(k, pow2(d), 0, 0);
    zoome(k, pow2(d), b.x, b.y);
    var a = 1 - pow2(-d * ZIEHEN);
    return verschiebe(k, -b.x * a, -b.y * a);
  }
  // Kurzes Tippen: kleiner Schritt; waechst das Ziel dabei ueber PASSEND, wird es genau eingepasst.
  function zoomTippen(c, r, d, W, H) {
    var k = zoomSchritt(c, r, d);
    if (r && d > 0) {
      var m = PASSEND * Math.min(W, H);
      if (objektBild(c, r).gr < m && objektBild(k, r).gr >= m) return kameraFuer(r.L, r.mx2, r.my2, r.ext, W, H, PASSEND);
    }
    return k;
  }

  // ---- Pixel-Radierer -------------------------------------------------------------
  // Radierspur a-b (Pixel ab Bildmitte, Radius E): welche Punkte des Strichs liegen unter ihr (weg), welche Verbindungen
  // zwischen zwei bleibenden Punkten kreuzt sie (schnitt, Index i = Verbindung i -> i+1). null = nichts getroffen oder
  // Strich nicht im float-Bereich (wie beim Objekt-Radierer). Veraendert den Strich nicht.
  function streckenAbstand(px, py, ax, ay, bx, by) {
    var dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy, t = l ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l)) : 0;
    return Math.hypot(px - ax - t * dx, py - ay - t * dy);
  }
  function streckeStrecke(ax, ay, bx, by, cx, cy, dx, dy) {   // kleinster Abstand zweier Strecken
    function kreuz(ux, uy, vx, vy) { return ux * vy - uy * vx; }
    var d1 = kreuz(bx - ax, by - ay, cx - ax, cy - ay), d2 = kreuz(bx - ax, by - ay, dx - ax, dy - ay);
    var d3 = kreuz(dx - cx, dy - cy, ax - cx, ay - cy), d4 = kreuz(dx - cx, dy - cy, bx - cx, by - cy);
    if (d1 * d2 < 0 && d3 * d4 < 0) return 0;
    return Math.min(streckenAbstand(ax, ay, cx, cy, dx, dy), streckenAbstand(bx, by, cx, cy, dx, dy), streckenAbstand(cx, cy, ax, ay, bx, by), streckenAbstand(dx, dy, ax, ay, bx, by));
  }
  function radierTreffer(c, W, H, st, ax, ay, bx, by, E) {
    var L = st.L, g = c.s * pow2(c.k - L), sx = bildX(c, L, st.ax), sy = bildY(c, L, st.ay), p = st.p, n = p.length / 3;
    var rm = st.rmax * g, bb = st.bb;
    var gross = Math.max(Math.abs(sx), Math.abs(sy), Math.abs(bb[0] * g), Math.abs(bb[2] * g), Math.abs(bb[1] * g), Math.abs(bb[3] * g));
    if (!isFinite(gross) || gross >= FLOAT_GRENZE) return null;
    var pad = E + rm;
    if (Math.max(ax, bx) < sx + bb[0] * g - pad || Math.min(ax, bx) > sx + bb[2] * g + pad ||
        Math.max(ay, by) < sy + bb[1] * g - pad || Math.min(ay, by) > sy + bb[3] * g + pad) return null;
    var hw = st.w * g / 2, weg = new Array(n), schnitt = new Array(Math.max(0, n - 1)), treffer = false, i;
    for (i = 0; i < n; i++) {
      var r = hw * druckFaktor(p[3 * i + 2]);
      weg[i] = streckenAbstand(sx + p[3 * i] * g, sy + p[3 * i + 1] * g, ax, ay, bx, by) <= E + r;
      if (weg[i]) treffer = true;
    }
    for (i = 0; i < n - 1; i++) {
      schnitt[i] = false;
      if (weg[i] || weg[i + 1]) continue;
      var x0 = sx + p[3 * i] * g, y0 = sy + p[3 * i + 1] * g, x1 = sx + p[3 * i + 3] * g, y1 = sy + p[3 * i + 4] * g;
      var tol = E + hw * druckFaktor((p[3 * i + 2] + p[3 * i + 5]) / 2);
      if (streckeStrecke(x0, y0, x1, y1, ax, ay, bx, by) <= tol) { schnitt[i] = true; treffer = true; }
    }
    return treffer ? { weg: weg, schnitt: schnitt } : null;
  }
  // Teilt einen Strich an den markierten Punkten und Verbindungen in neue Striche (ohne id/o/c/t: die setzt der Aufrufer).
  // Jeder Teil behaelt seine Eingabepunkte exakt, nur der Anker rueckt auf seinen ersten Punkt (ganzzahlig, verlustfrei).
  function strichTeilen(st, weg, schnitt) {
    var p = st.p, n = p.length / 3, teile = [], a = -1;
    function schliesse(b) {
      if (a < 0) return;
      var ox = p[3 * a], oy = p[3 * a + 1], q = [], i;
      for (i = a; i <= b; i++) q.push(p[3 * i] - ox, p[3 * i + 1] - oy, p[3 * i + 2]);
      var t = { L: st.L, ax: st.ax + BigInt(ox), ay: st.ay + BigInt(oy), w: st.w, p: q };
      if (st.z) t.z = st.z.slice(a, b + 1);
      teile.push(vorbereiten(t)); a = -1;
    }
    for (var i = 0; i < n; i++) {
      if (weg[i]) { schliesse(i - 1); continue; }
      if (a < 0) a = i;
      if (schnitt && schnitt[i]) schliesse(i);
    }
    schliesse(n - 1);
    return teile;
  }

  var M = {
    radierTreffer: radierTreffer, strichTeilen: strichTeilen,
    halteTempo: halteTempo, zoomSchritt: zoomSchritt, zoomTippen: zoomTippen, HALTE_VMAX: HALTE_VMAX,
    rahmenAlle: rahmenAlle, rahmenGesamt: rahmenGesamt, objektBild: objektBild, randPunkt: randPunkt, ansicht: ansicht, zielWaehlen: zielWaehlen,
    zoomRein: zoomRein, zoomRaus: zoomRaus, KLEIN: KLEIN, PASSEND: PASSEND,
    S0: S0, FEIN: FEIN, BF: BF, BOX: BOX, FLOAT_GRENZE: FLOAT_GRENZE,
    bitlen: bitlen, zuZahl: zuZahl, quotient: quotient, isqrt: isqrt, log2Big: log2Big,
    kamera: kamera, kopie: kopie, gleich: gleich, normiere: normiere, verschiebe: verschiebe, zoome: zoome, stufe: stufe,
    mitteExakt: mitteExakt, kameraAus: kameraAus, bildX: bildX, bildY: bildY, rasterX: rasterX, rasterY: rasterY,
    druckFaktor: druckFaktor, vorbereiten: vorbereiten, strichAnfang: strichAnfang, strichPunkt: strichPunkt, strichZeichnen: strichZeichnen, kurvenStueck: kurvenStueck, behalten: behalten, flaeche: flaeche,
    gitter: gitter, kameraFuer: kameraFuer, flug: flug, zoomText: zoomText, kameraText: kameraText, kameraAusText: kameraAusText
  };
  if (typeof module !== "undefined" && module.exports) module.exports = M; else wurzel.ZeichnenMathe = M;
})(this);
