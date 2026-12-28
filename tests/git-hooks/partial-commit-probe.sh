# Probe: a partial commit must not leave an older generated file staged, and the code bundle, the menu and the search
# index hold only what the commit holds, never uncommitted work (run: bash tests/git-hooks/partial-commit-probe.sh).
# Real hooks and generators in a throwaway clone of HEAD, with this work tree's hooks, generators and
# .gitattributes on top.
SRC=$(cd "$(dirname "$0")/../.." && pwd)
set -euo pipefail
S=$(mktemp -d)
trap 'rm -rf "$S"' EXIT
git clone -q --no-local "$SRC" "$S/repo"
cd "$S/repo"
git config user.email a@b
git config user.name t
cp "$SRC"/tools/git-hooks/* tools/git-hooks/
cp "$SRC/.gitattributes" .
cp "$SRC/tools/generate-code-bundle.py" "$SRC/tools/generate-menu.py" tools/
git add -A
git diff --cached --quiet || git commit -qm "hooks under test"
git config core.hooksPath tools/git-hooks
echo "// probe $RANDOM" >> tools/aufnahme.js
echo "staged bystander" > bystander.txt
git add bystander.txt
git commit -qm partial -- tools/aufnahme.js
git show --name-only --format= HEAD | grep -qx includes/code-bundle.txt || { echo "FAIL: hook did not regenerate the bundle"; exit 1; }
left=$(git diff --cached --name-only)
[ "$left" = bystander.txt ] || { echo "FAIL: staged after partial commit:"; echo "$left"; exit 1; }

has() { git show HEAD:includes/code-bundle.txt | grep -F "$1" >/dev/null; }  # no -q: SIGPIPE would fail under pipefail
git checkout -q -- .
echo "// MARK_UNSTAGED" >> meta.js
echo "// MARK_STAGED" >> 0nefinity.js
git add 0nefinity.js
git commit -qm full
has MARK_STAGED || { echo "FAIL: staged change missing in bundle"; exit 1; }
! has MARK_UNSTAGED || { echo "FAIL: uncommitted change in bundle"; exit 1; }
echo "/* MARK_OTHER_STAGED */" >> meta.css
git add meta.css
echo "// MARK_PARTIAL" >> tools/aufnahme.js
git commit -qm partial2 -- tools/aufnahme.js
has MARK_PARTIAL || { echo "FAIL: partial commit: committed change missing in bundle"; exit 1; }
! has MARK_OTHER_STAGED || { echo "FAIL: partial commit: staged but not committed change in bundle"; exit 1; }
! has MARK_UNSTAGED || { echo "FAIL: partial commit: uncommitted change in bundle"; exit 1; }

# Menu and search index: same rule.
git reset -q
git checkout -q -- .
page() { printf '<html data-no-meta><body><p>%s</p></body></html>\n' "$2" > "$1"; }
idx() { git show HEAD:includes/search-index.json | grep -F "$1" >/dev/null; }
menu() { git show HEAD:includes/something-in-the-body.html | grep -F "$1" >/dev/null; }
for n in a b c d; do page "probe-$n.html" base; done
git add probe-?.html
git commit -qm pages
page probe-a.html MARK_IDX_UNSTAGED
page probe-b.html MARK_IDX_STAGED
rm probe-d.html
sed -i 's/double sided almondsandwich/MARK_IDX_TITLE/' includes/some-uebersetzungen.json
page probe-untracked.html x
git add probe-b.html
git commit -qm idx
idx MARK_IDX_STAGED || { echo "FAIL: staged page text missing in search index"; exit 1; }
! idx MARK_IDX_UNSTAGED || { echo "FAIL: uncommitted page text in search index"; exit 1; }
! idx MARK_IDX_TITLE || { echo "FAIL: uncommitted title in search index"; exit 1; }
! menu probe-untracked || { echo "FAIL: untracked page in menu"; exit 1; }
menu probe-d.html || { echo "FAIL: page deleted only in the work tree left the menu"; exit 1; }
page probe-b.html MARK_IDX_OTHER_STAGED
git add probe-b.html
page probe-c.html MARK_IDX_PARTIAL
git commit -qm partial3 -- probe-c.html
idx MARK_IDX_PARTIAL || { echo "FAIL: partial commit: committed page text missing in search index"; exit 1; }
! idx MARK_IDX_OTHER_STAGED || { echo "FAIL: partial commit: staged but not committed page text in search index"; exit 1; }
! idx MARK_IDX_UNSTAGED || { echo "FAIL: partial commit: uncommitted page text in search index"; exit 1; }
echo OK
