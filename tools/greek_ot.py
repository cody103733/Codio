"""Makes lxx/<book>/<chapter>.json: the Greek Old Testament beside each Old Testament verse.
   python3 greek_ot.py DATA GREEK_DIR ENGLISH_TSV OUT
   GREEK_DIR: Brenton's Greek text (public domain), the *_src.tex files of
     github.com/mrgreekgeek/Brenton-LXX-Latex-print-project (CC0).
   ENGLISH_TSV: Brenton's English, updated by Adam Boyd (CC0), data/output/verses.tsv of
     github.com/curran-gehring/modern-brenton-septuagint.
   The Greek Bible numbers and orders some chapters differently. Each verse is therefore matched
   by comparing the English of both with the Berean Standard Bible, not by its number.
   Output: {verse: [greek_place, greek, english]}; the place is given only when it differs."""
import sys, re, os, json, glob, collections
from versematch import brenton, match
DATA, GRC, ENG, OUT = sys.argv[1:5]
B = "GEN EXO LEV NUM DEU JOS JDG RUT 1SA 2SA 1KI 2KI 1CH 2CH EZR NEH EST JOB PSA PRO ECC SNG ISA JER LAM EZK DAN HOS JOL AMO OBA JON MIC NAM HAB ZEP HAG ZEC MAL".split()
SRC = {"NEH": "EZR", "EST": "ESG", "DAN": "DAG"}
greek, english = brenton(GRC, ENG)
# too short to match by their words; the Greek of Exodus also has them in another order
FIXED = {("EXO", 20, 13): "20:15", ("EXO", 20, 14): "20:13", ("EXO", 20, 15): "20:14", ("DEU", 5, 17): "5:17", ("DEU", 5, 18): "5:18", ("DEU", 5, 19): "5:19"}
stats = collections.Counter()
for n, b in enumerate(B, 1):
    src = SRC.get(b, b); G, E = greek[src], english[src]
    keys = list(E); num = lambda k: (int(k.split(":")[0]), int(re.match(r"\d+", k.split(":")[1])[0]))
    ours = {}
    for p in glob.glob(f"{DATA}/bsb/{n}/*.json"):
        c = int(os.path.basename(p)[:-5])
        for v, ks in json.load(open(p, encoding="utf-8")).items():
            if int(v): ours[c, int(v)] = " ".join(k[0] for k in ks)
    pos = {k: i for i, k in enumerate(keys)}; order, got = match(ours, keys, [E[k] for k in keys], 10 if b == "NEH" else 0); out = collections.defaultdict(dict)
    for ref, i in zip(order, got):
        if (b, *ref) in FIXED: i = pos[FIXED[(b, *ref)]]
        if i is None: stats["none"] += 1; continue
        k = keys[i]; g = G.get(k) or G.get(re.sub(r"[a-z]+$", "", k)) or ""
        plain = f"{ref[0]}:{ref[1]}"; stats["moved" if k != plain else "same"] += 1; stats["nogreek"] += not g
        out[ref[0]][ref[1]] = ["" if k == plain and src == b else k, g, E[k]]
    os.makedirs(f"{OUT}/lxx/{n}", exist_ok=True)
    for c, vs in out.items(): json.dump(vs, open(f"{OUT}/lxx/{n}/{c}.json", "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
print(dict(stats))
