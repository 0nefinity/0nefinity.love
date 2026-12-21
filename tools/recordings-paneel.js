// Recordings-Paneel: schmaler Griff am rechten Rand, Antippen klappt ein Paneel mit Aufnehmen, Stift, Rückgängig, Leeren,
// Stopp, Ziel, Senden, Verwerfen auf. Gleiche Gestalt wie das Paneel der Cockpit-App (ZeigSteuerung.kt).
//
// Sichtbar nur auf Geräten, auf denen die Cockpit-App Chrome dafür eingerichtet hat: Das Geheimnis der App liegt dann
// in localStorage (kam einmalig als Fragment "#recordings=<geheimnis>" und wird sofort aus der Adresse gelöscht). Ohne
// Geheimnis macht dieses Skript nichts: kein Element, keine Anfrage. Im Cockpit-WebView (UA "CockpitApp/") und in
// iframes bleibt es still, dort gibt es das native Paneel.
//
// Aufnehmen kann Chrome nicht selbst: der Knopf öffnet per Intent die Cockpit-App (transparente Aktivität, Systemfrage
// "Bildschirm aufnehmen", springt zu Chrome zurück). Die App nimmt auf; Stopp/Ziel/Senden laufen über eine Schleife auf
// 127.0.0.1 (nur während einer Aufnahme offen), ersatzweise über Deep-Links.
// Gemeinsame Quelle: cockpit-app/web/recordings, per verteilen.sh in die Seiten kopiert (same-origin, keine Fremdlast).
(() => {
  'use strict';
  if (window.__recordingsPaneel) return;

  const SCHLUESSEL = 'recordings_token';
  const POS = 'recordings_pos';
  const LAUF = 'recordings_lauf';
  const BASIS = 'http://127.0.0.1:47831';
  const APP = 'de.timbreitmar.cockpit';

  // Geheimnis aus dem Fragment übernehmen und aus der Adresse tilgen.
  try {
    const m = /(?:^|[#&])recordings=([A-Za-z0-9_-]{16,128})/.exec(location.hash);
    if (m) {
      localStorage.setItem(SCHLUESSEL, m[1]);
      const rest = location.hash.replace(/(^#|&)recordings=[A-Za-z0-9_-]+/, '').replace(/^&/, '');
      history.replaceState(null, '', location.pathname + location.search + (rest ? '#' + rest : ''));
    }
  } catch (e) { /* localStorage gesperrt: dann ist hier nichts eingerichtet */ }

  let token = null;
  try { token = localStorage.getItem(SCHLUESSEL); } catch (e) { token = null; }
  if (!token) return;
  if (window.top !== window.self) return;
  if (/CockpitApp\//.test(navigator.userAgent)) return;
  window.__recordingsPaneel = true;

  const css = `
.rp-w{position:fixed;right:0;top:0;z-index:2147483000;display:flex;flex-direction:row-reverse;align-items:flex-start;
  font:14px/1.3 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#e6e6e6;touch-action:none;-webkit-user-select:none;user-select:none;
  -webkit-tap-highlight-color:transparent}
.rp-g{width:20px;height:64px;box-sizing:border-box;border:1px solid #3f3f3f;border-right:0;border-radius:10px 0 0 10px;background:#262626;
  display:flex;align-items:center;justify-content:center;position:relative;opacity:.6;padding:0;cursor:pointer;color:#9a9aa2}
.rp-g.on,.rp-g:active{opacity:1}
.rp-g svg{width:12px;height:12px;stroke:currentColor;fill:none;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round;transition:transform .15s}
.rp-w.auf .rp-g svg{transform:rotate(180deg)}
.rp-g i{position:absolute;top:8px;left:50%;margin-left:-3px;width:6px;height:6px;border-radius:50%;background:#d8d8d8;display:none}
.rp-g i.a{display:block}.rp-g i.s{display:block;background:transparent;border:1.6px solid #d8d8d8;box-sizing:border-box}
.rp-g i.f{display:block;background:#c9a27a}
.rp-p{display:none;width:208px;max-width:calc(100vw - 36px);max-height:calc(100vh - 16px);overflow:auto;box-sizing:border-box;margin-right:4px;
  padding:4px 6px;background:rgba(30,30,30,.94);border:1px solid #3a3a3a;border-radius:10px}
.rp-w.auf .rp-p{display:block}
.rp-z{display:flex;align-items:center;gap:4px;min-height:44px}
.rp-z .rp-i{flex:none}
.rp-t{flex:1;color:#b0b0b0;padding:0 6px}.rp-t.f{color:#e5a39f}
.rp-b{min-height:44px;min-width:44px;box-sizing:border-box;border:0;border-radius:6px;background:transparent;color:#f0f0f0;font:inherit;padding:0 8px;cursor:pointer}
.rp-b.n{color:#a8a8a8}.rp-b.k{flex:1;text-align:left}.rp-b.kl{min-height:36px;font-size:12px}
.rp-i{background:#1e1e1e;border:1px solid #3a3a3a;border-radius:8px;display:flex;align-items:center;justify-content:center;padding:0}
.rp-i.an{background:#454545}.rp-i.an svg{stroke:#ffc83d}
.rp-i svg{width:20px;height:20px;stroke:#e6e6e6;fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.rp-i.rec svg circle{fill:#e6e6e6}
.rp-b:active{background:rgba(255,255,255,.2)}
.rp-c{background:#2b2b2b;color:#e0e0e0;flex:1;text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rp-l{max-height:220px;overflow:auto}.rp-l .rp-b{display:block;width:100%;text-align:left;color:#a8a8a8;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rp-l .rp-b.ak{color:#f0f0f0}
.rp-m{color:#b0b0b0;font-size:12px;padding:2px 6px}
.rp-cv{position:fixed;left:0;top:0;width:100vw;height:100vh;z-index:2147482999;pointer-events:none;touch-action:none}
.rp-cv.an{pointer-events:auto;cursor:crosshair}
`;
  const stil = document.createElement('style');
  stil.textContent = css;

  const SVG = {
    chev: '<svg viewBox="0 0 12 12"><path d="M7.5 2.5 4 6l3.5 3.5"/></svg>',
    rec: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="6"/></svg>',
    stift: '<svg viewBox="0 0 24 24"><path d="M4 20l1-4L16 5l3 3L8 19z"/><path d="M14 7l3 3"/></svg>',
    rueck: '<svg viewBox="0 0 24 24"><path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/></svg>',
    leeren: '<svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/></svg>',
    stopp: '<svg viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="1.5"/></svg>',
  };

  const wurzel = document.createElement('div');
  wurzel.className = 'rp-w';
  wurzel.setAttribute('data-recordings', '');
  const griff = document.createElement('button');
  griff.className = 'rp-g';
  griff.type = 'button';
  griff.setAttribute('aria-label', 'Recordings');
  griff.innerHTML = SVG.chev + '<i></i>';
  const paneel = document.createElement('div');
  paneel.className = 'rp-p';
  wurzel.append(griff, paneel);

  const leinwand = document.createElement('canvas');
  leinwand.className = 'rp-cv';
  const ctx = leinwand.getContext('2d');

  // ---- Zustand ----
  let st = { phase: 'ruhe', striche: 0 };   // letzte Antwort der App
  let erreichbar = true;
  let offen = false;
  let malenAn = false;
  let striche = [];                         // [{p:[[x,y]...]}] in CSS-Pixeln
  let aktuell = null;
  let spur = [];                            // Zeiger- und Maltaten für den Server
  let spurStart = 0;
  let meldung = null;
  let zieleOffen = false;
  let timer = null;
  let verworfenBis = 0;

  const zeit = () => {
    if (!st.startEpochMs) return '';
    const s = Math.max(0, Math.round((Date.now() - st.startEpochMs) / 1000));
    return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  };

  // ---- Verbindung zur App ----
  const kopf = { 'X-Recordings-Token': token, 'Content-Type': 'application/json' };
  const ruf = (pfad, body) => fetch(BASIS + pfad, {
    method: body === undefined ? 'GET' : 'POST', headers: kopf,
    body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store',
  }).then((r) => { if (!r.ok) throw new Error(pfad + ' ' + r.status); return r.json(); });

  const linkApp = (ziel, extra) => {
    const q = new URLSearchParams(Object.assign({ t: token }, extra || {})).toString();
    return 'intent://' + ziel + '?' + q + '#Intent;scheme=recordings;package=' + APP + ';end';
  };
  // window.__recordingsOeffne: Prüfhaken des Tests (ein Intent lässt sich im Desktop-Chromium nicht ausführen)
  const oeffneApp = (ziel, extra) => { const u = linkApp(ziel, extra); if (window.__recordingsOeffne) window.__recordingsOeffne(u); else location.href = u; };

  const status = () => ruf('/status').then((s) => {
    erreichbar = true;
    const davor = st.phase;
    st = s;
    if (s.phase !== 'ruhe' || s.sende >= 0 || s.fehler) merken(true); else merken(false);
    if (s.phase === 'aufnahme' && davor !== 'aufnahme') { spurStart = s.startEpochMs; offen = false; }
    if (davor === 'aufnahme' && s.phase !== 'aufnahme') { spurSenden(); malenAus(); if (s.phase === 'leiste') offen = true; }
    if (s.verworfenMs > 0) verworfenBis = Date.now() + s.verworfenMs; else verworfenBis = 0;
    if (s.meldung) meldung = s.meldung;
    zeichnen();
  }).catch(() => {
    erreichbar = false;
    zeichnen();
  });

  const merken = (an) => { try { if (an) localStorage.setItem(LAUF, String(Date.now())); else localStorage.removeItem(LAUF); } catch (e) { /* egal */ } };
  const kuerzlichAktiv = () => { try { return Date.now() - Number(localStorage.getItem(LAUF) || 0) < 3600e3; } catch (e) { return false; } };

  const takt = () => {
    if (timer) return;
    timer = setInterval(() => {
      if (document.hidden) return;
      status();
      if (st.phase === 'ruhe' && st.sende < 0 && !verworfenBis && !offen) stopTakt();
    }, 1000);
  };
  const stopTakt = () => { if (timer) { clearInterval(timer); timer = null; } };

  // ---- Spur ----
  const art = (e) => (e.pointerType === 'pen' ? (e.buttons & 32 ? 'eraser' : 'pen') : e.pointerType === 'mouse' ? 'mouse' : 'touch');
  const zeiger = (typ) => (e) => {
    if (st.phase !== 'aufnahme' || !spurStart) return;
    const d = window.devicePixelRatio || 1;
    if (spur.length > 150000) return;
    spur.push([Math.max(0, Date.now() - spurStart), 'p', typ, e.pointerId, Math.round((e.screenX || e.clientX) * d), Math.round((e.screenY || e.clientY) * d),
      art(e), Math.round((e.pressure || 0) * 100) / 100, e.buttons || 0]);
  };
  ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'].forEach((n) => {
    const typ = n === 'pointerdown' ? 'down' : n === 'pointermove' ? 'move' : 'up';
    window.addEventListener(n, zeiger(typ), { capture: true, passive: true });
  });
  const malTat = (aktion) => { if (st.phase === 'aufnahme' && spurStart) spur.push([Math.max(0, Date.now() - spurStart), 'm', aktion]); };
  const spurSenden = () => {
    if (!spur.length) return Promise.resolve();
    const s = spur; spur = [];
    return ruf('/spur', { ereignisse: s, bereich: location.host + location.pathname, ua: navigator.userAgent }).catch(() => {});
  };

  // ---- Malen ----
  const passe = () => {
    const d = window.devicePixelRatio || 1;
    leinwand.width = Math.round(innerWidth * d);
    leinwand.height = Math.round(innerHeight * d);
    neuMalen();
  };
  const neuMalen = () => {
    const d = window.devicePixelRatio || 1;
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#ffc83d';
    for (const s of striche) linie(s);
  };
  const linie = (s) => {
    ctx.lineWidth = Math.max(2, 3 * (s.druck || 1));
    ctx.beginPath();
    s.p.forEach((q, i) => (i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1])));
    if (s.p.length === 1) ctx.lineTo(s.p[0][0] + 0.1, s.p[0][1]);
    ctx.stroke();
  };
  const radieren = (x, y) => {
    const i = striche.findIndex((s) => s.p.some((q) => Math.hypot(q[0] - x, q[1] - y) < 12));
    if (i >= 0) { striche.splice(i, 1); neuMalen(); zeichnen(); }
  };
  const malenAus = () => { malenAn = false; striche = []; aktuell = null; leinwand.classList.remove('an'); neuMalen(); };
  leinwand.addEventListener('pointerdown', (e) => {
    if (!malenAn) return;
    e.preventDefault();
    leinwand.setPointerCapture(e.pointerId);
    if (e.pointerType === 'pen' && (e.buttons & (2 | 32)) || e.button === 5) { aktuell = 'radier'; radieren(e.clientX, e.clientY); return; }
    aktuell = { p: [[e.clientX, e.clientY]], druck: e.pressure > 0 && e.pointerType === 'pen' ? 0.5 + e.pressure : 1 };
    striche.push(aktuell);
    neuMalen();
  });
  leinwand.addEventListener('pointermove', (e) => {
    if (!aktuell) return;
    if (aktuell === 'radier') { radieren(e.clientX, e.clientY); return; }
    aktuell.p.push([e.clientX, e.clientY]);
    neuMalen();
  });
  const ende = () => { if (aktuell && aktuell !== 'radier') zeichnen(); aktuell = null; };
  leinwand.addEventListener('pointerup', ende);
  leinwand.addEventListener('pointercancel', ende);
  leinwand.addEventListener('contextmenu', (e) => e.preventDefault());
  window.addEventListener('resize', passe);

  // ---- Befehle ----
  const aufnehmen = () => { merken(true); meldung = null; oeffneApp('start', { b: location.host + location.pathname }); takt(); setTimeout(status, 1500); };
  const stopp = () => {
    malTat('aus');
    const s = spur; spur = [];
    const b = { ereignisse: s, bereich: location.host + location.pathname, ua: navigator.userAgent };
    const lokal = () => oeffneApp('aktion', { a: 'stopp' });
    (erreichbar ? ruf('/stopp', b).then(status).catch(lokal) : Promise.resolve(lokal()));
    malenAus();
  };
  const befehl = (pfad, ohneVerbindung, body) => {
    (erreichbar ? ruf(pfad, body || {}).then(status).catch(() => oeffneApp('aktion', { a: ohneVerbindung })) : Promise.resolve(oeffneApp('aktion', { a: ohneVerbindung })));
  };
  const stift = () => {
    malenAn = !malenAn;
    leinwand.classList.toggle('an', malenAn);
    malTat(malenAn ? 'an' : 'aus');
    if (!malenAn) aktuell = null;
    zeichnen();
  };
  const rueck = () => { striche.pop(); malTat('rueckgaengig'); neuMalen(); zeichnen(); };
  const leeren = () => { striche = []; malTat('leeren'); neuMalen(); zeichnen(); };
  const zielWahl = (z) => { zieleOffen = false; ruf('/ziel', z).then(status).catch(() => { meldung = 'Ziel nicht gesetzt'; zeichnen(); }); };

  // ---- Darstellung ----
  const el = (tag, kl, text, f) => {
    const e = document.createElement(tag);
    if (kl) e.className = kl;
    if (text != null) e.textContent = text;
    if (f) e.addEventListener('click', (ev) => { ev.preventDefault(); f(ev); });
    if (tag === 'button') e.type = 'button';
    return e;
  };
  const ikon = (svg, tipp, f, an, kl) => {
    const b = el('button', 'rp-b rp-i' + (an ? ' an' : '') + (kl ? ' ' + kl : ''), null, f);
    b.innerHTML = svg; b.setAttribute('aria-label', tipp); b.title = tipp;
    return b;
  };
  const zeile = (...kinder) => { const z = el('div', 'rp-z'); z.append(...kinder); return z; };

  const zeichnen = () => {
    const punkt = griff.querySelector('i');
    punkt.className = st.phase === 'aufnahme' ? 'a' : st.sende >= 0 ? 's' : st.fehler ? 'f' : '';
    wurzel.classList.toggle('auf', offen);
    if (!offen) return;
    paneel.textContent = '';
    if (!erreichbar && kuerzlichAktiv()) {
      paneel.append(el('div', 'rp-m', 'Keine Verbindung zur App'),
        zeile(ikon(SVG.stopp, 'Stopp', () => oeffneApp('aktion', { a: 'stopp' })),
          el('button', 'rp-b k', 'Senden', () => oeffneApp('aktion', { a: 'senden' })),
          el('button', 'rp-b n', 'Verwerfen', () => oeffneApp('aktion', { a: 'verwerfen' }))),
        zeile(el('button', 'rp-b k', 'Aufnehmen', aufnehmen)));
      return;
    }
    if (verworfenBis && Date.now() < verworfenBis) {
      paneel.append(zeile(el('span', 'rp-t', 'Verworfen'), el('button', 'rp-b', 'Rückgängig', () => befehl('/rueckgaengig', 'rueckgaengig'))));
    } else if (st.sende >= 0) {
      paneel.append(zeile(el('span', 'rp-t', 'Wird gesendet ' + (st.sende > 0 ? st.sende + ' %' : ''))));
    } else if (st.phase === 'aufnahme') {
      const t = el('span', 'rp-t', 'Aufnahme ' + zeit());
      paneel.append(zeile(t));
      const z = zeile(ikon(SVG.stift, 'Stift', stift, malenAn));
      if (malenAn) z.append(ikon(SVG.rueck, 'Rückgängig', rueck));
      if (striche.length) z.append(ikon(SVG.leeren, 'Striche leeren', leeren));
      z.append(ikon(SVG.stopp, 'Stopp', stopp));
      paneel.append(z);
    } else if (st.phase === 'leiste') {
      const ziel = st.ziel ? st.ziel.name : 'Ziel wählen';
      paneel.append(zeile(el('button', 'rp-b rp-c', ziel, () => { zieleOffen = !zieleOffen; zeichnen(); })));
      if (zieleOffen) {
        const l = el('div', 'rp-l');
        (st.ziele || []).forEach((z) => l.append(el('button', 'rp-b' + (st.ziel && z.name === st.ziel.name ? ' ak' : ''), z.name + (z.eingefroren ? '  (eingefroren)' : ''), () => zielWahl(z))));
        if (!st.ziele) l.append(el('div', 'rp-m', st.zieleFehler || 'Lädt …'));
        paneel.append(l);
      }
      paneel.append(zeile(el('button', 'rp-b k', 'Senden', () => befehl('/senden', 'senden')), el('button', 'rp-b k n', 'Verwerfen', () => befehl('/verwerfen', 'verwerfen'))));
    } else {
      paneel.append(zeile(ikon(SVG.rec, 'Aufnehmen', aufnehmen, false, 'rec'), el('button', 'rp-b k', 'Aufnehmen', aufnehmen)));
      if (st.fehler) paneel.append(zeile(el('span', 'rp-t f', 'Nicht gesendet'), el('button', 'rp-b', 'Nochmal', () => befehl('/nochmal', 'nochmal', { aid: st.fehlerAid }))));
    }
    if (meldung) paneel.append(el('div', 'rp-m', meldung));
  };

  // ---- Griff: Antippen klappt auf/zu, Gedrückthalten + Ziehen verschiebt die Höhe ----
  const hoeheSetzen = (anteil) => {
    const frei = Math.max(0, innerHeight - 64 - 16);
    wurzel.style.top = Math.round(8 + Math.min(1, Math.max(0, anteil)) * frei) + 'px';
  };
  let pos = 0.4;
  try { const p = parseFloat(localStorage.getItem(POS)); if (p >= 0 && p <= 1) pos = p; } catch (e) { /* Standard */ }
  let druck = null;
  griff.addEventListener('pointerdown', (e) => {
    griff.setPointerCapture(e.pointerId);
    druck = { y: e.clientY, top: wurzel.offsetTop, ziehen: false, zeit: setTimeout(() => { if (druck) { druck.ziehen = true; griff.classList.add('on'); if (navigator.vibrate) navigator.vibrate(15); } }, 450) };
  });
  griff.addEventListener('pointermove', (e) => {
    if (!druck || !druck.ziehen) return;
    const frei = Math.max(1, innerHeight - 64 - 16);
    pos = Math.min(1, Math.max(0, (druck.top + e.clientY - druck.y - 8) / frei));
    hoeheSetzen(pos);
  });
  const griffEnde = (e) => {
    if (!druck) return;
    clearTimeout(druck.zeit);
    const war = druck.ziehen;
    const bewegt = Math.abs(e.clientY - druck.y) > 10;
    druck = null;
    griff.classList.remove('on');
    if (war) { try { localStorage.setItem(POS, String(pos)); } catch (x) { /* egal */ } return; }
    if (e.type === 'pointerup' && !bewegt) {
      offen = !offen;
      if (offen) { status(); takt(); } else { zieleOffen = false; }
      zeichnen();
    }
  };
  griff.addEventListener('pointerup', griffEnde);
  griff.addEventListener('pointercancel', griffEnde);
  griff.addEventListener('contextmenu', (e) => e.preventDefault());
  window.addEventListener('resize', () => hoeheSetzen(pos));

  // Paneel klappt von selbst auf, wenn es etwas zu entscheiden gibt (Leiste nach Stopp).
  setInterval(() => {
    if (st.phase === 'aufnahme' && offen && !document.hidden) zeichnen();
    if (verworfenBis && Date.now() >= verworfenBis) { verworfenBis = 0; zeichnen(); }
  }, 1000);

  const einhaengen = () => {
    document.head.append(stil);
    document.body.append(leinwand, wurzel);
    passe();
    hoeheSetzen(pos);
    zeichnen();
    // Nur wenn kürzlich etwas lief, einmal nachsehen (sonst keine Anfrage an 127.0.0.1 bei bloßem Seitenaufruf).
    if (kuerzlichAktiv()) { status().then(() => { if (st.phase !== 'ruhe') { offen = true; zeichnen(); } takt(); }); }
  };
  if (document.body) einhaengen(); else document.addEventListener('DOMContentLoaded', einhaengen, { once: true });

  window.__recordingsPaneel = { status, stopp, aufnehmen, zustand: () => ({ offen, st, erreichbar }) };
})();
