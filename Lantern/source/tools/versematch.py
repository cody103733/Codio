"""Finds which verse of another Bible stands for each verse of ours, when the two number or order verses differently.
   The English of both is compared, and neighbouring verses are kept together."""
import collections, glob, math, os, re
STOP = set("the and of to a in that he it is was for his with they be him them i you not from on as shall will my your their all have this which are by were but had who me at out there her when up so into or an has if we she our its then what".split())
def stem(w):
    for s in ("ing", "ed", "es", "s"):
        if w.endswith(s) and len(w) - len(s) > 2: return w[:-len(s)]
    return w
bag = lambda s: collections.Counter(stem(w) for w in re.findall(r"[a-z]+", s.lower().replace("’s", "").replace("'s", "")) if w not in STOP)
def match(ours, keys, texts, shift=0):
    """ours: {(chapter, verse): text}. keys: "chapter:verse" of the other Bible, with its texts in the same order.
       Gives the verses of ours in order and, for each, the index of the other verse, or None."""
    ours = {k: bag(t) for k, t in ours.items()}; theirs = [bag(t) for t in texts]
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
    got.reverse(); return order, got
def brenton(GRC, ENG):
    """Brenton's Greek and the English of it: {book: {"chapter:verse": text}}, in the numbers of the Greek Bible."""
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
    return greek, english
