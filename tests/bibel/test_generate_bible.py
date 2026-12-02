"""Tests for assets/bibeln/generate_bible_manifest.py (own Bible). Run: python3 tests/bibel/test_generate_bible.py"""
import importlib.util
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("gbm", ROOT / "assets" / "bibeln" / "generate_bible_manifest.py")
gbm = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gbm)

PI = "3" + "1415926535897932384626433832795028841971693993751058209749445923078164062862089986280348253421170679" * 4
SEP = "\n" + gbm.DOCUMENT_SEPARATOR + "\n"


_OPEN = []


def never_intern(rel):
    return False


class Repo:
    def __init__(self, files):
        self.dir = tempfile.TemporaryDirectory()
        _OPEN.append(self.dir)
        self.root = Path(self.dir.name)
        subprocess.run(["git", "init", "-q"], cwd=self.root, check=True)
        for rel, content in files.items():
            path = self.root / rel
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content, encoding="utf-8") if isinstance(content, str) else path.write_bytes(content)
        subprocess.run(["git", "add", "-A"], cwd=self.root, check=True)

    def build(self, is_intern=never_intern):
        text, count, notes = gbm.build_project_bible_text(self.root, is_intern)
        return text, count, notes


def filler(n=gbm.MIN_FILES):
    return {f"page{i}.html": f"<p>{i}</p>\n" for i in range(n)}


class BibleTests(unittest.TestCase):
    def names(self, text):
        return [block.split("\n", 1)[0] for block in text.split(SEP + "\n") if block.strip()]

    def test_exclusions(self):
        files = filler()
        files.update({
            "assets/bibeln/foreign.txt": "fremd",
            "fonts/a.css": "x",
            "tools/tools/pixi.js": "x",
            "tools/vendor/lib.js": "x",
            "app.min.js": "x",
            "seite copy.html": "x",
            "seite copy 2.html": "x",
            "ordner copy/x.html": "x",
            "sitemap.xml": "x",
            "includes/code-bundle.txt": "x",
            "includes/search-index.json": "x",
            "bild.png": b"\x89PNG\x00",
            "logo.svg": "<svg/>",
            "profilbilder/a.html": "x",
            "bin.dat": b"\x00\x01",
            "own.js": "keep\n",
        })
        text, count, _ = Repo(files).build()
        names = self.names(text)
        self.assertIn("own.js", names)
        for bad in ("assets/bibeln/foreign.txt", "fonts/a.css", "tools/tools/pixi.js", "tools/vendor/lib.js",
                    "app.min.js", "seite copy.html", "seite copy 2.html", "ordner copy/x.html", "sitemap.xml",
                    "includes/code-bundle.txt", "includes/search-index.json", "bild.png", "logo.svg",
                    "profilbilder/a.html", "bin.dat"):
            self.assertNotIn(bad, names)
        self.assertEqual(count, gbm.MIN_FILES + 1)

    def test_reads_index_not_worktree(self):
        repo = Repo({**filler(), "a.js": "staged\n", "gone.js": "indexed\n"})
        (repo.root / "a.js").write_text("uncommitted foreign edit\n", encoding="utf-8")
        (repo.root / "gone.js").unlink()
        (repo.root / "untracked.js").write_text("untracked\n", encoding="utf-8")
        text, _, _ = repo.build()
        self.assertIn("a.js\nstaged\n", text)
        self.assertNotIn("uncommitted foreign edit", text)
        self.assertIn("gone.js\nindexed\n", text)
        self.assertNotIn("untracked.js", self.names(text))

    def test_head_source_ignores_staged_work(self):
        repo = Repo({**filler(), "a.js": "committed\n"})
        subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "c"], cwd=repo.root, check=True)
        (repo.root / "a.js").write_text("staged only\n", encoding="utf-8")
        subprocess.run(["git", "add", "a.js"], cwd=repo.root, check=True)
        old = os.environ.get("BIBLE_SOURCE")
        os.environ["BIBLE_SOURCE"] = "HEAD"
        try:
            text, _, _ = repo.build()
        finally:
            if old is None:
                del os.environ["BIBLE_SOURCE"]
            else:
                os.environ["BIBLE_SOURCE"] = old
        self.assertIn("a.js\ncommitted\n", text)
        self.assertNotIn("staged only", text)

    def test_intern_pages_excluded(self):
        files = filler()
        files["geheim.html"] = "x"
        text, _, _ = Repo(files).build(lambda rel: rel == "geheim.html")
        self.assertNotIn("geheim.html", self.names(text))

    def test_format(self):
        text, _, _ = Repo({**filler(), "a.js": "x=1"}).build()
        self.assertIn("a.js\nx=1\n" + gbm.DOCUMENT_SEPARATOR + "\n", text)

    def test_private_address_removed(self):
        impressum = (
            "Tim Breitmar\nc/o Impressumservice Dein-Impressum\nStettiner Str. 41\n35410 Hungen\n"
            "Fremdstrasse 1\n[Adresse entfernt]\nGermany\nCzaja GbR\nBreitmar / Czaja\n"
        )
        text, _, notes = Repo({**filler(), "impressum-und-datenschutz.html": impressum}).build()
        self.assertNotIn("Fremdstrasse", text)
        self.assertNotIn("Czaja", text)
        self.assertNotIn("entfernt]", text)
        self.assertIn("Stettiner Str. 41", text)
        self.assertTrue(notes)

    def test_final_guard_fails_loud(self):
        with self.assertRaises(SystemExit):
            gbm.FORBIDDEN_FINAL_RE.search("x")  # sanity
            repo = Repo({**filler(), "a.html": "ok"})
            original = gbm.scrub_private_address
            gbm.scrub_private_address = lambda rel, text: (text + "\nCzaja", [])
            try:
                repo.build()
            finally:
                gbm.scrub_private_address = original

    def test_too_few_files_fails_loud(self):
        with self.assertRaises(SystemExit):
            Repo({"a.html": "x"}).build()

    def test_deterministic(self):
        repo = Repo({**filler(), "buyPi.html": PI})
        first = repo.build()[0]
        second = repo.build()[0]
        self.assertEqual(first, second)

    def test_write_if_changed(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "f.txt"
            self.assertTrue(gbm.write_if_changed(path, b"a"))
            self.assertFalse(gbm.write_if_changed(path, b"a"))
            self.assertTrue(gbm.write_if_changed(path, b"b"))

    def test_data_blocks_and_archive_stay_complete(self):
        b64 = "A" * 500
        path = "M0 0L" + "1 2 " * 300
        files = {**filler(), "buyPi.html": f"<p>{PI}</p>", "x.css": f"url(data:{b64})",
                 "y.html": f'<path d="{path}"/>', "00_Archiv/a.html": "arch", "index-old.html": "alt",
                 "seite-test.js": "t", "n.js": "const n = 3.14159265358979;"}
        text, _, _ = Repo(files).build()
        for needle in (PI, b64, path, "arch", "alt", "const n = 3.14159265358979;"):
            self.assertIn(needle, text)
        for name in ("00_Archiv/a.html", "index-old.html", "seite-test.js"):
            self.assertIn(name, self.names(text))
        self.assertNotIn("ausgelassen", text)

    def test_spans_classify_pi_chunked_pi_svg_base64(self):
        chunks = " +\n  ".join('"' + PI[i:i + 80] + '"' for i in range(0, 320, 80))
        single = " + ".join("'" + PI[1 + i:1 + i + 40] + "'" for i in range(0, 320, 40))
        text = (f'a "{PI}" b\n{chunks}\nc \'3.\' + {single}\n'
                f'd="{"M0 0L" + "1 2 " * 300}" e {"B" * 500} f 3.{PI[1:]} g {"7" * 300}')
        kinds = [k for _, _, k in gbm.data_block_spans(text)]
        self.assertEqual(kinds.count("pi"), 4)
        self.assertEqual(kinds.count("svg"), 1)
        self.assertEqual(kinds.count("base64"), 1)
        self.assertEqual(kinds.count("digits"), 1)

    def test_short_numbers_not_data_blocks(self):
        self.assertEqual(gbm.data_block_spans("const n = 3.14159265358979; x = '123456789012345678901234567890';"), [])

    def test_token_measure_removes_only_pi(self):
        spec2 = importlib.util.spec_from_file_location("bt", ROOT / "tools" / "bible-tokens.py")
        bt = importlib.util.module_from_spec(spec2)
        spec2.loader.exec_module(bt)
        text = f"ab {PI} cd " + "B" * 500 + " ef"
        result = bt.measure(text, len)
        self.assertEqual(result["gesamt"], len(text))
        self.assertEqual(result["ohne_pi"], len(text) - len(PI))
        self.assertEqual(result["pi"], len(PI))
        self.assertEqual(result["base64"], 500)

    def test_real_project_bible_is_clean(self):
        text = (ROOT / "assets" / "bibeln" / "0nefinity.txt").read_text(encoding="utf-8")
        self.assertIsNone(gbm.FORBIDDEN_FINAL_RE.search(text))
        self.assertIn("3141592653589793238462643383279502884197169399375105820974944592", text)  # Pi bleibt in der Bibel


def tearDownModule():
    for directory in _OPEN:
        directory.cleanup()


if __name__ == "__main__":
    unittest.main()
