// Mini-Server fuer Tests: liefert das Repo aus, loest <!--#include virtual--> und <!--#flastmod--> auf, Clean URLs (/1c0de -> 1c0de.html).
// Kein Ersatz fuer Apache: #if/#config werden entfernt, die dev-Zweige zaehlen nicht.
const http = require('http');
const fs = require('fs');
const path = require('path');

const ISOLATED = /^\/(game0f1ife(\.html)?|tools\/workers\/game0f1ife-(worker|helper)\.js)$/;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8', '.ico': 'image/x-icon' };

function start(root, port = 0) {
    const ssi = (txt, depth = 0) => txt
        .replace(/<!--#include virtual="([^"]+)"\s*-->/g, (_, v) => {
            const f = path.join(root, v);
            return depth < 4 && fs.existsSync(f) ? ssi(fs.readFileSync(f, 'utf8'), depth + 1) : '';
        })
        .replace(/<!--#flastmod virtual="([^"]+)"\s*-->/g, (_, v) => { try { return String(Math.floor(fs.statSync(path.join(root, v)).mtimeMs / 1000)); } catch (e) { return '0'; } })
        .replace(/<!--#(config|if|endif|else|elif)\b[^>]*-->/g, '');
    const server = http.createServer((req, res) => {
        let p = decodeURIComponent(req.url.split('?')[0]);
        let f = path.join(root, p);
        if (!f.startsWith(root)) { res.writeHead(403); res.end(); return; }
        if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(root, p.replace(/\/$/, '') + '.html');
        if (!fs.existsSync(f)) { res.writeHead(404); res.end('404'); return; }
        const ext = path.extname(f);
        const head = { 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' };
        // wie .htaccess: game0f1ife und seine Worker laufen abgeschottet (SharedArrayBuffer)
        if (ISOLATED.test(p)) { head['Cross-Origin-Opener-Policy'] = 'same-origin'; head['Cross-Origin-Embedder-Policy'] = 'require-corp'; }
        res.writeHead(200, head);
        res.end(ext === '.html' ? ssi(fs.readFileSync(f, 'utf8')) : fs.readFileSync(f));
    });
    return new Promise(r => server.listen(port, '127.0.0.1', () => r({ server, base: 'http://127.0.0.1:' + server.address().port })));
}

module.exports = { start };

// node tests/lib/serve.js [port] [root]: Server von Hand starten (z. B. fuer tower --port)
if (require.main === module) {
    const port = +(process.argv[2] || 9137), root = path.resolve(process.argv[3] || path.join(__dirname, '..', '..'));
    start(root, port).then(({ base }) => console.log('serve', base, root));
}
