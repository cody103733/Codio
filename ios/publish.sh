#!/bin/bash
# Replaces the lantern-app branch with one commit: the app, its icon, apps.json, the list SideStore reads, and
# update.json, the list by which an installed app takes over new pages and texts (update.go). That list names the
# commit the app was built from, so the history of the lantern branch must never be rewritten.
# It does not use Releases, and keeps no old builds, because each one is about 90 MB.
#   GH_TOKEN=... ios/publish.sh <ipa> <version>
set -euo pipefail
cd "$(dirname "$0")/.."
ipa=$1 ver=$2 repo=${GITHUB_REPOSITORY:-cody103733/Codio} branch=lantern-app
size=$(wc -c < "$ipa" | tr -d ' ')
[ "$size" -lt 104000000 ] || { echo "The app is $size bytes. GitHub refuses files over 100 MB."; exit 1; }
dir=$(mktemp -d); name=Lantern-$ver.ipa
cp "$ipa" "$dir/$name"; cp ios/icon/icon.png LICENSES.txt "$dir/"
VER=$ver BUILD=${ver##*.} SIZE=$size RAW=https://raw.githubusercontent.com/$repo/$branch NAME=$name python3 - > "$dir/apps.json" <<'PY'
import datetime, json, os
e = os.environ; raw = e['RAW']
print(json.dumps({
    'name': 'Lantern', 'identifier': 'study.lantern.source', 'sourceURL': raw + '/apps.json', 'iconURL': raw + '/icon.png',
    'apps': [{
        'name': 'Lantern', 'bundleIdentifier': 'study.lantern.reader', 'developerName': 'Cody',
        'subtitle': 'Bible study in Hebrew, Greek and English',
        'localizedDescription': 'A personal, non-commercial Bible study app. Tap a word to see the Hebrew or Greek behind it, what it meant at the time, and why it is translated that way.',
        'iconURL': raw + '/icon.png', 'tintColor': '#0F5C56',
        'appPermissions': {'entitlements': [], 'privacy': {'NSCameraUsageDescription': 'Used only when you take a photo, to add a file or to read the barcode of a book.'}},
        'versions': [{'version': e['VER'], 'buildVersion': e['BUILD'], 'date': datetime.date.today().isoformat(), 'size': int(e['SIZE']),
                      'downloadURL': f"{raw}/{e['NAME']}", 'minOSVersion': '17.4', 'localizedDescription': 'Lantern ' + e['VER']}],
    }], 'news': []}, indent=2))
PY
python3 tools/release.py phone "$ver" "$(git rev-parse HEAD)" "$branch/$name" > "$dir/update.json"
cd "$dir"
git init -q -b $branch && git add -A
git -c user.name=github-actions -c user.email=41898282+github-actions[bot]@users.noreply.github.com commit -qm "Lantern $ver"
git push -qf "https://x-access-token:$GH_TOKEN@github.com/$repo" $branch
echo "$(cat apps.json)"
