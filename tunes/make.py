"""Makes tunes.bin, the music data the apps download: python3 make.py WORK MODEL OUT

WORK: what collect.py collected. MODEL: folder with model.onnx and tokenizer.json (all-MiniLM-L6-v2, see titles/model.py).
Artists and albums, best known first, each with tags (genres, moods, country, decade, and the words written by hand in
descriptions.txt) and one vector for what it sounds like. core/examples/pack_tunes.rs writes the file itself.
"""
import json, math, os, re, subprocess, sys, time
from collections import Counter, defaultdict

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(1, f"{HERE}/../titles")
import collect, words as T  # noqa: E402
from build import Embedder, unit  # noqa: E402  (titles/build.py)

MOST = {"artist": 20_000, "album": 20_000}
SKIP = re.compile(r"^(various artists|unknown artist|\[)", re.I)


def by_hand():
    out = {}
    for line in open(f"{HERE}/descriptions.txt"):
        title, _, words = line.strip().partition("|")
        if words:
            out[title] = [w.strip().lower() for w in words.split(",") if w.strip()]
    return out


def main(work, model, out):
    pages, text = json.load(open(f"{work}/pages.json")), collect.texts(work)
    about = {k: json.load(open(f"{work}/about_{k}.json")) for k in collect.KINDS}
    hand = by_hand()
    # A line there names a page, or an artist whose page is called something longer ("Nirvana (band)").
    for t, o in pages.items():
        if o["kind"] == "artist" and t not in hand:
            name = re.sub(r" \(.*\)$", "", t)
            if name in hand and name not in pages:
                hand[t] = hand.pop(name)
    lost = [t for t in hand if t not in text]
    if lost:
        print(len(lost), "descriptions fit no page:", lost)
    tagger = T.Tagger(text.values())

    # An artist's decades: those of their albums, and for a band the one it began in.
    made = defaultdict(Counter)
    for x in about["album"].values():
        if x["artist"] and x["date"] and x["date"][:4].isdigit() and x["type"] == "Album":
            made[x["artist"]][int(x["date"][:4]) // 10 * 10] += 1

    chosen, count = [], Counter()
    for t, o in sorted(pages.items(), key=lambda p: -p[1]["heard"]):
        kind, x, a = o["kind"], text.get(t), about[o["kind"]].get(o["id"])
        if not x or not a or count[kind] == MOST[kind] or SKIP.search(a["name"] or "["):
            continue
        album = kind == "album"
        if album and (not a["artist"] or a["type"] not in ("Album", "EP")):
            continue
        g = tagger.genres(x)
        if not g and t not in hand:
            continue
        year = int(a["date"][:4]) if album and a["date"] and a["date"][:4].isdigit() else 0
        if album:
            decades = [year // 10 * 10] if year else []
        else:
            decades = [d for d, _ in made[o["id"]].most_common(3)]
            if a["type"] == "Group" and a["from"] and not decades:
                decades = [a["from"] // 10 * 10]
        by = a if not album else about["artist"].get(a["artist"], {})
        g2 = T.tags(g, x, by, hand.get(t, []), [f"{d}s" for d in decades])
        count[kind] += 1
        chosen.append(dict(id=o["id"], album=album, name=a["name"], year=year, heard=o["heard"], tags=g2, genres=len(g), page=t, hand=t in hand,
                           artist=a["artist"] if album else "", by=a["by"] if album else ""))
    for c in chosen:
        c["popularity"] = 0
    for album in (False, True):
        some = [c for c in chosen if c["album"] == album]
        low, top = math.log(some[-1]["heard"]), math.log(some[0]["heard"])
        for c in some:
            c["popularity"] = round((math.log(c["heard"]) - low) / (top - low), 4)
    often = Counter(g for c in chosen for g in c["tags"])
    own = {g for h in hand.values() for g in h}
    for c in chosen:
        first = c["tags"][: c["genres"]]
        c["tags"] = [g for g in c["tags"] if often[g] > 2 or g in own]
        c["genres"] = sum(g in first for g in c["tags"][: c["genres"]])
    chosen.sort(key=lambda c: -c["popularity"])
    vocabulary = sorted({g for c in chosen for g in c["tags"]})
    print(dict(count), len(vocabulary), "tags,", sum(c["page"] in hand for c in chosen), "described by hand", flush=True)

    embed = Embedder(model, f"{work}/embedded.npz")
    tag_vectors = embed(vocabulary)
    # "acoustic" alone could be anything: the tags together say what it sounds like.
    sound = embed([", ".join(t for t in c["tags"] if not re.fullmatch(r"\d{4}s", t))[:400] + " music" for c in chosen])
    story = embed([(text[c["page"]]["m"] or text[c["page"]]["l"])[:900] for c in chosen])
    v = unit(1.5 * unit(sound) + unit(story))
    mean = v.mean(0)

    tmp = os.path.abspath(f"{work}/pack")
    os.makedirs(tmp, exist_ok=True)
    json.dump({"version": int(time.strftime("%Y%m%d", time.gmtime())), "tags": vocabulary, "list": chosen}, open(f"{tmp}/tunes.json", "w"))
    np.concatenate([mean[None], tag_vectors, v]).astype("<f4").tofile(f"{tmp}/vectors.f32")
    subprocess.run(["cargo", "run", "--release", "--quiet", "--example", "pack_tunes", "--", f"{tmp}/tunes.json", f"{tmp}/vectors.f32", os.path.abspath(out)],
                   cwd=f"{HERE}/../core", check=True)
    print(out, os.path.getsize(out), "bytes")


if __name__ == "__main__":
    main(*sys.argv[1:4])
