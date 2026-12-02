# Probe: two branches merged and rebased in a throwaway repo; no conflict, Bible current (run: bash tests/bibel/hooks-probe.sh)
set -e
S=$(mktemp -d)
R=$S/repo; mkdir $R; cd $R
git init -q -b main; git config user.email a@b; git config user.name t
git config core.hooksPath tools/git-hooks
mkdir -p tools assets/bibeln tests/autofill
SRC=$(cd "$(dirname "$0")/../.." && pwd)
cp -r $SRC/tools/git-hooks tools/; rm tools/git-hooks/pre-commit; cp $SRC/.htaccess .; cp $SRC/.gitattributes .
cp $SRC/assets/bibeln/generate_bible_manifest.py assets/bibeln/
cp $SRC/tools/generate-menu.py tools/ ; echo "print('ok')" > tests/autofill/static-check.py
for i in $(seq 1 25); do echo "<p>page $i</p>" > p$i.html; done
git add -A; python3 assets/bibeln/generate_bible_manifest.py >/dev/null; git add -A; git commit -qm init
git checkout -q -b a; echo "<p>change A</p>" >> p1.html; git add -A; python3 assets/bibeln/generate_bible_manifest.py >/dev/null; git add -A; git commit -qm A
git checkout -q main; git checkout -q -b b; echo "<p>change B</p>" >> p2.html; git add -A; python3 assets/bibeln/generate_bible_manifest.py >/dev/null; git add -A; git commit -qm B
echo "--- merge"; git merge -m merge a 2>&1 | grep -E "Merge made|FEHLER"; git status --short | head -3
grep -c "change A\|change B\|change D" assets/bibeln/0nefinity.txt
echo "--- rebase"; git checkout -q main; git checkout -q -b d; echo '<p>change D</p>' >> p3.html; git add -A; python3 assets/bibeln/generate_bible_manifest.py >/dev/null; git add -A; git commit -qm D; git rebase b 2>&1 | tail -2
grep -c "change A\|change B\|change D" assets/bibeln/0nefinity.txt
cp assets/bibeln/0nefinity.txt $S/x1; python3 assets/bibeln/generate_bible_manifest.py >/dev/null; cmp assets/bibeln/0nefinity.txt $S/x1 && echo deterministic
git status --short | head -3; git log --oneline | head -3; echo bible-in-commit: $(git show HEAD:assets/bibeln/0nefinity.txt | grep -c "change D")
echo "--- dirty bystander"
echo x > other.txt; git add other.txt; git checkout -q -b c main; git checkout -q d; git merge -q -m m2 c 2>&1|tail -1; git show --stat --format=%s HEAD | head -5
cd /; rm -rf "$S"
