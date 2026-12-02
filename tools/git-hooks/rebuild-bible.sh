#!/bin/bash
# Rebuild the own Bible after merge, checkout and rebase. The Bible stays tracked; its merge
# driver ("bible", see .gitattributes) keeps our side so parallel branches never conflict, and
# this rebuild makes it current again. Usage: rebuild-bible.sh merge|rewrite|checkout
# merge:   post-merge; a fresh merge commit is rewritten to carry the rebuilt Bible.
# rewrite: after a rebase the rebuilt Bible goes into one small follow-up commit.
# checkout: only rebuilds; a leftover diff means an earlier commit was stale and the next
#           pre-commit takes it along.
# A dirty tracked Bible would block every later checkout and rebase, hence the commits.
# Only the Bible paths are committed, never anything else that is staged.
# Fail loud: errors are printed and reported, the hook exits non-zero.
mode="$1"
FILES="assets/bibeln/0nefinity.txt assets/bibeln/bibles.json"
fail() {
  echo "FEHLER: Bibel-Neubau ($mode): $1" >&2
  melde "0nefinity: Bibel-Neubau ($mode) fehlgeschlagen: $1" >/dev/null 2>&1 || true
  exit 1
}
[ -n "$REBUILD_BIBLE_RUNNING" ] && exit 0
export REBUILD_BIBLE_RUNNING=1
cd "$(git rev-parse --show-toplevel)" || exit 1
git config merge.bible.driver true
git config merge.bible.name "keep own side, rebuilt by post-* hooks"
BIBLE_SOURCE=HEAD python3 assets/bibeln/generate_bible_manifest.py >/dev/null || fail "generate_bible_manifest.py"
git diff --quiet -- $FILES && exit 0
case "$mode" in
  merge)
    # Only a real merge commit (a fast-forward pull has nothing of ours). Git refuses
    # "commit --amend" inside post-merge and ignores index changes from pre-merge-commit, so the
    # merge commit is rewritten with plumbing: same parents, message, author; only the Bible
    # blobs differ. A temp index keeps anything else that is staged out of it.
    git rev-parse -q --verify HEAD^2 >/dev/null || exit 0
    tmp=$(mktemp -u) || fail "mktemp"
    export GIT_INDEX_FILE="$tmp"
    git read-tree HEAD || fail "read-tree"
    for f in $FILES; do
      git update-index --add --cacheinfo "100644,$(git hash-object -w "$f"),$f" || fail "update-index"
    done
    tree=$(git write-tree) || fail "write-tree"
    rm -f "$tmp"; unset GIT_INDEX_FILE
    new=$(git log -1 --format=%B HEAD | GIT_AUTHOR_NAME=$(git log -1 --format=%an HEAD) \
      GIT_AUTHOR_EMAIL=$(git log -1 --format=%ae HEAD) GIT_AUTHOR_DATE=$(git log -1 --format=%aI HEAD) \
      git commit-tree "$tree" -p HEAD^1 -p HEAD^2) || fail "commit-tree"
    git update-ref -m "post-merge: rebuild Bible" HEAD "$new" || fail "update-ref"
    git add -- $FILES || fail "add"
    ;;
  rewrite)
    git add -- $FILES && git commit -q -m "Rebuild Bible after rebase" --only -- $FILES || fail "commit"
    ;;
esac
