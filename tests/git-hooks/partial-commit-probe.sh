# Probe: a partial commit must not leave an older generated file staged (run: bash tests/git-hooks/partial-commit-probe.sh).
# Real hooks and generators in a throwaway clone of HEAD, with this work tree's hooks and .gitattributes on top.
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
echo OK
