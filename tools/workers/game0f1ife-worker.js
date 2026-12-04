/**
 * Game of Life Web Worker
 * Führt die Simulation in einem separaten Thread aus,
 * damit das UI flüssig bleibt.
 */

importScripts('/tools/life-core.js');
const { CellStore, step } = LifeCore;

// === SIMULATION STATE ===
let cells = new CellStore();
let config = {
    birthCount: 3,
    survivalMin: 2,
    survivalMax: 3,
    spontaneousLife: 0.01,
    randomDeath: 0.000,
};
let viewport = { x: 0, y: 0, cols: 100, rows: 100 };
let wasCapped = false;

// Hoechstens so lange rechnet ein Auftrag am Stueck, dann geht der Stand zurueck (die Seite fragt nach).
const BUDGET_MS = 40;

// Zellen als Kachel-Bitgrid (tools/life-core.js), Ergebnis geht als uebertragbarer Schnappschuss zurueck.
// seq: Nummer des Auftrags (die Seite ordnet Antworten zu), epoch: Weltalter (nach Reset gilt nur das neue)
function postCells(seq, epoch, steps) {
    const snap = cells.snapshot();
    self.postMessage({
        type: 'cells',
        keys: snap.keys,
        data: snap.data,
        count: snap.count,
        voidCapped: cells.voidCapped === true,
        seq, epoch, steps
    }, [snap.keys.buffer, snap.data.buffer]);
}

// === MESSAGE HANDLING ===
self.onmessage = function(e) {
    const { type, data } = e.data;

    switch (type) {
        case 'init':
            cells = data.snapshot ? CellStore.fromSnapshot(data.snapshot) : new CellStore();
            config = { ...config, ...data.config };
            viewport = { ...viewport, ...data.viewport };
            break;

        case 'config':
            config = { ...config, ...data };
            break;

        case 'viewport':
            viewport = { ...viewport, ...data };
            break;

        case 'step': {
            // n Generationen, solange das Zeitbudget reicht (mindestens eine)
            const t0 = performance.now();
            let done = 0;
            const n = Math.max(1, data.n | 0);
            for (let g = 0; g < Infinity && g < n; g++) {
                cells = step(cells, config, viewport);
                done++;
                if (cells.voidCapped !== wasCapped) {
                    wasCapped = cells.voidCapped;
                    if (wasCapped) console.warn('[game0f1ife] Birth 0 so weit draussen: gerechnet wird nur ein Ausschnitt um die Bildmitte (VOID_TILE_LIMIT)');
                }
                if (performance.now() - t0 > BUDGET_MS) break;
            }
            postCells(data.seq, data.epoch, done);
            break;
        }

        case 'setCell':
            if (data.alive) {
                cells.add(data.x, data.y);
            } else {
                cells.delete(data.x, data.y);
            }
            break;

        case 'setCells':
            for (const [x, y] of data.positions) {
                cells.add(x, y);
            }
            break;

        case 'clear':
            cells.clear();
            break;

        default:
            throw new Error('game0f1ife-worker: unbekannte Nachricht ' + type);
    }
};
