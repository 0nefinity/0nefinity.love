/**
 * Game of Life auf der Grafikkarte (WebGPU, Compute), bitgleich mit tools/life-core.js.
 *
 * Fuer dichte, wilde Bereiche: die Welt liegt als dichtes Bitfeld im GPU-Speicher (ein u32 = 32 Zellen einer Zeile,
 * niedrigstes Bit links, wie in den Kacheln) und bleibt dort, solange gerechnet wird. Eine Generation ist ein
 * Compute-Durchgang je Wort, dieselbe Bit-Zaehlerlogik wie stepRows. Zufall (spontanes Leben, Tod) kommt aus dem
 * Hash-Zufall von life-core (Ort, Generation, Seed), damit CPU und GPU dieselbe Zelle gleich entscheiden.
 *
 * Feld: Ursprung (ox in Kachelspalten, oy in Zeilen, Vielfaches von 32), wd Woerter breit, hd Zeilen hoch.
 * Invariante: im Randband (BAND_W Woerter links/rechts, BAND_H Zeilen oben/unten) lebt nichts. Ein Stapel rechnet
 * hoechstens BATCH_MAX < BAND Generationen, dann misst ein Durchgang Population und Randberuehrung; wer ins Band
 * wuchs, bekommt vor dem naechsten Stapel mehr Feld. Birth 0 und Sichtfeld-Zufall rechnen nur im Fenster/Sichtfeld,
 * das im Feld liegen muss (ensureCovers).
 *
 * Ohne WebGPU (kein navigator.gpu, kein Adapter) wirft create() einen Fehler mit Grund; der Aufrufer meldet laut
 * und bleibt auf der CPU. Fuer WebAssembly-Teile auf der CPU bleibt die Schnittstelle (Schnappschuss
 * {keys, data, count}) unveraendert: load(snap) und download() sprechen dasselbe Format wie CellStore.
 */
(function (root) {
    'use strict';
    const LC = root.LifeCore || (typeof require === 'function' ? require('./life-core.js') : null);
    if (!LC) throw new Error('life-gpu: LifeCore fehlt (life-core.js zuerst laden)');

    const BAND_W = 16, BAND_H = 512, BATCH_MAX = 100, SLOT = 256, SLOTS = BATCH_MAX + 4;
    // Mehrschritt (temporal blocking): FUSE_K Generationen je Durchgang im Workgroup-Speicher, Kachel FUSE_TW x FUSE_TH Woerter
    // plus je 1 Wort links/rechts und FUSE_K Zeilen oben/unten als Rand (32 Woerter x 64 Zeilen, zwei Puffer = 16 KiB)
    const FUSE_K = 8, FUSE_TW = 30, FUSE_TH = 48;
    const MAX_WORDS = 2 ** 26;          // 256 MiB je Puffer
    const SPRINKLE_MAX = 1 << 22;

    const WGSL_COMMON = `
struct P {
  wd: u32, hd: u32, oxLo: u32, oyLo: u32,
  bm: i32, sm: i32, mk: u32, flags: u32,
  thrSp: u32, thrDie: u32, keySp: u32, keyDie: u32,
  winX0: i32, winX1: i32, winY0: i32, winY1: i32,
  actual: u32, cx0: i32, cy0: i32, cols: u32,
  rows: u32, ks: u32, p0: u32, p1: u32,
  fx: f32, fy: f32, cpp: f32, bx: i32,
  by: i32, q0: u32, q1: u32, q2: u32,
  st: array<vec4<u32>, 8>,
}
struct S { flags: atomic<u32>, count: atomic<u32>, }
@group(0) @binding(0) var<uniform> p: P;
fn mix(x0: u32) -> u32 {
  var x = x0;
  x ^= x >> 16u; x *= 0x7feb352du;
  x ^= x >> 15u; x *= 0x846ca68bu;
  x ^= x >> 16u;
  return x;
}
fn mulhi(a: u32, b: u32) -> u32 {
  let a0 = a & 0xFFFFu; let a1 = a >> 16u;
  let b0 = b & 0xFFFFu; let b1 = b >> 16u;
  let p00 = a0 * b0; let p01 = a0 * b1; let p10 = a1 * b0; let p11 = a1 * b1;
  let mid = (p00 >> 16u) + (p01 & 0xFFFFu) + (p10 & 0xFFFFu);
  return p11 + (p01 >> 16u) + (p10 >> 16u) + (mid >> 16u);
}
`;
    const WGSL_STEP = WGSL_COMMON + `
@group(0) @binding(1) var<storage, read> src: array<u32>;
@group(0) @binding(2) var<storage, read_write> dst: array<u32>;
fn rd(x: i32, y: i32) -> u32 {
  if (x < 0 || y < 0 || x >= i32(p.wd) || y >= i32(p.hd)) { return 0u; }
  return src[u32(y) * p.wd + u32(x)];
}
fn hword(thr: u32, key: u32, tx: u32, y: u32) -> u32 {
  if (thr == 0u) { return 0u; }
  if (thr == 0xFFFFFFFFu) { return 0xFFFFFFFFu; }
  let cw = mix(mix(key ^ tx) ^ y);
  var w = 0u;
  for (var c = 0u; c < 32u; c++) {
    if (mix(cw + (c + 1u) * 0x9E3779B9u) < thr) { w |= 1u << c; }
  }
  return w;
}
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= p.wd || id.y >= p.hd) { return; }
  let x = i32(id.x); let y = i32(id.y);
  var ws: array<u32, 3>; var ms: array<u32, 3>; var es: array<u32, 3>;
  for (var i = 0; i < 3; i++) {
    let yy = y + i - 1;
    let m = rd(x, yy); let wl = rd(x - 1, yy); let er = rd(x + 1, yy);
    ms[i] = m;
    ws[i] = (m << 1u) | (wl >> 31u);
    es[i] = (m >> 1u) | ((er & 1u) << 31u);
  }
  let a = ws[0]; let b = ms[0]; let c3 = es[0];
  let s1 = a ^ b ^ c3; let c1 = (a & b) | (c3 & (a ^ b));
  let ee = ws[2]; let f = ms[2]; let g = es[2];
  let s2 = ee ^ f ^ g; let c2 = (ee & f) | (g & (ee ^ f));
  let h = ws[1]; let i2 = es[1];
  let s3 = h ^ i2; let cm = h & i2;
  let n0 = s1 ^ s2 ^ s3;
  let k1 = (s1 & s2) | (s3 & (s1 ^ s2));
  let uu = c1 ^ c2; let vv = cm ^ k1;
  let n1 = uu ^ vv;
  let x1 = c1 & c2; let x2 = cm & k1; let x3 = uu & vv;
  let n2 = x1 ^ x2 ^ x3;
  let n3 = x1 & x2;
  let alive = ms[1];
  let any1 = n0 | n1 | n2 | n3;
  let nn0 = ~n0; let nn1 = ~n1; let nn2 = ~n2; let nn3 = ~n3;
  // Masken bm/sm: Bit q = Regel bei q Nachbarn (Birth 0 ist abgeleitet, siehe life-core derive); Geburt aus dem Nichts
  // (Bit 0 in bm) gibt es nur im Fenster der Zufallsregel
  var bmHere = u32(p.bm);
  if ((bmHere & 1u) != 0u && !((p.flags & 4u) != 0u && x >= p.winX0 && x <= p.winX1 && (y >> 5) >= p.winY0 && (y >> 5) <= p.winY1)) { bmHere = bmHere & ~1u; }
  let smHere = u32(p.sm);
  var born = 0u;
  var surv = 0u;
  for (var q = 0u; q < 9u; q++) {
    if ((((bmHere | smHere) >> q) & 1u) == 0u) { continue; }
    let eq = select(nn0, n0, (q & 1u) != 0u) & select(nn1, n1, (q & 2u) != 0u) & select(nn2, n2, (q & 4u) != 0u) & select(nn3, n3, (q & 8u) != 0u);
    if (((bmHere >> q) & 1u) != 0u) { born |= eq; }
    if (((smHere >> q) & 1u) != 0u) { surv |= eq; }
  }
  var will = (alive & surv) | (~alive & born);
  let tx = p.oxLo + u32(x); let ya = p.oyLo + u32(y);
  if ((p.flags & 1u) != 0u) { will |= hword(p.thrSp, p.keySp, tx, ya) & (alive | any1); }
  if ((p.flags & 2u) != 0u) { will &= ~(hword(p.thrDie, p.keyDie, tx, ya) & (any1 | alive)); }
  dst[u32(y) * p.wd + u32(x)] = will;
}
`;
    // FUSE_K Generationen in einem Durchgang. Gleiche Bitlogik wie WGSL_STEP. Rand: Woerter ausserhalb des Feldes bleiben 0
    // (wie rd), Fehler aus dem Rand wandern je Schritt um 1 Bit/Zeile nach innen und erreichen den Kern nicht.
    const WGSL_STEP8 = WGSL_COMMON + `
@group(0) @binding(1) var<storage, read> src: array<u32>;
@group(0) @binding(2) var<storage, read_write> dst: array<u32>;
var<workgroup> sh: array<u32, 4096>;
fn rd(x: i32, y: i32) -> u32 {
  if (x < 0 || y < 0 || x >= i32(p.wd) || y >= i32(p.hd)) { return 0u; }
  return src[u32(y) * p.wd + u32(x)];
}
fn hword(thr: u32, key: u32, tx: u32, y: u32) -> u32 {
  if (thr == 0u) { return 0u; }
  if (thr == 0xFFFFFFFFu) { return 0xFFFFFFFFu; }
  let cw = mix(mix(key ^ tx) ^ y);
  var w = 0u;
  for (var c = 0u; c < 32u; c++) {
    if (mix(cw + (c + 1u) * 0x9E3779B9u) < thr) { w |= 1u << c; }
  }
  return w;
}
@compute @workgroup_size(256)
fn main(@builtin(local_invocation_index) t: u32, @builtin(workgroup_id) wg: vec3<u32>) {
  let X0 = i32(wg.x) * ${FUSE_TW} - 1;
  let Y0 = i32(wg.y) * ${FUSE_TH} - ${FUSE_K};
  for (var j = 0u; j < 8u; j++) {
    let e = t + j * 256u;
    sh[e] = rd(X0 + i32(e & 31u), Y0 + i32(e >> 5u));
  }
  workgroupBarrier();
  for (var s = 0u; s < ${FUSE_K}u; s++) {
    let sb = (s & 1u) * 2048u;
    let db = 2048u - sb;
    let prm = p.st[s];
    for (var j = 0u; j < 8u; j++) {
      let e = t + j * 256u;
      let c = e & 31u; let r = e >> 5u;
      let gx = X0 + i32(c); let gy = Y0 + i32(r);
      var will = 0u;
      if (gx >= 0 && gy >= 0 && gx < i32(p.wd) && gy < i32(p.hd)) {
        if (r == 0u || r == 63u) {
          will = sh[sb + e];
        } else {
          var ws: array<u32, 3>; var ms: array<u32, 3>; var es: array<u32, 3>;
          for (var i = 0u; i < 3u; i++) {
            let b = sb + e + (i - 1u) * 32u;
            let m = sh[b];
            var wl = 0u; var er = 0u;
            if (c > 0u) { wl = sh[b - 1u]; }
            if (c < 31u) { er = sh[b + 1u]; }
            ms[i] = m;
            ws[i] = (m << 1u) | (wl >> 31u);
            es[i] = (m >> 1u) | ((er & 1u) << 31u);
          }
          let a = ws[0]; let b0 = ms[0]; let c3 = es[0];
          let s1 = a ^ b0 ^ c3; let c1 = (a & b0) | (c3 & (a ^ b0));
          let ee = ws[2]; let f = ms[2]; let g = es[2];
          let s2 = ee ^ f ^ g; let c2 = (ee & f) | (g & (ee ^ f));
          let h = ws[1]; let i2 = es[1];
          let s3 = h ^ i2; let cm = h & i2;
          let n0 = s1 ^ s2 ^ s3;
          let k1 = (s1 & s2) | (s3 & (s1 ^ s2));
          let uu = c1 ^ c2; let vv = cm ^ k1;
          let n1 = uu ^ vv;
          let x1 = c1 & c2; let x2 = cm & k1; let x3 = uu & vv;
          let n2 = x1 ^ x2 ^ x3;
          let n3 = x1 & x2;
          let alive = ms[1];
          let any1 = n0 | n1 | n2 | n3;
          let nn0 = ~n0; let nn1 = ~n1; let nn2 = ~n2; let nn3 = ~n3;
          var bmHere = prm.x;
          if ((bmHere & 1u) != 0u && !((p.flags & 4u) != 0u && gx >= p.winX0 && gx <= p.winX1 && (gy >> 5) >= p.winY0 && (gy >> 5) <= p.winY1)) { bmHere = bmHere & ~1u; }
          let smHere = prm.y;
          var born = 0u;
          var surv = 0u;
          for (var q = 0u; q < 9u; q++) {
            if ((((bmHere | smHere) >> q) & 1u) == 0u) { continue; }
            let eq = select(nn0, n0, (q & 1u) != 0u) & select(nn1, n1, (q & 2u) != 0u) & select(nn2, n2, (q & 4u) != 0u) & select(nn3, n3, (q & 8u) != 0u);
            if (((bmHere >> q) & 1u) != 0u) { born |= eq; }
            if (((smHere >> q) & 1u) != 0u) { surv |= eq; }
          }
          will = (alive & surv) | (~alive & born);
          let tx = p.oxLo + u32(gx); let ya = p.oyLo + u32(gy);
          if ((p.flags & 1u) != 0u) { will |= hword(p.thrSp, prm.w, tx, ya) & (alive | any1); }
          if ((p.flags & 2u) != 0u) { will &= ~(hword(p.thrDie, prm.z, tx, ya) & (any1 | alive)); }
        }
      }
      sh[db + e] = will;
    }
    workgroupBarrier();
  }
  for (var j = 0u; j < 8u; j++) {
    let e = t + j * 256u;
    let c = e & 31u; let r = e >> 5u;
    let gx = X0 + i32(c); let gy = Y0 + i32(r);
    if (c >= 1u && c <= ${FUSE_TW}u && r >= ${FUSE_K}u && r < ${FUSE_K + FUSE_TH}u && gx >= 0 && gy >= 0 && gx < i32(p.wd) && gy < i32(p.hd)) {
      dst[u32(gy) * p.wd + u32(gx)] = sh[e];
    }
  }
}
`;
    // ---- Schneller Weg: regelspezifischer Kernel (Laufzeit erzeugt, je Regelfolge im Cache) ----
    // Jeder Thread haelt eine Wortspalte mit H = R + 2K Zeilen in Registern (Zeilen-Schieben statt Workgroup-Kachel); je Generation wird
    // die Zeilensumme (links+mitte+rechts) einmal je Zeile gebildet und fuer drei Ausgabezeilen wiederverwendet. Nur die Randbits der
    // Nachbarspalten gehen ueber den Workgroup-Speicher (1 Schreiben + 2 Lesen je Zeile und Generation, eine Barriere je Generation).
    // Gleiche Randregel wie WGSL_STEP8: Woerter ausserhalb des Feldes sind 0, Fehler vom Rand wandern je Generation 1 Bit nach innen.
    function fastRuleExpr(bm, sm) {
        if (bm === 8 && sm === 12) return { need3: false, code: 'let nx = n1 & ~n2 & (n0 | m);' };
        const eq = (q) => '(' + [0, 1, 2, 3].map(b => (((q >> b) & 1) ? '' : '~') + 'n' + b).join(' & ') + ')';
        const orOf = (mask) => { const t = []; for (let q = 0; q < 9; q++) if ((mask >> q) & 1) t.push(eq(q)); return t.length ? t.join(' | ') : '0u'; };
        return { need3: true, code: `let born = ${orOf(bm & ~1)}; let surv = ${orOf(sm)}; let nx = (m & surv) | (~m & born);` };
    }
    // mask: Aktivitaetsmaske je Kachel (Workgroup); nur mit Subgroups (Workgroup = ein Subgroup). Kachel ueberspringen, wenn sie und alle 8
    // Nachbarkacheln im Durchgang davor unveraendert blieben (Ergebnis nach K Generationen gleich Eingabe; bei geradem K auch Blinker). Beide
    // Puffer sind auf so einer Kachel gleich, also muss nichts kopiert werden. fl[0] zaehlt gerechnete Kacheln, ab fl[2] zwei Haelften je NT Flags.
    function fastWgsl(seq, R, WX, sg, G, mask) {
        G = sg ? (G || 1) : 1;
        mask = !!(mask && sg && G === 1);
        const K = seq.length, H = R + 2 * K, SW = WX + 2;
        const L = [];
        L.push('@group(0) @binding(1) var<storage, read> src: array<u32>;');
        L.push('@group(0) @binding(2) var<storage, read_write> dst: array<u32>;');
        if (!sg) L.push(`var<workgroup> sh: array<u32, ${2 * H * SW}>;`);
        if (mask) { L.push('@group(0) @binding(3) var<storage, read_write> fl: array<atomic<u32>>;'); L.push('var<workgroup> wact: u32;'); }
        L.push(`@compute @workgroup_size(${WX * G})`);
        L.push('fn main(@builtin(local_invocation_index) ti: u32, @builtin(workgroup_id) wg: vec3<u32>) {');
        if (mask) {
            L.push(`  let nwx = (p.wd + ${WX - 3}u) / ${WX - 2}u;`);
            L.push(`  let nwy = (p.hd + ${R - 1}u) / ${R}u;`);
            L.push('  let hc = (p.mk >> 2u) & 1u; let fb = 2u + hc * nwx * nwy; let fp = 2u + (1u - hc) * nwx * nwy; let tid = wg.y * nwx + wg.x;');
            L.push('  if (ti == 0u) {');
            L.push('    var act = 1u;');
            L.push('    if ((p.mk & 2u) != 0u) {');
            L.push('      act = 0u;');
            L.push('      for (var dy = -1; dy <= 1; dy++) { for (var dx = -1; dx <= 1; dx++) {');
            L.push('        let ny = i32(wg.y) + dy; let nx = i32(wg.x) + dx;');
            L.push('        if (ny >= 0 && nx >= 0 && ny < i32(nwy) && nx < i32(nwx)) { act |= atomicLoad(&fl[fp + u32(ny) * nwx + u32(nx)]); }');
            L.push('      } }');
            L.push('    }');
            L.push('    wact = act;');
            L.push('  }');
            L.push('  if (workgroupUniformLoad(&wact) == 0u) { if (ti == 0u) { atomicStore(&fl[fb + tid], 0u); } return; }');
            L.push('  if (ti == 0u) { atomicAdd(&fl[0], 1u); }');
        }
        L.push(`  let X0 = i32(wg.x) * ${WX - 2} - 1;`);
        L.push(`  let tx = ti & ${WX - 1}u;`);
        L.push(`  let Y0 = i32(wg.y * ${G}u + (ti >> ${Math.log2(WX)}u)) * ${R} - ${K};`);
        L.push('  let gx = X0 + i32(tx);');
        L.push('  let colok = gx >= 0 && gx < i32(p.wd);');
        L.push(`  let edge = X0 < 0 || X0 + ${WX} > i32(p.wd) || Y0 < 0 || Y0 + ${H} > i32(p.hd);`);
        if (!sg) L.push(`  for (var q = tx; q < ${2 * H}u; q += ${WX}u) { sh[q * ${SW}u] = 0u; sh[q * ${SW}u + ${WX + 1}u] = 0u; }`);
        for (let j = 0; j < H; j++) L.push(`  var a${j}: u32 = 0u;`);
        L.push('  if (colok) {');
        L.push('    let gu = u32(gx);');
        for (let j = 0; j < H; j++) L.push(`    { let y = Y0 + ${j}; if (y >= 0 && y < i32(p.hd)) { a${j} = src[u32(y) * p.wd + gu]; } }`);
        L.push('  }');
        for (let s = 1; s <= K; s++) {
            const lo = s - 1, hi = H - s, base = (s & 1) * H;
            const ex = fastRuleExpr(seq[s - 1].bm, seq[s - 1].sm);
            L.push(`  { // Generation ${s}`);
            if (!sg) { for (let i = lo; i <= hi; i++) L.push(`    sh[${(base + i) * SW}u + tx + 1u] = a${i};`); L.push('    workgroupBarrier();'); }
            for (let i = lo; i <= hi; i++) {
                if (sg) L.push(`    let l${i} = subgroupShuffleUp(a${i}, 1u); let r${i} = subgroupShuffleDown(a${i}, 1u);`);
                else L.push(`    let l${i} = sh[${(base + i) * SW}u + tx]; let r${i} = sh[${(base + i) * SW}u + tx + 2u];`);
                L.push(`    let sl${i} = (a${i} << 1u) | (l${i} >> 31u); let sr${i} = (a${i} >> 1u) | (r${i} << 31u);`);
                L.push(`    let x${i} = sl${i} ^ sr${i}; let p${i} = sl${i} & sr${i}; let s${i} = x${i} ^ a${i}; let c${i} = p${i} | (a${i} & x${i});`);
            }
            for (let j = lo + 1; j <= hi - 1; j++) {
                const u = j - 1, d = j + 1;
                L.push(`    {`);
                L.push(`      let m = a${j};`);
                L.push(`      let t = s${u} ^ s${d}; let n0 = t ^ x${j}; let k1 = (s${u} & s${d}) | (x${j} & t);`);
                L.push(`      let uu = c${u} ^ c${d}; let vv = p${j} ^ k1; let n1 = uu ^ vv;`);
                L.push(`      let x1 = c${u} & c${d}; let x2 = p${j} & k1; let n2 = x1 ^ x2 ^ (uu & vv);`);
                if (ex.need3) L.push('      let n3 = x1 & x2;');
                L.push(`      ${ex.code}`);
                L.push(`      a${j} = nx;`);
                L.push('    }');
            }
            L.push('    if (edge) {');
            for (let j = lo + 1; j <= hi - 1; j++) L.push(`      if (!(colok && u32(Y0 + ${j}) < p.hd)) { a${j} = 0u; }`);
            L.push('    }');
            L.push('  }');
        }
        if (mask) L.push('  var dif = 0u;');
        L.push(`  if (colok && tx >= 1u && tx <= ${WX - 2}u) {`);
        L.push('    let gu = u32(gx);');
        for (let j = K; j < K + R; j++) L.push(`    { let y = Y0 + ${j}; if (y >= 0 && y < i32(p.hd)) { dst[u32(y) * p.wd + gu] = a${j};${mask ? ` dif |= a${j} ^ src[u32(y) * p.wd + gu];` : ''} } }`);
        L.push('  }');
        if (mask) L.push('  if (tx == 0u) { atomicStore(&fl[fb + tid], 0u); }\n  if (subgroupAny(dif != 0u) && tx == 0u) { atomicStore(&fl[fb + tid], 1u); }');
        L.push('}');
        return (sg ? 'enable subgroups;\n' : '') + WGSL_COMMON + L.join('\n');
    }

    const WGSL_SPRINKLE = WGSL_COMMON + `
@group(0) @binding(2) var<storage, read_write> dst: array<atomic<u32>>;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x + id.y * 4194240u;
  if (i >= p.actual) { return; }
  let k = 1u + 2u * i;
  let col = mulhi(mix(p.ks + k * 0x9E3779B9u), p.cols);
  let row = mulhi(mix(p.ks + (k + 1u) * 0x9E3779B9u), p.rows);
  let fx = p.cx0 + i32(col); let fy = p.cy0 + i32(row);
  atomicOr(&dst[u32(fy) * p.wd + u32(fx >> 5u)], 1u << u32(fx & 31));
}
`;
    // Bearbeiten: Eintraege (Wortindex, setzen, loeschen), je Wortindex hoechstens einer; p.actual = Anzahl
    const WGSL_EDIT = WGSL_COMMON + `
@group(0) @binding(1) var<storage, read> ed: array<u32>;
@group(0) @binding(2) var<storage, read_write> dst: array<u32>;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x + id.y * 4194240u;
  if (i >= p.actual) { return; }
  let idx = ed[3u * i];
  dst[idx] = (dst[idx] & ~ed[3u * i + 2u]) | ed[3u * i + 1u];
}
`;
    const WGSL_STATS = WGSL_COMMON + `
@group(0) @binding(1) var<storage, read> src: array<u32>;
@group(0) @binding(2) var<storage, read_write> st: S;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= p.wd || id.y >= p.hd) { return; }
  let w = src[id.y * p.wd + id.x];
  if (w == 0u) { return; }
  atomicAdd(&st.count, countOneBits(w));
  var fl = 0u;
  if (id.x < ${BAND_W}u) { fl |= 1u; }
  if (id.x + ${BAND_W}u >= p.wd) { fl |= 2u; }
  if (id.y < ${BAND_H}u) { fl |= 4u; }
  if (id.y + ${BAND_H}u >= p.hd) { fl |= 8u; }
  if (fl != 0u) { atomicOr(&st.flags, fl); }
}
`;
    // Dichtebild: je Ausgabepixel (cols x rows) die Zellen im Kasten zaehlen. Kasten = Zellen, die das Pixel im
    // Dichtebild der CPU (densityAcc) bekaeme: ab ceil(px * cpp - fx), cpp = Zellen je Pixel.
    const WGSL_DENSITY = WGSL_COMMON + `
@group(0) @binding(1) var<storage, read> src: array<u32>;
@group(0) @binding(2) var<storage, read_write> dst: array<u32>;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= p.cols || id.y >= p.rows) { return; }
  let xa = p.bx + i32(ceil(f32(id.x) * p.cpp - p.fx));
  let xb = p.bx + i32(ceil(f32(id.x + 1u) * p.cpp - p.fx));
  let ya = p.by + i32(ceil(f32(id.y) * p.cpp - p.fy));
  let yb = p.by + i32(ceil(f32(id.y + 1u) * p.cpp - p.fy));
  let x0 = max(xa, 0); let x1 = min(xb, i32(p.wd) * 32);
  let y0 = max(ya, 0); let y1 = min(yb, i32(p.hd));
  var n = 0u;
  if (x1 > x0 && y1 > y0) {
    let w0 = x0 >> 5u; let w1 = (x1 - 1) >> 5u;
    for (var y = y0; y < y1; y++) {
      for (var w = w0; w <= w1; w++) {
        var m = 0xFFFFFFFFu;
        let lo = x0 - w * 32; let hi = x1 - w * 32;
        if (lo > 0) { m &= 0xFFFFFFFFu << u32(lo); }
        if (hi < 32) { m &= (1u << u32(hi)) - 1u; }
        n += countOneBits(src[u32(y) * p.wd + u32(w)] & m);
      }
    }
  }
  dst[id.y * p.cols + id.x] = n;
}
`;
    // Rechteck (cx0, cy0, cols x rows Woerter, ausserhalb 0) aus src nach dst kopieren; Grow: Ziel um (cx0, cy0) versetzt
    const WGSL_EXTRACT = WGSL_COMMON + `
@group(0) @binding(1) var<storage, read> src: array<u32>;
@group(0) @binding(2) var<storage, read_write> dst: array<u32>;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= p.cols || id.y >= p.rows) { return; }
  let sx = p.cx0 + i32(id.x); let sy = p.cy0 + i32(id.y);
  var v = 0u;
  if (sx >= 0 && sy >= 0 && sx < i32(p.wd) && sy < i32(p.hd)) { v = src[u32(sy) * p.wd + u32(sx)]; }
  dst[id.y * p.cols + id.x] = v;
}
`;

    const popcount = LC.popcount;

    // Dichtes Rechteck (Woerter, Zeile 0 = Zeile oy0 der Welt, Spalte 0 = Kachelspalte ox0) -> Schnappschuss
    function denseToTiles(words, wd, hd, ox0, oy0) {
        let cap = 256, n = 0, count = 0;
        let keys = new Float64Array(cap * 2), data = new Uint32Array(cap * 32);
        const tilesY = hd >> 5;
        for (let ty = 0; ty < tilesY; ty++) {
            const base = ty * 32 * wd;
            for (let x = 0; x < wd; x++) {
                let any = 0;
                for (let r = 0; r < 32; r++) any |= words[base + r * wd + x];
                if (any === 0) continue;
                if (n >= cap) {
                    cap *= 2;
                    const k2 = new Float64Array(cap * 2); k2.set(keys); keys = k2;
                    const d2 = new Uint32Array(cap * 32); d2.set(data); data = d2;
                }
                keys[n * 2] = (oy0 >> 5) + ty;
                keys[n * 2 + 1] = ox0 + x;
                for (let r = 0; r < 32; r++) { const w = words[base + r * wd + x]; data[n * 32 + r] = w; count += popcount(w); }
                n++;
            }
        }
        return { keys: keys.slice(0, n * 2), data: data.slice(0, n * 32), count };
    }

    class LifeGpu {
        // Wirft mit Grund, wenn kein WebGPU da ist; der Aufrufer meldet das laut und bleibt auf der CPU
        static async create(onError) {
            const nav = root.navigator;
            if (!nav || !nav.gpu) throw new Error('kein WebGPU (navigator.gpu fehlt)');
            // Chrome/Windows liefert beim allerersten Aufruf manchmal null (Instanz noch nicht bereit): einmal wiederholen
            let adapter = await nav.gpu.requestAdapter({ powerPreference: 'high-performance' });
            if (!adapter) adapter = await nav.gpu.requestAdapter({ powerPreference: 'high-performance' });
            if (!adapter) throw new Error('kein WebGPU-Adapter');
            const al = adapter.limits;
            const want = Math.min(MAX_WORDS * 4, al.maxStorageBufferBindingSize, al.maxBufferSize);
            const ai = adapter.info || {};
            const sgOk = adapter.features.has('subgroups') && ai.subgroupMinSize === 32 && ai.subgroupMaxSize === 32;
            if (!sgOk) console.warn('life-gpu: Subgroups nicht nutzbar (Feature/Groesse 32 fehlt); schneller Kernel laeuft ueber den Workgroup-Speicher, langsamer');
            const device = await adapter.requestDevice({
                requiredLimits: { maxStorageBufferBindingSize: want, maxBufferSize: want },
                requiredFeatures: sgOk ? ['subgroups'] : [],
            });
            const g = new LifeGpu(device, adapter, want / 4, onError || ((m) => { throw new Error(m); }));
            g.subgroups = sgOk;
            if (sgOk) g.fastCfg.sg = true;
            return g;
        }

        constructor(device, adapter, capWords, onError) {
            this.device = device;
            this.capWords = Math.min(MAX_WORDS, capWords);
            this.onError = onError;
            this.lost = false;
            device.lost.then((info) => { this.lost = true; onError('WebGPU-Geraet verloren: ' + info.reason + ' ' + info.message); });
            device.addEventListener('uncapturederror', (e) => onError('WebGPU-Fehler: ' + e.error.message));
            this.adapterInfo = adapter.info || null;
            const bgl = device.createBindGroupLayout({ entries: [
                { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform', hasDynamicOffset: true } },
                { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
                { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
                { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
            ] });
            this.bgl = bgl;
            const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl] });
            const mk = (code) => device.createComputePipeline({ layout, compute: { module: device.createShaderModule({ code }), entryPoint: 'main' } });
            this.pStep = mk(WGSL_STEP);
            this.pStep8 = mk(WGSL_STEP8);
            this.fuse = true;          // Mehrschritt-Durchgang (zum Vergleichen abschaltbar)
            this.fusedDispatches = 0;
            this.fast = true;          // regelspezifischer Schnellweg (abschaltbar zum Vergleichen)
            this.pipe = { depth: 4, m: 64 };
            this.fastCfg = { K: 8, R: 32, WX: 32 };
            this.subgroups = false;
            this.fastPipes = new Map();
            this.mask = true;          // Aktivitaetsmaske (abschaltbar zum Vergleichen); wirkt nur mit Subgroups
            this.flagBuf = device.createBuffer({ size: 256, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
            this.flagCap = 64;          // Woerter
            this.maskValid = false; this.maskKey = ''; this.maskPar = 0;
            this.maskAutoOff = false; this.maskWin = { c: 0, t: 0 }; this.maskProbe = 0;   // Selbstabschaltung auf dichten Feldern, wo die Maske nur Kosten hat
            this.maskStats = { computed: 0, total: 0 };   // gerechnete / mögliche Kacheln der schnellen Durchgaenge
            this.fastDispatches = 0;
            this.pSprinkle = mk(WGSL_SPRINKLE);
            this.pStats = mk(WGSL_STATS);
            this.pExtract = mk(WGSL_EXTRACT);
            this.pEdit = mk(WGSL_EDIT);
            this.pDensity = mk(WGSL_DENSITY);
            this.uni = device.createBuffer({ size: SLOT * SLOTS, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
            this.uniData = new ArrayBuffer(SLOT * SLOTS);
            this.u32 = new Uint32Array(this.uniData);
            this.i32 = new Int32Array(this.uniData);
            this.f32 = new Float32Array(this.uniData);
            this.statBuf = device.createBuffer({ size: 8, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
            this.statReads = [0, 1, 2, 3].map(() => device.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }));
            this.statRead = this.statReads[0]; this.statIdx = 0;
            this.bufs = null;       // [A, B]
            this.cur = 0;
            this.ox = 0; this.oy = 0; this.wd = 0; this.hd = 0;
            this.population = 0;
            this.stepMs = 0;        // gemessen: ms je Generation
            this.stepWords = 0;
        }

        // Dispatch-Groesse des schnellen Kernels (passend zu fastWgsl)
        fastGrid() {
            const c = this.fastCfg, sg = !!c.sg && this.subgroups;
            const cw = c.WX - 2;
            return [Math.ceil(this.wd / cw), Math.ceil(this.hd / (c.R * (sg ? (c.G || 1) : 1)))];
        }

        _maskOn() { const c = this.fastCfg; return this.mask && !this.maskAutoOff && !!c.sg && this.subgroups && (c.G || 1) === 1; }
        _fastKey(seq) {
            const c = this.fastCfg, sg = !!c.sg && this.subgroups;
            return seq.map(t => t.bm + ':' + t.sm).join(',') + '|' + c.R + '|' + c.WX + '|' + (sg ? 1 : 0) + '|' + (c.G || 1) + '|' + (this._maskOn() ? 1 : 0);
        }
        // Flag-Puffer fuer das aktuelle Raster (2 Haelften + Zaehler); Neuanlage macht die Maske ungueltig
        _ensureFlags() {
            const fg = this.fastGrid(), need = 2 + 2 * fg[0] * fg[1];
            if (need <= this.flagCap) return;
            this.flagBuf.destroy();
            this.flagCap = Math.ceil(need * 1.5);
            this.flagBuf = this.device.createBuffer({ size: this.flagCap * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
            if (this.bufs) this._groups();
            this.maskValid = false;
        }
        _fastPipe(seq) {
            const c = this.fastCfg, sg = !!c.sg && this.subgroups, key = this._fastKey(seq);
            let pl = this.fastPipes.get(key);
            if (!pl) {
                const module = this.device.createShaderModule({ code: fastWgsl(seq, c.R, c.WX, sg, c.G, this._maskOn()) });
                pl = this.device.createComputePipeline({ layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.bgl] }), compute: { module, entryPoint: 'main' } });
                this.fastPipes.set(key, pl);
            }
            return pl;
        }

        get loaded() { return this.bufs !== null; }
        get fieldWords() { return this.wd * this.hd; }

        // --- Uniform-Slots ---
        _slot(i, o) {
            const b = i * (SLOT / 4), u = this.u32, s = this.i32;
            u[b] = this.wd; u[b + 1] = this.hd; u[b + 2] = this.ox | 0; u[b + 3] = this.oy | 0;
            s[b + 4] = o.bm | 0; s[b + 5] = o.sm | 0; s[b + 6] = 0; u[b + 7] = o.flags | 0;
            u[b + 8] = o.thrSp >>> 0; u[b + 9] = o.thrDie >>> 0; u[b + 10] = o.keySp >>> 0; u[b + 11] = o.keyDie >>> 0;
            s[b + 12] = o.winX0 | 0; s[b + 13] = o.winX1 | 0; s[b + 14] = o.winY0 | 0; s[b + 15] = o.winY1 | 0;
            u[b + 16] = o.actual >>> 0; s[b + 17] = o.cx0 | 0; s[b + 18] = o.cy0 | 0; u[b + 19] = o.cols >>> 0;
            u[b + 20] = o.rows >>> 0; u[b + 21] = o.ks >>> 0;
            if (o.steps) for (let k = 0; k < FUSE_K; k++) {
                const t = o.steps[k], q = b + 32 + 4 * k;
                u[q] = t.bm >>> 0; u[q + 1] = t.sm >>> 0; u[q + 2] = t.keyDie >>> 0; u[q + 3] = t.keySp >>> 0;
            }
        }

        _groups() {
            const d = this.device, mk = (src, dst) => d.createBindGroup({ layout: this.bgl, entries: [
                { binding: 0, resource: { buffer: this.uni, size: SLOT } },
                { binding: 1, resource: { buffer: src } },
                { binding: 2, resource: { buffer: dst } },
                { binding: 3, resource: { buffer: this.flagBuf } },
            ] });
            const [A, B] = this.bufs;
            this.bgAB = mk(A, B); this.bgBA = mk(B, A);       // Schritt
            this.bgAstat = mk(A, this.statBuf); this.bgBstat = mk(B, this.statBuf);   // Statistik (src, st)
            this.maskValid = false; this.maskAutoOff = false; this.maskWin.c = 0; this.maskWin.t = 0;
        }

        _alloc(wd, hd) {
            const bytes = wd * hd * 4;
            const mk = () => this.device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
            return [mk(), mk()];
        }

        _fits(wd, hd) {
            return wd * hd <= this.capWords && Math.ceil(wd / 8) <= 65535 && Math.ceil(hd / 8) <= 65535;
        }

        unload() {
            if (this.bufs) { this.bufs[0].destroy(); this.bufs[1].destroy(); }
            this.bufs = null; this.population = 0; this.maskValid = false;
        }

        // Feldgroesse fuer Kachel-Bounds + Zusatzrechteck (Zellen, einschliesslich) mit Reserve; null wenn es nicht passt
        _plan(b, need, tight) {
            // b: {tx0, ty0, tx1, ty1} (Kacheln) oder null
            let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;   // Zellen
            if (b) { x0 = b.tx0 * 32; y0 = b.ty0 * 32; x1 = b.tx1 * 32 + 31; y1 = b.ty1 * 32 + 31; }
            if (need) { x0 = Math.min(x0, need.x0); y0 = Math.min(y0, need.y0); x1 = Math.max(x1, need.x1); y1 = Math.max(y1, need.y1); }
            if (x0 === Infinity) { x0 = 0; y0 = 0; x1 = 31; y1 = 31; }
            // tight (Hybrid): nur eine Kachel Rand, der Aufrufer rechnet mit festem Feld und wertet nur das Innere aus
            const head = tight ? 0 : Math.max(512, Math.ceil(Math.max(x1 - x0, y1 - y0) / 8));
            const mx = tight ? 32 : BAND_W * 32 + head, my = tight ? 32 : BAND_H + head;
            const tx0 = Math.floor((x0 - mx) / 32), tx1 = Math.floor((x1 + mx) / 32);
            const ty0 = Math.floor((y0 - my) / 32), ty1 = Math.floor((y1 + my) / 32);
            const wd = tx1 - tx0 + 1, hd = (ty1 - ty0 + 1) * 32;
            if (!this._fits(wd, hd)) return null;
            return { ox: tx0, oy: ty0 * 32, wd, hd };
        }

        // Welt (Schnappschuss {keys, data, count}) auf die GPU legen. need: Zusatzrechteck in Zellen (Sichtfeld/Fenster).
        // Gibt false zurueck, wenn das Feld nicht in den Speicher passt (dann bleibt es auf der CPU).
        load(snap, need, tight) {
            this.unload();
            let b = null;
            const n = snap.keys.length / 2;
            if (n > 0) {
                b = { tx0: Infinity, ty0: Infinity, tx1: -Infinity, ty1: -Infinity };
                for (let i = 0; i < n; i++) {
                    const ty = snap.keys[i * 2], tx = snap.keys[i * 2 + 1];
                    if (tx < b.tx0) b.tx0 = tx; if (tx > b.tx1) b.tx1 = tx;
                    if (ty < b.ty0) b.ty0 = ty; if (ty > b.ty1) b.ty1 = ty;
                }
            }
            const pl = this._plan(b, need, tight);
            if (pl === null) return false;
            Object.assign(this, pl);
            const dense = new Uint32Array(this.wd * this.hd);
            for (let i = 0; i < n; i++) {
                const x = snap.keys[i * 2 + 1] - this.ox, y0 = snap.keys[i * 2] * 32 - this.oy;
                for (let r = 0; r < 32; r++) dense[(y0 + r) * this.wd + x] = snap.data[i * 32 + r];
            }
            this.bufs = this._alloc(this.wd, this.hd);
            this.device.queue.writeBuffer(this.bufs[0], 0, dense.buffer, 0, dense.byteLength);
            this.cur = 0;
            this.population = snap.count;
            this._groups();
            return true;
        }

        // Feld wachsen lassen, bis cells-Rechteck (mit Band) drin liegt; false, wenn es nicht passt
        _grow(rect) {
            const cur = { tx0: this.ox, ty0: this.oy >> 5, tx1: this.ox + this.wd - 1, ty1: (this.oy + this.hd >> 5) - 1 };
            const pl = this._plan(cur, rect);
            if (pl === null) return false;
            const o = { ox: pl.ox, oy: pl.oy, wd: pl.wd, hd: pl.hd };
            const nb = this._alloc(o.wd, o.hd);
            const d = this.device;
            // Umkopieren: alte Welt (cur) in das neue Feld, versetzt um (alt - neu); EXTRACT liest src und schreibt dst, hier
            // umgekehrt: dst = neues Feld, jedes dst-Wort liest src bei (x - dx, y - dy)
            const dx = this.ox - o.ox, dy = this.oy - o.oy;
            const cmd = d.createCommandEncoder();
            this._slot(SLOTS - 1, { cols: o.wd, rows: o.hd, cx0: -dx, cy0: -dy });
            d.queue.writeBuffer(this.uni, (SLOTS - 1) * SLOT, this.uniData, (SLOTS - 1) * SLOT, SLOT);
            const bg = d.createBindGroup({ layout: this.bgl, entries: [
                { binding: 0, resource: { buffer: this.uni, size: SLOT } },
                { binding: 1, resource: { buffer: this.bufs[this.cur] } },
                { binding: 2, resource: { buffer: nb[0] } },
                { binding: 3, resource: { buffer: this.flagBuf } },
            ] });
            const pass = cmd.beginComputePass();
            pass.setPipeline(this.pExtract);
            pass.setBindGroup(0, bg, [(SLOTS - 1) * SLOT]);
            pass.dispatchWorkgroups(Math.ceil(o.wd / 8), Math.ceil(o.hd / 8));
            pass.end();
            d.queue.submit([cmd.finish()]);
            this.bufs[0].destroy(); this.bufs[1].destroy();
            this.bufs = nb; this.cur = 0;
            Object.assign(this, o);
            this._groups();
            return true;
        }

        _covers(r) {
            return r.x0 - BAND_W * 32 >= this.ox * 32 && r.x1 + BAND_W * 32 < (this.ox + this.wd) * 32 &&
                r.y0 - BAND_H >= this.oy && r.y1 + BAND_H < this.oy + this.hd;
        }

        // Fenster/Sichtfeld muss im Feld liegen (Birth 0, spontanes Leben); false, wenn es nicht passt
        ensureCovers(rect) {
            if (this._covers(rect)) return true;
            return this._grow(rect);
        }

        async _readStats(rb) {
            rb = rb || this.statRead;
            await rb.mapAsync(GPUMapMode.READ);
            const v = new Uint32Array(rb.getMappedRange().slice(0));
            rb.unmap();
            return { flags: v[0], count: v[1], tiles: v[2] };
        }

        /**
         * n Generationen (hoechstens budgetMs lang, mindestens eine). cfg: birthCount.., spontaneousLife, randomDeath.
         * seed/gen: Hash-Zufall (gen = Nummer der ersten Generation). Gibt {done, count, capped, inv} (inv: Hintergrundbit danach, cfg.bgInv davor) oder
         * {done, failed: 'platz'} wenn das Feld waehrend des Laufs nicht weiter wachsen kann (Welt bleibt gueltig).
         */
        async run(cfg, seed, gen, n, viewport, opts) {
            opts = opts || {};
            const d = this.device;
            const budgetMs = opts.budgetMs > 0 ? opts.budgetMs : Infinity;
            const rule = LC.ruleOf(cfg);
            const pSp = cfg.spontaneousLife > 0 ? cfg.spontaneousLife : 0, pDie = cfg.randomDeath > 0 ? cfg.randomDeath : 0;
            // Birth 0 deterministisch: unendliches Feld als Abweichung (Hintergrundbit inv, Regel je Generation abgeleitet);
            // Fenster nur fuer Zufallsregeln
            const win = LC.windowFor(cfg, viewport, opts.maxVoidTiles || LC.VOID_TILE_LIMIT);
            const rnd = pSp > 0 || pDie > 0;
            let inv = rnd ? 0 : (cfg.bgInv ? 1 : 0);
            if (rnd && cfg.bgInv) return { done: 0, failed: 'hintergrund' };
            const maxSprinkle = Math.min(SPRINKLE_MAX, opts.maxSprinkle || LC.SPRINKLE_LIMIT);
            // Was im Feld liegen muss
            let need = null;
            const addNeed = (x0, y0, x1, y1) => { need = need ? { x0: Math.min(need.x0, x0), y0: Math.min(need.y0, y0), x1: Math.max(need.x1, x1), y1: Math.max(need.y1, y1) } : { x0, y0, x1, y1 }; };
            if (win) addNeed(win.x0 * 32, win.y0 * 32, win.x1 * 32 + 31, win.y1 * 32 + 31);
            if (pSp > 0) addNeed(Math.floor(viewport.x), Math.floor(viewport.y), Math.floor(viewport.x) + Math.ceil(viewport.cols), Math.floor(viewport.y) + Math.ceil(viewport.rows));
            if (need && !this.ensureCovers(need)) return { done: 0, inv, failed: 'platz' };
            let capped = win !== null && win.capped;
            const t0 = performance.now();
            let done = 0, batch = Math.min(n, this.fast ? this.fastCfg.K : 4), count = this.population;
            const base = {
                bm: rule.bm, sm: rule.sm,
                flags: (pSp > 0 ? 1 : 0) | (pDie > 0 ? 2 : 0) | (win ? 4 : 0),
                thrSp: pSp > 0 ? LC.hashThreshold(pSp) : 0, thrDie: pDie > 0 ? LC.hashThreshold(pDie) : 0,
                keySp: 0, keyDie: 0, actual: 0, cx0: 0, cy0: 0, cols: 0, rows: 0, ks: 0,
                winX0: win ? win.x0 - this.ox : 0, winX1: win ? win.x1 - this.ox : 0,
                winY0: win ? win.y0 - (this.oy >> 5) : 0, winY1: win ? win.y1 - (this.oy >> 5) : 0,
            };
            // Zwei Durchgaenge gleichzeitig in der Warteschlange (nur schneller Pfad): die Grafikkarte wartet nicht auf das Auslesen.
            // depth Durchgaenge zu je <= pipe.m Generationen bleiben unter BAND_H (depth x m < BAND_H), ein Randkontakt geht also nie verloren.
            const piped = this.fast && opts.noFast !== true && !rnd && !win;
            const maxM = piped ? this.pipe.m : BATCH_MAX, depth = piped ? this.pipe.depth : 1;
            const inflight = [];
            let sub = 0, lastT = 0, ri = 0;
            const harvest = async () => {
                const f = inflight.shift();
                const st = await f.p;
                const now = performance.now();
                done += f.m;
                count = st.count;
                this.population = count;
                if (f.tt) {
                    this.maskStats.computed += st.tiles; this.maskStats.total += f.tt;
                    const w = this.maskWin; w.c += st.tiles; w.t += f.tt;
                    // dichtes Feld: kaum etwas wird uebersprungen, die Maske kostet dann ein paar Prozent. Nach genug Kacheln abschalten, spaeter neu pruefen.
                    if (w.t >= 20000) { if (w.c > 0.97 * w.t) { this.maskAutoOff = true; this.maskProbe = 0; } w.c = 0; w.t = 0; }
                }
                this.stepMs = (now - Math.max(f.tb, lastT)) / f.m;
                lastT = now;
                this.stepWords = this.wd * this.hd;
                return st.flags;
            };
            while (sub < n) {
                if (this.maskAutoOff && ++this.maskProbe >= 600) { this.maskAutoOff = false; this.maskWin.c = 0; this.maskWin.t = 0; }
                if (piped) this._ensureFlags();
                let m = Math.min(batch, n - sub, maxM);
                // volle Mehrschritt-Durchgaenge, damit kein Rest einzeln laeuft (Rest nur am Ende des Auftrags)
                if (this.fast && m > this.fastCfg.K && m < n - sub) m -= m % this.fastCfg.K;
                // Parameter je Generation
                const sprinkles = [], gens = [];
                for (let g = 0; g < m; g++) {
                    const h = LC.hashRng(seed, gen + sub + g);
                    const o = { ...base, keySp: LC.hashKey(h, 1), keyDie: LC.hashKey(h, 2) };
                    if (!rnd) { const dr = LC.derive(rule, inv); o.bm = dr.bm; o.sm = dr.sm; inv = dr.next; }
                    if (pSp > 0) {
                        const st = LC.hashStream(h);
                        const sc = LC.sprinkleCount(viewport, pSp, maxSprinkle, st);
                        if (sc.capped) capped = true;
                        o.actual = sc.actual; o.ks = LC.hashKey(h, 3);
                        o.cx0 = Math.floor(viewport.x) - this.ox * 32; o.cy0 = Math.floor(viewport.y) - this.oy;
                        o.cols = viewport.cols; o.rows = viewport.rows;
                    }
                    this._slot(g, o);
                    sprinkles.push(o.actual); gens.push(o);
                }
                // Plan: je Eintrag 1 = ein Mehrschritt-Durchgang (FUSE_K Generationen), 0 = eine Generation einzeln
                const plan = [];
                const fk = this.fastCfg.K;
                for (let g = 0; g < m;) {
                    if (this.fast && opts.noFast !== true && !rnd && !win && g + fk <= m) {
                        const seq = gens.slice(g, g + fk);
                        if (seq.every(t => (t.bm & 1) === 0)) { plan.push([g, 2, this._fastPipe(seq), this._fastKey(seq)]); g += fk; this.fastDispatches++; this.fusedDispatches++; continue; }
                    }
                    let ok = this.fuse && opts.noFuse !== true && g + FUSE_K <= m;
                    for (let k = 0; ok && k < FUSE_K; k++) if (sprinkles[g + k] > 0) ok = false;
                    if (ok) { this._slot(g, { ...gens[g], steps: gens.slice(g, g + FUSE_K) }); plan.push([g, 1]); g += FUSE_K; this.fusedDispatches++; }
                    else { plan.push([g, 0]); g++; }
                }
                // Maske je schnellem Durchgang: Bit0 an, Bit1 Vorgaenger-Flags gueltig (gleiche Regelfolge, nichts dazwischen), Bit2 Haelfte
                const mOn = this._maskOn();
                let mv = this.maskValid, mkey = this.maskKey, par = this.maskPar, tiles = 0;
                for (const [g, fused, , key] of plan) {
                    if (fused === 2) {
                        this.u32[g * (SLOT / 4) + 6] = mOn ? (1 | (mv && mkey === key ? 2 : 0) | (par << 2)) : 0;
                        par ^= 1; mv = true; mkey = key; tiles++;
                    } else mv = false;
                }
                if (mOn) { this.maskValid = mv; this.maskKey = mkey; this.maskPar = par; } else this.maskValid = false;
                const fgrid = this.fastGrid();
                this._slot(BATCH_MAX, { ...base, cols: 0, rows: 0 });
                d.queue.writeBuffer(this.uni, 0, this.uniData, 0, (BATCH_MAX + 1) * SLOT);
                d.queue.writeBuffer(this.statBuf, 0, new Uint32Array(2));
                if (mOn) d.queue.writeBuffer(this.flagBuf, 0, new Uint32Array(1));
                const cmd = d.createCommandEncoder();
                const pass = cmd.beginComputePass();
                let cur = this.cur;
                for (const [g, fused, fpipe] of plan) {
                    if (fused === 2) {
                        pass.setPipeline(fpipe);
                        pass.setBindGroup(0, cur === 0 ? this.bgAB : this.bgBA, [g * SLOT]);
                        const fg = this.fastGrid(); pass.dispatchWorkgroups(fg[0], fg[1]);
                        cur = 1 - cur;
                        continue;
                    }
                    if (fused) {
                        pass.setPipeline(this.pStep8);
                        pass.setBindGroup(0, cur === 0 ? this.bgAB : this.bgBA, [g * SLOT]);
                        pass.dispatchWorkgroups(Math.ceil(this.wd / FUSE_TW), Math.ceil(this.hd / FUSE_TH));
                        cur = 1 - cur;
                        continue;
                    }
                    pass.setPipeline(this.pStep);
                    pass.setBindGroup(0, cur === 0 ? this.bgAB : this.bgBA, [g * SLOT]);
                    pass.dispatchWorkgroups(Math.ceil(this.wd / 8), Math.ceil(this.hd / 8));
                    const to = 1 - cur;
                    if (sprinkles[g] > 0) {
                        pass.setPipeline(this.pSprinkle);
                        pass.setBindGroup(0, cur === 0 ? this.bgAB : this.bgBA, [g * SLOT]);
                        const wgs = Math.ceil(sprinkles[g] / 64);
                        pass.dispatchWorkgroups(Math.min(wgs, 65535), Math.ceil(wgs / 65535));
                    }
                    cur = to;
                }
                pass.setPipeline(this.pStats);
                pass.setBindGroup(0, cur === 0 ? this.bgAstat : this.bgBstat, [BATCH_MAX * SLOT]);
                pass.dispatchWorkgroups(Math.ceil(this.wd / 8), Math.ceil(this.hd / 8));
                pass.end();
                const rb = this.statReads[ri = (ri + 1) % this.statReads.length];
                cmd.copyBufferToBuffer(this.statBuf, 0, rb, 0, 8);
                if (mOn) cmd.copyBufferToBuffer(this.flagBuf, 0, rb, 8, 4);
                const tb = performance.now();
                d.queue.submit([cmd.finish()]);
                this.cur = cur;
                inflight.push({ m, tb, p: this._readStats(rb), tt: mOn ? tiles * fgrid[0] * fgrid[1] : 0 });
                sub += m;
                if (inflight.length < depth) continue;
                let flags = await harvest();
                // Wer ins Band gewachsen ist, bekommt Feld (bei Birth 0 waechst nichts ueber das Fenster hinaus)
                if (flags !== 0 && win === null && !opts.fixed) {
                    while (inflight.length) flags |= await harvest();
                    if (!this._growEdges(flags)) return { done, count, capped, inv, failed: 'platz' };
                    if (win) { base.winX0 = win.x0 - this.ox; base.winX1 = win.x1 - this.ox; base.winY0 = win.y0 - (this.oy >> 5); base.winY1 = win.y1 - (this.oy >> 5); }
                }
                const left = budgetMs - (performance.now() - t0);
                if (left <= 0) break;
                batch = Math.max(1, Math.min(BATCH_MAX, Math.floor(left / Math.max(this.stepMs, 0.01) * 0.9)));
            }
            let lateFlags = 0;
            while (inflight.length) lateFlags |= await harvest();
            if (lateFlags !== 0 && win === null && !opts.fixed && !this._growEdges(lateFlags)) return { done, count, capped, inv, failed: 'platz' };
            return { done, count, capped, inv };
        }

        _growEdges(flags) {
            const ext = Math.max(this.wd * 32, this.hd);
            const g = Math.max(512, Math.ceil(ext / 4));
            const x0 = this.ox * 32, y0 = this.oy, x1 = (this.ox + this.wd) * 32 - 1, y1 = this.oy + this.hd - 1;
            const r = {
                x0: (flags & 1) ? x0 - g : x0 + BAND_W * 32, x1: (flags & 2) ? x1 + g : x1 - BAND_W * 32,
                y0: (flags & 4) ? y0 - g : y0 + BAND_H, y1: (flags & 8) ? y1 + g : y1 - BAND_H,
            };
            return this._grow(r);
        }

        // Rechteck (Kachelgrenzen, Zellen) als Schnappschuss; ohne Argument die ganze Welt
        async readRect(x0, y0, x1, y1) {
            const d = this.device;
            let tx0 = this.ox, ty0 = this.oy >> 5, tx1 = this.ox + this.wd - 1, ty1 = (this.oy + this.hd >> 5) - 1;
            if (x0 !== undefined) {
                tx0 = Math.max(tx0, Math.floor(x0 / 32)); tx1 = Math.min(tx1, Math.floor(x1 / 32));
                ty0 = Math.max(ty0, Math.floor(y0 / 32)); ty1 = Math.min(ty1, Math.floor(y1 / 32));
            }
            if (tx1 < tx0 || ty1 < ty0) return { keys: new Float64Array(0), data: new Uint32Array(0), count: 0 };
            const wd = tx1 - tx0 + 1, hd = (ty1 - ty0 + 1) * 32;
            const bytes = wd * hd * 4;
            const out = d.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
            const rd = d.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
            this._slot(SLOTS - 2, { cols: wd, rows: hd, cx0: tx0 - this.ox, cy0: ty0 * 32 - this.oy });
            d.queue.writeBuffer(this.uni, (SLOTS - 2) * SLOT, this.uniData, (SLOTS - 2) * SLOT, SLOT);
            const bg = d.createBindGroup({ layout: this.bgl, entries: [
                { binding: 0, resource: { buffer: this.uni, size: SLOT } },
                { binding: 1, resource: { buffer: this.bufs[this.cur] } },
                { binding: 2, resource: { buffer: out } },
                { binding: 3, resource: { buffer: this.flagBuf } },
            ] });
            const cmd = d.createCommandEncoder();
            const pass = cmd.beginComputePass();
            pass.setPipeline(this.pExtract);
            pass.setBindGroup(0, bg, [(SLOTS - 2) * SLOT]);
            pass.dispatchWorkgroups(Math.ceil(wd / 8), Math.ceil(hd / 8));
            pass.end();
            cmd.copyBufferToBuffer(out, 0, rd, 0, bytes);
            d.queue.submit([cmd.finish()]);
            await rd.mapAsync(GPUMapMode.READ);
            const words = new Uint32Array(rd.getMappedRange());
            const snap = denseToTiles(words, wd, hd, tx0, ty0 * 32);
            rd.unmap(); out.destroy(); rd.destroy();
            return snap;
        }

        // Dichtebild von der Grafikkarte: fuellt acc (counts, lit, n) wie LC.densitySnap, ohne die Welt zu laden
        async density(acc) {
            const d = this.device, W = acc.W, H = acc.H, bytes = W * H * 4;
            const out = d.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
            const rd = d.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
            const i = SLOTS - 2, b = i * (SLOT / 4);
            this._slot(i, { cols: W, rows: H });
            const ix = Math.floor(acc.vpX), iy = Math.floor(acc.vpY);
            this.f32[b + 24] = acc.vpX - ix; this.f32[b + 25] = acc.vpY - iy; this.f32[b + 26] = 1 / acc.cellPx;
            this.i32[b + 27] = ix - this.ox * 32; this.i32[b + 28] = iy - this.oy;
            d.queue.writeBuffer(this.uni, i * SLOT, this.uniData, i * SLOT, SLOT);
            const bg = d.createBindGroup({ layout: this.bgl, entries: [
                { binding: 0, resource: { buffer: this.uni, size: SLOT } },
                { binding: 1, resource: { buffer: this.bufs[this.cur] } },
                { binding: 2, resource: { buffer: out } },
                { binding: 3, resource: { buffer: this.flagBuf } },
            ] });
            const cmd = d.createCommandEncoder();
            const pass = cmd.beginComputePass();
            pass.setPipeline(this.pDensity);
            pass.setBindGroup(0, bg, [i * SLOT]);
            pass.dispatchWorkgroups(Math.ceil(W / 8), Math.ceil(H / 8));
            pass.end();
            cmd.copyBufferToBuffer(out, 0, rd, 0, bytes);
            d.queue.submit([cmd.finish()]);
            await rd.mapAsync(GPUMapMode.READ);
            const v = new Uint32Array(rd.getMappedRange());
            for (let j = 0; j < v.length; j++) {
                if (v[j] === 0) continue;
                acc.counts[j] = v[j];
                acc.lit[acc.n++] = j;
            }
            rd.unmap(); out.destroy(); rd.destroy();
        }


        /**
         * Zellen direkt im GPU-Puffer setzen oder loeschen (xy: x0, y0, x1, y1, ...; Weltkoordinaten), ohne die Welt
         * herunterzuladen. Das Feld waechst bei Bedarf (samt Randband). Gibt false zurueck, wenn es nicht passt
         * (nichts geaendert). Population kommt aus einem Zaehldurchgang danach.
         */
        async edit(xy, alive) {
            const n = xy.length >> 1;
            if (n === 0) return true;
            let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
            for (let i = 0; i < n; i++) {
                const x = xy[2 * i], y = xy[2 * i + 1];
                if (x < x0) x0 = x; if (x > x1) x1 = x;
                if (y < y0) y0 = y; if (y > y1) y1 = y;
            }
            if (!Number.isFinite(x0) || !this.ensureCovers({ x0, y0, x1, y1 })) return false;
            this.maskValid = false;
            const words = new Map();
            for (let i = 0; i < n; i++) {
                const x = xy[2 * i], y = xy[2 * i + 1];
                const tx = Math.floor(x / 32);
                const idx = (y - this.oy) * this.wd + (tx - this.ox);
                const bit = (1 << (x - tx * 32)) >>> 0;
                words.set(idx, ((words.get(idx) || 0) | bit) >>> 0);
            }
            const m = words.size;
            const list = new Uint32Array(m * 3);
            let k = 0;
            for (const [idx, mask] of words) { list[k++] = idx; list[k++] = alive ? mask : 0; list[k++] = alive ? 0 : mask; }
            const d = this.device;
            const eb = d.createBuffer({ size: Math.max(12, list.byteLength), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
            d.queue.writeBuffer(eb, 0, list.buffer, 0, list.byteLength);
            const slot = SLOTS - 3;
            this._slot(slot, { actual: m });
            d.queue.writeBuffer(this.uni, slot * SLOT, this.uniData, slot * SLOT, SLOT);
            this._slot(BATCH_MAX, {});
            d.queue.writeBuffer(this.uni, BATCH_MAX * SLOT, this.uniData, BATCH_MAX * SLOT, SLOT);
            d.queue.writeBuffer(this.statBuf, 0, new Uint32Array(2));
            const bg = d.createBindGroup({ layout: this.bgl, entries: [
                { binding: 0, resource: { buffer: this.uni, size: SLOT } },
                { binding: 1, resource: { buffer: eb } },
                { binding: 2, resource: { buffer: this.bufs[this.cur] } },
                { binding: 3, resource: { buffer: this.flagBuf } },
            ] });
            const cmd = d.createCommandEncoder();
            const pass = cmd.beginComputePass();
            pass.setPipeline(this.pEdit);
            pass.setBindGroup(0, bg, [slot * SLOT]);
            const wgs = Math.ceil(m / 64);
            pass.dispatchWorkgroups(Math.min(wgs, 65535), Math.ceil(wgs / 65535));
            pass.setPipeline(this.pStats);
            pass.setBindGroup(0, this.cur === 0 ? this.bgAstat : this.bgBstat, [BATCH_MAX * SLOT]);
            pass.dispatchWorkgroups(Math.ceil(this.wd / 8), Math.ceil(this.hd / 8));
            pass.end();
            cmd.copyBufferToBuffer(this.statBuf, 0, this.statRead, 0, 8);
            d.queue.submit([cmd.finish()]);
            const st = await this._readStats();
            eb.destroy();
            this.population = st.count;
            return true;
        }

        async getCell(x, y) {
            const tx = Math.floor(x / 32), ty = Math.floor(y / 32);
            if (tx < this.ox || tx >= this.ox + this.wd || ty * 32 < this.oy || ty * 32 >= this.oy + this.hd) return false;
            const s = await this.readRect(tx * 32, ty * 32, tx * 32 + 31, ty * 32 + 31);
            if (s.count === 0) return false;
            return ((s.data[y - ty * 32] >>> (x - tx * 32)) & 1) === 1;
        }

        async download() { return this.readRect(); }
    }

    const api = { LifeGpu, denseToTiles, BAND_W, BAND_H, BATCH_MAX };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.LifeGpuCore = api;
})(typeof self !== 'undefined' ? self : this);
