// Musterbibliothek fuer game0f1ife: alle bekannten Life-Muster (LifeWiki).
// Oben im Panel eine kuratierte Auswahl (im Raster des Pattern-Pickers, von klein bis gross), darunter "more patterns":
// ein Modal mit allen Mustern, Suche und virtualisierter Liste (nur die sichtbaren Zeilen stehen im DOM).
// Daten: /assets/life-patterns/index.json (Namen, Groessen), Stuecke NNN.json (RLE-Koerper), curated.json (die Auswahl:
// kleine Muster mit Koerper, grosse mit vorgerechnetem Icon). Stuecke kommen erst, wenn ein Muster gebraucht wird.
// Braucht tools/life-rle.js (LifeRLE).
(function (root) {
    'use strict';

    const ICON = 36;          // Icon-Kante in CSS-Pixeln
    const ROW = 44;           // Zeilenhoehe im Modal, fest: so weiss die Liste ohne Messen, wo jede Zeile steht
    const OVERSCAN = 6;       // Zeilen ueber und unter dem Sichtbaren
    const ICON_CACHE = 800;   // so viele fertige Icons merkt sich die Liste

    function attach({ grid, pickerEl, curated = [], base = '/assets/life-patterns/', onSelect }) {
        if (!grid || !pickerEl) throw new Error('life-library: Raster des Pattern-Pickers fehlt');
        if (!root.LifeRLE) throw new Error('life-library: tools/life-rle.js fehlt');
        const color = getComputedStyle(document.documentElement).getPropertyValue('--text-color').trim() || '#fff';
        const dpr = () => Math.max(1, Math.round(root.devicePixelRatio || 1));

        let index = null, indexPromise = null, curatedPromise = null;
        const chunks = new Map();     // Stueck-Nummer -> Promise<string[]>
        let activeId = null;

        function fail(where, err) {
            // laut, aber wortlos: Konsole plus gedimmtes, wackelndes Element
            console.error('[life-library]', err);
            if (!where) return;
            where.classList.remove('ctrl-life-failed');
            void where.offsetWidth;
            where.classList.add('ctrl-life-failed');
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
                indexPromise.catch(() => { indexPromise = null; });
            }
            return indexPromise;
        }

        function loadChunk(k) {
            if (!chunks.has(k)) {
                const p = fetchJson(base + String(k).padStart(3, '0') + '.json');
                p.catch(() => chunks.delete(k));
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

        function iconCanvas(canvas) {
            const size = ICON * dpr();
            if (canvas.width !== size) canvas.width = canvas.height = size;
            const ctx = canvas.getContext('2d');
            ctx.clearRect(0, 0, size, size);
            return { ctx, size };
        }

        function drawIcon(canvas, cells) {
            const { ctx, size } = iconCanvas(canvas);
            let maxX = 0, maxY = 0;
            for (const [x, y] of cells) { if (x > maxX) maxX = x; if (y > maxY) maxY = y; }
            const w = maxX + 1, h = maxY + 1, pad = 3 * dpr(), avail = size - 2 * pad;
            const s = avail / Math.max(w, h);
            ctx.fillStyle = color;
            if (s >= 1) {
                const ox = pad + (avail - w * s) / 2, oy = pad + (avail - h * s) / 2;
                const gap = s > 3 ? 1 : 0;
                for (const [x, y] of cells) ctx.fillRect(Math.floor(ox + x * s), Math.floor(oy + y * s), Math.max(1, Math.ceil(s) - gap), Math.max(1, Math.ceil(s) - gap));
            } else {
                // mehr Zellen als Pixel: Dichte je Pixel, wie das Spielfeld von weit weg
                const n = Math.max(1, Math.round(avail)), dens = new Float32Array(n * n);
                for (const [x, y] of cells) dens[Math.min(n - 1, Math.floor(y * s)) * n + Math.min(n - 1, Math.floor(x * s))] += s * s;
                for (let i = 0; i < dens.length; i++) {
                    if (!dens[i]) continue;
                    ctx.globalAlpha = Math.min(1, 0.25 + dens[i]);
                    ctx.fillRect(pad + (i % n), pad + Math.floor(i / n), 1, 1);
                }
                ctx.globalAlpha = 1;
            }
        }

        // vorgerechnetes Icon (curated.json, grosse Muster): Alpha je Pixel, eingefaerbt in der Textfarbe
        function drawAlphaIcon(canvas, b64, side) {
            const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
            if (bytes.length !== side * side) throw new Error('curated.json: Icon hat die falsche Groesse');
            const tmp = document.createElement('canvas');
            tmp.width = tmp.height = side;
            const tctx = tmp.getContext('2d');
            tctx.fillStyle = color;
            tctx.fillRect(0, 0, 1, 1);
            const [r, g, b] = tctx.getImageData(0, 0, 1, 1).data;
            const img = tctx.createImageData(side, side);
            for (let i = 0; i < bytes.length; i++) {
                img.data[4 * i] = r; img.data[4 * i + 1] = g; img.data[4 * i + 2] = b; img.data[4 * i + 3] = bytes[i];
            }
            tctx.putImageData(img, 0, 0);
            const { ctx, size } = iconCanvas(canvas);
            ctx.imageSmoothingEnabled = true;
            ctx.drawImage(tmp, 0, 0, size, size);
        }

        function select(entry, cells) {
            onSelect({ id: entry.id, name: entry.name, cells });
            setActive(entry.id);
        }

        // === KURATIERTE AUSWAHL, im Raster des Pickers ===
        // Die Knoepfe stehen sofort (Reihenfolge und Zahl gibt die Seite vor), Icons und Zellen kommen nach:
        // so verschiebt sich nichts im Panel, wenn die Daten eintreffen.
        const curatedBtns = new Map();     // name -> button
        let curatedData = null;            // name -> { entry, cells? , icon? }
        for (const name of curated) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'ctrl-pattern-btn ctrl-life-curated';
            b.title = name;
            const c = document.createElement('canvas');
            b.appendChild(c);
            grid.appendChild(b);
            curatedBtns.set(name, b);
        }

        function loadCurated() {
            if (!curatedPromise) {
                curatedPromise = fetchJson(base + 'curated.json').then((d) => {
                    if (!d || !Array.isArray(d.muster)) throw new Error('curated.json: Feld "muster" fehlt');
                    curatedData = new Map();
                    for (const m of d.muster) {
                        const entry = { id: 'lib:' + m.i, i: m.i, name: m.name };
                        curatedData.set(m.name, { entry, body: m.body, icon: m.icon, side: d.icon });
                    }
                    for (const [name, b] of curatedBtns) {
                        const c = curatedData.get(name);
                        if (!c) throw new Error(`curated.json: "${name}" fehlt`);
                        b.dataset.id = c.entry.id;
                        if (c.body) { c.cells = LifeRLE.decodeBody(c.body); drawIcon(b.firstChild, c.cells); }
                        else drawAlphaIcon(b.firstChild, c.icon, c.side);
                    }
                    if (activeId) setActive(activeId);
                });
                curatedPromise.catch((e) => { curatedPromise = null; fail(grid, e); });
            }
            return curatedPromise;
        }
        if (curated.length) loadCurated();

        grid.addEventListener('click', (e) => {
            const b = e.target.closest('.ctrl-life-curated');
            if (!b) return;
            const name = b.title;
            loadCurated().then(() => {
                const c = curatedData.get(name);
                if (c.cells) return select(c.entry, c.cells);
                // grosse Muster: Zellen aus dem Stueck der Bibliothek
                b.classList.add('ctrl-life-loading');
                return loadIndex().then(() => cellsOf(index[c.entry.i])).then((cells) => {
                    b.classList.remove('ctrl-life-loading');
                    select(c.entry, cells);
                });
            }).catch((err) => { b.classList.remove('ctrl-life-loading'); fail(b, err); });
        });

        // === "more patterns" ===
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'ctrl-life-more-link';
        more.textContent = 'more patterns';
        pickerEl.appendChild(more);

        // === MODAL mit allen Mustern ===
        const dialog = document.createElement('dialog');
        dialog.className = 'ctrl-life-modal';
        dialog.setAttribute('aria-label', 'more patterns');
        dialog.innerHTML = `
            <div class="ctrl-life-modal-box" tabindex="-1">
                <input class="ctrl-input ctrl-life-search" type="search" autocomplete="off" autocapitalize="off"
                    spellcheck="false" data-1p-ignore data-lpignore="true" data-bwignore data-form-type="other"
                    enterkeyhint="search" aria-label="LifeWiki">
                <div class="ctrl-life-scroll" role="listbox"><div class="ctrl-life-spacer"></div></div>
                <div class="ctrl-life-credit">Muster: LifeWiki (GFDL 1.2)</div>
            </div>`;
        document.body.appendChild(dialog);
        const box = dialog.querySelector('.ctrl-life-modal-box');
        const input = dialog.querySelector('.ctrl-life-search');
        const scroller = dialog.querySelector('.ctrl-life-scroll');
        const spacer = dialog.querySelector('.ctrl-life-spacer');

        let hits = [];
        const live = new Map();          // Trefferposition -> Zeile im DOM
        const pool = [];                 // freie Zeilen zum Wiederverwenden
        const icons = new Map();         // Muster-Index -> fertiges Icon (Canvas), aelteste zuerst

        function rowEl() {
            const b = pool.pop() || (() => {
                const r = document.createElement('button');
                r.type = 'button';
                r.className = 'ctrl-life-row';
                r.setAttribute('role', 'option');
                const c = document.createElement('canvas');
                c.className = 'ctrl-life-icon';
                r.append(c, document.createElement('span'));
                return r;
            })();
            return b;
        }

        function paintRowIcon(row, entry) {
            const canvas = row.firstChild;
            const done = icons.get(entry.i);
            const { ctx, size } = iconCanvas(canvas);
            if (done) { ctx.drawImage(done, 0, 0, size, size); return true; }
            return false;
        }

        function layout() {
            raf = 0;
            const top = scroller.scrollTop, h = scroller.clientHeight;
            const first = Math.max(0, Math.floor(top / ROW) - OVERSCAN);
            const last = Math.min(hits.length - 1, Math.ceil((top + h) / ROW) + OVERSCAN);
            for (const [pos, row] of live) {
                if (pos < first || pos > last) { row.remove(); live.delete(pos); pool.push(row); }
            }
            for (let pos = first; pos <= last; pos++) {
                if (live.has(pos)) continue;
                const entry = hits[pos];
                const row = rowEl();
                row.dataset.i = entry.i;
                row.style.transform = `translateY(${pos * ROW}px)`;
                row.lastChild.textContent = entry.name;
                row.classList.toggle('active', entry.id === activeId);
                if (!paintRowIcon(row, entry)) row.dataset.pending = '1'; else delete row.dataset.pending;
                scroller.appendChild(row);
                live.set(pos, row);
            }
            scheduleIcons();
        }
        let raf = 0;
        const relayout = () => { if (!raf) raf = requestAnimationFrame(layout); };
        scroller.addEventListener('scroll', relayout, { passive: true });

        // Icons erst, wenn das Scrollen kurz ruht: beim schnellen Durchwischen laedt nichts, was gleich wieder weg ist
        let iconTimer = 0;
        function scheduleIcons() {
            clearTimeout(iconTimer);
            iconTimer = setTimeout(fillIcons, 90);
        }
        function fillIcons() {
            for (const row of live.values()) {
                if (!row.dataset.pending) continue;
                const entry = index[+row.dataset.i];
                cellsOf(entry).then((cells) => {
                    if (!icons.has(entry.i)) {
                        const c = document.createElement('canvas');
                        drawIcon(c, cells);
                        icons.set(entry.i, c);
                        if (icons.size > ICON_CACHE) icons.delete(icons.keys().next().value);
                    }
                    if (row.isConnected && +row.dataset.i === entry.i) { paintRowIcon(row, entry); delete row.dataset.pending; }
                }).catch((e) => fail(scroller, e));
            }
        }

        function search(q) {
            const words = q.toLowerCase().split(/\s+/).filter(Boolean);
            if (!words.length) return index.slice();
            const found = index.filter((e) => words.every((w) => e.low.includes(w)));
            const head = words[0];
            // erst die Namen, die mit dem Suchwort anfangen, dann die kleineren Muster
            return found.sort((a, b) => (b.low.startsWith(head) - a.low.startsWith(head)) || (a.n - b.n));
        }

        function renderList() {
            if (!index) return;
            hits = search(input.value);
            for (const row of live.values()) { row.remove(); pool.push(row); }
            live.clear();
            spacer.style.height = hits.length * ROW + 'px';
            scroller.scrollTop = 0;
            layout();
        }

        let typing = 0;
        input.addEventListener('input', () => {
            clearTimeout(typing);
            typing = setTimeout(() => loadIndex().then(renderList).catch((e) => fail(scroller, e)), 120);
        });

        // Wer mit dem Finger tippt, bekommt keine Tastatur ins Gesicht; Maus und Tastatur landen gleich in der Suche
        let lastPointer = '';
        more.addEventListener('pointerdown', (e) => { lastPointer = e.pointerType; });
        function open() {
            if (dialog.open) return;
            dialog.showModal();
            if (lastPointer === 'touch' || lastPointer === 'pen') box.focus({ preventScroll: true });
            else input.focus({ preventScroll: true });
            lastPointer = '';
            loadIndex().then(() => { if (!hits.length || !live.size) renderList(); else layout(); }).catch((e) => fail(scroller, e));
        }
        function close() { if (dialog.open) dialog.close(); }

        more.addEventListener('click', open);
        // Esc selbst: das Panel faengt Esc teils ab, und ein Modal ohne Nutzergeste laesst Chrome sonst nicht gehen
        dialog.addEventListener('keydown', (e) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            e.stopPropagation();
            close();
        });
        // Tippen neben das Fenster schliesst es
        dialog.addEventListener('click', (e) => { if (e.target === dialog) close(); });

        scroller.addEventListener('click', (e) => {
            const row = e.target.closest('.ctrl-life-row');
            if (!row) return;
            const entry = index[+row.dataset.i];
            cellsOf(entry).then((cells) => { select(entry, cells); close(); }).catch((err) => fail(scroller, err));
        });

        function setActive(id) {
            activeId = id;
            for (const r of live.values()) r.classList.toggle('active', index[+r.dataset.i].id === id);
            for (const b of curatedBtns.values()) b.classList.toggle('active', !!id && b.dataset.id === id);
        }

        return {
            clearActive: () => setActive(null),
            open,
            close,
            isOpen: () => dialog.open,
            // fuer Tests: wie viele Muster die Bibliothek kennt
            count: () => loadIndex().then((ix) => ix.length),
        };
    }

    root.LifeLibrary = { attach };
})(typeof self !== 'undefined' ? self : this);
