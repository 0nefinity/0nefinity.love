/* 0nedraw: ein Zeichenraum mit unendlichem Zoom. Eingabe, Darstellung, Speichern, Objektansicht, Zoom-Knoepfe.
   Mathematik in 0nedraw-mathe.js (vorher laden), Aussehen in 0nedraw.css.

   Eigene Seite: nur <body> mit optionalen data-Feldern, 0nedraw startet dann selbst (= Nulldraw.mount mit diesen Werten):
     data-api       Pfad eines Aenderungsprotokolls (GET <api>/daten, POST <api>/aendern); ohne: nur im Browser gespeichert
     data-csrf      Token fuer POST, data-anmelden  Adresse bei 401 (bekommt die eigene Adresse angehaengt)
     data-zurueck   Ziel des Zurueck-Pfeils (ohne: kein Pfeil)
     data-nulldraw="manuell"  kein Selbststart

   API (fuer andere Seiten, z. B. 0necanvas):
     var z = Nulldraw.mount({            alle Felder optional
       api, csrf, anmelden, zurueck,     wie oben
       schliessen: function () {},       zeigt den Pfeil als Knopf, der das aufruft (statt Link auf zurueck)
       speicher: "name",                 eigener Raum im Browserspeicher (IndexedDB) (ohne: derselbe wie die Seite /0nedraw)
       adresse: false,                   Kamera in #k= der Adresse schreiben/lesen (Standard: nur beim Selbststart)
       gast: true                        als Vollflaeche ueber einer fremden Seite (setzt html.nulldraw-gast, faengt Tasten)
     });
     z.on("geladen" | "strich" | "kamera", function (daten) {})   geladen: {anzahl}; strich: {anzahl}; kamera: {kamera}
     z.anzahl(); z.unmount();           unmount baut alles ab (DOM, Listener, Uhren, Animationen); gespeichert ist schon
     z.png()                            Promise<Blob image/png> der GANZEN Zeichnung (unabhaengig vom Bildausschnitt): alle Striche
                                        eingepasst (Rand 5 %), schwarzer Grund, laengste Kante 2048 px, quadratisch, ohne Gitter und
                                        Oberflaeche. Leere Zeichnung: 64x64 px ganz schwarz.
     z.daten()                          Promise<{striche, objekte}> im Format von GET <api>/daten (striche in Zeichenreihenfolge,
                                        je { id, o, L, ax, ay, w, c, p, t, z } mit ax/ay als Text; objekte { id, kamera, t }), also
                                        als Cockpit-Protokoll ablegbar und per api wieder ladbar. Leere Zeichnung: { striche: [], objekte: [] }.
                                        png() und daten() warten, bis die Zeichnung geladen ist (nach 20 s: Fehler).
     z.stiftTaste(an)                   fuer die native Huelle: Stift-Seitentaste gedrueckt (true) / losgelassen (false), wirkt wie
                                        buttons=32 auf Stift (und Rechtsklick-Maus) bis false, hoechstens 2 min ohne neue Meldung
     Adresse ...?stift=log              Diagnose: zeigt jedes Zeiger-/contextmenu-Ereignis mit pointerType, button, buttons, Druck
     Nulldraw.aktiv()                   laufende Instanz oder null (es laeuft hoechstens eine)

   Aufbau dieser Datei: Einstellungen, Oberflaeche, Zustand, Darstellung, Stift/Finger/Maus, Rueckgaengig, Speichern,
   Farbe, Objektansicht, Objektliste, Flug und Zoom-Knoepfe, Start, API. */
(function () {
  "use strict";
  var M = window.ZeichnenMathe;
  var aktiv = null;

  function erzeugen(KONF) {
  KONF = KONF || {};
  var lebt = true, gast = !!KONF.gast, adresse = KONF.adresse === true;
  var PRAEFIX = KONF.speicher ? "0nedraw[" + KONF.speicher + "]:" : "";
  var huelle = null;
  var $ = function (i) { return huelle.querySelector("#" + i); };
  // Alles, was ausserhalb der eigenen Huelle haengt, laeuft ueber diese Sammler, damit unmount es restlos abbaut.
  var lauscher = [], uhren = new Set(), hoerer = {};
  function an(ziel, typ, fn, opt) { ziel.addEventListener(typ, fn, opt); lauscher.push([ziel, typ, fn, opt]); }
  function setTimeout(fn, ms) {
    var id = window.setTimeout(function () { uhren.delete(id); if (lebt) fn(); }, ms);
    uhren.add(id); return id;
  }
  function clearTimeout(id) { uhren.delete(id); window.clearTimeout(id); }
  function requestAnimationFrame(fn) { return window.requestAnimationFrame(function (t) { if (lebt) fn(t); }); }
  function melde(name, daten) {
    (hoerer[name] || []).forEach(function (fn) {
      try { fn(daten); } catch (e) { console.error("0nedraw " + name + "-Hoerer: " + e.message); }
    });
  }
  // Tastenkuerzel greifen, wenn nichts Eigenes den Fokus hat (Seite: body; als Gast: die Huelle)
  function frei(e) { return e.target === document.body || e.target === huelle; }

  // ---- Einstellungen (zum Anpassen auf Zuruf) --------------------------------------
  var FARBEN = ["#e8e6e3", "#8ab4f8", "#81c995", "#fdd663", "#f28b82", "#c58af9"];
  var BREITEN = [1.6, 3.5, 6, 9, 16];   // Bildschirm-Pixel beim Zeichnen; der Strich gehoert der aktuellen Zoomstufe
  var BREITEN_NAMEN = ["Sehr dünn", "Dünn", "Mittel", "Breit", "Sehr breit"];
  var HINTERGRUND = "#000";
  var OBJEKT_PAUSE_MS = 60000;          // nach dieser Pause oder jeder Kamerabewegung beginnt ein neues Objekt
  var MAX_PUNKTE = 1200;                // laengere Striche werden nahtlos geteilt; ein Strich bleibt so unter 45 kB (Server nimmt 60 kB je Anfrage)
  var STAPEL_ZEICHEN = 45000;           // eine Anfrage bleibt unter 64 kB
  var VORSCHAU_PX = 84;                 // vergroesserte Vorschau in der Objektansicht
  var MAX_VORSCHAUEN = 24;
  var TIPP_STUFEN = 0.6;                // kurzes Tippen auf + oder -: 2^0,6 = 1,5x
  var HALTE_MS = 220;                   // laenger gedrueckt = Halten (stufenlos, beschleunigt)
  var AUSLAUF_S = 0.15;                 // nach dem Loslassen gleitet der Zoom so lange weiter (weich abbremsen)

  // ---- Oberflaeche (baut sich selbst, damit jede Seite exakt dieselbe bekommt) -------
  var ICON = {
    zurueck: '<path d="M15 5l-7 7 7 7"/>',
    // Pfeile wie im Editor (tools/editor.js, LINES.undo/redo): gleiche Pfade, damit ueberall dasselbe Zeichen steht
    rueck: '<path d="M9 15L4 10l5-5M4 10h10a5 5 0 0 1 0 10h-4"/>',
    vor: '<path d="M15 15l5-5-5-5M20 10H10a5 5 0 0 0 0 10h4"/>',
    objekte: '<circle cx="7" cy="7" r="3"/><circle cx="17.5" cy="6.5" r="1.5"/><circle cx="16" cy="16" r="4.5"/><circle cx="6" cy="17.5" r="1"/>',
    liste: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r=".6"/><circle cx="4.5" cy="12" r=".6"/><circle cx="4.5" cy="18" r=".6"/>',
    zu: '<path d="M6 6l12 12M18 6L6 18"/>',
    menue: '<circle cx="12" cy="5" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="12" cy="19" r="1.3"/>',
    radierer: '<path d="M8.5 19.5h11"/><path d="M4.6 14.8l9.2-9.2a2 2 0 0 1 2.8 0l2.8 2.8a2 2 0 0 1 0 2.8l-8.3 8.3H8.5l-3.9-3.9a.6.6 0 0 1 0-.8z"/><path d="M9.5 9.9l5.6 5.6"/>',
    // Radierer klein oben rechts, darunter was er nimmt: ein ganzer Strich (Objekt) oder nur Punkte daraus (Pixel)
    radierObjekt: '<path d="M12.6 11.2l5.3-5.3a1.4 1.4 0 0 1 2 0l1.6 1.6a1.4 1.4 0 0 1 0 2l-4.7 4.7h-2.4l-1.8-1.8a.8.8 0 0 1 0-1.2z"/><path d="M2.5 20c2.2-2.6 4.2-2.6 6.2 0s4.2 2.6 6.2 0"/>',
    radierPixel: '<path d="M12.6 11.2l5.3-5.3a1.4 1.4 0 0 1 2 0l1.6 1.6a1.4 1.4 0 0 1 0 2l-4.7 4.7h-2.4l-1.8-1.8a.8.8 0 0 1 0-1.2z"/><path d="M2.5 20h.01M6 18.4h.01M9.5 20h.01M13 21.4h.01" stroke-width="2.6"/>',
    rein: '<path d="M12 5v14M5 12h14"/>',
    raus: '<path d="M5 12h14"/>'
  };
  function svg(name) { return '<svg viewBox="0 0 24 24" aria-hidden="true">' + ICON[name] + "</svg>"; }
  function knopfHtml(id, label, icon, extra) {
    return '<button class="knopf" id="' + id + '" type="button" aria-label="' + label + '"' + (extra || "") + ">" + svg(icon) + "</button>";
  }
  function oberflaeche() {
    var z = KONF.schliessen ? '<button class="knopf" id="zurueck" type="button" aria-label="Zurück">' + svg("zurueck") + "</button>"
          : KONF.zurueck ? '<a class="knopf" id="zurueck" href="' + encodeURI(KONF.zurueck) + '" aria-label="Zurück">' + svg("zurueck") + "</a>" : "";
    var html =
      '<canvas id="basis"></canvas><canvas id="live"></canvas><canvas id="vorschau"></canvas>' +
      '<div class="uebersicht" id="uebersicht" hidden><svg class="faeden" id="faeden" aria-hidden="true"></svg></div>' +
      '<div class="leiste" id="leiste">' + z +
        '<button class="knopf" id="farbe" type="button" aria-label="Farbe und Breite" aria-expanded="false"><span class="farbpunkt" id="farbpunkt"></span></button>' +
        '<button class="knopf" id="breite" type="button" aria-label="Breite" aria-expanded="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path id="breitelinie" d="M5 12h14"/></svg></button>' +
        knopfHtml("radierer", "Radierer", "radierer", ' aria-pressed="false"') + knopfHtml("rueck", "Rückgängig", "rueck", ' disabled title="Rückgängig (Strg+Z)"') + knopfHtml("vor", "Wiederholen", "vor", ' disabled title="Wiederholen (Strg+Umschalt+Z)"') +
        knopfHtml("objekteknopf", "Objekte", "objekte", ' aria-expanded="false"') + knopfHtml("menueknopf", "Menü", "menue", ' aria-expanded="false" aria-haspopup="menu"') +
      "</div>" +
      '<div class="zoomknoepfe" id="zoomknoepfe">' + knopfHtml("zoomrein", "Hineinzoomen", "rein") + '<span class="zoom" id="zoom" aria-live="off"><span id="zoombasis">1x</span><sup id="zoomhoch"></sup></span>' + knopfHtml("zoomraus", "Herauszoomen", "raus") + "</div>" +
      '<button class="knopf schwebe" id="liste" type="button" aria-label="Objektliste" aria-expanded="false" hidden>' + svg("liste") + "</button>" +
      '<div class="pop" id="palette" hidden></div>' +
      '<div class="pop breiten" id="breiten" role="menu" aria-label="Breite" hidden></div>' +
      '<div class="pop radierart" id="radierart" role="menu" aria-label="Radierer" hidden>' +
        '<button class="segment" id="radierobjekt" type="button" role="menuitemradio" aria-label="Radierer: ganze Striche">' + svg("radierObjekt") + '<span>Objekt</span></button>' +
        '<button class="segment" id="radierpixel" type="button" role="menuitemradio" aria-label="Radierer: Pixel">' + svg("radierPixel") + '<span>Pixel</span></button></div>' +
      '<div class="pop menue" id="menue" role="menu" aria-label="Menü" hidden></div>' +
      '<aside class="objekte" id="objekte" hidden aria-label="Objekte"><div class="objektkopf"><span>Objekte</span>' +
        knopfHtml("objektezu", "Objekte schließen", "zu") + '</div><div class="objektliste" id="objektliste"></div></aside>' +
      '<div class="meldung" id="meldung" role="status" hidden><span id="meldungtext"></span><button type="button" id="meldungknopf"></button></div>' +
      '<div class="mess" id="mess" hidden></div>';
    huelle = document.createElement("div");
    huelle.className = "nulldraw"; huelle.innerHTML = html;
    if (gast) { huelle.tabIndex = -1; document.documentElement.classList.add("nulldraw-gast"); }
    document.body.appendChild(huelle);
    // Stift-Seitentaste gedrueckt: Browser oder Geraet (Samsung S Pen) starten sonst Kontextmenue, Textmarkierung oder Ziehen
    // ausserhalb der Zeichenflaeche (Leiste, Huelle) und nehmen dem Zug die Taste weg.
    ["contextmenu", "selectstart", "dragstart"].forEach(function (t) { huelle.addEventListener(t, function (e) { e.preventDefault(); }); });
    if (KONF.schliessen) $("zurueck").addEventListener("click", function () { KONF.schliessen(); });
    if (gast) huelle.focus({ preventScroll: true });
  }
  oberflaeche();

  // ---- Zustand ---------------------------------------------------------------------
  var basis = $("basis"), live = $("live"), vorschau = $("vorschau");
  var cb = basis.getContext("2d", { alpha: false });
  var cl = live.getContext("2d", { desynchronized: true });
  var cv = vorschau.getContext("2d", { desynchronized: true });
  var W = 0, H = 0, DPR = 1;
  var cam = startKamera(), kamStand = 0;
  var striche = new Map();              // id -> Strich (Reihenfolge = Zeichenreihenfolge)
  var objekte = new Map();              // id -> { id, kamera, t }
  var stricheStand = 0, rahmenCache = null, rahmenCacheStand = -1;
  var rueck = [], vor = [];
  var einst = lesenLokal("zeichnen-einstellung", { farbe: FARBEN[0], breite: 1 });
  // frueher drei Breiten (einst.breite 0..2), jetzt fuenf Stufen: die alte Wahl bleibt dieselbe Breite
  if (!(einst.stufe >= 0 && einst.stufe < BREITEN.length)) einst.stufe = [0, 1, 3][einst.breite] != null ? [0, 1, 3][einst.breite] : 1;
  var aktObjekt = null;                 // { id, kamStand, zuletzt }
  var geplant = false, flugAktiv = null;
  var messen = /[?&]mess\b/.test(location.search);
  var stiftLogEl = null, stiftLogZeilen = [], stiftLogLetzt = "";
  // Diagnose der Stift-Taste (Adresse ...?stift=log): zeigt jedes Zeiger-/contextmenu-Ereignis mit pointerType, button,
  // buttons und Druck; Bewegungen nur, wenn sich button/buttons aendern. Fuer Messungen am Geraet, ohne Auswirkung sonst.
  function stiftLog(art, text) {
    if (!stiftLogEl) return;
    var z = (performance.now() / 1000).toFixed(2) + " " + art + " " + text;
    if (art === "move" && text === stiftLogLetzt) return;
    if (art === "move") stiftLogLetzt = text; else stiftLogLetzt = "";
    stiftLogZeilen.push(z); if (stiftLogZeilen.length > 16) stiftLogZeilen.shift();
    stiftLogEl.textContent = stiftLogKopf + "\n" + stiftLogZeilen.join("\n");
  }
  var stiftLogKopf = "stift=log  moves ohne Aenderung nicht gezeigt";
  var latenz = { handler: [], frame: [] };

  function lesenLokal(k, standard) {
    try { var v = JSON.parse(localStorage.getItem(PRAEFIX + k) || "null"); return v == null ? standard : v; }
    catch (e) { console.error("localStorage " + k + " unlesbar: " + e.message); return standard; }
  }
  function schreibenLokal(k, v) {
    try { localStorage.setItem(PRAEFIX + k, JSON.stringify(v)); return true; }
    catch (e) { zeigeMeldung("Lokales Zwischenspeichern fehlgeschlagen: " + e.message, null); return false; }
  }
  function startKamera() {
    var h = adresse && location.hash.match(/k=([^&]+)/);
    var c = h && M.kameraAusText(decodeURIComponent(h[1]));
    if (c) return c;
    c = M.kameraAusText(lesenLokal("zeichnen-kamera", ""));
    return c || M.kamera(0, 0n, 0n, 0.5, 0.5, M.S0);
  }
  function neueId() {
    var a = new Uint8Array(9); crypto.getRandomValues(a);
    return Array.prototype.map.call(a, function (b) { return ("0" + b.toString(16)).slice(-2); }).join("");
  }
  function rahmen() {
    if (rahmenCacheStand !== stricheStand) { rahmenCache = M.rahmenAlle(striche); rahmenCacheStand = stricheStand; }
    return rahmenCache;
  }
  function stricheGeaendert() { stricheStand++; }

  // ---- Darstellung -----------------------------------------------------------------
  function groesse() {
    DPR = Math.min(window.devicePixelRatio || 1, 3);
    W = window.innerWidth; H = window.innerHeight;
    // CSS-Groesse = Fensterkoordinaten der Zeiger (nie 100vh/dvh, die in manchen WebViews abweichen): Inhalt klebt unter dem Finger
    [basis, live, vorschau].forEach(function (c) { c.width = Math.round(W * DPR); c.height = Math.round(H * DPR); c.style.width = W + "px"; c.style.height = H + "px"; });
    [cb, cl, cv].forEach(mitteSetzen);
    zeichneBasis();
  }
  function mitteSetzen(ctx) { ctx.setTransform(DPR, 0, 0, DPR, W / 2 * DPR, H / 2 * DPR); }
  function leeren(ctx) { ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height); ctx.restore(); }
  function pfadSenke(ctx) {
    return {
      kreis: function (x, y, r) { ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, 2 * Math.PI); },
      poly: function (q) { ctx.moveTo(q[0], q[1]); for (var i = 2; i < q.length; i += 2) ctx.lineTo(q[i], q[i + 1]); ctx.closePath(); }
    };
  }
  function strichMalen(ctx, c, w, h, st) {
    ctx.beginPath();
    var modus = M.strichZeichnen(c, w, h, st, pfadSenke(ctx));
    if (modus === "float" || modus === "bigint") { ctx.fillStyle = st.c; ctx.fill("nonzero"); }
    return modus;
  }
  // feld (optional, Pixel ab Bildmitte): nur die Punkte darin, fuer Teil-Neumalen beim Radieren
  function gitterMalen(cb, cam, feld) {
    var lagen = M.gitter(cam), hw = W / 2, hh = H / 2;
    var fx0 = feld ? feld.x0 : -hw, fy0 = feld ? feld.y0 : -hh, fx1 = feld ? feld.x1 : hw, fy1 = feld ? feld.y1 : hh;
    for (var i = 0; i < lagen.length; i++) {
      var g = lagen[i], d = g.abstand, r = 0.9;
      cb.fillStyle = "rgba(255,255,255," + g.alpha.toFixed(3) + ")";
      cb.beginPath();
      var x0 = g.x0 - Math.ceil((g.x0 - fx0) / d) * d, y0 = g.y0 - Math.ceil((g.y0 - fy0) / d) * d;
      for (var y = y0; y <= fy1 + d; y += d) for (var x = x0; x <= fx1 + d; x += d) cb.rect(x - r, y - r, 2 * r, 2 * r);
      cb.fill();
    }
  }
  // Basisebene. Ist ein volles Bild teuer (viel Gezeichnetes), zeigt jede Kamerabewegung das letzte scharfe Bild
  // skaliert und verschoben, und zwar als CSS-Transform der Basisleinwand: die Leinwand selbst wird dabei nicht
  // angefasst, der Compositor skaliert die fertige Textur (kein Neuzeichnen, kein Hochladen je Frame). Ein Nachschaerfen
  // malt das Bild in Haeppchen von NACH_BUDGET_MS je Frame (NACH_RUHE_MS, wenn die Kamera steht) neu (ausserhalb des Bildschirms) und tauscht es ein, sobald es fertig ist. Steht die Kamera, ist das Bild nach dem
  // letzten Durchgang wieder exakt. Inhaltsaenderungen (neuer Strich, Radieren) malen sofort voll.
  var TEUER_PUNKTE = 400, NACH_BUDGET_MS = 1, NACH_RUHE_MS = 4;
  var teuer = false, basisInhalt = null, basisTransform = "", scharf = null, nach = null, nachLaeuft = false, nachGen = 0;   // scharf/nach: { canvas, ctx, cam, stand }
  function leinwand() {
    var c = document.createElement("canvas"); c.width = basis.width; c.height = basis.height;
    var x = c.getContext("2d", { alpha: false }); mitteSetzen(x);
    return { canvas: c, ctx: x, cam: null, stand: -1 };
  }
  function grundMalen(ctx, c, feld) {
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.fillStyle = HINTERGRUND; ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height); ctx.restore();
    gitterMalen(ctx, c, feld);
  }
  // Teuer heisst: so viele Punkte, dass ein volles Neumalen in jedem Frame nicht sicher ins Frame-Budget passt. Die
  // JS-Zeit taugt dafuer nicht (das Canvas rastert verzoegert, die Kosten tauchen erst im Frame auf), darum zaehlt die Punktzahl.
  var punkteStand = -1, punkteSumme = 0;
  function istTeuer() {
    if (punkteStand !== stricheStand) { punkteSumme = 0; striche.forEach(function (st) { punkteSumme += st.p.length / 3; }); punkteStand = stricheStand; }
    return punkteSumme > TEUER_PUNKTE;
  }
  function transformSetzen(t) { if (t !== basisTransform) { basisTransform = t; basis.style.transform = t; } }
  function vollMalen() {
    transformSetzen("");
    grundMalen(cb, cam);
    striche.forEach(function (st) { strichMalen(cb, cam, W, H, st); });
    basisInhalt = M.kopie(cam);
    teuer = istTeuer();
    if (teuer) {
      if (!scharf || scharf.canvas.width !== basis.width || scharf.canvas.height !== basis.height) scharf = leinwand();
      scharf.ctx.save(); scharf.ctx.setTransform(1, 0, 0, 1, 0, 0); scharf.ctx.drawImage(basis, 0, 0); scharf.ctx.restore();
      scharf.cam = M.kopie(cam); scharf.stand = stricheStand;
    } else scharf = null;
  }
  // Das Bild q (gemalt fuer Kamera q.cam) fuer die jetzige Kamera zeigen: Faktor und Lage der alten Bildmitte im neuen
  // Bild als Transform um die Leinwandmitte. Der Inhalt der Basisleinwand wird nur getauscht, wenn q ein anderes Bild ist.
  function bildZeigen(q) {
    if (!basisInhalt || !M.gleich(basisInhalt, q.cam)) {
      cb.save(); cb.setTransform(1, 0, 0, 1, 0, 0); cb.drawImage(q.canvas, 0, 0); cb.restore();
      basisInhalt = M.kopie(q.cam);
    }
    var a = q.cam, f = (cam.s / a.s) * Math.pow(2, cam.k - a.k), m = M.mitteExakt(a);
    var mx = M.bildX(cam, m.L, m.X), my = M.bildY(cam, m.L, m.Y);
    if (!isFinite(f) || f > 1e6 || f < 1e-6 || !isFinite(mx) || !isFinite(my)) { transformSetzen("scale(0)"); return; }
    transformSetzen("translate(" + mx.toFixed(2) + "px," + my.toFixed(2) + "px) scale(" + f + ")");
  }
  // Vor allem, was in die Basisleinwand malt oder sie ausliest: Inhalt und Kamera muessen uebereinstimmen
  function exaktErzwingen() {
    if (basisTransform !== "" || !basisInhalt || !M.gleich(basisInhalt, cam)) vollMalen();
  }
  function nachschaerfen() {
    if (nachLaeuft) return;
    nachLaeuft = true;
    var gen = ++nachGen;
    if (!nach || nach.canvas.width !== basis.width || nach.canvas.height !== basis.height) nach = leinwand();
    nach.cam = M.kopie(cam); nach.stand = stricheStand;
    var liste = Array.from(striche.values()), i = 0, nachKam = -1, nachRuhe = 0;
    grundMalen(nach.ctx, nach.cam);
    function haeppchen() {
      if (!nachLaeuft || gen !== nachGen) return;
      if (nach.stand !== stricheStand) { nachLaeuft = false; zeichneBasis(); return; }
      var t0 = performance.now();
      // bewegt sich die Kamera, nur ein Frame-Bruchteil; steht sie (gut 0,1 s lang), geht es zuegig zu Ende
      if (kamStand !== nachKam) { nachKam = kamStand; nachRuhe = 0; } else nachRuhe++;
      var budget = nachRuhe >= 6 ? NACH_RUHE_MS : NACH_BUDGET_MS;
      while (i < liste.length && performance.now() - t0 < budget) strichMalen(nach.ctx, nach.cam, W, H, liste[i++]);
      if (i < liste.length) { requestAnimationFrame(haeppchen); return; }
      nachLaeuft = false;
      var alt = scharf; scharf = nach; nach = alt;
      teuer = istTeuer();
      if (M.gleich(scharf.cam, cam)) {
        cb.save(); cb.setTransform(1, 0, 0, 1, 0, 0); cb.drawImage(scharf.canvas, 0, 0); cb.restore();
        basisInhalt = M.kopie(cam); transformSetzen("");
        if (!teuer) scharf = null;
      } else { bildZeigen(scharf); nachschaerfen(); }
    }
    requestAnimationFrame(haeppchen);
  }
  function zeichneBasis() {
    if (teuer && scharf && scharf.stand === stricheStand && scharf.canvas.width === basis.width && scharf.canvas.height === basis.height) {
      if (M.gleich(scharf.cam, cam)) {
        if (basisTransform !== "" || !basisInhalt || !M.gleich(basisInhalt, cam)) { cb.save(); cb.setTransform(1, 0, 0, 1, 0, 0); cb.drawImage(scharf.canvas, 0, 0); cb.restore(); basisInhalt = M.kopie(cam); transformSetzen(""); }
      }
      else { bildZeigen(scharf); nachschaerfen(); }
    } else { nachLaeuft = false; vollMalen(); }
    zoomAnzeigen();
    if (uebersichtOffen) uebersichtSetzen();
  }
  function planen() {
    if (geplant) return;
    geplant = true;
    requestAnimationFrame(function () { geplant = false; zeichneBasis(); });
  }
  var zoomAlt = "";
  function zoomAnzeigen() {
    var t = M.zoomText(cam), schluessel = t.basis + "|" + t.hoch;
    if (schluessel === zoomAlt) return;
    zoomAlt = schluessel; $("zoombasis").textContent = t.basis; $("zoomhoch").textContent = t.hoch;
  }
  var hashUhr = 0;
  function kameraGeaendert() {
    kamStand++;
    planen();
    clearTimeout(hashUhr);
    hashUhr = setTimeout(function () {
      var t = M.kameraText(cam);
      if (adresse) history.replaceState(null, "", location.pathname + location.search + "#k=" + encodeURIComponent(t));
      schreibenLokal("zeichnen-kamera", t);
      melde("kamera", { kamera: t });
    }, 250);
  }

  // ---- Stift, Finger, Maus ---------------------------------------------------------
  var zeiger = new Map();               // pointerId -> { typ, x, y, x0, y0, t0 }
  var stiftGesehen = lesenLokal("zeichnen-stift", false);
  var strich = null;                    // laufender Strich { st, pid, lx, ly, lr }
  var geste = null;                     // { art: "pinch"|"pan", ... }

  function bildpunkt(e) { return [e.clientX - W / 2, e.clientY - H / 2]; }
  // Der Strich ist genau die Eingabe: Lage und Druck wie gezeichnet, nichts wird geglaettet oder nachtraeglich veraendert
  // (Tim, 11.12.2026: "die gezeichnete Struktur [soll] in Echtzeit sofort so entstehen wie man sie tatsächlich zeichnet").
  function druck(e) {
    if (e.pointerType !== "pen") return 128;
    return Math.max(10, Math.min(255, Math.round((e.pressure || 0.5) * 255)));
  }
  function radiusPx(d) { return BREITEN[einst.stufe] * M.druckFaktor(d) / 2; }

  function strichBeginnen(e) {
    flugAbbrechen(); exaktErzwingen();
    var p = bildpunkt(e), d = druck(e), jetzt = Date.now();
    if (!aktObjekt || aktObjekt.kamStand !== kamStand || jetzt - aktObjekt.zuletzt > OBJEKT_PAUSE_MS) {
      var o = { id: neueId(), kamera: M.kopie(cam), t: jetzt };
      objekte.set(o.id, o);
      aendern({ op: "objekt", o: { id: o.id, kamera: M.kameraText(o.kamera), t: jetzt } });
      aktObjekt = { id: o.id, kamStand: kamStand, zuletzt: jetzt };
    }
    var st = M.strichAnfang(cam, p[0], p[1], d, BREITEN[einst.stufe]);
    st.id = neueId(); st.o = aktObjekt.id; st.c = einst.farbe; st.t = jetzt;
    st.z = [0];
    strich = { st: st, pid: e.pointerId, X: [p[0]], Y: [p[1]], R: [radiusPx(d)], t0: performance.now(), ts0: e.timeStamp, typ: e.pointerType };
    cl.fillStyle = st.c; cl.beginPath(); pfadSenke(cl).kreis(p[0], p[1], strich.R[0]); cl.fill();
  }
  function stueckMalen(ctx, ax, ay, ra, bx, by, rb) {
    var dx = bx - ax, dy = by - ay, l = Math.sqrt(dx * dx + dy * dy);
    ctx.moveTo(bx + rb, by); ctx.arc(bx, by, rb, 0, 2 * Math.PI);
    if (l > 0) {
      var nx = -dy / l, ny = dx / l, q = [ax + nx * ra, ay + ny * ra, bx + nx * rb, by + ny * rb, bx - nx * rb, by - ny * rb, ax - nx * ra, ay - ny * ra];
      if (M.flaeche(q) < 0) q = [q[6], q[7], q[4], q[5], q[2], q[3], q[0], q[1]];
      ctx.moveTo(q[0], q[1]); ctx.lineTo(q[2], q[3]); ctx.lineTo(q[4], q[5]); ctx.lineTo(q[6], q[7]); ctx.closePath();
    }
  }
  // Jeder Eingabepunkt (alle coalesced events) kommt in den Strich und wird sofort und endgueltig gemalt: das Stueck vom
  // vorigen zum neuen Punkt, mit derselben Kurvenfunktion wie spaeter die Basis. Die Kurve braucht nur Punkte bis zum neuen
  // (keine Vorschau, keine Vorhersage), darum aendert sich nichts, was einmal auf dem Bildschirm steht
  // (Tim, 12.12.2026: "da flattert so eine Linie rum"). X/Y/R sind die gemalten Punkte (Detailregel wie in der Basis).
  function strichWeiter(e) {
    var liste = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    if (!liste.length) liste = [e];
    var X = strich.X, Y = strich.Y, R = strich.R, sl = pfadSenke(cl);
    cl.fillStyle = strich.st.c; cl.beginPath();
    for (var i = 0; i < liste.length; i++) {
      var ev = liste[i], p = bildpunkt(ev), d = druck(ev), r = radiusPx(d);
      M.strichPunkt(cam, strich.st, p[0], p[1], d);
      strich.st.z.push(Math.max(0, Math.round(ev.timeStamp - strich.ts0)));
      var n = X.length;
      if (!M.behalten(X[n - 1], Y[n - 1], R[n - 1], p[0], p[1], r)) continue;
      X.push(p[0]); Y.push(p[1]); R.push(r);
      sl.kreis(p[0], p[1], r);
      M.kurvenStueck(X, Y, R, n, false, sl);
    }
    cl.fill("nonzero");
    zaehlePunkte(liste.length, e.timeStamp);
    latenzMessen(e.timeStamp);
    if (strich.st.p.length >= MAX_PUNKTE * 3) { var weiter = e; strichBeenden(); strichBeginnen(weiter); }
  }
  function strichBeenden() {
    var st = strich.st;
    punkteMerken(strich.typ);
    strich = null;
    delete st.rx0; delete st.ry0;
    striche.set(st.id, st); stricheGeaendert();
    aktObjekt.zuletzt = Date.now();
    rueck.push({ art: "neu", st: st }); vor.length = 0; knoepfe();
    aendern({ op: "strich", s: strichDaten(st) });
    strichMalen(cb, cam, W, H, st);   // gleiche Bildschirmzeit: kein Aufblitzen zwischen Live- und Basisebene
    if (scharf && scharf.stand === stricheStand - 1 && M.gleich(scharf.cam, cam)) { strichMalen(scharf.ctx, cam, W, H, st); scharf.stand = stricheStand; }
    leeren(cl); leeren(cv);
  }
  function strichVerwerfen() { strich = null; leeren(cl); leeren(cv); }

  function latenzMessen(t0) {
    var jetzt = performance.now();
    reihe(latenz.handler, jetzt - t0);
    requestAnimationFrame(function () { reihe(latenz.frame, performance.now() - t0); if (messen) messAnzeigen(); });
  }
  // Eingabepunkte je Sekunde des laufenden Strichs (ab ?mess sichtbar; letzter Wert je Zeigerart im localStorage)
  function zaehlePunkte(k, ts) {
    strich.np = (strich.np || 1) + k;
    var dauer = ts - strich.ts0;
    if (dauer > 150) latenz.pps = Math.round((strich.np - 1) / dauer * 1000);
  }
  function punkteMerken(typ) {
    if (latenz.pps == null) return;
    var alt = lesenLokal("zeichnen-punkte-s", {}); alt[typ] = latenz.pps; schreibenLokal("zeichnen-punkte-s", alt);
  }
  function reihe(a, v) { a.push(v); if (a.length > 400) a.shift(); }
  function quantil(a, q) { if (!a.length) return null; var s = a.slice().sort(function (x, y) { return x - y; }); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; }
  function messAnzeigen() {
    var m = $("mess"); m.hidden = false;
    m.textContent = "Eingabe bis gemalt  p50 " + fmt(quantil(latenz.handler, 0.5)) + "  p95 " + fmt(quantil(latenz.handler, 0.95)) +
      "\nEingabe bis Frame   p50 " + fmt(quantil(latenz.frame, 0.5)) + "  p95 " + fmt(quantil(latenz.frame, 0.95)) +
      "\nPunkte je Sekunde   " + (latenz.pps == null ? "-" : latenz.pps);
  }
  function fmt(v) { return v == null ? "-" : v.toFixed(1) + " ms"; }

  function zeichnet(e) { return e.pointerType === "pen" || (e.pointerType === "mouse" && (e.button === 0 && !leertaste || stiftTaste(e))) || (e.pointerType === "touch" && !stiftGesehen); }
  function stiftAktiv() { var ja = false; zeiger.forEach(function (z) { if (z.typ === "pen") ja = true; }); return ja; }
  function fingerZahl() { var n = 0; zeiger.forEach(function (z) { if (z.typ === "touch") n++; }); return n; }

  // Landet ein zweiter Finger, war der erste nur der Anfang einer Geste, wenn er kaum gezeichnet hat: wenige Punkte in
  // der ersten Drittelsekunde, oder kaum Weg (unter 24 px) in der ersten Sekunde (ein Pinch beginnt oft mit einem ruhenden Finger)
  function strichIstGeste() {
    var dauer = performance.now() - strich.t0;
    if (strich.st.p.length < 30 && dauer < 300) return true;
    if (dauer >= 1000) return false;
    var weg = 0, X = strich.X, Y = strich.Y;
    for (var i = 1; i < X.length && weg < 24; i++) weg += Math.hypot(X[i] - X[i - 1], Y[i] - Y[i - 1]);
    return weg < 24;
  }

  vorschau.addEventListener("pointerdown", function (e) {
    if (e.pointerType === "touch" && stiftAktiv()) return;   // Handballen bei aktivem Stift
    if (e.pointerType === "pen" && !stiftGesehen) { stiftGesehen = true; schreibenLokal("zeichnen-stift", true); }
    if (e.pointerType === "pen") {   // Stift setzt auf: laufende Finger-Gesten enden, Handballen zaehlen nicht mehr
      zeiger.forEach(function (z, id) { if (z.typ === "touch") zeiger.delete(id); });
      geste = null;
    }
    flugAbbrechen();
    var p = { typ: e.pointerType, x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, t0: performance.now() };
    zeiger.set(e.pointerId, p);
    try { vorschau.setPointerCapture(e.pointerId); } catch (err) { console.error("setPointerCapture: " + err.message); }
    e.preventDefault();
    if (e.pointerType === "touch" && fingerZahl() >= 2) {
      if (strich && strichIstGeste()) strichVerwerfen();   // zweiter Finger: es war eine Geste
      else if (strich && zeiger.has(strich.pid) && zeiger.get(strich.pid).typ === "touch") strichBeenden();
      gesteStarten();
      return;
    }
    if (strich) return;
    // offene Objektansicht: ein Tipp, der malen wuerde, schliesst sie nur
    if (uebersichtOffen && zeichnet(e)) { uebersichtZu(); zeiger.delete(e.pointerId); return; }
    if (zeichnet(e) && radiert(e)) { radierStart(e); return; }
    if (zeichnet(e)) strichBeginnen(e);
    else { geste = { art: "pan" }; vorschau.classList.add("zieht"); }
  });
  // Seitentaste schon im Schweben gedrueckt (Chrome meldet sie dort als buttons != 0 ohne Kontakt): sie gilt fuer das
  // Aufsetzen danach bis zum Abheben, auch wenn Chrome sie mit der Spitze nicht mehr mitschickt. Losgelassen: weg.
  vorschau.addEventListener("pointerleave", function (e) { if (!zeiger.has(e.pointerId)) tasteHaft.delete(e.pointerId); });
  function tasteImSchweben(e) {
    if (e.pointerType !== "pen") return;
    if (e.buttons) { if (!tasteHaft.has(e.pointerId)) { tasteHaft.add(e.pointerId); stiftLog("schweben", "taste an bs" + e.buttons); } }
    else tasteHaft.delete(e.pointerId);
  }
  vorschau.addEventListener("pointermove", function (e) {
    var z = zeiger.get(e.pointerId);
    if (!z) { tasteImSchweben(e); return; }
    if (stiftNah(e) && (strich && strich.pid === e.pointerId || radier && radier.pid === e.pointerId)) {
      // Seitentaste mitten im Zug: der Zug wechselt sauber zwischen Zeichnen und Radieren
      var soll = radiert(e);
      if (strich && soll) {
        if (strich.st.p.length < 9) strichVerwerfen(); else strichBeenden();
        radierStart(e); return;
      }
      if (radier && !soll) { radierEnde(); strichBeginnen(e); return; }
    }
    if (strich && strich.pid === e.pointerId) { strichWeiter(e); return; }
    if (radier && radier.pid === e.pointerId) { radierWeiter(e); return; }
    var dx = e.clientX - z.x, dy = e.clientY - z.y;
    z.x = e.clientX; z.y = e.clientY;
    if (geste && geste.art === "pinch") { gesteWeiter(); return; }
    if (geste && geste.art === "pan") { M.verschiebe(cam, dx, dy); kameraGeaendert(); }
  });
  function zeigerEnde(e) {
    tasteHaft.delete(e.pointerId);
    var z = zeiger.get(e.pointerId);
    if (!z) return;
    if (strich && strich.pid === e.pointerId) {
      if (e.type === "pointercancel" && strich.st.p.length < 6) strichVerwerfen(); else strichBeenden();
    }
    if (radier && radier.pid === e.pointerId) radierEnde();
    zeiger.delete(e.pointerId);
    if (geste && geste.art === "pinch") {
      if (fingerZahl() === 0) { tippGeste(); geste = null; }
      else if (fingerZahl() === 1) geste = { art: "pan", nachPinch: geste };
      else { var f = finger(); geste.mitte = mitteVon(f); geste.abstand = abstandVon(f); }   // einer von mehreren hoch: neu ansetzen, sonst springt der Inhalt
    } else if (geste && zeiger.size === 0) {
      if (geste.nachPinch) { geste = geste.nachPinch; tippGeste(); }
      geste = null;
    }
    if (!zeiger.size) vorschau.classList.remove("zieht");
  }
  vorschau.addEventListener("pointerup", zeigerEnde);
  vorschau.addEventListener("pointercancel", zeigerEnde);
  // contextmenu waehrend der Stift aufliegt oder von einem Stift: das ist die Seitentaste. Sie gilt bis zum Abheben,
  // auch wenn Chrome sie in pointermove nie als buttons meldet.
  vorschau.addEventListener("contextmenu", function (e) {
    e.preventDefault();
    if (e.pointerType === "pen" || e.pointerType === "mouse" && stiftGesehen || e.pointerType === "" && stiftAktiv()) {
      zeiger.forEach(function (z, id) { if (z.typ === "pen" || z.typ === "mouse") tasteHaft.add(id); });
    }
  });

  // Eigenstaendige Seite: der Meta-Punkt (Link, 88 px, ueber der Zeichenflaeche) und alles ausserhalb der Huelle bekommen
  // contextmenu ebenfalls (Stift mit Taste auf dem Link -> Chrome zeigt das Link-Menue statt zu radieren). Darum auf
  // Dokumentebene in der Capture-Phase sperren; Tippen auf den Link bleibt ein normaler Klick. Eingabefelder behalten es.
  if (!gast) {
    an(document, "contextmenu", function (e) {
      var t = e.target;
      if (t && t.closest && t.closest("input,textarea,[contenteditable='true']")) return;
      e.preventDefault();
      if (e.pointerType === "pen") zeiger.forEach(function (z, id) { if (z.typ === "pen") tasteHaft.add(id); });
    }, true);
  }

  an(document, "visibilitychange", function () { if (document.hidden) tasteExtern = 0; });
  if (/[?&]stift=log\b/.test(location.search)) {
    stiftLogEl = document.createElement("div");
    stiftLogEl.className = "stiftlog"; stiftLogEl.setAttribute("aria-hidden", "true");
    huelle.appendChild(stiftLogEl);
    stiftLogEl.textContent = stiftLogKopf + "\n" + navigator.userAgent.replace(/^Mozilla\/5.0 /, "").slice(0, 90);
    ["pointerdown", "pointermove", "pointerup", "pointercancel", "contextmenu", "auxclick", "mousedown", "mouseup", "touchstart", "selectstart", "dragstart", "gotpointercapture", "lostpointercapture"].forEach(function (t) {
      an(window, t, function (e) {
        var text = t === "selectstart" || t === "dragstart" ? "" :
          (e.pointerType || "-") + " b" + e.button + " bs" + e.buttons + " p" + (e.pressure != null ? e.pressure.toFixed(2) : "-") + " id" + e.pointerId +
          (t === "contextmenu" || t === "pointerdown" ? " tgt:" + (e.target && e.target.id || e.target && e.target.nodeName) : "");
        stiftLog(t === "pointermove" ? "move" : t.replace("pointer", "").replace("capture", "cap"), text);
      }, true);
    });
  }

  function finger() { var a = []; zeiger.forEach(function (z) { if (z.typ === "touch") a.push(z); }); return a; }
  function gesteStarten() {
    var f = finger(), n = f.length;
    geste = { art: "pinch", n: n, t0: performance.now(), weg: 0, mitte: mitteVon(f), abstand: abstandVon(f), skal: 1 };
  }
  function mitteVon(f) { var x = 0, y = 0; f.forEach(function (z) { x += z.x; y += z.y; }); return [x / f.length, y / f.length]; }
  // Mass fuer den Zoom: doppelter mittlerer Abstand der Finger zur Fingermitte (bei zwei Fingern ihr Abstand, bei mehr
  // aendert ein einzelner Finger die Mitte und den Abstand gleichzeitig stimmig)
  function abstandVon(f) {
    if (f.length < 2) return 0;
    var m = mitteVon(f), s = 0;
    f.forEach(function (z) { s += Math.hypot(z.x - m[0], z.y - m[1]); });
    return 2 * s / f.length;
  }
  function gesteWeiter() {
    var f = finger();
    if (f.length < 2) return;
    if (f.length !== geste.n && f.length > geste.n) geste.n = f.length;
    var m = mitteVon(f), a = abstandVon(f);
    var dx = m[0] - geste.mitte[0], dy = m[1] - geste.mitte[1];
    geste.weg += Math.hypot(dx, dy);
    M.verschiebe(cam, dx, dy);
    if (geste.abstand > 0 && a > 0) {
      var fak = a / geste.abstand;
      geste.skal *= fak;
      M.zoome(cam, fak, m[0] - W / 2, m[1] - H / 2);
    }
    geste.mitte = m; geste.abstand = a;
    kameraGeaendert();
  }
  // kurzes Tippen mit zwei Fingern = rueckgaengig, mit drei = wiederholen
  function tippGeste() {
    if (!geste || geste.art !== "pinch") return;
    var dauer = performance.now() - geste.t0;
    if (dauer < 280 && geste.weg < 14 && Math.abs(Math.log(geste.skal)) < 0.06) {
      if (geste.n === 2) rueckgaengig(); else if (geste.n >= 3) wiederholen();
    }
  }

  vorschau.addEventListener("wheel", function (e) {
    e.preventDefault();
    if (strich) return;
    flugAbbrechen();
    var px = e.clientX - W / 2, py = e.clientY - H / 2, faktor = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
    var dy = e.deltaY * faktor, dx = e.deltaX * faktor;
    var trackpadSchieben = !e.ctrlKey && e.deltaMode === 0 && (dx !== 0 || Math.abs(dy) < 40 && dy !== Math.round(dy));
    if (trackpadSchieben) M.verschiebe(cam, -dx, -dy);
    else M.zoome(cam, Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0022)), px, py);
    kameraGeaendert();
  }, { passive: false });

  var leertaste = false;
  // Als Gast in der Capture-Phase am window: die Gastgeber-Seite (z. B. 0necanvas mit eigenen Kuerzeln) sieht die Tasten nicht.
  an(gast ? window : document, "keydown", function (e) {
    if (gast) e.stopPropagation();
    var mod = e.ctrlKey || e.metaKey;
    if (mod && !e.shiftKey && e.key.toLowerCase() === "z") { e.preventDefault(); rueckgaengig(); }
    else if (mod && ((e.shiftKey && e.key.toLowerCase() === "z") || e.key.toLowerCase() === "y")) { e.preventDefault(); wiederholen(); }
    else if (e.key === " " && !e.repeat && frei(e)) { leertaste = true; vorschau.classList.add("zieht"); }
    else if (!mod && (e.key === "e" || e.key === "E") && frei(e)) radierModusSetzen(!radierModus);
    else if (!mod && (e.key === "x" || e.key === "X") && frei(e)) radierArtSetzen(!radierPixel, true);
    else if (!mod && (e.key === "b" || e.key === "B" || e.key === "p" || e.key === "P") && frei(e)) radierModusSetzen(false);
    else if (e.key === "Escape") { paletteZu(); breitenZu(); objekteZu(); uebersichtZu(); menueZu(); }
    else if (!mod && (e.key === "+" || e.key === "=") && frei(e)) zoomKnopf(1);
    else if (!mod && e.key === "-" && frei(e)) zoomKnopf(-1);
  }, gast);
  an(gast ? window : document, "keyup", function (e) {
    if (gast) e.stopPropagation();
    if (e.key === " ") { leertaste = false; if (!zeiger.size) vorschau.classList.remove("zieht"); }
  }, gast);

  // ---- Radierer --------------------------------------------------------------------
  // Wie in Zeichen-Apps ueblich: Radierer-Knopf, Radierende des Stifts oder Stift-Seitentaste (bei gedrueckter Taste).
  // Er nimmt ganze Striche weg, die er beruehrt; ein Zug ist ein Schritt fuer Rueckgaengig. Striche selbst bleiben unveraendert.
  // Zwei Arten (Menue, Taste X): ganze Striche (Standard) oder Pixel. Der Pixel-Radierer teilt Striche nur durch diese
  // Radier-Handlung: die Eingabepunkte bleiben, die unter dem Radierer fallen weg, die Teile sind eigene Striche
  // (ein Zug = ein Schritt fuer Rueckgaengig; im Protokoll nur "strich" und "weg", also dasselbe Format wie sonst).
  var radierModus = false, radier = null;   // radier = { pid, weg: [Striche], neu: Map, lx, ly }
  var radierPixel = lesenLokal("zeichnen-radierart", "objekt") === "pixel";
  // Der Radierer ist so breit wie der Stift (Tim, 13.12.2026: "Die Strichstärke des Radierers soll auch immer dem des
  // Stiftes entsprechen"): Radius = halbe Stiftbreite, getroffen ist, was diesen Kreis beruehrt.
  function radierRadius() { return BREITEN[einst.stufe] / 2; }
  // Stift-Taste, wie Geraete sie melden: Barrel (buttons 2), zweite Stifttaste (4), Radierende (32, button 5)
  // Weitere Wege, auf denen die Taste ankommt: Samsung/Android wandelt sie teils in Rechtsklick-Emulation (pointerType "mouse",
  // buttons 2; gilt nur, solange dieses Geraet schon einen Stift gemeldet hat), meldet sie nur als contextmenu waehrend der
  // Stift aufliegt (Haftung bis zum Abheben) oder die native Huelle (Cockpit-App) meldet sie ueber Nulldraw.stiftTaste(an).
  var tasteHaft = new Set();            // pointerId, fuer die ein contextmenu die Taste verraten hat
  var tasteExtern = 0;                  // Zeitpunkt der letzten Meldung "Taste gedrueckt" von aussen (0 = los)
  var TASTE_EXTERN_MS = 120000;
  function stiftNah(e) { return e.pointerType === "pen" || (e.pointerType === "mouse" && stiftGesehen); }
  function stiftTaste(e) {
    if (!stiftNah(e)) return false;
    if ((e.buttons & (2 | 4 | 32)) || e.button === 2 && e.type === "pointerdown" || e.button === 5) return true;
    if (tasteHaft.has(e.pointerId)) return true;
    return tasteExtern > 0 && performance.now() - tasteExtern < TASTE_EXTERN_MS;
  }
  function radiert(e) { return radierModus || stiftTaste(e); }

  // Echtzeit (Tim, 13.12.2026: "soll eigentlich immer so, bald man eine Linie berührt, die dann halt auch weg macht"):
  // die Bildlage jedes Strichs (Rahmen in Pixeln, bei Bedarf seine Bausteine: Kreise und Vierecke) wird je Kamerastand
  // einmal gerechnet und gemerkt. Je Bewegung bleiben so Rahmenvergleiche; nur Striche, deren Rahmen die Radierspur
  // beruehrt, werden genau geprueft. Was wegfaellt, wird im selben Ereignis zu Grund (ausblenden, spurFreimachen);
  // das genaue Bild darunter holt die Reparatur in Bloecken nach, von jedem Strich nur die Bausteine im Block.
  var lage = new WeakMap(), lageStand = "";
  function lageAuffrischen() {
    var stand = kamStand + ":" + W + ":" + H;
    if (stand !== lageStand) { lage = new WeakMap(); lageStand = stand; }
  }
  function lageVon(st) {
    var l = lage.get(st);
    if (l) return l;
    var L = st.L, g = cam.s * Math.pow(2, cam.k - L), sx = M.bildX(cam, L, st.ax), sy = M.bildY(cam, L, st.ay), bb = st.bb, rm = st.rmax * g;
    l = { x0: sx + bb[0] * g - rm, y0: sy + bb[1] * g - rm, x1: sx + bb[2] * g + rm, y1: sy + bb[3] * g + rm, teile: null, gross: false, sx: sx, sy: sy, g: g, rm: rm };
    var weit = Math.max(Math.abs(l.x0), Math.abs(l.x1), Math.abs(l.y0), Math.abs(l.y1));
    if (!isFinite(weit) || weit >= M.FLOAT_GRENZE) l = { x0: -Infinity, y0: -Infinity, x1: Infinity, y1: Infinity, teile: null, gross: true };
    lage.set(st, l);
    return l;
  }
  function beruehrt(l, x0, y0, x1, y1) { return !(l.x1 < x0 || l.x0 > x1 || l.y1 < y0 || l.y0 > y1); }
  // Bausteine eines Strichs im Bild: k = [x, y, r, ...] (Kreise in Zeichenreihenfolge), v = [[x0, y0, ...], ...] (Vierecke)
  function teileVon(st, l) {
    if (!l.teile) {
      var k = [], v = [];
      var modus = M.strichZeichnen(cam, W, H, st, { kreis: function (x, y, r) { k.push(x, y, r); }, poly: function (q) { v.push(q.slice()); } });
      l.teile = modus === "float" ? { k: k, v: v } : { k: [], v: [] };
    }
    return l.teile;
  }

  // ---- Reparatur in Bloecken ----
  // Was neu gemalt werden muss, liegt als Menge von Bloecken (BLOCK Geraetepixel, an ganzen Pixeln ausgerichtet, damit
  // an den Blockkanten keine Kantenglaettung Reste stehen laesst). Jeder Block wird fuer sich vollstaendig aus dem
  // Modell gemalt (Grund, dann jeder Strich, der ihn beruehrt, mit den Bausteinen in ihm) und ist danach exakt.
  // Je Frame hoechstens REP_BUDGET_MS, also nie ein langer Frame, egal wie viel nachzuholen ist.
  var BLOCK = 96, REP_BUDGET_MS = 5;
  var rep = { k: new Set(), alles: false, stand: -1 }, repLaeuft = false;
  function blockSchluessel(ix, iy) { return (ix + 8192) * 16384 + iy + 8192; }
  function reparieren(x0, y0, x1, y1) {   // Rechteck in Pixeln ab Bildmitte
    if (rep.stand !== kamStand) { rep.k.clear(); rep.alles = false; rep.stand = kamStand; }
    if (!(isFinite(x0) && isFinite(y0) && isFinite(x1) && isFinite(y1))) rep.alles = true;
    else {
      var d0x = Math.max(0, (x0 + W / 2) * DPR), d0y = Math.max(0, (y0 + H / 2) * DPR);
      var d1x = Math.min(basis.width - 1, (x1 + W / 2) * DPR), d1y = Math.min(basis.height - 1, (y1 + H / 2) * DPR);
      if (d1x < d0x || d1y < d0y) return;
      for (var ix = Math.floor(d0x / BLOCK); ix <= Math.floor(d1x / BLOCK); ix++)
        for (var iy = Math.floor(d0y / BLOCK); iy <= Math.floor(d1y / BLOCK); iy++) rep.k.add(blockSchluessel(ix, iy));
    }
    if (!repLaeuft) { repLaeuft = true; requestAnimationFrame(reparaturHappen); }
  }
  // Bausteine eines Strichs, die das Rechteck beruehren (gleiche Fuellregel wie das ganze Bild)
  function teilPfad(t, x0, y0, x1, y1) {
    var p = null, k = t.k, i, j;
    for (i = 0; i < k.length; i += 3) {
      var x = k[i], y = k[i + 1], r = k[i + 2];
      if (x + r + 1 < x0 || x - r - 1 > x1 || y + r + 1 < y0 || y - r - 1 > y1) continue;
      p = p || new Path2D(); p.moveTo(x + r, y); p.arc(x, y, r, 0, 2 * Math.PI);
    }
    for (i = 0; i < t.v.length; i++) {
      var q = t.v[i], qx0 = Infinity, qy0 = Infinity, qx1 = -Infinity, qy1 = -Infinity;
      for (j = 0; j < q.length; j += 2) { if (q[j] < qx0) qx0 = q[j]; if (q[j] > qx1) qx1 = q[j]; if (q[j + 1] < qy0) qy0 = q[j + 1]; if (q[j + 1] > qy1) qy1 = q[j + 1]; }
      if (qx1 + 1 < x0 || qx0 - 1 > x1 || qy1 + 1 < y0 || qy0 - 1 > y1) continue;
      p = p || new Path2D(); p.moveTo(q[0], q[1]); for (j = 2; j < q.length; j += 2) p.lineTo(q[j], q[j + 1]); p.closePath();
    }
    return p;
  }
  function blockMalen(s) {
    var ix = Math.floor(s / 16384) - 8192, iy = s % 16384 - 8192;
    var dx = ix * BLOCK, dy = iy * BLOCK;
    cb.save();
    cb.setTransform(1, 0, 0, 1, 0, 0);
    cb.beginPath(); cb.rect(dx, dy, BLOCK, BLOCK); cb.clip();
    mitteSetzen(cb);
    var x0 = dx / DPR - W / 2, y0 = dy / DPR - H / 2, x1 = x0 + BLOCK / DPR, y1 = y0 + BLOCK / DPR;
    grundMalen(cb, cam, { x0: x0, y0: y0, x1: x1, y1: y1 });
    striche.forEach(function (st) {
      var l = lageVon(st);
      if (!beruehrt(l, x0, y0, x1, y1)) return;
      if (l.gross) { strichMalen(cb, cam, W, H, st); return; }
      var p = teilPfad(teileVon(st, l), x0, y0, x1, y1);
      if (p) { cb.fillStyle = st.c; cb.fill(p, "nonzero"); }
    });
    cb.restore();
  }
  function reparaturHappen() {
    var t0 = performance.now();
    if (rep.stand !== kamStand) { rep.k.clear(); rep.alles = false; }   // neue Kamera: das ganze Bild wird ohnehin neu gemalt
    if (rep.alles) { rep.alles = false; rep.k.clear(); zeichneBasis(); }
    lageAuffrischen();
    var it = rep.k.values();
    while (performance.now() - t0 < REP_BUDGET_MS) {
      var n = it.next();
      if (n.done) break;
      rep.k.delete(n.value);
      blockMalen(n.value);
    }
    if (rep.k.size) { requestAnimationFrame(reparaturHappen); return; }
    repLaeuft = false;
    if (!radier) scharfNachziehen();
  }

  function radierStart(e) {
    flugAbbrechen(); exaktErzwingen();
    radier = { pid: e.pointerId, weg: [], neu: new Map(), lx: e.clientX - W / 2, ly: e.clientY - H / 2, nachzug: null, ruhe: 0 };
    radierWeiter(e);
  }
  function trifft(st, l, x0, y0, x1, y1, E) {
    if (l.gross) return false;   // wie bisher nur im float-Bereich
    var kreise = teileVon(st, l).k;
    for (var i = 0; i < kreise.length; i += 3) {
      var cx = kreise[i], cy = kreise[i + 1], r = kreise[i + 2] + E;
      if (abstand(cx, cy, x0, y0, x1, y1) <= r) return true;
      if (i >= 3) {   // Stueck zwischen zwei Punkten: Abstand der Radierspur zur Strecke, grob ueber Stichproben
        var px = kreise[i - 3], py = kreise[i - 2];
        for (var t = 0.25; t < 1; t += 0.25) if (abstand(px + (cx - px) * t, py + (cy - py) * t, x0, y0, x1, y1) <= r) return true;
      }
    }
    return false;
  }
  function abstand(px, py, ax, ay, bx, by) {   // Punkt zu Strecke a-b
    var dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy, t = l ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l)) : 0;
    return Math.hypot(px - ax - t * dx, py - ay - t * dy);
  }
  // Schnelle Zuege: jede Bewegung wird als Strecke vom letzten Punkt aus geprueft (auch die zusammengefassten Zwischen-
  // punkte des Browsers), also ohne Luecken, egal wie weit der Stift zwischen zwei Ereignissen springt.
  function radierWeiter(e) {
    var liste = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    if (!liste.length) liste = [e];
    lageAuffrischen();
    var E = radierRadius(), x0 = radier.lx, y0 = radier.ly, x1 = x0, y1 = y0, pkt = [], i;
    for (i = 0; i < liste.length; i++) {
      var x = liste[i].clientX - W / 2, y = liste[i].clientY - H / 2;
      pkt.push(x, y);
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    // Vorfilter fuer die ganze Bewegung: nur Striche, deren Rahmen die Spur (samt Radierer) beruehrt
    var kand = [];
    striche.forEach(function (st) { if (beruehrt(lageVon(st), x0 - E, y0 - E, x1 + E, y1 + E)) kand.push(st); });
    var weg = false;
    for (i = 0; i < pkt.length && kand.length; i += 2) {
      var ax = radier.lx, ay = radier.ly, bx = pkt[i], by = pkt[i + 1];
      if (radierPixel) { var k2 = pixelSchritt(kand, ax, ay, bx, by, E); if (k2) { kand = k2; weg = true; spurFreimachen(ax, ay, bx, by, E); } }
      else for (var j = 0; j < kand.length; j++) {
        var st = kand[j];
        if (!striche.has(st.id)) continue;
        var l = lageVon(st);
        if (!beruehrt(l, Math.min(ax, bx) - E, Math.min(ay, by) - E, Math.max(ax, bx) + E, Math.max(ay, by) + E)) continue;
        if (trifft(st, l, ax, ay, bx, by, E)) { striche.delete(st.id); radier.weg.push(st); aendern({ op: "weg", id: st.id }); ausblenden(st, l); weg = true; }
      }
      radier.lx = bx; radier.ly = by;
    }
    radier.lx = pkt[pkt.length - 2]; radier.ly = pkt[pkt.length - 1];
    if (weg) stricheGeaendert();
    ringMalen(radier.lx, radier.ly);
  }
  // Teilt getroffene Kandidaten; liefert die neue Kandidatenliste (Teile statt Original) oder null, wenn nichts getroffen
  function pixelSchritt(kand, x0, y0, x1, y1, E) {
    var treffer = [], bx0 = Math.min(x0, x1) - E, by0 = Math.min(y0, y1) - E, bx1 = Math.max(x0, x1) + E, by1 = Math.max(y0, y1) + E;
    kand.forEach(function (st) {
      if (!striche.has(st.id) || !beruehrt(lageVon(st), bx0, by0, bx1, by1)) return;
      var t = M.radierTreffer(cam, W, H, st, x0, y0, x1, y1, E); if (t) treffer.push([st, t]);
    });
    if (!treffer.length) return null;
    var getroffen = new Set();
    var dazu = [];
    treffer.forEach(function (tr) {
      var st = tr[0], teile = M.strichTeilen(st, tr[1].weg, tr[1].schnitt);
      teile.forEach(function (t) {   // erst die Teile sichern, dann das Original wegnehmen: bricht etwas ab, geht nichts verloren
        t.id = neueId(); t.o = st.o; t.c = st.c; t.t = st.t;
        striche.set(t.id, t); radier.neu.set(t.id, t); aendern({ op: "strich", s: strichDaten(t) }); dazu.push(t);
      });
      var s = teilSchaden(st, lageVon(st), tr[1]);
      (radier.nachzug = radier.nachzug || []).push(s);
      striche.delete(st.id); aendern({ op: "weg", id: st.id }); getroffen.add(st);
      if (radier.neu.has(st.id)) radier.neu.delete(st.id); else radier.weg.push(st);
    });
    return kand.filter(function (st) { return !getroffen.has(st); }).concat(dazu);
  }
  // Rechteck um das weggenommene Stueck: Punkte, die wegfallen oder an einer geschnittenen Verbindung liegen, samt
  // ihren Nachbarn (bis dorthin reicht die Kurve), plus Breite und etwas Rand fuer die Kurvenbiegung
  function teilSchaden(st, l, t) {
    if (l.gross) return l;
    var p = st.p, n = p.length / 3, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, seg = 0;
    function nimm(i) {
      if (i < 0 || i >= n) return;
      var x = l.sx + p[3 * i] * l.g, y = l.sy + p[3 * i + 1] * l.g;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    for (var i = 0; i < n; i++) {
      if (!t.weg[i] && !(t.schnitt[i]) && !(i > 0 && t.schnitt[i - 1])) continue;
      nimm(i - 1); nimm(i); nimm(i + 1);
      if (i + 1 < n) seg = Math.max(seg, Math.abs(p[3 * i + 3] - p[3 * i]) * l.g, Math.abs(p[3 * i + 4] - p[3 * i + 1]) * l.g);
      if (i > 0) seg = Math.max(seg, Math.abs(p[3 * i] - p[3 * i - 3]) * l.g, Math.abs(p[3 * i + 1] - p[3 * i - 2]) * l.g);
    }
    if (!isFinite(x0)) return l;
    var r = l.rm + 4 + seg * 0.5;
    return { x0: x0 - r, y0: y0 - r, x1: x1 + r, y1: y1 + r };
  }
  // Sichtbare Groesse des Radierers: ein feiner Ring, solange radiert wird (Live-Ebene, kostet nichts an der Basis)
  function ringMalen(x, y) {
    leeren(cl);
    cl.beginPath(); cl.arc(x, y, Math.max(radierRadius(), 1.5), 0, 2 * Math.PI);
    cl.lineWidth = 1; cl.strokeStyle = "rgba(214,214,214,.7)"; cl.stroke();
  }
  // Kapsel a-b mit Radius r als Teilpfade; das Viereck laeuft gleichsinnig mit den Kreisen um, sonst loescht nonzero
  // die Ueberlappung wieder aus
  function kapsel(p, ax, ay, bx, by, r) {
    var dx = bx - ax, dy = by - ay, d = Math.hypot(dx, dy);
    p.moveTo(ax + r, ay); p.arc(ax, ay, r, 0, 2 * Math.PI);
    if (!(d > 0)) return;
    var nx = -dy / d * r, ny = dx / d * r, q = [ax + nx, ay + ny, bx + nx, by + ny, bx - nx, by - ny, ax - nx, ay - ny], f = 0;
    for (var i = 0; i < 8; i += 2) f += q[i] * q[(i + 3) % 8] - q[(i + 2) % 8] * q[i + 1];
    if (f < 0) q = [q[6], q[7], q[4], q[5], q[2], q[3], q[0], q[1]];
    p.moveTo(bx + r, by); p.arc(bx, by, r, 0, 2 * Math.PI);
    p.moveTo(q[0], q[1]); p.lineTo(q[2], q[3]); p.lineTo(q[4], q[5]); p.lineTo(q[6], q[7]); p.closePath();
  }
  // Grund in einer Form (Pfad, Pixel ab Bildmitte) und Rahmen
  function grundIn(p, x0, y0, x1, y1) {
    cb.save();
    cb.clip(p, "nonzero");
    grundMalen(cb, cam, { x0: x0, y0: y0, x1: x1, y1: y1 });
    cb.restore();
  }
  // Pixel-Radierer sofort sichtbar: die Spur des Radierers (Kapsel a-b, Radius E) wird im selben Ereignis zu Grund.
  // Die neue Geometrie der Teile (runde Enden) zieht die Reparatur nach kurzer Ruhe oder am Zugende nach.
  var NACHZUG_RUHE_MS = 150;
  function spurFreimachen(ax, ay, bx, by, E) {
    var r = E + 1, p = new Path2D();
    kapsel(p, ax, ay, bx, by, r);
    grundIn(p, Math.min(ax, bx) - r, Math.min(ay, by) - r, Math.max(ax, bx) + r, Math.max(ay, by) + r);
    clearTimeout(radier.ruhe);
    radier.ruhe = setTimeout(function () { if (radier && radier.nachzug) { nachzugStarten(radier.nachzug); radier.nachzug = null; } }, NACHZUG_RUHE_MS);
  }
  function nachzugStarten(liste) { liste.forEach(function (s) { reparieren(s.x0, s.y0, s.x1, s.y1); }); }
  // Objekt-Radierer sofort sichtbar: der getroffene Strich wird im selben Ereignis zu Grund, als eine breite Linie
  // durch seine Kreise (so breit wie sein dickster Kreis samt Kantenglaettung); was darunter lag und die Punkte des
  // Hintergrunds holt die Reparatur in Bloecken nach.
  function ausblenden(st, l) {
    if (l.gross) { reparieren(-Infinity, -Infinity, Infinity, Infinity); return; }
    var t = teileVon(st, l), k = t.k, R = 0, i;
    if (!k.length) { reparieren(l.x0 - 2, l.y0 - 2, l.x1 + 2, l.y1 + 2); return; }
    for (i = 2; i < k.length; i += 3) if (k[i] > R) R = k[i];
    R += 2;
    cb.save();
    cb.beginPath(); cb.moveTo(k[0], k[1]);
    for (i = 0; i < k.length; i += 3) { cb.lineTo(k[i], k[i + 1]); reparieren(k[i] - R, k[i + 1] - R, k[i] + R, k[i + 1] + R); }
    if (k.length === 3) cb.lineTo(k[0] + 0.01, k[1]);
    cb.lineWidth = 2 * R; cb.lineCap = "round"; cb.lineJoin = "round"; cb.strokeStyle = HINTERGRUND; cb.stroke();
    cb.restore();
    for (i = 0; i < t.v.length; i++) {   // Vierecke ohne eigenen Kreis sicher mit erfassen
      var q = t.v[i], x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (var j = 0; j < q.length; j += 2) { if (q[j] < x0) x0 = q[j]; if (q[j] > x1) x1 = q[j]; if (q[j + 1] < y0) y0 = q[j + 1]; if (q[j + 1] > y1) y1 = q[j + 1]; }
      reparieren(x0 - 2, y0 - 2, x1 + 2, y1 + 2);
    }
  }
  // das scharfe Bild fuer Kamerafluege einmal am Ende des Radierzugs nachziehen statt in jedem Frame
  function scharfNachziehen() {
    if (!scharf) return;
    if (scharf.canvas.width === basis.width && scharf.canvas.height === basis.height && M.gleich(scharf.cam, cam)) {
      scharf.ctx.save(); scharf.ctx.setTransform(1, 0, 0, 1, 0, 0); scharf.ctx.drawImage(basis, 0, 0); scharf.ctx.restore();
      scharf.stand = stricheStand;
    } else scharf = null;
  }
  function radierEnde() {
    var r = radier;
    radier = null;
    clearTimeout(r.ruhe);
    if (r.nachzug) nachzugStarten(r.nachzug);
    leeren(cl);
    if (!repLaeuft) scharfNachziehen();
    if (r.weg.length || r.neu.size) {
      var neu = []; r.neu.forEach(function (st) { neu.push(st); });
      rueck.push(neu.length ? { art: "tausch", weg: r.weg, neu: neu } : { art: "radiert", liste: r.weg });
      vor.length = 0; knoepfe();
      if (!$("objekte").hidden) objekteFuellen();
    }
  }
  function radierArtSetzen(pixel, melden) {
    radierPixel = pixel; schreibenLokal("zeichnen-radierart", pixel ? "pixel" : "objekt");
    radierArtZeigen();
    if (!melden) return;
    zeigeMeldung("Radierer: " + (pixel ? "Pixel" : "ganze Striche"), null);
    setTimeout(function () { meldungZu(); }, 1800);
  }
  // Umschalter direkt am Radierer (Tim, 13.12.2026: "direkt am Radierer die Umschaltmöglichkeit zwischen Pixel oder
  // Objekt"): sichtbar, solange der Radierer an ist, auch wenn ihn die Stift-Seitentaste einschaltet.
  function radierArtZeigen() {
    $("radierobjekt").setAttribute("aria-checked", String(!radierPixel));
    $("radierpixel").setAttribute("aria-checked", String(radierPixel));
    var pop = $("radierart");
    pop.hidden = !radierModus;
    if (radierModus) unter(pop, $("radierer"));
  }
  function radierModusSetzen(an) {
    radierModus = an; $("radierer").setAttribute("aria-pressed", String(an)); vorschau.classList.toggle("radiert", an);
    radierArtZeigen();
  }
  $("radierer").addEventListener("click", function () { radierModusSetzen(!radierModus); });
  $("radierobjekt").addEventListener("click", function () { radierArtSetzen(false); });
  $("radierpixel").addEventListener("click", function () { radierArtSetzen(true); });

  // ---- Rueckgaengig ----------------------------------------------------------------
  function nachInhaltsAenderung() {
    stricheGeaendert(); knoepfe(); zeichneBasis();
    if (!$("objekte").hidden) objekteFuellen();
  }
  function rueckgaengig() {
    var a = rueck.pop(); if (!a) return;
    if (a.art === "neu") { striche.delete(a.st.id); aendern({ op: "weg", id: a.st.id }); }
    if (a.art === "radiert") a.liste.forEach(function (st) { striche.set(st.id, st); aendern({ op: "strich", s: strichDaten(st) }); });
    if (a.art === "tausch") {
      a.weg.forEach(function (st) { striche.set(st.id, st); aendern({ op: "strich", s: strichDaten(st) }); });
      a.neu.forEach(function (st) { striche.delete(st.id); aendern({ op: "weg", id: st.id }); });
    }
    vor.push(a); nachInhaltsAenderung();
  }
  function wiederholen() {
    var a = vor.pop(); if (!a) return;
    if (a.art === "neu") { striche.set(a.st.id, a.st); aendern({ op: "strich", s: strichDaten(a.st) }); }
    if (a.art === "radiert") a.liste.forEach(function (st) { striche.delete(st.id); aendern({ op: "weg", id: st.id }); });
    if (a.art === "tausch") {
      a.neu.forEach(function (st) { striche.set(st.id, st); aendern({ op: "strich", s: strichDaten(st) }); });
      a.weg.forEach(function (st) { striche.delete(st.id); aendern({ op: "weg", id: st.id }); });
    }
    rueck.push(a); nachInhaltsAenderung();
  }
  function knoepfe() { $("rueck").disabled = !rueck.length; $("vor").disabled = !vor.length; verlaufStand++; lokalSchreiben(); }
  // Verlauf im Browserspeicher: nur Verweise (Strich-Kennungen), die Strichdaten liegen schon im Aenderungsprotokoll.
  // Er wird in derselben Transaktion wie die Aenderungen geschrieben (alles oder nichts), nie im Strichpfad selbst.
  // Mit Server (Cockpit): Der Server haelt nur den Stand, radierte Striche sind dort weg. Darum liegen im Verlauf die
  // Strichdaten selbst (Fassung 2), je Geraet und Server-Adresse in einer eigenen IndexedDB. Beim Laden wird jeder Eintrag
  // gegen den Stand des Servers geprueft; was nicht mehr passt, wird mit Meldung verworfen.
  function verlaufEintragOut(a) {
    var ref = API ? strichDaten : function (st) { return st.id; };
    if (a.art === "neu") return { a: "neu", id: ref(a.st) };
    if (a.art === "radiert") return { a: "radiert", ids: a.liste.map(ref) };
    return { a: "tausch", weg: a.weg.map(ref), neu: a.neu.map(ref) };
  }
  function verlaufSpeicherform() { return { v: API ? 2 : 1, rueck: rueck.map(verlaufEintragOut), vor: vor.map(verlaufEintragOut) }; }
  // Gegenstueck: Eintraege mit Strichen aus der Karte aller je gespeicherten Striche (id -> Daten); null, wenn einer fehlt
  function verlaufEintragIn(e, alle) {
    function hole(id) { if (typeof id === "object") return strichAusDaten(id); var d = alle.get(id); if (!d) throw new Error("Strich " + id + " fehlt im Protokoll"); return strichAusDaten(d); }
    if (e.a === "neu") return { art: "neu", st: hole(e.id) };
    if (e.a === "radiert") return { art: "radiert", liste: e.ids.map(hole) };
    if (e.a === "tausch") return { art: "tausch", weg: e.weg.map(hole), neu: e.neu.map(hole) };
    throw new Error("unbekannter Eintrag " + e.a);
  }
  function verlaufIds(v) {
    var ids = [];
    (v.rueck || []).concat(v.vor || []).forEach(function (e) {
      [e.id].concat(e.ids || [], e.weg || [], e.neu || []).forEach(function (i) { if (i != null) ids.push(i); });
    });
    return ids;
  }
  $("rueck").addEventListener("click", rueckgaengig);
  $("vor").addEventListener("click", wiederholen);

  // ---- Speichern -------------------------------------------------------------------
  // Mit data-api: Warteschlange im localStorage, nacheinander an den Server gesendet, nichts geht bei Funkloch verloren.
  // Ohne: das Aenderungsprotokoll liegt nur im Browser (IndexedDB, jeder Besucher hat seinen eigenen Raum).
  var API = KONF.api || "";
  var schlange = API ? lesenLokal("zeichnen-schlange", []) : [], sendetGerade = false, fehlversuche = 0, wiederUhr = 0;
  // IndexedDB statt localStorage: dessen Grenze (ca. 5 MB) war ab ~200k Punkten erreicht und Striche gingen verloren.
  // Je Aenderung ein Eintrag, angehaengt statt das ganze Protokoll neu zu schreiben.
  var DB_NAME = API ? "0nedraw-verlauf[" + API + "]" : KONF.speicher ? "0nedraw[" + KONF.speicher + "]" : "0nedraw", LS_PROTOKOLL = PRAEFIX + "0nedraw-protokoll";
  var db = null, dbVersprechen = null, lokalBereit = false, lokalLaeuft = false, lokalFehl = 0, lokalUhr = 0;
  var offen = [];                       // Aenderungen, die noch nicht in IndexedDB liegen
  var verlaufStand = 0, verlaufGeschrieben = 0;   // Zaehler: Rueckgaengig-/Wiederholen-Verlauf geaendert / schon in IndexedDB
  function idbOeffnen() {
    if (dbVersprechen) return dbVersprechen;
    dbVersprechen = new Promise(function (ok, nein) {
      if (!window.indexedDB) { nein(new Error("IndexedDB nicht verfügbar")); return; }
      var q = indexedDB.open(DB_NAME, 1);
      q.onupgradeneeded = function () { q.result.createObjectStore("ops", { autoIncrement: true }); q.result.createObjectStore("meta"); };
      q.onsuccess = function () { db = q.result; ok(db); };
      q.onerror = function () { nein(q.error || new Error("IndexedDB nicht zu öffnen")); };
      q.onblocked = function () { nein(new Error("IndexedDB blockiert")); };
    }).catch(function (e) { dbVersprechen = null; throw e; });
    return dbVersprechen;
  }
  // eine Transaktion; fn bekommt (ops, meta) und darf eine Anfrage zurueckgeben, deren Ergebnis nach dem Abschluss ankommt
  function idbTx(fn) {
    return idbOeffnen().then(function (d) {
      return new Promise(function (ok, nein) {
        var tx, anfrage;
        try { tx = d.transaction(["ops", "meta"], "readwrite"); anfrage = fn(tx.objectStore("ops"), tx.objectStore("meta")); }
        catch (e) { if (tx) { try { tx.abort(); } catch (e2) { /* schon beendet */ } } nein(e); return; }
        tx.oncomplete = function () { ok(anfrage && anfrage.result); };
        tx.onabort = tx.onerror = function () { nein(tx.error || new Error("IndexedDB-Schreiben abgebrochen")); };
      });
    });
  }
  // Alter Stand aus localStorage: erst vollstaendig schreiben, zurueckLESEN und vergleichen, dann erst den alten Eintrag loeschen.
  function lokalLaden() {
    var roh = localStorage.getItem(LS_PROTOKOLL), alt = null;
    if (roh != null) {
      try { alt = JSON.parse(roh); if (!Array.isArray(alt)) throw new Error("kein Protokoll"); }
      catch (e) { return Promise.reject(new Error("alter lokaler Stand unlesbar: " + e.message)); }
    }
    var schritt = Promise.resolve();
    if (alt) {
      schritt = idbTx(function (ops, meta) {
        var m = meta.get("ls-uebernommen:" + LS_PROTOKOLL);   // schon geschrieben (Absturz vor dem Loeschen)? dann nicht doppelt
        m.onsuccess = function () { if (!m.result) { alt.forEach(function (op) { ops.add(op); }); meta.put(true, "ls-uebernommen:" + LS_PROTOKOLL); } };
      });
    }
    return schritt.then(function () {
      return idbTx(function (ops) { return ops.getAll(); });
    }).then(function (ist) {
      if (alt) {
        var ok = ist.length >= alt.length;
        for (var i = 0; ok && i < alt.length; i++) ok = JSON.stringify(ist[i]) === JSON.stringify(alt[i]);
        if (!ok) throw new Error("Rückleseprobe stimmt nicht, alter Stand bleibt erhalten");
        localStorage.removeItem(LS_PROTOKOLL);
      }
      return ist;
    });
  }
  function lokalSchreiben() {
    if (!lokalBereit || lokalLaeuft || (!offen.length && verlaufStand === verlaufGeschrieben)) return;
    var stapel = [], stand = 0;
    lokalLaeuft = true;
    // Stapel und Verlauf werden erst in der Transaktion gelesen (nach dem Ende der laufenden Bedienung): beide passen so zusammen
    idbTx(function (ops, meta) {
      stapel = offen.slice(); stand = verlaufStand;
      stapel.forEach(function (op) { ops.add(op); });
      if (stand !== verlaufGeschrieben) meta.put(verlaufSpeicherform(), "verlauf");
    }).then(function () {
      offen.splice(0, stapel.length); lokalLaeuft = false; lokalFehl = 0; verlaufGeschrieben = stand;
      if (meldungArt === "lokal") meldungZu();
      lokalSchreiben();
      if (!lebt && !offen.length && verlaufStand === verlaufGeschrieben && db) db.close();
    }).catch(function (err) {
      lokalLaeuft = false; lokalFehl++;
      console.error("0nedraw lokal speichern: " + err.message);
      zeigeMeldung("Lokales Zwischenspeichern fehlgeschlagen (" + err.message + "). Bleibt im Speicher, neuer Versuch läuft.", "Erneut versuchen", function () { clearTimeout(lokalUhr); lokalSchreiben(); }, "lokal");
      clearTimeout(lokalUhr);
      lokalUhr = setTimeout(lokalSchreiben, Math.min(30000, 1500 * Math.pow(2, lokalFehl - 1)));
    });
  }
  an(window, "beforeunload", function (e) { if ((offen.length || verlaufStand !== verlaufGeschrieben) && meldungArt === "lokal") { e.preventDefault(); e.returnValue = ""; } });
  function strichDaten(st) { return { id: st.id, o: st.o, L: st.L, ax: st.ax.toString(), ay: st.ay.toString(), w: st.w, c: st.c, p: st.p, t: st.t, z: st.z }; }
  function strichAusDaten(d) {
    return M.vorbereiten({ id: d.id, o: d.o, L: d.L, ax: BigInt(d.ax), ay: BigInt(d.ay), w: d.w, c: d.c, p: d.p, t: d.t, z: d.z });
  }
  function aendern(op) {
    if (!API) { offen.push(op); lokalSchreiben(); }
    else { schlange.push(op); schreibenLokal("zeichnen-schlange", schlange); senden(); }
    if (op.op !== "objekt") melde("strich", { op: op.op, anzahl: striche.size });
  }
  function anmelden() {
    if (KONF.anmelden) location.href = KONF.anmelden + encodeURIComponent(location.pathname + location.hash);
    throw new Error("abgemeldet");
  }
  function senden() {
    if (!API || sendetGerade || !schlange.length) return;
    var stapel = [], laenge = 0;
    for (var i = 0; i < schlange.length && stapel.length < 400; i++) {
      var l = JSON.stringify(schlange[i]).length;
      if (stapel.length && laenge + l > STAPEL_ZEICHEN) break;
      stapel.push(schlange[i]); laenge += l;
    }
    sendetGerade = true;
    fetch(API + "/aendern", {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json", "X-CSRF": KONF.csrf || "" },
      body: JSON.stringify({ ops: stapel })
    }).then(function (r) {
      if (r.status === 401) anmelden();
      if (!r.ok) return r.json().catch(function () { return {}; }).then(function (j) { throw new Error(j.fehler || "HTTP " + r.status); });
      schlange.splice(0, stapel.length); schreibenLokal("zeichnen-schlange", schlange);
      sendetGerade = false; fehlversuche = 0;
      if (meldungArt === "speichern") meldungZu();
      senden();
    }).catch(function (err) {
      sendetGerade = false; fehlversuche++;
      console.error("0nedraw speichern: " + err.message);
      zeigeMeldung("Nicht gespeichert (" + err.message + "). Bleibt auf dem Gerät, neuer Versuch läuft.", "Jetzt senden", function () { clearTimeout(wiederUhr); senden(); }, "speichern");
      clearTimeout(wiederUhr);
      wiederUhr = setTimeout(senden, Math.min(30000, 1500 * Math.pow(2, fehlversuche - 1)));
    });
  }
  an(window, "online", senden);

  var meldungArt = null;
  function zeigeMeldung(text, knopf, aktion, art) {
    meldungArt = art || null;
    $("meldungtext").textContent = text;
    var b = $("meldungknopf");
    b.hidden = !knopf; b.textContent = knopf || ""; b.onclick = aktion || null;
    $("meldung").hidden = false;
  }
  function meldungZu() { $("meldung").hidden = true; meldungArt = null; }

  // faltet ein Aenderungsprotokoll in die Karten (gleiche Regeln wie der Server)
  function falten(ops, neu) {
    ops.forEach(function (op) {
      if (op.op === "strich") { neu.delete(op.s.id); neu.set(op.s.id, strichAusDaten(op.s)); }
      else if (op.op === "weg") neu.delete(op.id);
      else if (op.op === "objekt") { var k = M.kameraAusText(op.o.kamera); if (k) objekte.set(op.o.id, { id: op.o.id, kamera: k, t: op.o.t }); }
    });
  }
  function uebernehmen(neu) {
    if (!lebt) return;
    striche.forEach(function (st, id) { if (!neu.has(id)) neu.set(id, st); });   // waehrend des Ladens gezeichnet
    striche = neu; stricheGeaendert();
    huelle.dataset.geladen = "1";
    if (!gast) document.body.dataset.geladen = "1";
    zeichneBasis();
    melde("geladen", { anzahl: striche.size });
  }
  // gespeicherten Verlauf wiederherstellen; Fehler laut, der Verlauf bleibt dann leer (Zeichnung selbst ist unberuehrt)
  function verlaufUebernehmen(v, alle) {
    var eigene = rueck.length || vor.length, verworfen = false;
    if (!eigene) verlaufGeschrieben = verlaufStand;   // nichts Neues seit dem Start: nichts zu schreiben
    if (!v) return;
    try {
      if (v.v !== (API ? 2 : 1)) throw new Error("unbekannte Fassung " + v.v);
      var r = v.rueck.map(function (e) { return verlaufEintragIn(e, alle); }), w = v.vor.map(function (e) { return verlaufEintragIn(e, alle); });
      if (API) {
        // passt ein Eintrag nicht zum Stand des Servers (anderswo veraendert), wird er verworfen, nie still
        var vorher = r.length + w.length;
        r = verlaufPassend(r, true); w = verlaufPassend(w, false);
        var weg = vorher - r.length - w.length;
        if (weg) {
          console.error("0nedraw Verlauf: " + weg + " Einträge passen nicht mehr zum Server und wurden verworfen");
          zeigeMeldung(weg + (weg === 1 ? " Eintrag" : " Einträge") + " im Rückgängig-Verlauf passten nicht mehr zum gespeicherten Stand und wurden verworfen.", "OK", meldungZu, "verlauf");
          verworfen = true;
        }
      }
      // waehrend des Ladens schon Gezeichnetes bleibt obenauf; dann gilt nur sein eigenes Wiederholen
      rueck = r.concat(rueck); if (!eigene) vor = w;
      knoepfe();
      if (!eigene && !verworfen) verlaufGeschrieben = verlaufStand;   // Verworfenes muss noch zurueckgeschrieben werden
    } catch (err) {
      console.error("0nedraw Verlauf laden: " + err.message);
      zeigeMeldung("Rückgängig-Verlauf nicht wiederhergestellt (" + err.message + "). Die Zeichnung ist vollständig.", null, null, "verlauf");
      setTimeout(function () { if (meldungArt === "verlauf") meldungZu(); }, 9000);
    }
  }
  // Spielt eine Liste (Rueckgaengig: vom Ende her ruecknehmen; Wiederholen: vom Ende her anwenden) gegen die Strich-Kennungen des
  // Servers durch. Ein Eintrag gilt nur, wenn seine Striche jetzt so da sind, wie er sie voraussetzt; die anderen fallen heraus.
  function verlaufPassend(liste, rueckwaerts) {
    var da = new Set(striche.keys()), gut = [];
    for (var i = liste.length - 1; i >= 0; i--) {
      var a = liste[i], mehr, weniger;   // mehr: Striche, die danach da sind; weniger: danach weg
      if (a.art === "neu") { mehr = rueckwaerts ? [] : [a.st]; weniger = rueckwaerts ? [a.st] : []; }
      else if (a.art === "radiert") { mehr = rueckwaerts ? a.liste : []; weniger = rueckwaerts ? [] : a.liste; }
      else { mehr = rueckwaerts ? a.weg : a.neu; weniger = rueckwaerts ? a.neu : a.weg; }
      // Voraussetzung: was danach weg sein soll, ist jetzt da; was danach da sein soll, ist jetzt weg
      if (!weniger.every(function (st) { return da.has(st.id); }) || !mehr.every(function (st) { return !da.has(st.id); })) continue;
      weniger.forEach(function (st) { da.delete(st.id); }); mehr.forEach(function (st) { da.add(st.id); });
      gut.unshift(a);
    }
    return gut;
  }
  // Verlauf des Cockpits aus dem Browserspeicher; schlaegt das fehl, bleibt die Zeichnung (vom Server) unberuehrt, der Verlauf leer
  function verlaufLadenApi() {
    idbOeffnen().then(function () {
      return idbTx(function (ops, meta) { return meta.get("verlauf"); });
    }).then(function (v) {
      verlaufUebernehmen(v || null, null);
      lokalBereit = true; lokalSchreiben();
      huelle.dataset.verlauf = "1";
    }).catch(function (err) {
      console.error("0nedraw Verlauf lesen: " + err.message);
      zeigeMeldung("Rückgängig-Verlauf nicht geladen (" + err.message + "). Neuer Verlauf wird nicht gespeichert.", "OK", meldungZu, "verlauf");
      huelle.dataset.verlauf = "1";
    });
  }
  function laden() {
    if (!API) {
      var verlaufGelesen = null, alle = new Map();
      idbOeffnen().then(lokalLaden).then(function (protokoll) {
        return idbTx(function (ops, meta) { return meta.get("verlauf"); }).then(function (v) { verlaufGelesen = v || null; return protokoll; });
      }).then(function (protokoll) {
        var neu = new Map();
        falten(protokoll, neu);
        protokoll.forEach(function (op) { if (op.op === "strich") alle.set(op.s.id, op.s); });
        // verdichten: nur der Stand bleibt (Rueckgaengig-Spuren fallen weg), damit das Protokoll nicht endlos waechst.
        // Striche, auf die der gespeicherte Verlauf noch zeigt, bleiben als "strich" + "weg" erhalten.
        var dicht = [];
        objekte.forEach(function (o) { dicht.push({ op: "objekt", o: { id: o.id, kamera: M.kameraText(o.kamera), t: o.t } }); });
        if (verlaufGelesen) {
          var gesehen = new Set();
          verlaufIds(verlaufGelesen).forEach(function (id) {
            if (neu.has(id) || gesehen.has(id) || !alle.has(id)) return;
            gesehen.add(id); dicht.push({ op: "strich", s: alle.get(id) }, { op: "weg", id: id });
          });
        }
        neu.forEach(function (st) { dicht.push({ op: "strich", s: strichDaten(st) }); });
        if (dicht.length >= protokoll.length) return neu;
        return idbTx(function (ops) { ops.clear(); dicht.forEach(function (op) { ops.add(op); }); }).then(function () { return neu; });
      }).then(function (neu) {
        uebernehmen(neu);
        verlaufUebernehmen(verlaufGelesen, alle);
        lokalBereit = true; lokalSchreiben();
        if (meldungArt === "laden") meldungZu();
        if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () { /* nur ein Wunsch an den Browser */ });
      }).catch(function (err) {
        console.error("0nedraw laden: " + err.message);
        zeigeMeldung("Zeichnung nicht geladen (" + err.message + "). Der alte Stand bleibt unangetastet.", "Erneut laden", function () { meldungZu(); laden(); }, "laden");
      });
      return;
    }
    fetch(API + "/daten", { credentials: "same-origin", cache: "no-store" }).then(function (r) {
      if (r.status === 401) anmelden();
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    }).then(function (d) {
      var neu = new Map();
      d.striche.forEach(function (s) { neu.set(s.id, strichAusDaten(s)); });
      d.objekte.forEach(function (o) { var k = M.kameraAusText(o.kamera); if (k) objekte.set(o.id, { id: o.id, kamera: k, t: o.t }); });
      falten(schlange, neu);   // noch nicht gesendete eigene Aenderungen obendrauf
      uebernehmen(neu);
      if (meldungArt === "laden") meldungZu();
      verlaufLadenApi();
    }).catch(function (err) {
      console.error("0nedraw laden: " + err.message);
      zeigeMeldung("Zeichnung nicht geladen (" + err.message + ").", "Erneut laden", function () { meldungZu(); laden(); }, "laden");
    });
  }

  // ---- Farbe und Breite ------------------------------------------------------------
  function paletteBauen() {
    var p = $("palette"); p.textContent = "";
    p.setAttribute("role", "menu");
    FARBEN.forEach(function (f) {
      var b = document.createElement("button"); b.type = "button"; b.className = "wahl"; b.setAttribute("role", "menuitemradio");
      b.setAttribute("aria-label", "Farbe " + f); b.setAttribute("aria-checked", String(einst.farbe === f));
      var s = document.createElement("span"); s.className = "punkt"; s.style.background = f; b.appendChild(s);
      b.addEventListener("click", function () { einst.farbe = f; einstGeaendert(); });
      p.appendChild(b);
    });
    var t = document.createElement("div"); t.className = "trenner"; p.appendChild(t);
    BREITEN.forEach(function (w, i) {
      var b = document.createElement("button"); b.type = "button"; b.className = "wahl"; b.setAttribute("role", "menuitemradio");
      p.appendChild(breiteWahl(w, i));
    });
  }
  function breiteWahl(w, i, danach) {
    var b = document.createElement("button"); b.type = "button"; b.className = "wahl"; b.setAttribute("role", "menuitemradio");
    b.setAttribute("aria-label", BREITEN_NAMEN[i]); b.setAttribute("aria-checked", String(einst.stufe === i));
    var s = document.createElement("span"); s.className = "linie"; s.style.height = Math.max(2, Math.round(w)) + "px"; b.appendChild(s);
    b.addEventListener("click", function () { einst.stufe = i; einst.breite = Math.min(2, [0, 1, 1, 2, 2][i]); einstGeaendert(); if (danach) danach(); });
    return b;
  }
  function breitenBauen() {
    var p = $("breiten"); p.textContent = "";
    BREITEN.forEach(function (w, i) { p.appendChild(breiteWahl(w, i, breitenZu)); });
  }
  function breiteZeigen() { $("breitelinie").style.strokeWidth = String([1.2, 2.2, 3.4, 4.8, 7][einst.stufe]); }
  function einstGeaendert() {
    schreibenLokal("zeichnen-einstellung", einst); $("farbpunkt").style.background = einst.farbe; paletteBauen(); breitenBauen(); breiteZeigen();
    if (radier) ringMalen(radier.lx, radier.ly);
  }
  // Popup direkt unter seinem Knopf
  function unter(pop, knopf) {
    var r = knopf.getBoundingClientRect(), b = pop.offsetWidth || 0;
    pop.style.left = Math.max(8, Math.min(window.innerWidth - b - 8, r.left + r.width / 2 - b / 2)) + "px";
  }
  function breitenZu() { $("breiten").hidden = true; $("breite").setAttribute("aria-expanded", "false"); }
  $("breite").addEventListener("click", function () {
    var auf = $("breiten").hidden;
    if (auf) { paletteZu(); menueZu(); objekteZu(); uebersichtZu(); breitenBauen(); $("breiten").hidden = false; unter($("breiten"), $("breite")); } else breitenZu();
    $("breite").setAttribute("aria-expanded", String(auf));
  });
  an(document, "pointerdown", function (e) {
    if (!$("breiten").hidden && !$("breiten").contains(e.target) && !$("breite").contains(e.target)) {
      breitenZu();
      if (e.target === vorschau) { e.stopPropagation(); e.preventDefault(); }   // Tipp zum Schliessen malt keinen Punkt
    }
  }, true);
  function paletteZu() { $("palette").hidden = true; $("farbe").setAttribute("aria-expanded", "false"); }
  $("farbe").addEventListener("click", function () {
    var auf = $("palette").hidden;
    if (auf) { breitenZu(); paletteBauen(); $("palette").hidden = false; unter($("palette"), $("farbe")); objekteZu(); uebersichtZu(); } else paletteZu();
    $("farbe").setAttribute("aria-expanded", String(auf));
  });
  an(document, "pointerdown", function (e) {
    if (!$("palette").hidden && !$("palette").contains(e.target) && !$("farbe").contains(e.target)) {
      paletteZu();
      if (e.target === vorschau) { e.stopPropagation(); e.preventDefault(); }   // Tipp zum Schliessen malt keinen Punkt
    }
  }, true);

  // ---- Menue (die ueblichen Grundfunktionen an einem Ort) ----------------------------
  var MENUE = [
    ["Farbe und Breite", function () { $("farbe").click(); }],
    ["Radierer", function () { radierModusSetzen(!radierModus); }, function () { return radierModus; }],
    ["Pixel-Radierer", function () { radierArtSetzen(!radierPixel, true); }, function () { return radierPixel; }],
    ["Rückgängig", rueckgaengig, function () { return !rueck.length; }, "dis"],
    ["Wiederholen", wiederholen, function () { return !vor.length; }, "dis"],
    ["Alles zeigen", allesZeigen, function () { return !striche.size; }, "dis"],
    ["Als PNG sichern", pngSichern],
    ["Neue Zeichnung", neueZeichnung, function () { return !striche.size; }, "dis"]
  ];
  function menueZu() { $("menue").hidden = true; $("menueknopf").setAttribute("aria-expanded", "false"); }
  function menueAuf() {
    paletteZu(); objekteZu(); uebersichtZu();
    var m = $("menue"); m.textContent = "";
    MENUE.forEach(function (e) {
      var b = document.createElement("button"); b.type = "button"; b.className = "eintrag"; b.setAttribute("role", "menuitem");
      b.textContent = e[0];
      if (e[3] === "dis" && e[2]()) b.disabled = true;
      if (e[3] !== "dis" && e[2] && e[2]()) { b.setAttribute("role", "menuitemcheckbox"); b.setAttribute("aria-checked", "true"); }
      b.addEventListener("click", function () { menueZu(); e[1](); });
      m.appendChild(b);
    });
    m.hidden = false; $("menueknopf").setAttribute("aria-expanded", "true");
    if (!gast) { m.style.right = "auto"; unter(m, $("menueknopf")); }   // eigene Seite: Menue unter bzw. ueber seinem Knopf (die Leiste liegt nicht mehr am rechten Rand)
  }
  $("menueknopf").addEventListener("click", function () { if ($("menue").hidden) menueAuf(); else menueZu(); });
  an(document, "pointerdown", function (e) {
    if (!$("menue").hidden && !$("menue").contains(e.target) && !$("menueknopf").contains(e.target)) {
      menueZu();
      if (e.target === vorschau) { e.stopPropagation(); e.preventDefault(); }   // Tipp zum Schliessen malt keinen Punkt
    }
  }, true);
  function allesZeigen() {
    var g = M.rahmenGesamt(rahmen());
    if (g) fliegeZu(M.kameraFuer(g.L, g.mx2, g.my2, g.ext, W, H, 0.8));
  }
  function pngSichern() {
    exaktErzwingen();
    basis.toBlob(function (blob) {
      if (!blob) { zeigeMeldung("PNG konnte nicht erzeugt werden.", null); return; }
      var a = document.createElement("a"), url = URL.createObjectURL(blob);
      a.href = url; a.download = "0nedraw.png"; document.body.appendChild(a); a.click(); a.remove();
      window.setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
    }, "image/png");
  }
  // Leeren ist ein einziger Schritt im Rueckgaengig-Verlauf (kein Rueckfrage-Dialog)
  function neueZeichnung() {
    var liste = [];
    striche.forEach(function (st) { liste.push(st); });
    if (!liste.length) return;
    liste.forEach(function (st) { striche.delete(st.id); aendern({ op: "weg", id: st.id }); });
    rueck.push({ art: "radiert", liste: liste }); vor.length = 0; nachInhaltsAenderung();
    zeigeMeldung("Neue Zeichnung. Die alte ist mit Rückgängig zurück.", "Rückgängig", function () { meldungZu(); rueckgaengig(); }, "neu");
    setTimeout(function () { if (meldungArt === "neu") meldungZu(); }, 9000);
  }

  // ---- Vorschaubild eines Objekts ----------------------------------------------------
  var bildCache = new Map();            // id -> { stand, url }  (Vorschauen nur neu, wenn sich Striche aendern)
  function vorschauCanvas(id, r, px, nurEigene) {
    var c = document.createElement("canvas"), dpr = Math.min(window.devicePixelRatio || 1, 3);
    c.width = Math.round(px * dpr); c.height = Math.round(px * dpr);
    var ctx = c.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, px / 2 * dpr, px / 2 * dpr);
    var k = M.kameraFuer(r.L, r.mx2, r.my2, r.ext, px, px, 0.8);
    striche.forEach(function (st) { if (!nurEigene || st.o === id) strichMalen(ctx, k, px, px, st); });
    return c;
  }
  function vorschauBild(id, r) {
    var e = bildCache.get(id);
    if (!e || e.stand !== stricheStand) {
      e = { stand: stricheStand, url: vorschauCanvas(id, r, VORSCHAU_PX, true).toDataURL() };
      bildCache.set(id, e);
    }
    return e.url;
  }

  // ---- Objektansicht ---------------------------------------------------------------
  // In der aktuellen Zoomstufe: kleine Objekte bekommen einen Ring und daneben eine groessere Vorschau, Objekte
  // ausserhalb des Bildes stehen als Vorschau am Rand in ihrer Richtung. Antippen zoomt hin (kein Sprung).
  var uebersichtOffen = false;
  var knotenCache = new Map();          // id -> { ring, karte, img }
  function uebersichtAuf() {
    paletteZu(); objekteZu();
    uebersichtOffen = true;
    $("uebersicht").hidden = false; $("liste").hidden = false;
    $("objekteknopf").setAttribute("aria-expanded", "true");
    uebersichtSetzen();
  }
  function uebersichtZu() {
    if (!uebersichtOffen) return;
    uebersichtOffen = false;
    $("uebersicht").hidden = true; $("liste").hidden = true;
    $("objekteknopf").setAttribute("aria-expanded", "false");
  }
  function knoten(id) {
    var k = knotenCache.get(id);
    if (k) return k;
    var ring = document.createElement("button"); ring.type = "button"; ring.className = "ring"; ring.setAttribute("aria-label", "Zum Objekt zoomen");
    var karte = document.createElement("button"); karte.type = "button"; karte.className = "karte"; karte.setAttribute("aria-label", "Zum Objekt zoomen");
    var img = document.createElement("img"); img.alt = ""; img.draggable = false; karte.appendChild(img);
    var hin = function () { zuObjekt(id); };
    ring.addEventListener("click", hin); karte.addEventListener("click", hin);
    k = { ring: ring, karte: karte, img: img };
    knotenCache.set(id, k);
    $("uebersicht").appendChild(ring); $("uebersicht").appendChild(karte);
    return k;
  }
  function ueberlappt(a, liste) {
    for (var i = 0; i < liste.length; i++) {
      var b = liste[i];
      if (a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1]) return true;
    }
    return false;
  }
  function uebersichtSetzen() {
    var R = rahmen(), hw = W / 2, hh = H / 2, oben = 56 - hh, unten = hh - 8;
    var lb = $("leiste").getBoundingClientRect(), leisteUnten = lb.top > hh;   // Leiste unten (schmale eigene Seite) oder oben
    if (leisteUnten) unten = lb.top - hh - 8; else oben = Math.max(56, lb.bottom) - hh;
    var liste = M.ansicht(cam, R, W, H, VORSCHAU_PX / 2 + 10);
    var belegt = [[-hw, -hh, hw, oben]], faeden = "", gesehen = {}, karten = 0;
    if (leisteUnten) belegt.push([-hw, lb.top - hh, hw, hh]);
    var zb = $("zoomknoepfe").getBoundingClientRect();
    belegt.push([zb.left - hw - 6, zb.top - hh - 6, zb.right - hw + 6, zb.bottom - hh + 6]);
    var ringe = [];
    liste.forEach(function (e) {
      gesehen[e.id] = true;
      var k = knoten(e.id), r = R.get(e.id);
      // Ring: um kleine Objekte und um sichtbare grosse (dort als Rahmen um das Ganze)
      var rr = Math.max(14, e.gr * 0.62 + 8);
      if (e.drin) {
        k.ring.hidden = false;
        k.ring.classList.toggle("gross", !e.klein);
        k.ring.style.cssText = "left:" + (hw + e.x - rr).toFixed(1) + "px;top:" + (hh + e.y - rr).toFixed(1) + "px;width:" + (2 * rr).toFixed(1) + "px;height:" + (2 * rr).toFixed(1) + "px";
        ringe.push([e.x - rr, e.y - rr, e.x + rr, e.y + rr]);
      } else k.ring.hidden = true;
      // vergroesserte Vorschau: fuer Kleines im Bild und fuer alles ausserhalb, hoechstens MAX_VORSCHAUEN
      var brauchtKarte = (e.drin ? e.klein : true) && karten < MAX_VORSCHAUEN;
      if (!brauchtKarte) { k.karte.hidden = true; return; }
      var g = VORSCHAU_PX, pos = null;
      if (e.drin) {
        // Plaetze rund um den Ring, nach aussen zuerst (weg von der Bildmitte)
        var w0 = Math.atan2(e.y || 1e-9, e.x || 1e-9), d = rr + 10 + g / 2;
        for (var i = 0; i < 12 && !pos; i++) {
          var w = w0 + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * Math.PI / 6;
          var cx = e.x + Math.cos(w) * d, cy = e.y + Math.sin(w) * d;
          var box = [cx - g / 2, cy - g / 2, cx + g / 2, cy + g / 2];
          if (box[0] < -hw + 4 || box[2] > hw - 4 || box[1] < oben || box[3] > unten) continue;
          if (ueberlappt(box, belegt)) continue;
          pos = box;
        }
      } else {
        var b0 = [e.rx - g / 2, e.ry - g / 2, e.rx + g / 2, e.ry + g / 2];
        if (b0[1] < oben) { b0[3] += oben - b0[1]; b0[1] = oben; }
        if (!ueberlappt(b0, belegt)) pos = b0;
      }
      if (!pos) { k.karte.hidden = true; return; }
      belegt.push(pos); karten++;
      k.karte.hidden = false;
      k.karte.classList.toggle("draussen", !e.drin);
      k.karte.style.left = (hw + pos[0]).toFixed(1) + "px"; k.karte.style.top = (hh + pos[1]).toFixed(1) + "px";
      k.karte.style.width = g + "px"; k.karte.style.height = g + "px";
      var url = vorschauBild(e.id, r);
      if (k.img.getAttribute("src") !== url) k.img.src = url;
      // Faden vom Ring (bzw. Rand in Richtung des Objekts) zur Vorschau
      var mx = (pos[0] + pos[2]) / 2, my = (pos[1] + pos[3]) / 2;
      if (e.drin) {
        var dx = mx - e.x, dy = my - e.y, l = Math.hypot(dx, dy) || 1;
        var x1 = e.x + dx / l * rr, y1 = e.y + dy / l * rr;
        var t = Math.min(Math.abs((g / 2) / (dx || 1e-9)), Math.abs((g / 2) / (dy || 1e-9)));
        var x2 = mx - dx * t, y2 = my - dy * t;
        faeden += '<line x1="' + (hw + x1).toFixed(1) + '" y1="' + (hh + y1).toFixed(1) + '" x2="' + (hw + x2).toFixed(1) + '" y2="' + (hh + y2).toFixed(1) + '"/>';
      } else {
        // Pfeilspitze an der Kante der Vorschau, die zum Objekt zeigt
        var ux = isFinite(e.x) ? e.x : Math.sign(e.x), uy = isFinite(e.y) ? e.y : Math.sign(e.y), ul = Math.hypot(ux, uy) || 1;
        ux /= ul; uy /= ul;
        var tt = Math.min(Math.abs((g / 2 + 7) / (ux || 1e-9)), Math.abs((g / 2 + 7) / (uy || 1e-9)));
        var px2 = mx + ux * tt, py2 = my + uy * tt, nx = -uy, ny = ux;
        faeden += '<path class="spitze" d="M' + (hw + px2 + ux * 5).toFixed(1) + " " + (hh + py2 + uy * 5).toFixed(1) +
          "L" + (hw + px2 + nx * 4).toFixed(1) + " " + (hh + py2 + ny * 4).toFixed(1) + "L" + (hw + px2 - nx * 4).toFixed(1) + " " + (hh + py2 - ny * 4).toFixed(1) + 'Z"/>';
      }
    });
    knotenCache.forEach(function (k, id) { if (!gesehen[id]) { k.ring.hidden = true; k.karte.hidden = true; } });
    $("faeden").innerHTML = faeden;
    $("uebersicht").dataset.anzahl = String(liste.length);
  }
  $("objekteknopf").addEventListener("click", function () { if (uebersichtOffen) uebersichtZu(); else uebersichtAuf(); });

  // ---- Objektliste (alle Objekte mit Vorschau, Zoomstufe und Zeit) -------------------
  function objekteFuellen() {
    var liste = $("objektliste"); liste.textContent = "";
    var eintraege = [], R = rahmen();
    objekte.forEach(function (o) { var r = R.get(o.id); if (r) eintraege.push({ o: o, r: r }); });
    eintraege.sort(function (a, b) { return b.o.t - a.o.t; });
    if (!eintraege.length) { var leer = document.createElement("div"); leer.className = "leer"; liste.appendChild(leer); return; }
    eintraege.forEach(function (e, i) {
      var b = document.createElement("button"); b.type = "button"; b.className = "objekt";
      var c = vorschauCanvas(e.o.id, e.r, 64, false);
      var t = document.createElement("span"), name = document.createElement("span"), info = document.createElement("span");
      name.className = "name"; name.textContent = "Objekt " + (eintraege.length - i);
      var z = M.zoomText(e.o.kamera);
      info.className = "info"; info.textContent = "Zoom " + z.basis;
      if (z.hoch) { var sup = document.createElement("sup"); sup.textContent = z.hoch; info.appendChild(sup); }
      info.appendChild(document.createTextNode(" · " + new Date(e.o.t).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })));
      t.appendChild(name); t.appendChild(info);
      b.appendChild(c); b.appendChild(t);
      b.addEventListener("click", function () {
        if (window.matchMedia("(max-width: 599px)").matches) objekteZu();
        zuObjekt(e.o.id);
      });
      liste.appendChild(b);
    });
  }
  function objekteZu() { $("objekte").hidden = true; $("liste").setAttribute("aria-expanded", "false"); }
  $("liste").addEventListener("click", function () {
    if ($("objekte").hidden) { paletteZu(); objekteFuellen(); $("objekte").hidden = false; $("liste").setAttribute("aria-expanded", "true"); }
    else objekteZu();
  });
  $("objektezu").addEventListener("click", objekteZu);

  // ---- Flug und Zoom-Knoepfe -------------------------------------------------------
  // Jeder Ortswechsel ist ein Flug (van Wijk/Nuij): beschleunigt, gleitet, bremst. Ist das Ziel weit, zoomt er erst
  // heraus und dann hinein, sodass man sieht, wohin es geht. Die Zoomanzeige zeigt dabei rein/raus.
  function zuObjekt(id) {
    var r = rahmen().get(id);
    if (!r) return;
    uebersichtZu();
    fliegeZu(M.kameraFuer(r.L, r.mx2, r.my2, r.ext, W, H, M.PASSEND));
  }
  // Tastatur (+/-, Enter auf dem Knopf): ein kleiner Schritt; mehrfach: vom Ziel des laufenden Flugs weiter.
  function zoomKnopf(richtung) {
    uebersichtZu();
    var von = flugAktiv ? flugAktiv.ziel : cam;
    var id = richtung > 0 ? M.zielWaehlen(von, rahmen(), W, H) : null;
    fliegeZu(M.zoomTippen(von, id ? rahmen().get(id) : null, richtung * TIPP_STUFEN, W, H), true);
  }
  // Knopf gedrueckt: sofort stufenlos zoomen, weich anlaufend und beschleunigend (rAF, zeitbasiert). Kurz getippt:
  // der Schritt wird auf TIPP_STUFEN vervollstaendigt. Losgelassen: gleitet weich aus. Hinein zielt auf das naechste
  // Objekt; ist es gross genug, auf das naechste kleinere darin (oder die Bildmitte).
  var halten = null;
  function halteZiel(h, jetzt) {
    if (h.richtung < 0) return null;
    var R = rahmen(), r = h.ziel && R.get(h.ziel);
    if (r && M.objektBild(cam, r).gr < M.PASSEND * Math.min(W, H)) return r;
    if (jetzt - h.gesucht < 250) return null;   // ohne Ziel nur viermal je Sekunde neu suchen
    h.gesucht = jetzt; h.ziel = M.zielWaehlen(cam, R, W, H);
    return h.ziel ? R.get(h.ziel) : null;
  }
  function halteStart(richtung, pointerId) {
    uebersichtZu();
    // Ein Tipp mitten im Flug des vorigen Tipps setzt dort an, wo dieser landen wollte (sonst gehen schnelle Tipps verloren)
    var von = flugAktiv ? flugAktiv.ziel : M.kopie(cam);
    flugAktiv = null;
    var jetzt = performance.now();
    var h = { richtung: richtung, id: pointerId, t0: jetzt, letzt: jetzt, weg: 0, v: 0, ziel: null, gesucht: -1e9, von: von };
    halten = h;
    var zoomEl = $("zoom");
    zoomEl.classList.toggle("rein", richtung > 0); zoomEl.classList.toggle("raus", richtung < 0);
    function schritt(t) {
      if (halten !== h) return;
      var dt = Math.min(0.05, Math.max(0, t - h.letzt) / 1000); h.letzt = t;
      h.v = M.halteTempo((t - h.t0) / 1000);
      zoomEl.classList.add(h.richtung > 0 ? "rein" : "raus");
      var d = h.v * dt;
      if (d > 0) { cam = M.zoomSchritt(cam, halteZiel(h, t), h.richtung * d); h.weg += d; kamStand++; zeichneBasis(); }
      requestAnimationFrame(schritt);
    }
    requestAnimationFrame(schritt);
  }
  function halteEnde() {
    var h = halten;
    if (!h) return;
    halten = null;
    var jetzt = performance.now(), r = halteZiel(h, jetzt), v = Math.max(h.v, 0.05), ziel;
    if (jetzt - h.t0 < HALTE_MS) ziel = M.zoomTippen(h.von, r, h.richtung * TIPP_STUFEN, W, H);
    else ziel = M.zoomSchritt(cam, r, h.richtung * h.v * AUSLAUF_S);
    var rest = Math.abs(M.stufe(ziel) - M.stufe(cam));
    // Auslauf mit Anfangstempo = letztes Haltetempo: x(t) = rest * (1 - (1 - t)^2) hat Anfangstempo 2 * rest / dauer
    fliegeZu(ziel, true, { dauer: Math.max(140, Math.min(420, 2000 * rest / v)), auslauf: true });
  }
  [["zoomrein", 1], ["zoomraus", -1]].forEach(function (a) {
    var b = $(a[0]), richtung = a[1];
    b.addEventListener("pointerdown", function (e) {
      if (e.button > 0 || halten) return;
      e.preventDefault();
      b.setPointerCapture(e.pointerId);
      halteStart(richtung, e.pointerId);
    });
    ["pointerup", "pointercancel", "lostpointercapture"].forEach(function (typ) {
      b.addEventListener(typ, function (e) { if (halten && halten.id === e.pointerId) halteEnde(); });
    });
    b.addEventListener("click", function (e) { if (e.detail === 0) zoomKnopf(richtung); });   // nur Tastatur
    b.addEventListener("contextmenu", function (e) { e.preventDefault(); });
  });

  function fliegeZu(ziel, kurz, wie) {
    var start = performance.now(), vonCam = M.kopie(cam);
    if (flugAktiv) { flugAktiv = null; }
    var f = M.flug(vonCam, ziel, Math.min(W, H));
    var ruhig = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    var dauer = ruhig ? 0 : wie && wie.dauer ? wie.dauer : kurz ? Math.min(900, 380 + 160 * Math.sqrt(Math.max(0, f.weg)))
                               : Math.min(2600, 450 + 240 * Math.sqrt(Math.max(0, f.weg)));
    var flug = { ziel: ziel };
    flugAktiv = flug;
    var zAlt = M.stufe(vonCam), zoomEl = $("zoom");
    function schritt(jetzt) {
      if (flugAktiv !== flug) { zoomEl.classList.remove("rein", "raus"); return; }
      var t = dauer ? Math.min(1, (jetzt - start) / dauer) : 1;
      var e = wie && wie.auslauf ? 1 - (1 - t) * (1 - t) : t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      cam = f.bei(e); kamStand++;
      var z = M.stufe(cam);
      if (Math.abs(z - zAlt) > 1e-4) { zoomEl.classList.toggle("rein", z > zAlt); zoomEl.classList.toggle("raus", z < zAlt); }
      zAlt = z;
      zeichneBasis();
      if (t < 1) requestAnimationFrame(schritt);
      else { flugAktiv = null; cam = M.kopie(ziel); zoomEl.classList.remove("rein", "raus"); kameraGeaendert(); }
    }
    requestAnimationFrame(schritt);
  }
  function flugAbbrechen() { if (flugAktiv) { flugAktiv = null; $("zoom").classList.remove("rein", "raus"); kameraGeaendert(); } }

  // ---- Start -----------------------------------------------------------------------
  an(window, "resize", function () { groesse(); radierArtZeigen(); if (!$("breiten").hidden) unter($("breiten"), $("breite")); });
  einstGeaendert();
  paletteZu();
  breiteZeigen();
  radierArtZeigen();
  knoepfe();
  groesse();
  laden();
  senden();
  // fuer Tests und Messung (Playwright): lesend, Flug, Zoom und Einspielen fertiger Striche (gleicher Weg wie Zeichnen)
  var testZugang = window.__zeichnen = {
    latenz: function () { return { handler: { p50: quantil(latenz.handler, 0.5), p95: quantil(latenz.handler, 0.95), n: latenz.handler.length },
                                   frame: { p50: quantil(latenz.frame, 0.5), p95: quantil(latenz.frame, 0.95), n: latenz.frame.length } }; },
    kamera: function () { return M.kameraText(cam); },
    stufe: function () { return M.stufe(cam); },
    anzahl: function () { return striche.size; },
    punkte: function () { var n = 0; striche.forEach(function (st) { n += st.p.length / 3; }); return n; },
    schlange: function () { return API ? schlange.length : 0; },
    ungespeichert: function () { return (API ? schlange.length : offen.length) + (verlaufStand !== verlaufGeschrieben ? 1 : 0); },
    einspielen: function (ops) {
      ops.forEach(function (op) { if (op.op === "strich") { var st = strichAusDaten(op.s); striche.set(st.id, st); } aendern(op); });
      stricheGeaendert(); zeichneBasis();
    },
    // Abweichung des sichtbaren Bildes von einem frisch ganz gemalten (Anteil Pixel), fuer Teil-Neumalen-Tests
    bildAbweichung: function () {
      var w = basis.width, h = basis.height, a = cb.getImageData(0, 0, w, h).data;
      var c = leinwand(), x = c.ctx;
      grundMalen(x, cam); striche.forEach(function (st) { strichMalen(x, cam, W, H, st); });
      var b = x.getImageData(0, 0, w, h).data, n = 0;
      for (var i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) > 24 || Math.abs(a[i + 1] - b[i + 1]) > 24 || Math.abs(a[i + 2] - b[i + 2]) > 24) n++;
      return n / (w * h);
    },
    nachzugOffen: function () { return rep.k.size + (rep.alles ? 1 : 0); },
    fliegt: function () { return !!flugAktiv; },
    zoome: function (f, px, py) { M.zoome(cam, f, px || 0, py || 0); kameraGeaendert(); },
    ansicht: function () { return M.ansicht(cam, rahmen(), W, H, VORSCHAU_PX / 2 + 10).map(function (e) { return { id: e.id, x: e.x, y: e.y, gr: e.gr, drin: e.drin, klein: e.klein }; }); },
    fliegeZuObjekt: function (i) { objekteFuellen(); var b = huelle.querySelectorAll(".objekt")[i]; if (b) b.click(); }
  };

  // ---- API -------------------------------------------------------------------------
  var PNG_KANTE = 2048, PNG_ANTEIL = 0.9, PNG_LEER = 64;
  function bereit() {
    if (huelle.dataset.geladen === "1") return Promise.resolve();
    return new Promise(function (ok, nein) {
      var uhr = window.setTimeout(function () { nein(new Error("0nedraw: Zeichnung nicht geladen (Zeitueberschreitung)")); }, 20000);
      (hoerer.geladen = hoerer.geladen || []).push(function () { window.clearTimeout(uhr); ok(); });
    });
  }
  function pngGanz() {
    return bereit().then(function () {
      var g = striche.size ? M.rahmenGesamt(rahmen()) : null;
      var S = g ? PNG_KANTE : PNG_LEER;
      var c = document.createElement("canvas"); c.width = S; c.height = S;
      var x = c.getContext("2d", { alpha: false });
      x.fillStyle = HINTERGRUND; x.fillRect(0, 0, S, S);
      if (g) {
        var k = M.kameraFuer(g.L, g.mx2, g.my2, g.ext, S, S, PNG_ANTEIL);
        x.setTransform(1, 0, 0, 1, S / 2, S / 2);
        striche.forEach(function (st) { strichMalen(x, k, S, S, st); });
      }
      return new Promise(function (ok, nein) {
        c.toBlob(function (blob) { if (blob) ok(blob); else nein(new Error("0nedraw: PNG konnte nicht erzeugt werden")); }, "image/png");
      });
    });
  }
  function datenGanz() {
    return bereit().then(function () {
      var o = [];
      striche.forEach(function (st) { o.push(strichDaten(st)); });
      var ob = [];
      objekte.forEach(function (e) { ob.push({ id: e.id, kamera: M.kameraText(e.kamera), t: e.t }); });
      return { striche: o, objekte: ob };
    });
  }
  var instanz = {
    stiftTaste: function (an) { tasteExtern = an ? performance.now() : 0; stiftLog("extern", an ? "taste an" : "taste los"); return instanz; },
    png: pngGanz,
    daten: datenGanz,
    on: function (name, fn) { (hoerer[name] = hoerer[name] || []).push(fn); return instanz; },
    anzahl: function () { return striche.size; },
    unmount: function () {
      if (!lebt) return;
      lebt = false; halten = null; flugAktiv = null; strich = null;
      lauscher.forEach(function (l) { l[0].removeEventListener(l[1], l[2], l[3]); });
      lauscher = [];
      uhren.forEach(function (id) { window.clearTimeout(id); }); uhren.clear();
      huelle.remove();
      if (stiftLogEl) stiftLogEl.remove();
      if (gast) document.documentElement.classList.remove("nulldraw-gast");
      if (window.__zeichnen === testZugang) delete window.__zeichnen;
      hoerer = {};
      lokalSchreiben();
      if (db && !offen.length && verlaufStand === verlaufGeschrieben && !lokalLaeuft) db.close();
      if (aktiv === instanz) aktiv = null;
    }
  };
  return instanz;
  }

  window.Nulldraw = {
    mount: function (opts) {
      if (aktiv) throw new Error("0nedraw laeuft schon (erst unmount)");
      aktiv = erzeugen(opts);
      return aktiv;
    },
    aktiv: function () { return aktiv; }
  };
  var d = document.body.dataset;
  if (d.nulldraw !== "manuell") {
    window.Nulldraw.mount({ api: d.api, csrf: d.csrf, anmelden: d.anmelden, zurueck: d.zurueck, adresse: true });
  }
})();
