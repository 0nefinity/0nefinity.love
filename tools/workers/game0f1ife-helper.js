/**
 * Hilfs-Worker fuer game0f1ife: rechnet einen Streifen Kachelzeilen einer Generation (LifeCore.stepRows).
 * Der Koordinator (game0f1ife-worker.js) teilt die Welt auf so viele Streifen, wie das Geraet Kerne hat.
 * Fehler gehen als Nachricht zurueck, der Koordinator meldet sie laut weiter.
 */
importScripts('/tools/life-core.js');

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

self.onmessage = function (e) {
    // keys/data (und quiet) sind Sichten in den geteilten Speicher oder hinuebergereichte Kopien
    const { id, keys, data, cfg, win, tyA, tyB, quiet } = e.data;
    try {
        const r = LifeCore.stepRows(keys, data, cfg, win, tyA, tyB, undefined, quiet);
        const transfer = [r.keys.buffer, r.data.buffer];
        if (r.c1 !== undefined) transfer.push(r.c1.buffer, r.c2.buffer, r.gone.buffer);
        self.postMessage({ id, ...r }, transfer);
    } catch (err) {
        self.postMessage({ id, error: String((err && err.stack) || err) });
    }
};
