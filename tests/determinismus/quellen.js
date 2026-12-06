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

// Rechenwege: kein Math.random (der Startwert kommt aus crypto.getRandomValues, nie aus Math.random)
for (const f of ['tools/workers/game0f1ife-worker.js', 'tools/workers/game0f1ife-helper.js', 'tools/life-gpu.js', 'tools/hashlife.js', 'tools/life-hybrid.js']) {
    const hits = code(f).filter(([, l]) => /Math\.random/.test(l));
    assert.deepStrictEqual(hits, [], `${f}: Math.random im Rechenweg: ${JSON.stringify(hits)}`);
}
// Kern: Math.random nur als Standardwert, wenn der Aufrufer keine Zufallsquelle gibt
for (const [n, l] of code('tools/life-core.js')) {
    if (/Math\.random/.test(l)) assert(/rng = rng \|\| Math\.random/.test(l), `life-core.js:${n}: ${l.trim()}`);
}
// Kein Aufruf im Worker ohne hashRng: stepRows und sprinkle bekommen die Zufallsquelle der Generation
const w = code('tools/workers/game0f1ife-worker.js').map(([, l]) => l).join('\n');
assert(/LC\.stepRows\((?:[^()]|\(\))*rng/.test(w) && !/LC\.stepRows\((?:[^()]|\(\))*undefined/.test(w), 'Worker: stepRows ohne Zufallsquelle der Generation');
assert(/LC\.sprinkle\([^)]*hashStream/.test(w), 'Worker: sprinkle ohne hashStream');
const h = code('tools/workers/game0f1ife-helper.js').map(([, l]) => l).join('\n');
assert(/stepRows\([^)]*rng/.test(h) && !/stepRows\([^)]*undefined/.test(h), 'Helfer: stepRows ohne Zufallsquelle der Generation');
// Alle Wege zaehlen dieselbe Generationsnummer (Kachel, HashLife-Sprung, GPU)
assert(!/gpuGen/.test(w), 'Worker: eigener GPU-Zaehler statt gemeinsamer Generationsnummer');
console.log('Quellprobe ok');

// Startwert: echter Zufall, neu gezogen bei init, clear, restore, setCells und beim Einschalten der Zufallsregel;
// ein Startwert aus init gilt nur im Test-Worker (?testseed), die Seite schickt nie einen
assert(/crypto\.getRandomValues/.test(w), 'Worker: Startwert nicht aus crypto.getRandomValues');
assert(/TEST_SEED && data\.seed !== undefined \? data\.seed >>> 0 : drawSeed\(\)/.test(w), 'Worker: init nimmt Startwert ohne Test-Schalter');
for (const t of ["case 'clear':", "case 'restore':", "case 'setCells':"]) {
    const i = w.indexOf(t); assert(i >= 0 && /seed = drawSeed\(\)/.test(w.slice(i, i + 220)), 'Worker: ' + t + ' zieht keinen neuen Startwert');
}
assert(/!wasOn && randomOn\(config\)\) \{\s*seed = drawSeed\(\)/.test(w), 'Worker: Einschalten der Zufallsregel zieht keinen neuen Startwert');
assert(!/seed:/.test(fs.readFileSync(path.join(root, 'game0f1ife.html'), 'utf8').replace(/\/\/.*$/gm, '')), 'Seite schickt einen Startwert');
console.log('Startwertprobe ok');
