#!/bin/bash
# Replaces a branch with the Lantern folder for Windows and update.json, the list by which Lantern updates itself.
# There are two commits: the list names the first one, which holds the files. No old builds are kept.
#   pc/publish.sh DIR VERSION [BRANCH]        DIR holds the folder Lantern that pc/build.sh made
set -euo pipefail
cd "$(dirname "$0")/.."
dir=$(cd "$1" && pwd) ver=$2 branch=${3:-lantern-pc} repo=${GITHUB_REPOSITORY:-cody103733/Codio}
py=python3; python3 -c '' 2>/dev/null || py=python
sed -e "s/VERSION/$ver/g" -e "s#BRANCH#$branch#g" pc/README.md > "$dir/README.md"
export GIT_INDEX_FILE="$dir/index.tmp" GIT_AUTHOR_NAME=github-actions GIT_AUTHOR_EMAIL=41898282+github-actions[bot]@users.noreply.github.com
export GIT_COMMITTER_NAME=$GIT_AUTHOR_NAME GIT_COMMITTER_EMAIL=$GIT_AUTHOR_EMAIL
trap 'rm -f "$GIT_INDEX_FILE"' EXIT; rm -f "$GIT_INDEX_FILE"
g() { git -c core.autocrlf=false -c core.safecrlf=false --git-dir="$PWD/.git" --work-tree="$dir" "$@"; }
[ -d .git ] || g() { git -c core.autocrlf=false --work-tree="$dir" "$@"; }
g add -f README.md Lantern
files=$(git commit-tree "$(git write-tree)" -m "Lantern for Windows $ver")
$py tools/release.py pc "$dir/Lantern" "$ver" "$files" > "$dir/update.json"
g add -f update.json
list=$(git commit-tree "$(git write-tree)" -p "$files" -m "Lantern for Windows $ver: the list for updates")
for i in 1 2 3; do git push -qf origin "$list:refs/heads/$branch" && break; [ $i = 3 ] && exit 1; sleep 10; done
# What a computer will fetch has to be what was built here.
want=$(sha256sum < "$dir/Lantern/Lantern.exe") got=
for i in $(seq 12); do got=$(curl -sfL "https://raw.githubusercontent.com/$repo/$files/Lantern/Lantern.exe" | sha256sum); [ "$got" = "$want" ] && break; sleep 5; done
[ "$got" = "$want" ] || { echo "The published program is not the one that was built."; exit 1; }
echo "Published $ver on $branch, files in $files"
