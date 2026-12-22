"""python3 words/check.py <folder with conc/*.json>: how many wordings have a reason."""
import glob, json, os, re, sys
here = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(here, "..", "tools"))
import words
E = words.load(here)
d = {}
for f in glob.glob(sys.argv[1] + "/*.json"):
    d.update(json.load(open(f)))
for L in "GH":
    tot = sum(v["n"] for k, v in d.items() if k[0] == L)
    print(L, sum(k[0] == L for k in E), "words,", round(sum(d[k]["n"] for k in E if k[0] == L and k in d) / tot, 3), "of all uses")
n = hit = 0
miss = []
for k, e in E.items():
    for r in d.get(k, {"r": []})["r"]:
        n += r[1]
        if any(re.search(p, r[0], re.I) for p, _ in e["w"]):
            hit += r[1]
        else:
            miss.append((r[1], k, r[0]))
miss.sort(reverse=True)
print("wordings with a reason:", round(hit / n, 4))
print(" | ".join(f"{k} {w} {c}" for c, k, w in miss[:int(sys.argv[2]) if len(sys.argv) > 2 else 60]))
