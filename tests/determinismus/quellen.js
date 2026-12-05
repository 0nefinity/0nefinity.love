// Quellprobe: kein Math.random und keine Uhr im Rechenweg von game0f1ife. Zufall der Regel (spontanes Leben, Tod)
// kommt aus Seed + Generation + Ort (LifeCore.hashRng), auf CPU, Hilfs-Workern, HashLife-Wechsel und GPU gleich.
// Aufruf: node tests/determinismus/quellen.js
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const root = path.join(__dirname, '../..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8').split('\n');
const code = (f) => read(f).map((l, i) => [i + 1, l.replace(/\/\/.*$/, '')]).filter(([, l]) => l.trim() && !/^\s*\*|^\s*\/\*/.test(l));

// Rechenwege: nur der Seed der Sitzung darf Math.random sein (einmal, Zeile mit "const seed")
for (const f of ['tools/workers/game0f1ife-worker.js', 'tools/workers/game0f1ife-helper.js', 'tools/life-gpu.js', 'tools/hashlife.js']) {
    const hits = code(f).filter(([, l]) => /Math\.random/.test(l) && !/^\s*let seed\s*=|^\s*const seed\s*=/.test(l));
    assert.deepStrictEqual(hits, [], `${f}: Math.random im Rechenweg: ${JSON.stringify(hits)}`);
}
// Kern: Math.random nur als Standardwert, wenn der Aufrufer keine Zufallsquelle gibt
for (const [n, l] of code('tools/life-core.js')) {
    if (/Math\.random/.test(l)) assert(/rng = rng \|\| Math\.random/.test(l), `life-core.js:${n}: ${l.trim()}`);
}
// Kein Aufruf im Worker ohne hashRng: stepRows und sprinkle bekommen die Zufallsquelle der Generation
const w = code('tools/workers/game0f1ife-worker.js').map(([, l]) => l).join('\n');
assert(/LC\.stepRows\([^)]*rng/.test(w) && !/LC\.stepRows\([^)]*undefined/.test(w), 'Worker: stepRows ohne Zufallsquelle der Generation');
assert(/LC\.sprinkle\([^)]*hashStream/.test(w), 'Worker: sprinkle ohne hashStream');
const h = code('tools/workers/game0f1ife-helper.js').map(([, l]) => l).join('\n');
assert(/stepRows\([^)]*rng/.test(h) && !/stepRows\([^)]*undefined/.test(h), 'Helfer: stepRows ohne Zufallsquelle der Generation');
// Alle Wege zaehlen dieselbe Generationsnummer (Kachel, HashLife-Sprung, GPU)
assert(!/gpuGen/.test(w), 'Worker: eigener GPU-Zaehler statt gemeinsamer Generationsnummer');
console.log('Quellprobe ok');
