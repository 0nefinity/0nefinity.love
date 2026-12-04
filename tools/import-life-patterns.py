"""Liest RLE-Musterdateien aus ZIP-Archiven (Fremdinhalt) und schreibt nur typisierte Felder
in die Musterbibliothek von game0f1ife.

Aufruf: python3 -I import_patterns.py <ziel-ordner> <zip>[::<praefix-im-zip>] [...]
Uebernommen werden nur: Name (Allowlist-Zeichen, gekappt), Zellen (neu kodiert aus der eigenen
Dekodierung, nie der Originaltext), Breite, Hoehe. Nur Life (B3/S23), nur Zustaende b/o.
Ausgabe auf stdout: nur Zahlen.
"""
import json
import os
import re
import sys
import zipfile

NAME_OK = re.compile(r"[^A-Za-z0-9 _.,'()+\-/&]")
MAX_NAME = 60
MAX_CELLS = 2_000_000       # was groesser ist, sprengt jeden Download; Zahl wird gemeldet
CHUNK_BYTES = 160_000


def is_life(rule):
    r = re.sub(r"\s+", "", (rule or "B3/S23")).upper()
    if ":" in r:
        return False
    m = re.fullmatch(r"B(\d*)/S(\d*)", r)
    if m:
        b, s = m.group(1), m.group(2)
    else:
        m = re.fullmatch(r"S(\d*)/B(\d*)", r)
        if m:
            s, b = m.group(1), m.group(2)
        else:
            m = re.fullmatch(r"(\d*)/(\d*)", r)
            if not m:
                return False
            s, b = m.group(1), m.group(2)
    return "".join(sorted(set(b))) == "3" and "".join(sorted(set(s))) == "23"


def decode(body):
    cells = []
    x = y = 0
    n = ""
    for c in body:
        if c.isdigit():
            n += c
            continue
        if c in " \t\r\n":
            continue
        run = int(n) if n else 1
        n = ""
        if c in "b.":
            x += run
        elif c == "o":
            cells.extend((x + k, y) for k in range(run))
            x += run
            if len(cells) > MAX_CELLS:
                return None
        elif c == "$":
            y += run
            x = 0
        elif c == "!":
            break
        else:
            raise ValueError("state")
    return cells


def encode(cells):
    if not cells:
        return "!"
    min_x = min(c[0] for c in cells)
    min_y = min(c[1] for c in cells)
    rows = {}
    for x, y in cells:
        rows.setdefault(y - min_y, set()).add(x - min_x)
    out = []
    last_y = 0

    def run(k, ch):
        return ("" if k == 1 else str(k)) + ch

    for y in sorted(rows):
        if y > last_y:
            out.append(run(y - last_y, "$"))
        last_y = y
        xs = sorted(rows[y])
        x = 0
        i = 0
        while i < len(xs):
            j = i
            while j + 1 < len(xs) and xs[j + 1] == xs[j] + 1:
                j += 1
            if xs[i] > x:
                out.append(run(xs[i] - x, "b"))
            out.append(run(j - i + 1, "o"))
            x = xs[j] + 1
            i = j + 1
    return "".join(out) + "!"


def clean_name(raw, fallback):
    for cand in (raw, fallback):
        s = re.sub(r"\.(rle|cells|mc|lif|life)$", "", (cand or "").strip(), flags=re.I)
        s = NAME_OK.sub("", s).strip()
        s = re.sub(r"\s+", " ", s)[:MAX_NAME].strip()
        if s:
            return s
    return None


def parse(text, fallback_name):
    name = ""
    lines = text.splitlines()
    header = None
    i = 0
    for i, line in enumerate(lines):
        l = line.strip()
        if not l:
            continue
        if l.startswith("#"):
            if l.startswith("#N ") and not name:
                name = l[3:].strip()
            continue
        m = re.match(r"x\s*=\s*(\d+)\s*,\s*y\s*=\s*(\d+)(?:\s*,\s*rule\s*=\s*(\S+))?", l, re.I)
        if not m:
            return None, "kopf"
        header = (int(m.group(1)), int(m.group(2)), m.group(3))
        break
    if header is None:
        return None, "kopf"
    if not is_life(header[2]):
        return None, "regel"
    try:
        cells = decode("\n".join(lines[i + 1:]))
    except ValueError:
        return None, "zustand"
    if cells is None:
        return None, "zu_gross"
    if not cells:
        return None, "leer"
    nm = clean_name(name, fallback_name)
    if not nm:
        return None, "name"
    w = max(c[0] for c in cells) - min(c[0] for c in cells) + 1
    h = max(c[1] for c in cells) - min(c[1] for c in cells) + 1
    return {"name": nm, "rle": encode(cells), "n": len(cells), "w": w, "h": h}, None


def main():
    out_dir = sys.argv[1]
    stats = {}
    seen = {}
    pats = []
    for spec in sys.argv[2:]:
        path, _, prefix = spec.partition("::")
        with zipfile.ZipFile(path) as z:
            for info in z.infolist():
                fn = info.filename
                if info.is_dir() or (prefix and not fn.startswith(prefix)) or not fn.lower().endswith(".rle"):
                    continue
                if info.file_size > 50_000_000:
                    stats["zu_gross"] = stats.get("zu_gross", 0) + 1
                    continue
                text = z.read(info).decode("utf-8", "replace")
                base = os.path.splitext(os.path.basename(fn))[0]
                p, why = parse(text, base)
                if not p:
                    stats[why] = stats.get(why, 0) + 1
                    continue
                if p["rle"] in seen:
                    stats["doppelt"] = stats.get("doppelt", 0) + 1
                    continue
                seen[p["rle"]] = True
                pats.append(p)
    pats.sort(key=lambda p: p["name"].lower())
    # Stuecke: Muster in Namensreihenfolge, bis CHUNK_BYTES voll sind; Riesen bekommen ein eigenes Stueck
    chunks, cur, size = [], [], 0
    for p in pats:
        b = len(p["rle"]) + 4
        if cur and size + b > CHUNK_BYTES:
            chunks.append(cur)
            cur, size = [], 0
        p["chunk"] = len(chunks)
        cur.append(p["rle"])
        size += b
    if cur:
        chunks.append(cur)
    os.makedirs(out_dir, exist_ok=True)
    for k, c in enumerate(chunks):
        with open(os.path.join(out_dir, f"{k:03d}.json"), "w") as f:
            json.dump(c, f, separators=(",", ":"))
    index = {
        "quelle": "LifeWiki pattern collection, https://conwaylife.com/wiki/ (patterns/all.zip), "
                  "via github.com/destbreso/life-patterns and github.com/thomasdunn/cellular-automata-patterns",
        "felder": ["name", "stueck", "zellen", "breite", "hoehe"],
        "muster": [[p["name"], p["chunk"], p["n"], p["w"], p["h"]] for p in pats],
    }
    with open(os.path.join(out_dir, "index.json"), "w") as f:
        json.dump(index, f, separators=(",", ":"), ensure_ascii=True)
    print(json.dumps({"muster": len(pats), "stuecke": len(chunks), "verworfen": stats}))


if __name__ == "__main__":
    main()
