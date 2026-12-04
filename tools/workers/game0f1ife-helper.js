/**
 * Hilfs-Worker fuer game0f1ife: rechnet einen Streifen Kachelzeilen einer Generation (LifeCore.stepRows).
 * Der Koordinator (game0f1ife-worker.js) teilt die Welt auf so viele Streifen, wie das Geraet Kerne hat.
 * Fehler gehen als Nachricht zurueck, der Koordinator meldet sie laut weiter.
 */
importScripts('/tools/life-core.js');

self.onmessage = function (e) {
    const { id, keys, data, cfg, win, tyA, tyB } = e.data;
    try {
        const r = LifeCore.stepRows(keys, data, cfg, win, tyA, tyB);
        self.postMessage({ id, keys: r.keys, data: r.data, count: r.count, work: r.work }, [r.keys.buffer, r.data.buffer]);
    } catch (err) {
        self.postMessage({ id, error: String((err && err.stack) || err) });
    }
};
