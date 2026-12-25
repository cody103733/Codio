"""Puts titles.bin on the GitHub release "movie-data" and points the apps at it: publish.py titles.bin views.json [model.bin]

Needs the gh tool. titles.json goes last, so it never names a file that isn't there.
"""
import gzip, json, os, re, shutil, struct, subprocess, sys

REPO = os.environ.get("GITHUB_REPOSITORY", "cody103733/Codio")
TAG = "movie-data"
SMALLEST = 30_000  # titles; fewer means something went wrong while collecting


def gh(*a):
    return subprocess.run(["gh", *a, "-R", REPO], check=True, capture_output=True, text=True).stdout


def main(titles, views, model=None):
    head = open(titles, "rb").read(24)
    count, _, _, version = struct.unpack("<4I", head[8:24])
    if head[:8] != b"CODIOT01" or count < SMALLEST:
        sys.exit(f"not published: {count} titles")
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
