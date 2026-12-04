// Baut life-kernel.wasm aus life-kernel.wat. Aufruf: node tools/wasm/build.js
// Braucht das npm-Paket "wabt" nur zum Bauen (z. B. WABT_PATH=/pfad/zu/node_modules/wabt); die Seite laedt nur die fertige .wasm.
const fs = require('fs'), path = require('path');
(async () => {
    const wabt = await require(process.env.WABT_PATH || 'wabt')();
    const src = fs.readFileSync(path.join(__dirname, 'life-kernel.wat'), 'utf8');
    const mod = wabt.parseWat('life-kernel.wat', src, { simd: true, bulk_memory: true });
    mod.validate();
    const { buffer } = mod.toBinary({ log: false });
    fs.writeFileSync(path.join(__dirname, 'life-kernel.wasm'), buffer);
    console.log('life-kernel.wasm', buffer.length, 'Bytes');
})().catch(e => { console.error(e); process.exit(1); });
