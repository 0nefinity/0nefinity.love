/**
 * Game of Life Web Worker
 * Führt die Simulation in einem separaten Thread aus,
 * damit das UI flüssig bleibt.
 *
 * Wie viel gerechnet wird, entscheidet das Geraet: der Worker misst laufend, was eine Generation kostet,
 * und nimmt sich so viel, wie in das Zeitbudget passt, das die Seite schickt (ein Bild lang).
 * Drei Rechenwege, gewaehlt wird nach Messung (kommt der Worker nicht hinterher, probiert er den anderen):
 *  - HashLife (tools/hashlife.js) fuer deterministische Regeln: springt 2^k Generationen auf einmal.
 *  - Kachel-Bitgrid (tools/life-core.js) fuer Zufall und als Rueckfall, bei grosser Last verteilt auf Hilfs-Worker,
 *    einen je Kern (navigator.hardwareConcurrency).
 *  - WebGPU (tools/life-gpu.js) fuer dichte, wilde Gebiete: die Welt bleibt als Bitfeld auf der Grafikkarte,
 *    bitgenau wie life-core (Zufall per Hash statt Math.random). Ohne WebGPU laut gemeldet, dann nur CPU.
 * Zur Seite geht nur, was sie zeigt: die Kacheln im Bild (mit Rand) oder, weit draussen, das fertige Dichtebild.
 */

importScripts('/tools/life-core.js', '/tools/hashlife.js', '/tools/life-gpu.js', '/tools/life-hybrid.js');

// WASM-SIMD-Kern fuer die Kachel-Schritte (tools/wasm/, bitgleich zur JS-Schleife). Fehlt er, laeuft die JS-Schleife, laut gemeldet.
try {
    const x = new XMLHttpRequest();
    x.open('GET', '/tools/wasm/life-kernel.wasm', false);
    x.overrideMimeType('text/plain; charset=x-user-defined');
    x.send();
    if (x.status !== 200) throw new Error('life-kernel.wasm: HTTP ' + x.status);
    const t = x.responseText, b = new Uint8Array(t.length);
    for (let i = 0; i < t.length; i++) b[i] = t.charCodeAt(i) & 255;
    LifeCore.useWasm(b);
} catch (err) {
    LifeCore.noWasm();
    console.warn('game0f1ife: WASM-SIMD nicht verfuegbar, Kachel-Schritte laufen in JS:', err && err.message || err);
}
const LC = LifeCore;
const { HashLife, MAX_K } = HashLifeCore;
const { LifeGpu } = LifeGpuCore;

// === SIMULATION STATE ===
let config = {
    birthCount: 3,
    survivalMin: 2,
    survivalMax: 3,
    spontaneousLife: 0.01,
    randomDeath: 0.000,
};
// Sichtfeld in Zellen, dazu Geraetepixel je Zelle, Bildgroesse in Geraetepixeln und Farbe des Lebens
let viewport = { x: 0, y: 0, cols: 100, rows: 100, cellPx: 16, W: 100, H: 100, rgb: [255, 255, 255] };
let speed = 10;
let budgetMs = 16;

let engine = 'tile';                 // 'tile' | 'hash'
let cells = new LC.CellStore();      // Welt im Kachel-Weg
let hl = null;                       // Welt im HashLife-Weg
let stash = null;                    // Welt vor dem Zuruecksetzen (Rueckgaengig)
let capped = false;                  // Leere oder spontanes Leben nur ausschnittweise gerechnet
// Echtes Hintergrundbit der Welt: die gespeicherten Kacheln sind die Abweichung davon (echt = gespeichert XOR bgInv).
// Birth 0 ohne S8 wechselt es jede Generation, mit S8 bleibt es ab Generation 1 auf 1: die unendliche Leere ist dann
// Teil der Welt (alle Wege rechnen auf der Abweichung, siehe LC.derive). Zufallsregeln bleiben bei 0 (Fenster-Altweg).
let bgInv = 0;
const rcfg = () => ({ ...config, bgInv });

const DENSITY_PX = 2, DENSITY_FLOOR = 0.3, DENSITY_MAX_PIXELS = 1 << 20;
const nav = self.navigator || {};
const CORES = Math.max(1, nav.hardwareConcurrency || 2);
// HashLife darf ein Sechzehntel des Geraetespeichers belegen (~40 Byte je Knoten), dann raeumt es auf
const MAX_NODES = Math.floor((nav.deviceMemory || 4) * 2 ** 30 / 16 / 40);

// Gemessene Kosten je Kachel und Generation (ms): allein und verteilt
let msTile1 = 0.002, msTileP = 0;

// Welt im SharedArrayBuffer: Hilfs-Worker und Seite lesen dieselben Kacheln, ohne Kopie je Generation.
// Geht nur in einer abgeschotteten Seite (COOP/COEP, .htaccess). Fehlt das, rechnet es weiter wie bisher, aber laut.
const SHARED = self.crossOriginIsolated === true && typeof SharedArrayBuffer === 'function';
if (!SHARED) console.warn('game0f1ife: Seite nicht abgeschottet (crossOriginIsolated fehlt, COOP/COEP-Header pruefen): Welt wird je Generation zu den Hilfs-Workern kopiert');
const isShared = (a) => a !== null && typeof SharedArrayBuffer === 'function' && a.buffer instanceof SharedArrayBuffer;
function toShared(a) {
    const b = new a.constructor(new SharedArrayBuffer(a.byteLength));
    b.set(a);
    return b;
}
// Ausschnitt fuer einen Hilfs-Worker: geteilt als Sicht (keine Kopie), sonst als Kopie, die hinuebergereicht wird
function part(a, from, to, transfer) {
    if (a === null) return null;
    if (isShared(a)) return a.subarray(from, to);
    const c = a.slice(from, to);
    transfer.push(c.buffer);
    return c;
}

// Ruhige Kacheln (unveraendert oder Periode 2) werden kopiert statt gerechnet; nur bei deterministischen Regeln
const quiet = new LC.Quiet();
let quietSkipped = 0;

function deterministic() {
    return !(config.spontaneousLife > 0) && !(config.randomDeath > 0);
}
// HashLife rechnet nur mit wechselndem (alt) oder gleichbleibendem Hintergrund, nicht im Uebergang (Birth 0 mit S8, Generation 0)
function hashOk() {
    if (!deterministic()) return false;
    const r = LC.ruleOf(config);
    return (LC.derive(r, 0).next === 1 && LC.derive(r, 1).next === 0) || LC.steadyInv(r, bgInv);
}

// HashLife glaenzt bei Ordnung (Guns, Raumschiffe, Stillleben), Kacheln bei Chaos (Suppe).
// Bei deterministischen Regeln misst der Worker beide: kommt er nicht hinterher, probiert er den anderen Weg
// (hoechstens alle EXPLORE_MS) und bleibt beim schnelleren.
const EXPLORE_MS = 8000, EXPLORE_GPU_MS = 20000;
const msPerGen = { hash: 0, tile: 0, gpu: 0 }, measuredAt = { hash: -Infinity, tile: -Infinity, gpu: -Infinity };
let behind = false, ruleKey = '';
const HASH_PROBE_MAX_CELLS = 150000; // groesser: keine neue Sonde in HashLife (siehe wantEngine)
const TILE_BACK_MAX_CELLS = 4000000;  // groesser: HashLife bleibt HashLife (siehe wantEngine)
const HYPER_STEP_MS = 120;           // so lang darf ein HashLife-Sprung sein, bevor die Sprungweite nicht weiter waechst
let hyperK = 0;                      // Sprungweite, die das Tempo verlangt (Obergrenze von hashK)
let hashK = 0;                       // Sprungweite 2^hashK, nach gemessener Sprungdauer geregelt

// === WEBGPU ===
// Die Welt liegt im Gpu-Weg als Bitfeld auf der Grafikkarte. Hineingehen lohnt erst ab GPU_MIN_CELLS Zellen
// (Hin- und Rueckweg kosten eine Uebertragung), Herausgehen, wenn das Feld fast leer ist (Raumschiffe, Breeder).
const GPU_MIN_CELLS = 250000, GPU_LEAVE_FILL = 0.003, GPU_BLOCK_MS = 60000, GPU_EDIT_PAUSE_MS = 3000;
// Hybrid (tools/life-hybrid.js): im HashLife-Weg rechnet die Grafikkarte die dichten, nie wiederholten Bloecke (Suppe), der Baum den Rest.
// Ab HYB_MIN_POP Zellen, Spruenge hoechstens 2^HYB_MAX_K (der Halo waechst mit der Sprungweite: weiter lohnt die Karte nicht).
const HYB_MIN_POP = 20000, HYB_MAX_K = 8;
// Mit Grafikkarte darf eine langsame CPU-Welt (Kacheln unter 125 Gen/s) und die Karten-Welt bis hierher in HashLife probieren
// (sonst HASH_PROBE_MAX_CELLS): das Laden des Baums ist nicht unterbrechbar, bei 28 Mio. Zellen stand die Seite minutenlang.
const HASH_PROBE_HYB_MAX_CELLS = 2000000;
let hybLast = null;
// Ein neuer Rechenweg bekommt ENGINE_DWELL_MS Zeit, bevor die Messung ihn wieder verwirft: die erste Messung enthaelt Laden,
// Pipeline-Aufbau, kalten Grafikkartentakt (GPU) bzw. die auf 0 beginnende Sprungweite (HashLife) und ist zu schlecht.
const ENGINE_DWELL_MS = 2500;
let engineSince = 0;
// Hat die Messung HashLife gegen Kacheln verworfen, probiert die grosse CPU-Welt (ueber HASH_PROBE_MAX_CELLS) es erst nach dieser Zeit
// wieder: jede Probe laedt den ganzen Baum und kostet Bilder.
const HASH_REJECT_MS = 90000;
let hashRejectedAt = -Infinity;
// Hybrid oder reines HashLife: nach gemessener Zeit (Generationen je ms) gewaehlt. Der Hybrid kostet je Sprung eine
// Karten-Hin-und-Rueck-Fahrt und springt hoechstens 2^HYB_MAX_K: bei Mustern, die der Baum allein sehr weit springt
// (OTCA, Breeder), verliert er um Groessenordnungen; bei Suppe daneben gewinnt er. Der Verlierer wird alle
// HYB_REPROBE_MS einmal HYB_PROBE_MS lang neu gemessen, gewechselt wird erst ab HYB_GAIN-fachem Vorsprung.
// Beide Wege haben eine eigene Sprungweite (kPlain, kHyb), sonst springt die Probe des einen mit der Weite des anderen.
const HYB_PROBE_MS = 300, HYB_REPROBE_MS = 6000, HYB_GAIN = 1.3, HYB_CEIL = 2 ** 8 / 25;
const hy = { main: 'plain', cur: 'plain', probing: false, until: 0, rate: { plain: -1, hyb: -1 }, at: { plain: 0, hyb: 0 } };
let kHyb = 0;
let gpu = null, gpuState = 'init';   // 'init' | 'ready' | 'none'
let gpuBlockedUntil = 0;
// Zufall der Regel (spontanes Leben, Tod) kommt aus Seed + Generationsnummer + Ort (LC.hashRng), auf jedem Rechenweg gleich.
// Eine Nummer fuer alle Wege (Kachel, HashLife-Sprung, GPU): Wechsel mitten im Lauf aendern die Welt nicht.
// Der Startwert ist echter Zufall (crypto.getRandomValues) und wird bei jedem Start, Reset, Einschalten der Zufallsregel
// und Musterwechsel neu gezogen: fuer den Nutzer ist ein Zufallslauf nie reproduzierbar. Nur ein Test-Worker
// (URL mit ?testseed) nimmt einen Startwert aus init an, die Seite setzt nie einen.
const TEST_SEED = /[?&]testseed\b/.test(self.location.search);
function drawSeed() { return crypto.getRandomValues(new Uint32Array(1))[0]; }
let seed = drawSeed();
let genNo = 0;
const randomOn = (c) => c.spontaneousLife > 0 || c.randomDeath > 0;
if (!nav.gpu) {
    gpuState = 'none';
    console.warn('game0f1ife: kein WebGPU (navigator.gpu fehlt): dichte Gebiete laufen auf der CPU, HashLife ohne Hybrid (Suppe rechnet dann der Baum allein)');
} else {
    LifeGpu.create((m) => fatal(m)).then((g) => { gpu = g; gpuState = 'ready'; }).catch((err) => {
        gpuState = 'none';
        console.warn('game0f1ife: WebGPU nicht verfuegbar, rechnet auf der CPU: ' + ((err && err.message) || err));
    });
}

function gpuEligible() {
    if (gpuState !== 'ready' || performance.now() < gpuBlockedUntil) return false;
    if (engine === 'gpu') return gpu.population >= GPU_MIN_CELLS / 5 && gpu.population / (gpu.fieldWords * 32) >= GPU_LEAVE_FILL;
    return population() >= GPU_MIN_CELLS;
}

function wantEngine() {
    const now = performance.now();
    const key = [config.birthCount, config.survivalMin, config.survivalMax, config.spontaneousLife > 0, config.randomDeath > 0].join();
    if (key !== ruleKey) { ruleKey = key; measuredAt.hash = measuredAt.tile = measuredAt.gpu = -Infinity; }
    // HashLife laedt die Welt zuerst in seinen Baum; das ist nicht unterbrechbar und kostet bei einer dichten Suppe
    // (Handy, 4x gedrosselt: ca. 700k Zellen, 2 s Stille, am Anfang 0 Gen/s). Ab HASH_PROBE_MAX_CELLS betritt eine
    // CPU-Welt HashLife nicht neu; wer schon dort ist, bleibt.
    // Ausnahme: aus dem GPU-Weg (die Karte laedt eh schon, die Welt ist gross) darf HashLife mit Hybrid die Suppe weiterrechnen
    // und alles Wiederholende springen; gewinnt es nicht, bleibt die Messung beim GPU-Weg.
    const slowTile = engine === 'tile' && measuredAt.tile > -Infinity && msPerGen.tile > 8 && now - hashRejectedAt > HASH_REJECT_MS;
    const det = hashOk() && (engine === 'hash' || population() <= HASH_PROBE_MAX_CELLS || (engine === 'gpu' && hybridOk() && population() <= HASH_PROBE_HYB_MAX_CELLS)
        || (slowTile && hybridOk() && population() <= HASH_PROBE_HYB_MAX_CELLS));
    // Aus HashLife zurueck in Kacheln gibt es nur fuer Welten, die als Zellen in den Speicher passen: ein Breeder oder eine Gun
    // im Hyperspeed hat Milliarden Zellen, die Rueckwandlung (allTiles) liefe ewig und die Seite stuende still.
    const cands = [];
    if (engine !== 'hash' || population() <= TILE_BACK_MAX_CELLS) cands.push('tile');
    if (det) cands.push('hash');
    if (gpuEligible()) cands.push('gpu');
    if (!cands.includes(engine)) return det ? 'hash' : 'tile';
    if (engine === 'hash' && !cands.includes('tile')) return engine;
    if (engine === 'tile' && det && measuredAt.tile === -Infinity) return 'hash';
    if (!behind || cands.length === 1) return engine;
    if ((engine === 'gpu' || engine === 'hash') && now - engineSince < ENGINE_DWELL_MS) return engine;
    for (const other of ['gpu', 'hash', 'tile']) {
        if (other !== engine && cands.includes(other) && now - measuredAt[other] > (other === 'gpu' ? EXPLORE_GPU_MS : EXPLORE_MS)) return other;
    }
    if (measuredAt[engine] === -Infinity) return engine;
    let best = engine;
    for (const c of cands) if (measuredAt[c] > -Infinity && msPerGen[c] < msPerGen[best] * (c === engine ? 1 : 0.77)) best = c;
    return best;
}

// Welcher Weg rechnet den naechsten Sprung: 'hyb' (Karte fuer dichte Bloecke) oder 'plain' (Baum allein)
function pickHybMode(now, avail) {
    if (!avail) { hy.main = hy.cur = 'plain'; hy.probing = false; return 'plain'; }
    if (hy.probing && now < hy.until) return hy.cur;
    if (hy.probing) {
        hy.probing = false;
        const other = hy.cur, main = hy.main;
        if (hy.rate[other] > hy.rate[main] * HYB_GAIN) hy.main = other;
        hy.cur = hy.main;
    }
    const other = hy.main === 'hyb' ? 'plain' : 'hyb';
    // Der Hybrid schafft hoechstens 2^HYB_MAX_K Generationen je Schritt bei ca. 30 ms Grundzeit; laeuft das reine HashLife schneller, lohnt keine Probe (ein Probeschritt kann Sekunden kosten)
    const hybHopeless = other === 'hyb' && (hy.rate.plain < 0 || hy.rate.plain > HYB_CEIL);
    if (hybHopeless) hy.cur = hy.main;
    else if (hy.rate[other] < 0 || now - hy.at[other] > HYB_REPROBE_MS) {
        hy.probing = true; hy.until = now + HYB_PROBE_MS; hy.cur = other; hy.rate[other] = -1;
    } else hy.cur = hy.main;
    return hy.cur;
}
function noteHybRate(mode, gens, ms, now) {
    const r = gens / Math.max(ms, 0.1);
    // Probe: bester Schritt (die Sprungweite waechst erst waehrend der Probe); Hauptweg: gleitender Mittelwert
    hy.rate[mode] = hy.probing ? Math.max(hy.rate[mode], r) : (hy.rate[mode] < 0 ? r : hy.rate[mode] * 0.7 + r * 0.3);
    hy.at[mode] = now;
}

function hybridOk() {
    return gpuState === 'ready' && !randomOn(config) && hashOk();
}

function gpuNeed() {
    const v = viewport;
    return { x0: Math.floor(v.x), y0: Math.floor(v.y), x1: Math.floor(v.x) + Math.ceil(v.cols), y1: Math.floor(v.y) + Math.ceil(v.rows) };
}

// Welt von der Grafikkarte zurueck in Kacheln (Bearbeiten, Wechsel zu HashLife, Platzmangel)
async function leaveGpu() {
    if (engine !== 'gpu') return;
    const snap = await gpu.download();
    gpu.unload();
    cells = LC.CellStore.fromSnapshot(snap);
    engine = 'tile';
}

// Rechenweg passend zur Regel; die Welt wandert beim Wechsel mit (HashLife behaelt seinen Speicher)
async function ensureEngine() {
    const want = wantEngine();
    if (want === engine) {
        if (engine === 'hash') hl.setRule(rcfg());
        return;
    }
    if (engine === 'gpu') await leaveGpu();
    if (want === engine) return;
    if (want === 'gpu') {
        const snap = engine === 'hash' ? hl.allTiles() : cells.normalized();
        if (!gpu.load(snap, gpuNeed())) {
            gpuBlockedUntil = performance.now() + GPU_BLOCK_MS;
            console.warn('game0f1ife: Welt passt nicht in den Grafikspeicher, bleibt auf der CPU');
            return;
        }
        cells = null; hl = null;
        engine = 'gpu'; engineSince = performance.now();
        return;
    }
    if (want === 'hash') {
        const snap = cells.normalized();
        if (!hl) { hl = new HashLife(rcfg()); hl.maxNodes = MAX_NODES; }
        hl.setRule(rcfg());
        hl.loadTiles(snap.keys, snap.data);
        cells = null;
        // Erster Besuch (Sonde): klein anfangen. Ein grosser Sprung ueber eine dichte Suppe ist nicht unterbrechbar und
        // hielt auf langsamen Geraeten die Anzeige Sekunden lang an (Handy: 0 Gen/s); hashK waechst danach mit dem Budget.
        if (measuredAt.hash === -Infinity) hashK = 0;
    } else {
        cells = LC.CellStore.fromSnapshot(hl.allTiles());
        if (engine === 'hash') hashRejectedAt = performance.now();
    }
    engine = want; engineSince = performance.now();
}

// Zellen setzen schreibt auf der GPU direkt in den Puffer (gpu.edit); nur wenn das Feld nicht reicht, sowie Leeren und
// Wiederherstellen laufen auf der CPU-Welt, danach kurz Ruhe, damit ein Strich nicht bei jedem Zug die Welt hin- und
// herschiebt
async function toCpu() {
    gpuBlockedUntil = Math.max(gpuBlockedUntil, performance.now() + GPU_EDIT_PAUSE_MS);
    await leaveGpu();
}

function population() { return engine === 'hash' ? hl.population : engine === 'gpu' ? gpu.population : cells.size; }

function emptyWorld() {
    bgInv = 0;
    if (engine === 'hash' && hashOk()) { hl = new HashLife(rcfg()); hl.maxNodes = MAX_NODES; }
    else { engine = 'tile'; hl = null; cells = new LC.CellStore(); }
}

// === HILFS-WORKER ===
let helpers = null, helperSeq = 0;
const pending = new Map();

function fatal(err) {
    self.postMessage({ type: 'error', message: String((err && err.stack) || err) });
}

function getHelpers() {
    if (helpers) return helpers;
    helpers = [];
    for (let i = 0; i < CORES - 2; i++) {
        const w = new Worker('/tools/workers/game0f1ife-helper.js');
        w.onmessage = (e) => {
            const p = pending.get(e.data.id);
            if (!p) return;
            pending.delete(e.data.id);
            if (e.data.error) p.reject(new Error('Hilfs-Worker: ' + e.data.error)); else p.resolve(e.data);
        };
        w.onerror = (e) => { e.preventDefault(); fatal('Hilfs-Worker abgestuerzt: ' + (e.message || e)); };
        helpers.push(w);
    }
    return helpers;
}

function onHelper(w, msg, transfer) {
    return new Promise((resolve, reject) => {
        const id = ++helperSeq;
        pending.set(id, { resolve, reject });
        w.postMessage({ ...msg, id }, transfer);
    });
}

// Eine Generation in Streifen: Zeilen nach Arbeit gewichtet, jeder Streifen bekommt seine Kacheln samt Randzeile
async function parallelRows(snap, win, parts, qin, rng) {
    // einmal in den geteilten Speicher (nach Eingriffen oder einem Schritt ohne Hilfe), danach bleibt die Welt dort
    const keys = SHARED && !isShared(snap.keys) ? toShared(snap.keys) : snap.keys;
    const data = SHARED && !isShared(snap.data) ? toShared(snap.data) : snap.data;
    const n = keys.length / 2;
    const weight = new Map();
    for (let i = 0; i < n; i++) weight.set(keys[i * 2], (weight.get(keys[i * 2]) || 0) + 1);
    if (win) for (let y = win.y0; y <= win.y1; y++) weight.set(y, (weight.get(y) || 0) + (win.x1 - win.x0 + 1));
    const rows = [...weight.keys()].sort((a, b) => a - b);
    let total = 0;
    for (const y of rows) total += weight.get(y);
    parts = Math.min(parts, rows.length);
    const bounds = [];   // erster Zeilenindex je Streifen
    let acc = 0, next = 0;
    for (let r = 0; r < rows.length && bounds.length < parts; r++) {
        if (acc >= next) { bounds.push(r); next = total * bounds.length / parts; }
        acc += weight.get(rows[r]);
    }
    const strips = bounds.map((b, c) => ({
        tyA: c === 0 ? -Infinity : rows[b],
        tyB: c === bounds.length - 1 ? Infinity : rows[bounds[c + 1]] - 1,
    }));
    const hs = getHelpers();
    const jobs = strips.slice(1).map((s, c) => {
        const i0 = s.tyA === -Infinity ? 0 : LC.lowerBound(keys, s.tyA - 1, -Infinity);
        const i1 = s.tyB === Infinity ? n : LC.lowerBound(keys, s.tyB + 2, -Infinity);
        const transfer = [];
        const k = part(keys, i0 * 2, i1 * 2, transfer), d = part(data, i0 * 32, i1 * 32, transfer);
        let q = null;
        if (qin !== null) {
            // Vorgaenger-Kacheln braucht der Streifen nur in seinen eigenen Zeilen
            const pk = qin.prevKeys;
            const p0 = pk === null || s.tyA === -Infinity ? 0 : LC.lowerBound(pk, s.tyA, -Infinity);
            const p1 = pk === null ? 0 : s.tyB === Infinity ? pk.length / 2 : LC.lowerBound(pk, s.tyB + 1, -Infinity);
            q = {
                ch1: part(qin.ch1, i0, i1, transfer), ch2: part(qin.ch2, i0, i1, transfer), gone1: qin.gone1, gone2: qin.gone2,
                prevKeys: part(pk, p0 * 2, p1 * 2, transfer), prevData: part(qin.prevData, p0 * 32, p1 * 32, transfer),
            };
        }
        return onHelper(hs[c], { keys: k, data: d, cfg: rcfg(), win, tyA: s.tyA, tyB: s.tyB, rng, quiet: q }, transfer);
    });
    const first = LC.stepRows(keys, data, rcfg(), win, strips[0].tyA, strips[0].tyB, rng, qin);
    const results = [first, ...(await Promise.all(jobs))];
    return LC.concatRows(results, SHARED);
}

// So viel Leere (Birth 0) und spontanes Leben, wie eine Generation im Budget kostet
function voidBudget() {
    const genMs = Math.min(250, Math.max(budgetMs, 1000 / speed));
    const per = msTileP > 0 ? Math.min(msTile1, msTileP) : msTile1;
    return Math.max(256, Math.floor(genMs / per * 0.8));
}

async function tileGeneration() {
    const snap = cells.normalized();
    const maxTiles = voidBudget();
    const win = LC.windowFor(rcfg(), viewport, maxTiles);
    const tiles = snap.keys.length / 2 + (win ? (win.x1 - win.x0 + 1) * (win.y1 - win.y0 + 1) : 0);
    const parts = CORES - 1;
    const t0 = performance.now();
    const qin = quiet.prepare(snap, rcfg());
    const rng = LC.hashRng(seed, LC.lowGen(genNo));
    let res;
    if (parts < 2 || tiles * msTile1 < 4) {
        res = LC.stepRows(snap.keys, snap.data, rcfg(), win, -Infinity, Infinity, rng, qin);
        if (res.work > 64) msTile1 = 0.7 * msTile1 + 0.3 * (performance.now() - t0) / res.work;
    } else {
        res = await parallelRows(snap, win, parts, qin, rng);
        if (res.work > 64) {
            const m = (performance.now() - t0) / res.work;
            msTileP = msTileP > 0 ? 0.7 * msTileP + 0.3 * m : m;
        }
    }
    if (qin !== null) { quiet.commit(snap, res); quietSkipped += res.skipped || 0; }
    const sp = LC.sprinkle(res, viewport, config.spontaneousLife, maxTiles, LC.hashStream(rng));
    genNo = LC.addGen(genNo, 1);
    bgInv = randomOn(config) ? 0 : LC.derive(LC.ruleOf(config), bgInv).next;
    cells = LC.CellStore.fromSnapshot(sp.snap);
    capped = (win !== null && win.capped) || sp.capped;
}

// Sicherung der ganzen Welt fuer die Seite: stuerzt der Worker ab, faengt der neue hier an statt beim Bildausschnitt.
// So oft, wie es wenig kostet: alle paar Sekunden, bei grossen Welten seltener (hoechstens 1/25 der Zeit).
let lastBackupAt = -Infinity, backupMs = 0;
async function backup(transfer) {
    const now = performance.now();
    if (now - lastBackupAt < Math.max(2000, 25 * backupMs)) return null;
    let b;
    if (engine === 'gpu') {
        b = { kind: 'tiles', inv: bgInv, ...(await gpu.download()) };
        transfer.push(b.keys.buffer, b.data.buffer);
    } else if (engine === 'hash') {
        b = { kind: 'tree', inv: bgInv, ...hl.exportTree() };
        transfer.push(b.children.buffer);
    } else if (cells.overCount === 0 && isShared(cells.snapKeys) && isShared(cells.snapData)) {
        // geteilt: die Seite haelt dieselben Kacheln, ohne Kopie (eine Generation aendert sie nie, sie legt neue an)
        b = { kind: 'tiles', inv: bgInv, keys: cells.snapKeys, data: cells.snapData, count: cells.size };
    } else {
        b = { kind: 'tiles', inv: bgInv, ...cells.snapshot() };
        transfer.push(b.keys.buffer, b.data.buffer);
    }
    lastBackupAt = performance.now();
    backupMs = lastBackupAt - now;
    return b;
}

// Nur was die Seite zeigt: Kacheln im Bild mit halbem Bild Rand je Seite, oder das fertige Dichtebild
async function postView(seq, epoch, steps, edge = false) {
    const v = viewport;
    // shared/quietSkipped: nur zum Messen (Tests), die Seite zeigt sie nicht
    const msg = { type: 'cells', seq, epoch, steps, population: population(), capped, engine, inv: bgInv, density: null, edge, shared: SHARED, quietSkipped };
    quietSkipped = 0;
    const transfer = [];
    msg.backup = await backup(transfer);
    // Dichtebild unter 2 Geraetepixeln je Zelle (oder unter k, auf grossen Bildschirmen). Ein Pixel des Dichtebilds
    // ist nie kleiner als eine Zelle: sonst laege eine Zelle von 1,9 px als einzelner Punkt in vier Pixeln und
    // das Bild wuerde beim Umschalten auf ein Viertel dunkler. So bleibt eine Zelle ein voller Punkt. Kein Sprung.
    const kScreen = Math.max(1, Math.ceil(Math.sqrt(v.W * v.H / DENSITY_MAX_PIXELS)));
    const k = Math.max(kScreen, v.cellPx);
    if (v.cellPx >= Math.max(DENSITY_PX, kScreen)) {
        const mx = Math.ceil(v.cols / 2), my = Math.ceil(v.rows / 2);
        const x0 = Math.floor(v.x) - mx, y0 = Math.floor(v.y) - my;
        const x1 = Math.floor(v.x) + v.cols + mx, y1 = Math.floor(v.y) + v.rows + my;
        let snap;
        if (engine === 'gpu') snap = await gpu.readRect(x0, y0, x1, y1);
        else if (engine === 'hash') snap = hl.tilesInRect(x0, y0, x1, y1);
        else { const s = cells.normalized(); snap = LC.tilesInRect(s.keys, s.data, x0, y0, x1, y1); }
        msg.keys = snap.keys; msg.data = snap.data; msg.count = snap.count;
        transfer.push(snap.keys.buffer, snap.data.buffer);
    } else {
        const W = Math.ceil(v.W / k), H = Math.ceil(v.H / k);
        const acc = LC.densityAcc(v.x, v.y, v.cellPx / k, W, H);
        if (engine === 'gpu') await gpu.density(acc);
        else if (engine === 'hash') hl.density(acc);
        else { const s = cells.normalized(); LC.densitySnap(acc, s.keys, s.data); }
        const buf = new ArrayBuffer(W * H * 4);
        acc.inv = bgInv;
        LC.densityColor(acc, v.rgb, DENSITY_FLOOR, new Uint32Array(buf));
        msg.density = { buf, W, H, k, x: v.x, y: v.y, cellPx: v.cellPx };
        msg.keys = new Float64Array(0); msg.data = new Uint32Array(0); msg.count = 0;
        transfer.push(buf);
    }
    self.postMessage(msg, transfer);
}

// Bearbeiten in echten Zellen: gespeichert wird die Abweichung vom Hintergrund
function setCell(x, y, alive) {
    const v = alive !== (bgInv === 1);
    if (engine === 'hash') hl.setCell(x, y, v);
    else if (v) cells.add(x, y); else cells.delete(x, y);
}
function getCell(x, y) { return (engine === 'hash' ? hl.getCell(x, y) : cells.has(x, y)) !== (bgInv === 1); }

// === MESSAGE HANDLING ===
// Nachrichten der Reihe nach, auch wenn eine Generation auf Hilfs-Worker wartet
async function handle(type, data) {
    switch (type) {
        case 'init': {
            config = { ...config, ...data.config };
            viewport = { ...viewport, ...data.viewport };
            // seed/generation: nur fuer reproduzierbare Laeufe (Test-Worker); sonst neuer Zufallsstart bei jedem init
            seed = TEST_SEED && data.seed !== undefined ? data.seed >>> 0 : drawSeed();
            if (data.generation !== undefined) genNo = data.generation;
            const b = data.backup;
            bgInv = randomOn(config) ? 0 : ((b && b.inv) || data.bgInv || 0) & 1;
            if (gpu) gpu.unload();
            if (b && b.kind === 'tree') {
                // Sicherung aus HashLife: als Baum zurueck, ensureEngine packt sie bei Zufallsregeln in Kacheln um
                engine = 'hash';
                cells = null;
                hl = HashLife.fromTree(b, hashOk() ? rcfg() : { ...config, spontaneousLife: 0, randomDeath: 0, birthCount: 3, survivalMin: 2, survivalMax: 3, bgInv: 0 });
                hl.maxNodes = MAX_NODES;
            } else {
                engine = 'tile';
                hl = null;
                const snap = b || data.snapshot;
                cells = snap ? LC.CellStore.fromSnapshot(snap) : new LC.CellStore();
            }
            lastBackupAt = -Infinity;
            await ensureEngine();
            break;
        }

        case 'config': {
            const wasOn = randomOn(config);
            config = { ...config, ...data };
            if (!wasOn && randomOn(config)) {
                seed = drawSeed();
                if (bgInv) {
                    // Zufall ist auf einem Hintergrund aus Einsen nicht als endliche Abweichung darstellbar: die Welt
                    // wird so gelesen, wie sie gespeichert ist (Hintergrund 0)
                    console.warn('game0f1ife: Zufallsregel mit Hintergrund 1 nicht darstellbar, Hintergrund wird 0');
                    bgInv = 0;
                }
            }
            break;
        }

        case 'viewport':
            viewport = { ...viewport, ...data };
            break;

        case 'step': {
            // n Generationen, solange das Zeitbudget reicht (n = 0: nur das Bild)
            await ensureEngine();
            if (data.speed > 0) speed = data.speed;
            if (data.budgetMs > 0) budgetMs = data.budgetMs;
            const t0 = performance.now();
            let done = 0, edge = false;
            const ranOn = engine;
            const n = Math.max(0, Math.floor(data.n) || 0);
            if (engine === 'hash') {
                // Hyperspeed wie bei Golly: Sprungweite 2^hashK waechst, solange ein Sprung bezahlbar ist (HYPER_STEP_MS),
                // nicht nur, solange er in ein Bild passt. HashLife-Spruenge kosten bei grossen Mustern fast gleich viel,
                // egal wie weit sie springen; wer sie am Bildbudget misst, bleibt bei kleinen Spruengen haengen.
                // Die Seite rechnet im eigenen Faden weiter, ein langer Sprung hindert kein Bild.
                // Speed darf unendlich sein; der weiteste Sprung ist, was die Zahlen noch fassen
                const kSpeed = hyperK = Math.min(MAX_K, Math.max(0, Math.floor(Math.log2(Math.max(1, speed / 60)))));
                if (hashK > kSpeed) hashK = kSpeed;
                let lastK = hashK;
                for (let g = 0; g < Infinity && g < n; g += 2 ** lastK) {
                    const s0 = performance.now();
                    // Am Rand des Zaehlbaren bleibt die Welt, wie sie ist (expand haengt nur leeren Raum an),
                    // die Seite haelt an. Ein Neustart wuerde nur wieder an dieselbe Kante laufen.
                    const avail = hybridOk() && hl.population >= HYB_MIN_POP;
                    const useHyb = pickHybMode(s0, avail) === 'hyb';
                    if (kHyb > kSpeed) kHyb = kSpeed;
                    const kUse = useHyb ? Math.min(kHyb, HYB_MAX_K) : hashK;
                    try {
                        hybLast = useHyb ? await LifeHybrid.step(hl, gpu, rcfg(), kUse) : null;
                        if (!hybLast) hl.step(kUse);
                        bgInv = hl.inv;
                    } catch (err) {
                        if (!(err instanceof RangeError && /Zaehlbare/.test(err.message))) throw err;
                        edge = true;
                        break;
                    }
                    done = LC.addGen(done, 2 ** kUse);
                    lastK = kUse;
                    const ms = performance.now() - s0;
                    if (avail) noteHybRate(useHyb ? 'hyb' : 'plain', 2 ** kUse, ms, s0 + ms);
                    if (useHyb) {
                        if (ms > HYPER_STEP_MS * 2 && kHyb > 0) { kHyb--; break; }
                        // Hybrid-Spruenge haben eine feste Grundzeit (Kartenfahrt, ca. 30 ms), die Weite kostet kaum: frueher wachsen als reines HashLife
                        if (ms < HYPER_STEP_MS / 2 && kHyb < Math.min(kSpeed, HYB_MAX_K)) kHyb++;
                    } else {
                        if (ms > HYPER_STEP_MS * 2 && hashK > 0) { hashK--; break; }
                        if (ms < HYPER_STEP_MS / 8 && hashK < kSpeed) hashK++;
                    }
                if (performance.now() - t0 > budgetMs) break;
                }
                genNo = LC.addGen(genNo, done);
                capped = false;
            } else if (engine === 'gpu') {
                if (n > 0) {
                    const r = await gpu.run(rcfg(), seed, LC.lowGen(genNo), n, viewport, { budgetMs });
                    done = r.done;
                    genNo = LC.addGen(genNo, done);
                    if (r.inv !== undefined) bgInv = r.inv;
                    if (r.failed) {
                        gpuBlockedUntil = performance.now() + GPU_BLOCK_MS;
                        console.warn('game0f1ife: Feld waechst nicht weiter im Grafikspeicher (' + r.failed + '), weiter auf der CPU');
                        await leaveGpu();
                    } else capped = r.capped;
                }
            } else {
                for (let g = 0; g < Infinity && g < n; g++) {
                    await tileGeneration();
                    done++;
                    if (performance.now() - t0 > budgetMs) break;
                }
            }
            if (n > 0) {
                // HashLife, das schon die vom Tempo gewollte Sprungweite springt, hinkt nicht: ein ganzes Bild je Sprung ist gewollt
                behind = done < n && !(ranOn === 'hash' && hashK >= hyperK);
                if (done > 0) { msPerGen[ranOn] = (performance.now() - t0) / Number(done); measuredAt[ranOn] = performance.now(); }
            }
            await postView(data.seq, data.epoch, done, edge);
            break;
        }

        case 'setCell':
            if (engine === 'gpu' && await gpu.edit([data.x, data.y], data.alive !== (bgInv === 1))) break;
            await toCpu();
            setCell(data.x, data.y, data.alive);
            break;

        case 'toggle':
            if (engine === 'gpu' && await gpu.edit([data.x, data.y], !(await gpu.getCell(data.x, data.y)))) break;
            await toCpu();
            setCell(data.x, data.y, !getCell(data.x, data.y));
            break;

        case 'setCells': {
            // data.xy: x0, y0, x1, y1, ... (Float64Array); grosse Gebilde kachelweise statt Zelle fuer Zelle
            const xy = data.xy || data.positions.flat();
            seed = drawSeed();   // Musterwechsel
            if (engine === 'gpu' && await gpu.edit(xy, bgInv === 0)) break;
            await toCpu();
            if (bgInv === 1) {
                for (let i = 0; i < xy.length; i += 2) setCell(xy[i], xy[i + 1], true);
            } else if (engine === 'hash') {
                const s = new LC.CellStore();
                for (let i = 0; i < xy.length; i += 2) s.add(xy[i], xy[i + 1]);
                const snap = s.normalized();
                hl.addTiles(snap.keys, snap.data);
            } else {
                for (let i = 0; i < xy.length; i += 2) cells.add(xy[i], xy[i + 1]);
            }
            break;
        }

        case 'clear':
            seed = drawSeed();
            await toCpu();
            stash = { engine, cells, hl, bgInv };
            emptyWorld();
            break;

        case 'restore':
            seed = drawSeed();
            await toCpu();
            if (stash) ({ engine, cells, hl, bgInv } = stash);
            else { engine = 'tile'; hl = null; bgInv = randomOn(config) ? 0 : (data.bgInv || 0) & 1; cells = LC.CellStore.fromSnapshot(data.snapshot); }   // nach Neustart: das Bild der Seite
            stash = null;
            await ensureEngine();
            break;

        default:
            throw new Error('game0f1ife-worker: unbekannte Nachricht ' + type);
    }
}

const queue = [];
let running = false;
async function pump() {
    if (running) return;
    running = true;
    try {
        while (queue.length) {
            const { type, data } = queue.shift();
            await handle(type, data);
        }
    } catch (err) {
        queue.length = 0;
        fatal(err);
    } finally {
        running = false;
    }
}

self.onmessage = function (e) {
    queue.push(e.data);
    pump();
};
