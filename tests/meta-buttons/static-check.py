#!/usr/bin/env python3
"""Every HTML page carries the two meta buttons (dot top left, menu top right).

Both come from the SSI includes in includes/. A page needs
  - includes/something-in-the-body.html  (the buttons' markup), and
  - includes/something-in-the-head.html  (meta.css + meta.js; meta.css and meta.js linked by hand also count).
Exceptions are explicit: <html data-no-meta> (mockups, probes, fragments), plus everything .htaccess
answers with 404 ("intern: begin/end"), plus includes/ itself and vendored code.

  python3 tests/meta-buttons/static-check.py            check every tracked page (exit 1 on a gap)
  python3 tests/meta-buttons/static-check.py --staged   pre-commit: pages newly ADDED without the includes
                                                        get them inserted and re-staged; other gaps fail
  python3 tests/meta-buttons/static-check.py --list     list the data-no-meta exceptions
"""
import importlib.util, re, subprocess, sys
from pathlib import Path

root = Path(__file__).resolve().parents[2]
HEAD_INC = '<!--#include virtual="/includes/something-in-the-head.html" -->'
BODY_INC = '<!--#include virtual="/includes/something-in-the-body.html" -->'
SKIP = ('includes/', 'tools/vendor/', 'assets/bibeln/', 'node_modules/')

spec = importlib.util.spec_from_file_location('generate_menu', root / 'tools' / 'generate-menu.py')
gm = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gm)  # only reads the intern block of .htaccess; main() is guarded


def git(*args):
    return subprocess.run(['git', *args], cwd=root, check=True, stdout=subprocess.PIPE).stdout.decode('utf-8')


def pages(paths):
    return [p for p in paths if p.endswith('.html') and not p.startswith(SKIP) and not gm.is_intern(p)]


def has_marker(text):
    return re.search(r'<html\b[^>]*\sdata-no-meta\b', text, re.I) is not None


def gaps(text):
    out = []
    if BODY_INC not in text:
        out.append('body include (the two buttons)')
    if text.count(BODY_INC) > 1:
        out.append('only ONE body include (it is there twice: double buttons)')
    if HEAD_INC not in text and not ('/meta.css' in text and '/meta.js' in text):
        out.append('head include (meta.css + meta.js)')
    return out


def insert(text):
    """Add the missing includes; None if the page has no <head> / </body> to anchor them."""
    if HEAD_INC not in text and not ('/meta.css' in text and '/meta.js' in text):
        m = re.search(r'<head\b[^>]*>', text, re.I)
        if not m:
            return None
        text = text[:m.end()] + '\n' + HEAD_INC + text[m.end():]
    if BODY_INC not in text:
        i = text.lower().rfind('</body>')
        if i < 0:
            return None
        text = text[:i] + BODY_INC + '\n' + text[i:]
    return text


def read(rel):
    return (root / rel).read_text(encoding='utf-8', errors='replace')


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else ''
    tracked = git('ls-files', '-z').split('\0')
    if mode == '--list':
        for p in pages(tracked):
            if has_marker(read(p)):
                print(p)
        return 0
    if mode == '--staged':
        added = set(git('diff', '--cached', '--name-only', '--diff-filter=A', '-z').split('\0'))
        unstaged = set(git('diff', '--name-only', '-z').split('\0'))
        staged = git('diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z').split('\0')
        targets = pages([p for p in staged if p])
    else:
        added, unstaged, targets = set(), set(), pages([p for p in tracked if p])
    problems = []
    for p in targets:
        text = read(p)
        if has_marker(text) or not gaps(text):
            continue
        if p in added and p not in unstaged:
            fixed = insert(text)
            if fixed is not None:
                (root / p).write_text(fixed, encoding='utf-8')
                git('add', '--', p)
                print(f'meta-buttons: added the missing includes to new page {p}', file=sys.stderr)
                continue
        problems.append(f'{p}: missing ' + '; '.join(gaps(text)))
    if problems:
        print('meta-buttons: every page needs the two meta buttons. Add\n  ' + HEAD_INC + '  (in <head>)\n  ' + BODY_INC + '  (before </body>)\n'
              'or, for a real fragment/mockup, <html data-no-meta>:', file=sys.stderr)
        for line in problems:
            print('  ' + line, file=sys.stderr)
        return 1
    return 0


sys.exit(main())
