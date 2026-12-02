#!/usr/bin/env python3
"""Zaehlt die Token der eigenen Bibel (assets/bibeln/0nefinity.txt, cl100k_base), mit und ohne Pi.

Die Bibel bleibt vollstaendig; Pi-Ziffernbloecke werden nur hier herausgerechnet.
Aufruf: python3 tools/bible-tokens.py [Pfad zur Bibel]
"""
import importlib.util
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("gbm", ROOT / "assets" / "bibeln" / "generate_bible_manifest.py")
gbm = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gbm)


def measure(text: str, count) -> dict[str, int]:
    spans = gbm.data_block_spans(text)
    without_pi, pos = [], 0
    for start, end, kind in spans:
        if kind == "pi":
            without_pi.append(text[pos:start])
            pos = end
    without_pi.append(text[pos:])
    result = {"gesamt": count(text), "ohne_pi": count("".join(without_pi))}
    for kind in ("pi", "digits", "base64", "svg"):
        result[kind] = count("".join(text[a:b] for a, b, k in spans if k == kind))
    return result


def main() -> None:
    try:
        import tiktoken
    except ImportError:
        raise SystemExit("bible-tokens: tiktoken fehlt (pip install tiktoken)")
    encoding = tiktoken.get_encoding("cl100k_base")
    path = Path(sys.argv[1]) if len(sys.argv) > 1 else gbm.PROJECT_BIBLE_PATH
    text = path.read_text(encoding="utf-8")
    result = measure(text, lambda t: len(encoding.encode(t, disallowed_special=())))
    for key, value in result.items():
        print(f"{key}: {value}")


if __name__ == "__main__":
    main()
