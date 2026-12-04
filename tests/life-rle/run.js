// RLE-Leser (tools/life-rle.js). Aufruf: node tests/life-rle/run.js
const assert = require('assert');
const { parseRLE, decodeBody, encodeBody } = require('../../tools/life-rle.js');

const sort = (cells) => cells.map(([x, y]) => [x, y]).sort((a, b) => a[1] - b[1] || a[0] - b[0]);

// Glider mit Kopf, Name und Kommentar
{
    const p = parseRLE('#N Glider\n#C a comment\nx = 3, y = 3, rule = B3/S23\nbob$2bo$3o!\n');
    assert.strictEqual(p.name, 'Glider');
    assert.strictEqual(p.rule, 'B3/S23');
    assert.strictEqual(p.width, 3);
    assert.strictEqual(p.height, 3);
    assert.deepStrictEqual(sort(p.cells), sort([[1, 0], [2, 1], [0, 2], [1, 2], [2, 2]]));
}

// Mehrstellige Laengen, Zeilenspruenge mit Zahl, Umbrueche mitten im Koerper
{
    const p = parseRLE('x = 12, y = 4\n12o$\n3$1\n1o!');
    assert.strictEqual(p.cells.length, 12 + 11);
    assert.ok(p.cells.some(([x, y]) => x === 10 && y === 4));
    assert.strictEqual(p.rule, 'B3/S23');   // fehlende Regel heisst Life
}

// Regelschreibweisen: S23/B3, b3/s23, 23/3 sind alle Life
for (const r of ['B3/S23', 'b3/s23', '23/3', 'S23/B3', 'B3/S23:P10,10']) {
    // ':P10,10' ist eine endliche Welt (Torus), die gibt es hier nicht
    assert.strictEqual(parseRLE(`x = 1, y = 1, rule = ${r}\no!`).isLife, !r.includes(':'), r);
}
assert.strictEqual(parseRLE('x = 1, y = 1, rule = B36/S23\no!').isLife, false);

// Mehrzustands-RLE (A, B, ...) ist kein Life
assert.throws(() => parseRLE('x = 2, y = 1, rule = B3/S23\nAB!'), /Zustand/);

// Kaputt: kein Kopf, keine Zellen
assert.throws(() => parseRLE('hello'), /Kopf/);

// Kodieren und Dekodieren ist verlustfrei, auch mit leeren Zeilen und Lochern
{
    const cells = [[0, 0], [5, 0], [6, 0], [2, 3], [40, 3], [0, 7]];
    const body = encodeBody(cells);
    assert.deepStrictEqual(sort(decodeBody(body)), sort(cells));
    assert.strictEqual(encodeBody([[1, 0], [2, 1], [0, 2], [1, 2], [2, 2]]), 'bo$2bo$3o!');
}

// Verschobene Zellen werden auf 0,0 normalisiert
assert.deepStrictEqual(sort(decodeBody(encodeBody([[10, 10], [11, 10]]))), [[0, 0], [1, 0]]);

console.log('life-rle: ok');
