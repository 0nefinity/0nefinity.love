# Probe: a partial commit must not leave an older generated file staged, and the code bundle holds only what the commit
# holds, never uncommitted work (run: bash tests/git-hooks/partial-commit-probe.sh).
# Real hooks and generators in a throwaway clone of HEAD, with this work tree's hooks, bundle generator and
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
cp "$SRC/tools/generate-code-bundle.py" tools/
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
echo OK
