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
    spontaneousLife: 0.001,
    randomDeath: 0.000,
};
let viewport = { x: 0, y: 0, cols: 100, rows: 100 };

// Zellen als Kachel-Bitgrid (tools/life-core.js), Ergebnis geht als uebertragbarer Schnappschuss zurueck
function postCells(generation) {
    const snap = cells.snapshot();
    self.postMessage({
        type: 'cells',
        keys: snap.keys,
        data: snap.data,
        count: snap.count,
        generation
    }, [snap.keys.buffer, snap.data.buffer]);
}

// === MESSAGE HANDLING ===
self.onmessage = function(e) {
    const { type, data } = e.data;
    
    switch (type) {
        case 'init':
            cells = new CellStore();
            for (const key of data.cells) { const [x, y] = LifeCore.parseKey(key); cells.add(x, y); }
            config = { ...config, ...data.config };
            viewport = { ...viewport, ...data.viewport };
            break;
            
        case 'config':
            config = { ...config, ...data };
            break;
            
        case 'viewport':
            viewport = { ...viewport, ...data };
            break;
            
        case 'step':
            cells = step(cells, config, viewport);
            postCells(data.generation + 1);
            break;
            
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
            
        case 'getCells':
            postCells(data.generation);
            break;
    }
};

