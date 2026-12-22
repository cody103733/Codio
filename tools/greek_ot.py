"""Makes lxx/<book>/<chapter>.json: the Greek Old Testament beside each Old Testament verse.
   python3 greek_ot.py DATA GREEK_DIR ENGLISH_TSV OUT
   GREEK_DIR: Brenton's Greek text (public domain), the *_src.tex files of
     github.com/mrgreekgeek/Brenton-LXX-Latex-print-project (CC0).
   ENGLISH_TSV: Brenton's English, updated by Adam Boyd (CC0), data/output/verses.tsv of
     github.com/curran-gehring/modern-brenton-septuagint.
   The Greek Bible numbers and orders some chapters differently. Each verse is therefore matched
   by comparing the English of both with the Berean Standard Bible, not by its number.
   Output: {verse: [greek_place, greek, english]}; the place is given only when it differs."""
import sys, re, os, json, math, glob, collections, unicodedata
DATA, GRC, ENG, OUT = sys.argv[1:5]
B = "GEN EXO LEV NUM DEU JOS JDG RUT 1SA 2SA 1KI 2KI 1CH 2CH EZR NEH EST JOB PSA PRO ECC SNG ISA JER LAM EZK DAN HOS JOL AMO OBA JON MIC NAM HAB ZEP HAG ZEC MAL".split()
SRC = {"NEH": "EZR", "EST": "ESG", "DAN": "DAG"}
greek = collections.defaultdict(dict)
for p in glob.glob(f"{GRC}/*_src.tex"):
    b = os.path.basename(p)[:3]; c = 0
    t = open(p, encoding="utf-8-sig").read()
    t = re.sub(r"\\(?:ChapOne|PsalmChap|Chap|ChapNum)\{(\d+)\}", r"@C\1@", t.replace("\\OneChap", "\\ChapOne{1}")); t = re.sub(r"\\(?:VerseOne|VS)\{([\da-z]+)[^}]*\}", r"@V\1@", t)
    t = re.sub(r"\\(?:NormalFont|ShortTitle\{[^}]*\})|\{\\(?:MT|MS|SH)[^}]*\\par \}|\\f(?:oot\w*)?\{[^{}]*\}", " ", t); t = re.sub(r"\\\w+\*?|[{}~]", " ", t)
    parts = re.split(r"@([CV][\da-z]+)@", t); v = ""
    for k, s in zip(parts[1::2], parts[2::2]):
        if k[0] == "C": c = int(k[1:]); continue
        s = re.sub(r"\s+", " ", s).strip()
        if s: greek[b][f"{c}:{k[1:]}"] = s
english = collections.defaultdict(dict)
for l in open(ENG, encoding="utf-8"):
    r, _, s = l.rstrip("\n").partition("\t"); b, p = r.split(" ", 1); english[b][p] = s.strip()
STOP = set("the and of to a in that he it is was for his with they be him them i you not from on as shall will my your their all have this which are by were but had who me at out there her when up so into or an has if we she our its then what".split())
def stem(w):
    for s in ("ing", "ed", "es", "s"):
        if w.endswith(s) and len(w) - len(s) > 2: return w[:-len(s)]
    return w
bag = lambda s: collections.Counter(stem(w) for w in re.findall(r"[a-z]+", s.lower().replace("’s", "").replace("'s", "")) if w not in STOP)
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
            if int(v): ours[c, int(v)] = bag(" ".join(k[0] for k in ks))
    theirs = [bag(E[k]) for k in keys]
    df = collections.Counter(w for x in list(ours.values()) + theirs for w in x); N = len(ours) + len(theirs)
    idf = {w: math.log(1 + N / d) for w, d in df.items()}
    norm = lambda x: math.sqrt(sum((c * idf[w]) ** 2 for w, c in x.items())) or 1
    tn = [norm(x) for x in theirs]; inv = collections.defaultdict(list)
    for i, x in enumerate(theirs):
        for w, c in x.items(): inv[w].append((i, c))
    pos = {k: i for i, k in enumerate(keys)}; order = sorted(ours); cand = []
    for ref in order:
        s = collections.Counter(); x = ours[ref]; xn = norm(x)
        for w, c in x.items():
            for i, d in inv[w]: s[i] += c * d * idf[w] ** 2
        top = {i: v / xn / tn[i] for i, v in s.most_common(12)}
        shift = 10 if b == "NEH" else 0
        for dc in (-1, 0):
            for dv in (-1, 0, 1):
                k = f"{ref[0] + shift + dc}:{ref[1] + dv}"
                if k in pos: top.setdefault(pos[k], s[pos[k]] / xn / tn[pos[k]])
        same = pos.get(f"{ref[0] + shift}:{ref[1]}")
        cand.append([(None, .12)] + [(i, v + (.1 if i == same else 0)) for i, v in top.items()])
    # the best path keeps neighbouring verses together; None is a verse the Greek lacks
    prev = {(None, None): (0, None)}; trail = []
    for cs in cand:
        cur = {}; best_any = max(prev.items(), key=lambda z: z[1][0])
        for i, v in cs:
            opts = [(best_any[1][0] - .45, best_any[0])]
            for st, (sc, _) in prev.items():
                last = st[1]
                if i is None: opts.append((sc, st))
                elif last is None: opts.append((sc, st))
                else:
                    d = i - last
                    if d == 1: opts.append((sc + .12, st))
                    elif d == 0: opts.append((sc - .08, st))
                    elif 1 < d <= 4: opts.append((sc - .05 * d, st))
            sc, st = max(opts, key=lambda z: z[0]); last = i if i is not None else st[1]
            if (i, last) not in cur or cur[i, last][0] < sc + v: cur[i, last] = (sc + v, st)
        trail.append(cur); prev = cur
    st = max(prev.items(), key=lambda z: z[1][0])[0]; got = []
    for cur in reversed(trail): got.append(st[0]); st = cur[st][1]
    got.reverse(); out = collections.defaultdict(dict)
    for ref, i in zip(order, got):
        if (b, *ref) in FIXED: i = pos[FIXED[(b, *ref)]]
        if i is None: stats["none"] += 1; continue
        k = keys[i]; g = G.get(k) or G.get(re.sub(r"[a-z]+$", "", k)) or ""
        plain = f"{ref[0]}:{ref[1]}"; stats["moved" if k != plain else "same"] += 1; stats["nogreek"] += not g
        out[ref[0]][ref[1]] = ["" if k == plain and src == b else k, g, E[k]]
    os.makedirs(f"{OUT}/lxx/{n}", exist_ok=True)
    for c, vs in out.items(): json.dump(vs, open(f"{OUT}/lxx/{n}/{c}.json", "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
print(dict(stats))
