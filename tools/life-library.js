// Musterbibliothek fuer game0f1ife: alle bekannten Life-Muster (LifeWiki), Suche und Liste im Panel.
// Daten: /assets/life-patterns/index.json (Namen, Groessen) und Stuecke NNN.json (RLE-Koerper);
// beides wird erst geladen, wenn die Liste ins Bild kommt bzw. ein Muster gebraucht wird.
// Braucht tools/life-rle.js (LifeRLE).
(function (root) {
    'use strict';

    const PAGE = 60;          // so viele Zeilen kommen je Nachladen dazu
    const ICON = 36;

    function attach({ panel, base = '/assets/life-patterns/', onSelect }) {
        if (!panel || !panel._currentContainer) throw new Error('life-library: Panel fehlt');
        if (!root.LifeRLE) throw new Error('life-library: tools/life-rle.js fehlt');
        const color = getComputedStyle(document.documentElement).getPropertyValue('--text-color').trim() || '#fff';

        const box = document.createElement('div');
        box.className = 'ctrl-life-library';
        box.innerHTML = `
            <input class="ctrl-input ctrl-life-search" type="search" autocomplete="off" autocapitalize="off"
                spellcheck="false" data-1p-ignore data-lpignore="true" data-bwignore data-form-type="other"
                enterkeyhint="search" aria-label="LifeWiki">
            <div class="ctrl-life-list" role="listbox"></div>`;
        panel._currentContainer.appendChild(box);
        const input = box.querySelector('.ctrl-life-search');
        const list = box.querySelector('.ctrl-life-list');

        let index = null, indexPromise = null;
        const chunks = new Map();     // Stueck-Nummer -> Promise<string[]>
        let hits = [], shown = 0, activeId = null, failed = false;

        function fail(err) {
            // laut, aber wortlos: Konsole plus gedimmte, wackelnde Liste
            console.error('[life-library]', err);
            failed = true;
            box.classList.add('ctrl-life-failed');
        }

        function fetchJson(url) {
            return fetch(url).then((r) => {
                if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
                return r.json();
            });
        }

        function loadIndex() {
            if (!indexPromise) {
                indexPromise = fetchJson(base + 'index.json').then((d) => {
                    if (!d || !Array.isArray(d.muster)) throw new Error('index.json: Feld "muster" fehlt');
                    index = d.muster.map((m, i) => ({ id: 'lib:' + i, i, name: m[0], low: m[0].toLowerCase(), chunk: m[1], n: m[2] }));
                    return index;
                });
                indexPromise.catch(fail);
            }
            return indexPromise;
        }

        function loadChunk(k) {
            if (!chunks.has(k)) {
                const p = fetchJson(base + String(k).padStart(3, '0') + '.json');
                p.catch((e) => { chunks.delete(k); fail(e); });
                chunks.set(k, p);
            }
            return chunks.get(k);
        }

        // Position eines Musters in seinem Stueck: die Stuecke folgen der Index-Reihenfolge
        const firstOfChunk = new Map();
        function cellsOf(entry) {
            if (!firstOfChunk.size) index.forEach((e) => { if (!firstOfChunk.has(e.chunk)) firstOfChunk.set(e.chunk, e.i); });
            return loadChunk(entry.chunk).then((bodies) => {
                const body = bodies[entry.i - firstOfChunk.get(entry.chunk)];
                if (typeof body !== 'string') throw new Error(`Stueck ${entry.chunk}: Muster ${entry.i} fehlt`);
                return LifeRLE.decodeBody(body);
            });
        }

        function drawIcon(canvas, cells) {
            const dpr = Math.max(1, Math.round(root.devicePixelRatio || 1));
            const size = ICON * dpr;
            canvas.width = canvas.height = size;
            const ctx = canvas.getContext('2d');
            let maxX = 0, maxY = 0;
            for (const [x, y] of cells) { if (x > maxX) maxX = x; if (y > maxY) maxY = y; }
            const w = maxX + 1, h = maxY + 1, pad = 3 * dpr, avail = size - 2 * pad;
            const s = avail / Math.max(w, h);
            ctx.fillStyle = color;
            if (s >= 1) {
                const ox = pad + (avail - w * s) / 2, oy = pad + (avail - h * s) / 2;
                const gap = s > 3 ? 1 : 0;
                for (const [x, y] of cells) ctx.fillRect(Math.floor(ox + x * s), Math.floor(oy + y * s), Math.max(1, Math.ceil(s) - gap), Math.max(1, Math.ceil(s) - gap));
            } else {
                // mehr Zellen als Pixel: Dichte je Pixel, wie das Spielfeld von weit weg
                const n = Math.max(1, Math.round(avail)), grid = new Float32Array(n * n);
                for (const [x, y] of cells) grid[Math.min(n - 1, Math.floor(y * s)) * n + Math.min(n - 1, Math.floor(x * s))] += s * s;
                for (let i = 0; i < grid.length; i++) {
                    if (!grid[i]) continue;
                    ctx.globalAlpha = Math.min(1, 0.25 + grid[i]);
                    ctx.fillRect(pad + (i % n), pad + Math.floor(i / n), 1, 1);
                }
                ctx.globalAlpha = 1;
            }
        }

        const io = new IntersectionObserver((entries) => {
            for (const e of entries) {
                if (!e.isIntersecting) continue;
                const row = e.target;
                io.unobserve(row);
                if (row.classList.contains('ctrl-life-more')) { showMore(); continue; }
                const entry = index[+row.dataset.i];
                cellsOf(entry).then((cells) => drawIcon(row.querySelector('canvas'), cells)).catch(fail);
            }
        }, { root: list, rootMargin: '120px' });

        function rowFor(entry) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'ctrl-life-row' + (entry.id === activeId ? ' active' : '');
            b.dataset.i = entry.i;
            b.setAttribute('role', 'option');
            const c = document.createElement('canvas');
            c.className = 'ctrl-life-icon';
            const label = document.createElement('span');
            label.textContent = entry.name;
            b.append(c, label);
            io.observe(b);
            return b;
        }

        function showMore() {
            list.querySelector('.ctrl-life-more')?.remove();
            const frag = document.createDocumentFragment();
            // so weit die Treffer reichen, und darueber hinaus nicht
            for (let k = 0; k < PAGE && shown < hits.length && shown < Infinity; k++) frag.appendChild(rowFor(hits[shown++]));
            if (shown < hits.length) {
                const more = document.createElement('div');
                more.className = 'ctrl-life-more';
                frag.appendChild(more);
                io.observe(more);
            }
            list.appendChild(frag);
        }

        function search(q) {
            const words = q.toLowerCase().split(/\s+/).filter(Boolean);
            if (!words.length) return index.slice();
            const found = index.filter((e) => words.every((w) => e.low.includes(w)));
            const head = words[0];
            // erst die Namen, die mit dem Suchwort anfangen, dann die kleineren Muster
            return found.sort((a, b) => (b.low.startsWith(head) - a.low.startsWith(head)) || (a.n - b.n));
        }

        function render() {
            if (!index) return;
            list.replaceChildren();
            hits = search(input.value);
            shown = 0;
            list.scrollTop = 0;
            showMore();
        }

        let typing = 0;
        input.addEventListener('input', () => {
            clearTimeout(typing);
            typing = setTimeout(() => loadIndex().then(render), 120);
        });

        // Liste erst fuellen, wenn das Panel sie zeigt
        const appear = new IntersectionObserver((entries) => {
            if (entries.some((e) => e.isIntersecting)) {
                appear.disconnect();
                loadIndex().then(render);
            }
        });
        appear.observe(box);

        list.addEventListener('click', (e) => {
            const row = e.target.closest('.ctrl-life-row');
            if (!row || failed) return;
            const entry = index[+row.dataset.i];
            cellsOf(entry).then((cells) => {
                setActive(entry.id);
                onSelect({ id: entry.id, name: entry.name, cells });
            }).catch(fail);
        });

        function setActive(id) {
            activeId = id;
            for (const r of list.querySelectorAll('.ctrl-life-row')) r.classList.toggle('active', index[+r.dataset.i].id === id);
        }

        return {
            clearActive: () => setActive(null),
            // fuer Tests: wie viele Muster die Bibliothek kennt
            count: () => loadIndex().then((ix) => ix.length),
        };
    }

    root.LifeLibrary = { attach };
})(typeof self !== 'undefined' ? self : this);
