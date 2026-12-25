"""Puts tunes.bin on the release "movie-data" and names it in titles.json, next to the movie files: publish.py tunes.bin

Needs the gh tool. titles.json goes last, so it never names a file that isn't there.
"""
import json, os, shutil, struct, sys, time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "titles"))
from publish import TAG, gh  # noqa: E402  (titles/publish.py)

SMALLEST = 25_000  # artists and albums; fewer means something went wrong while collecting


def main(tunes):
    head = open(tunes, "rb").read(24)
    count, _, _, version = struct.unpack("<4I", head[8:24])
    if head[:8] != b"CODIOT01" or count < SMALLEST:
        sys.exit(f"not published: {count} artists and albums")
    name = f"tunes-{version}.bin"
    if os.path.abspath(tunes) != os.path.abspath(name):
        shutil.copy(tunes, name)
    gh("release", "upload", TAG, name, "--clobber")
    entry, before = {"file": name, "size": os.path.getsize(name), "version": version}, None
    # The movie files' job may be writing titles.json at the same moment, so look again a bit later.
    for wait in (0, 90, 90):
        time.sleep(wait)
        gh("release", "download", TAG, "-p", "titles.json", "-O", "titles.old.json", "--clobber")
        about = json.load(open("titles.old.json"))
        if about.get("tunes") != entry:
            before = before or about.get("tunes", {}).get("file")
            about["tunes"] = entry
            json.dump(about, open("titles.json", "w"))
            gh("release", "upload", TAG, "titles.json", "--clobber")
    there = [a["name"] for a in json.loads(gh("release", "view", TAG, "--json", "assets"))["assets"]]
    # The file before this one stays, for apps that are downloading it right now.
    for n in there:
        if n.startswith("tunes-") and n not in (name, before):
            gh("release", "delete-asset", TAG, n, "--yes")
    print(json.dumps(about), count, "artists and albums")


if __name__ == "__main__":
    main(sys.argv[1])
