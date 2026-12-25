"""Puts titles.bin on the GitHub release "movie-data" and points the apps at it: publish.py titles.bin views.json [model.bin]

Needs the gh tool. titles.json goes last, so it never names a file that isn't there.
"""
import gzip, json, os, re, shutil, struct, subprocess, sys

REPO = os.environ.get("GITHUB_REPOSITORY", "cody103733/Codio")
TAG = "movie-data"
SMALLEST = 30_000  # titles; fewer means something went wrong while collecting


ABOUT = """The movie data and search model that the Codio apps download for For You, More like this and searching by topic. Not an app; nothing here needs to be downloaded by hand.

- `titles-<date>.bin`: based on articles from the English Wikipedia by its contributors, CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/), changed: categories shortened to tags, texts turned into numbers, own tags added. The file is under the same license. List of titles from Wikidata (CC0).
- `model-<n>.bin`: all-MiniLM-L6-v2 by sentence-transformers (https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2), Apache License 2.0 (`LICENSE-model.txt`), changed: weights stored as whole bytes.

How they are made: `titles/README.md` in this repository.
"""


def gh(*a):
    return subprocess.run(["gh", *a, "-R", REPO], check=True, capture_output=True, text=True).stdout


def main(titles, views, model=None):
    head = open(titles, "rb").read(24)
    count, _, _, version = struct.unpack("<4I", head[8:24])
    if head[:8] != b"CODIOT01" or count < SMALLEST:
        sys.exit(f"not published: {count} titles")
    if subprocess.run(["gh", "release", "view", TAG, "-R", REPO], capture_output=True).returncode:
        gh("release", "create", TAG, "--title", "Movie data", "--notes", ABOUT, "--latest=false", "--target", "main")
        gh("release", "upload", TAG, os.path.dirname(os.path.abspath(__file__)) + "/LICENSE-model.txt")
    there = [a["name"] for a in json.loads(gh("release", "view", TAG, "--json", "assets"))["assets"]]
    about = {}
    if "titles.json" in there:
        gh("release", "download", TAG, "-p", "titles.json", "-O", "titles.old.json", "--clobber")
        about = json.load(open("titles.old.json"))
    new = {"titles": (titles, version)}
    if model:
        new["model"] = (model, max([int(m[1]) for m in (re.match(r"model-(\d+)\.bin", n) for n in there) if m], default=0) + 1)
    before = {v["file"] for v in about.values()}
    for kind, (path, number) in new.items():
        name = f"{kind}-{number}.bin"
        shutil.copy(path, name)
        gh("release", "upload", TAG, name, "--clobber")
        about[kind] = {"file": name, "size": os.path.getsize(name), "version": number}
    with gzip.open("views.json.gz", "wb") as f:
        f.write(open(views, "rb").read())
    json.dump(about, open("titles.json", "w"))
    gh("release", "upload", TAG, "views.json.gz", "titles.json", "--clobber")
    keep = before | {v["file"] for v in about.values()}
    for n in there:
        if n.endswith(".bin") and n not in keep:
            gh("release", "delete-asset", TAG, n, "--yes")
    print(json.dumps(about), count, "titles")


if __name__ == "__main__":
    main(*sys.argv[1:])
