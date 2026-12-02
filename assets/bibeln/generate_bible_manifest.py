from __future__ import annotations

import importlib.util
import json
import math
import os
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path


BIBLES_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = BIBLES_DIR.parent.parent
MANIFEST_PATH = BIBLES_DIR / "bibles.json"
PROJECT_BIBLE_PATH = BIBLES_DIR / "0nefinity.txt"
TARGET_FONT_SIZE = 12
LINE_HEIGHT_FACTOR = 1.2
MONOSPACE_CHAR_WIDTH = 7.224609375
DOCUMENT_SEPARATOR = "--------------------"

# Wird vom pre-commit-Hook (tools/git-hooks/pre-commit) bei jedem Commit neu gebaut, wenn Seiteninhalt
# im Index liegt; von Hand: python3 assets/bibeln/generate_bible_manifest.py
# Quelle: der Git-Index (git ls-files -s + cat-file, nie der Arbeitsbaum), ohne alles, was die Seite Besuchern per
# .htaccess verbirgt (is_intern aus tools/generate-menu.py).
MIN_FILES = 20
MAX_SHRINK = 0.30  # Abbruch, wenn die Bibel um mehr als 30 % schrumpft; BIBLE_ALLOW_SHRINK=1 hebt das auf

EXCLUDED_DIRECTORY_PREFIXES = (
    ".git/",
    ".gitnexus/",
    "00_Archiv/",         # Archiv, nur zum Nachschlagen (wie im Code-Bundle)
    "assets/bibeln/",     # fremde Bibeln und diese Datei selbst
    "fonts/",             # base64-Schriften in CSS
    "node_modules/",
    "profilbilder/",      # SVG/CSS mit eingebetteten Daten
    "tools/tools/",       # Fremdbibliotheken (Pixi, Decimal, Parsedown)
)
EXCLUDED_FILE_PATHS = {
    ".gitattributes",
    ".gitignore",
    ".gitmodules",
    ".htaccess",
    ".htpasswd",
    ".sitemap-cache",
    "index-old.html",                       # ersetzte Seite (wie im Code-Bundle)
    "0nefinity-old.js",                     # ersetzter Stand (wie im Code-Bundle)
    "includes/code-bundle.txt",             # erzeugt (generate-code-bundle.py)
    "includes/search-index.json",           # erzeugt (generate-menu.py)
    "includes/something-in-the-body.html",  # erzeugt (generate-menu.py)
    "sitemap.xml",                          # erzeugt (generate-sitemap.py)
}
EXCLUDED_FILE_SUFFIXES = {
    ".avif", ".bmp", ".gif", ".ico", ".jpeg", ".jpg", ".pdn", ".png", ".svg", ".webp",
}
VENDOR_RE = re.compile(r"(^|/)vendor/")
MINIFIED_RE = re.compile(r"\.min\.")
COPY_RE = re.compile(r" copy( \d+)?(\.[^/]*)?$")  # Kopien: "name copy.html", "name copy 2.html", Ordner "x copy"
OLD_TEST_RE = re.compile(r"-old\.[^./]+$|-test\.[^./]+$")  # Altstaende und Testseiten, wie im Code-Bundle
TEXT_SUFFIXES = {".css", ".html", ".js", ".json", ".md", ".php", ".txt"}

# Datenbloecke, die nur Token kosten. Die Seiten bleiben unveraendert, nur die Bibel kuerzt.
DIGIT_RUN_RE = re.compile(r"\d{200,}")
BASE64_RUN_RE = re.compile(r"[A-Za-z0-9+/]{400,}={0,2}")
CHUNKED_DIGITS_RE = re.compile(r'"\d{20,}"(?:\s*\+\s*"\d{20,}")+')  # "314159..." + "265358..." (Pi in Teilstuecken)
SVG_PATH_DATA_RE = re.compile(r'(\sd=")([^"]{600,})(")')
PI_PREFIX = "31415926535897932384"

# Privatadresse: darf nie wieder in die Bibel (Tim, 18.11.2026: Breitmar/Czaja GbR restlos aus dem Netz).
# Die frueheren Adresszeilen sind aus der Git-Historie getilgt, deshalb steht hier keine Adresse, sondern
# die Regel: im Impressum ist zwischen "Tim Breitmar" und "Germany" nur die oeffentliche c/o-Anschrift erlaubt.
IMPRESSUM_NAME_LINE = "Tim Breitmar"
IMPRESSUM_END_LINE = "Germany"
IMPRESSUM_ALLOWED_LINES = {
    "c/o Impressumservice Dein-Impressum",
    "Stettiner Str. 41",
    "35410 Hungen",
}
REMOVED_PLACEHOLDER_RE = re.compile(r"^[ \t]*\[(Adresse|Ort) entfernt\][ \t]*\n", re.MULTILINE)
FORBIDDEN_LINE_RE = re.compile(r"Czaja|Breitmar\s*/")
FORBIDDEN_FINAL_RE = re.compile(r"Czaja|Breitmar\s*/|\[(Adresse|Ort) entfernt\]")


def round_float(value: float, digits: int = 4) -> float:
    return round(float(value), digits)


def clean_display_name(file_name: str) -> str:
    return Path(file_name).stem.replace("_", " ")


def normalize_text(raw_text: str) -> str:
    return re.sub(r"\s+", " ", raw_text.replace("\ufeff", "")).strip()


def load_is_intern(root: Path):
    path = root / "tools" / "generate-menu.py"
    spec = importlib.util.spec_from_file_location("generate_menu", path)
    if spec is None or spec.loader is None:
        raise SystemExit(f"generate_bible_manifest: {path} nicht ladbar (is_intern fehlt)")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.is_intern


def tracked_files(root: Path) -> dict[str, str]:
    """Pfad -> Blob-Hash aus dem Index. Der Index ist die Quelle, nie der Arbeitsbaum (fremde ungespeicherte Aenderungen)."""
    result = subprocess.run(["git", "ls-files", "-s", "-z"], cwd=root, capture_output=True)
    if result.returncode != 0:
        raise SystemExit(f"generate_bible_manifest: git ls-files fehlgeschlagen: {result.stderr.decode(errors='replace').strip()}")
    files: dict[str, str] = {}
    for item in result.stdout.split(b"\0"):
        if not item:
            continue
        meta, _, rel = item.decode("utf-8").partition("\t")
        mode, blob, stage = meta.split()
        if mode == "160000":
            continue  # Submodul
        files[rel] = blob
    return files


def read_blobs(root: Path, hashes: list[str]) -> dict[str, bytes]:
    if not hashes:
        return {}
    request = "".join(h + "\n" for h in hashes).encode()
    result = subprocess.run(["git", "cat-file", "--batch"], cwd=root, input=request, capture_output=True)
    if result.returncode != 0:
        raise SystemExit(f"generate_bible_manifest: git cat-file fehlgeschlagen: {result.stderr.decode(errors='replace').strip()}")
    data, pos, blobs = result.stdout, 0, {}
    for h in hashes:
        end = data.index(b"\n", pos)
        header = data[pos:end].split()
        if len(header) != 3 or header[1] != b"blob":
            raise SystemExit(f"generate_bible_manifest: Blob {h} nicht lesbar: {data[pos:end].decode(errors='replace')}")
        size = int(header[2])
        blobs[h] = data[end + 1:end + 1 + size]
        pos = end + 1 + size + 1
    return blobs


def is_excluded_project_path(rel: str, is_intern) -> bool:
    if rel in EXCLUDED_FILE_PATHS or rel.startswith(EXCLUDED_DIRECTORY_PREFIXES):
        return True
    name = rel.rsplit("/", 1)[-1]
    if name == ".env" or name.startswith(".env."):
        return True
    if os.path.splitext(name)[1].lower() in EXCLUDED_FILE_SUFFIXES:
        return True
    if VENDOR_RE.search(rel) or MINIFIED_RE.search(name) or OLD_TEST_RE.search(name):
        return True
    if any(COPY_RE.search(part) for part in rel.split("/")):
        return True
    return bool(is_intern(rel))


def _digits_placeholder(match: re.Match) -> str:
    run = match.group()
    what = "Ziffern von Pi" if run.startswith(PI_PREFIX) else "Ziffern"
    return f"[… {len(run)} {what} ausgelassen …]"


def omit_data_blocks(text: str) -> tuple[str, int]:
    """Ersetzt reine Datenblöcke (Ziffernfolgen, Base64, SVG-Pfaddaten) durch einen kurzen Platzhalter."""
    count = 0

    def digits(match: re.Match) -> str:
        nonlocal count
        count += 1
        return _digits_placeholder(match)

    def base64(match: re.Match) -> str:
        nonlocal count
        count += 1
        return f"[… {len(match.group())} Zeichen Base64-Daten ausgelassen …]"

    def path_data(match: re.Match) -> str:
        nonlocal count
        count += 1
        return f"{match.group(1)}[… {len(match.group(2))} Zeichen Pfaddaten ausgelassen …]{match.group(3)}"

    def chunked(match: re.Match) -> str:
        nonlocal count
        total = sum(len(part) for part in re.findall(r"\d+", match.group()))
        if total < 200:
            return match.group()
        count += 1
        what = "Ziffern von Pi" if re.search(r"\d+", match.group()).group().startswith(PI_PREFIX[:10]) else "Ziffern"
        return f'"[… {total} {what} ausgelassen …]"'

    text = CHUNKED_DIGITS_RE.sub(chunked, text)
    text = DIGIT_RUN_RE.sub(digits, text)
    text = BASE64_RUN_RE.sub(base64, text)
    text = SVG_PATH_DATA_RE.sub(path_data, text)
    return text, count


def scrub_private_address(rel: str, text: str) -> tuple[str, list[str]]:
    """Entfernt Privatadressen-Reste und warnt laut, was entfernt wurde (nie still)."""
    notes: list[str] = []
    cleaned = REMOVED_PLACEHOLDER_RE.sub("", text)
    if cleaned != text:
        notes.append(f"{rel}: Platzhalterzeilen der entfernten Adresse gestrichen")

    lines = cleaned.split("\n")
    kept: list[str] = []
    in_block = False
    for line in lines:
        stripped = line.strip()
        if FORBIDDEN_LINE_RE.search(line):
            notes.append(f"{rel}: Zeile mit gesperrtem Namen entfernt")
            continue
        if in_block:
            if stripped == IMPRESSUM_END_LINE:
                in_block = False
            elif stripped and stripped not in IMPRESSUM_ALLOWED_LINES:
                notes.append(f"{rel}: unerlaubte Zeile im Impressum-Anschriftsblock entfernt")
                continue
        elif stripped == IMPRESSUM_NAME_LINE and rel == "impressum-und-datenschutz.html":
            in_block = True
        kept.append(line)
    return "\n".join(kept), notes


def read_project_text(raw_bytes: bytes, rel: str) -> str | None:
    if b"\x00" in raw_bytes:
        return None

    try:
        text = raw_bytes.decode("utf-8")
    except UnicodeDecodeError as error:
        if os.path.splitext(rel)[1].lower() in TEXT_SUFFIXES:
            raise SystemExit(f"generate_bible_manifest: {rel} ist kein UTF-8: {error}")
        return None

    return text.removeprefix("﻿").replace("\r\n", "\n").replace("\r", "\n")


def build_project_bible_text(root: Path = PROJECT_ROOT, is_intern=None) -> tuple[str, int, list[str]]:
    if is_intern is None:
        is_intern = load_is_intern(root)

    documents: list[str] = []
    notes: list[str] = []
    omitted_blocks = 0
    included_count = 0

    tracked = tracked_files(root)
    candidates = [rel for rel in tracked if not is_excluded_project_path(rel, is_intern)]
    blobs = read_blobs(root, [tracked[rel] for rel in candidates])
    for rel in sorted(candidates, key=lambda item: (item.lower(), item)):
        text = read_project_text(blobs[tracked[rel]], rel)
        if text is None:
            continue

        text, file_notes = scrub_private_address(rel, text)
        notes.extend(file_notes)
        text, blocks = omit_data_blocks(text)
        omitted_blocks += blocks

        document = f"{rel}\n{text}"
        if not text.endswith("\n"):
            document += "\n"
        document += f"{DOCUMENT_SEPARATOR}\n"
        documents.append(document)
        included_count += 1

    if included_count < MIN_FILES:
        raise SystemExit(f"generate_bible_manifest: nur {included_count} Dateien gefunden (erwartet >= {MIN_FILES})")

    bible_text = "\n".join(documents)
    leak = FORBIDDEN_FINAL_RE.search(bible_text)
    if leak:
        raise SystemExit(f"generate_bible_manifest: gesperrter Text '{leak.group()}' in der Bibel, Abbruch")

    notes.append(f"{omitted_blocks} Datenblöcke durch Platzhalter ersetzt")
    return bible_text, included_count, notes


def write_if_changed(path: Path, data: bytes) -> bool:
    if path.exists() and path.read_bytes() == data:
        return False
    path.write_bytes(data)
    return True


def write_project_bible() -> tuple[int, list[str]]:
    bible_text, included_count, notes = build_project_bible_text()
    new_bytes = bible_text.encode("utf-8")
    if PROJECT_BIBLE_PATH.exists():
        old_size = PROJECT_BIBLE_PATH.stat().st_size
        if old_size > 0 and len(new_bytes) < old_size * (1 - MAX_SHRINK) and os.environ.get("BIBLE_ALLOW_SHRINK") != "1":
            raise SystemExit(
                f"generate_bible_manifest: Bibel schrumpft von {old_size} auf {len(new_bytes)} Bytes "
                "(mehr als 30 %). Beabsichtigt? Dann BIBLE_ALLOW_SHRINK=1 setzen."
            )
    write_if_changed(PROJECT_BIBLE_PATH, new_bytes)
    return included_count, notes


def solve_circle_radius(text_length: int, char_width: float, line_height: float) -> int:
    min_radius = max(char_width * 0.75, line_height * 0.75, 1)
    estimated_radius = math.sqrt(max(text_length, 1) * char_width * line_height / math.pi)
    low = min_radius
    high = max(min_radius * 2, estimated_radius * 1.8)

    def capacity_for_radius(radius: float) -> int:
        capacity = 0
        y = -radius + line_height / 2
        while y <= radius - line_height / 2:
            row_width = 2 * math.sqrt(max(0, radius * radius - y * y))
            capacity += math.floor(row_width / char_width)
            y += line_height
        return capacity

    while capacity_for_radius(high) < text_length:
        low = high
        high *= 2

    for _ in range(40):
        mid = (low + high) / 2
        capacity = capacity_for_radius(mid)
        if capacity >= text_length:
            high = mid
        else:
            low = mid

    return math.ceil(high)


def build_circle_layout_preset(text_length: int) -> dict:
    line_height = TARGET_FONT_SIZE * LINE_HEIGHT_FACTOR
    radius = solve_circle_radius(text_length, MONOSPACE_CHAR_WIDTH, line_height)

    return {
        "fontSize": TARGET_FONT_SIZE,
        "charWidth": round_float(MONOSPACE_CHAR_WIDTH),
        "lineHeight": round_float(line_height),
        "radius": radius,
        "bounds": {
            "minX": -radius,
            "maxX": radius,
            "minY": -radius,
            "maxY": radius,
            "width": radius * 2,
            "height": radius * 2,
        },
        "worldSpan": radius * 2,
    }


def analyze_file(path: Path) -> dict:
    raw_text = path.read_text(encoding="utf-8")
    normalized_text = normalize_text(raw_text)
    unique_chars = "".join(sorted(set(normalized_text)))

    return {
        "file": path.name,
        "name": clean_display_name(path.name),
        "rawCharCount": len(raw_text),
        "charCount": len(normalized_text),
        "uniqueCharCount": len(unique_chars),
        "uniqueChars": unique_chars,
        "layoutPresets": {
            "circle": build_circle_layout_preset(len(normalized_text)),
        },
    }


def build_manifest() -> dict:
    items = [
        analyze_file(path)
        for path in sorted(BIBLES_DIR.glob("*.txt"), key=lambda item: item.name.lower())
    ]

    generated_at = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    if MANIFEST_PATH.exists():
        try:
            old = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
        except ValueError as error:
            raise SystemExit(f"generate_bible_manifest: {MANIFEST_PATH} ist kein gueltiges JSON: {error}")
        if old.get("items") == items:
            generated_at = old["generatedAt"]  # gleicher Inhalt, gleiche Datei: keine Leer-Commits

    return {
        "version": 1,
        "generatedAt": generated_at,
        "items": items,
    }


def main() -> None:
    project_file_count, notes = write_project_bible()
    manifest = build_manifest()
    write_if_changed(
        MANIFEST_PATH,
        (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode("utf-8"),
    )
    print(f"0nefinity geschrieben: {PROJECT_BIBLE_PATH}")
    print(f"projektdateien in 0nefinity: {project_file_count}")
    for note in notes:
        print(f"hinweis: {note}", file=sys.stderr)
    print(f"manifest geschrieben: {MANIFEST_PATH}")
    print(f"texte: {len(manifest['items'])}")


if __name__ == "__main__":
    main()
