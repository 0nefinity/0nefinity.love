/**
 * Hilfs-Worker fuer game0f1ife: rechnet einen Streifen Kachelzeilen einer Generation (LifeCore.stepRows).
 * Der Koordinator (game0f1ife-worker.js) teilt die Welt auf so viele Streifen, wie das Geraet Kerne hat.
 * Fehler gehen als Nachricht zurueck, der Koordinator meldet sie laut weiter.
 */
importScripts('/tools/life-core.js');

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
