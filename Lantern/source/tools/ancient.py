"""Makes data/ancient.zip: the Greek Old Testament word by word, the Latin Vulgate, and how Greek and Hebrew words meet.
   python3 tools/ancient.py DATA GREEK_DIR ENGLISH_TSV SWETE_DIR VULGATE_DIR OUT.zip
   DATA: the unpacked data zips. GREEK_DIR and ENGLISH_TSV: as in greek_ot.py.
   SWETE_DIR: data/morph-morpheus of github.com/QuantForgeSoftware/lxx (CC BY-SA 4.0), Swete's edition analyzed by Morpheus.
   VULGATE_DIR: old_testament.json and new_testament.json of github.com/mborders/vulgata (Clementine Vulgate and Douay-Rheims).
   Brenton's text has no word tags. Each word gets the tag of the same form in the New Testament (STEPBible) or in Swete.
   Output:
     lxx.json                [[code, name, [chapter, ...]], ...]
     greek/<code>/<c>.json   [[verse, english, [[word, lexicon code, grammar], ...]], ...]
     vulgate.json            [[book, name, [verses in each chapter]], ...]; books above 66 are not in our Bibles
     latin/<book>/<c>.json   {verse: [latin, english]}, in the numbers of the Vulgate
     latinmap.json           {book: {"c:v": "c:v"}}: our verse to the Vulgate's, where they differ
     meet/<shard>.json       {code: [uses in the Greek Old Testament, [[code of the other language, times], ...], [places]]}"""
import collections, glob, json, os, re, sys, unicodedata, zipfile
from versematch import brenton, match
DATA, GRC, ENG, SWETE, VUL, OUT = sys.argv[1:7]
load = lambda p: json.load(open(p, encoding="utf-8"))
greek, english = brenton(GRC, ENG); gloss = load(f"{DATA}/gloss.json"); books = load(f"{DATA}/books.json")
MARKS = {"\u0301", "\u0342", "\u0314", "\u0313", "\u0308", "\u0345"}
def key(w, bare=False):
    """A Greek form for comparing: small letters, grave as acute, without the second accent that a small word leaves behind."""
    d = unicodedata.normalize("NFD", w.lower().replace("ʼ", "").replace("᾿", "").replace("’", "").replace("'", "")).replace("\u0300", "\u0301").replace("ς", "σ")
    out, seen = "", False
    for ch in d:
        if unicodedata.combining(ch):
            if bare or ch not in MARKS: continue
            if ch in "\u0301\u0342":
                if seen: continue
                seen = True
        elif not ch.isalpha(): continue
        out += ch
    return out
plain = lambda s: re.sub(r"^([GH])0*(\d+).*", r"\1\2", s)
number = lambda s: int(re.match(r"[GH](\d+)", s)[1])

# ---------- what each Greek form is
nt, ntlemma, bare = collections.defaultdict(collections.Counter), {}, collections.defaultdict(collections.Counter)
for p in glob.glob(f"{DATA}/orig/*/*.json"):
    if int(p.split(os.sep)[-2]) < 40: continue
    for ws in load(p).values():
        for w in ws:
            s = plain(w["s"]); m = re.sub(r"-(?:[TLPAGX]+|ATT|ABB|HEB|ARAM|LI|NUI)$", "", w["m"]) if w["m"][:1] in "NA" else w["m"]
            if s in gloss: nt[key(w["t"])][s, m] += 1
bylemma = {}
for s, g in sorted(gloss.items(), key=lambda x: number(x[0])):
    if s[0] == "G" and re.fullmatch(r"G\d+", s):
        for part in re.split(r"[,/]", g[0]): bylemma.setdefault(key(part), s)
POS = {"N-": "N", "A-": "A", "RA": "T", "RD": "D", "RI": "I", "RP": "P", "RR": "R", "V-": "V", "C-": "CONJ", "D-": "ADV", "I-": "INJ", "P-": "PREP", "X-": "PRT", "NP": "N"}
def morph(pos, p):
    """MorphGNT's codes as Robinson's, which the rest of Lantern reads."""
    t = POS[pos]; per, ten, voi, moo, cas, num, gen, deg = [x if x != "-" else "" for x in p]
    if t == "V":
        if not (ten and voi and moo): return "V"
        moo = {"D": "M"}.get(moo, moo); ten = {"X": "R", "Y": "L"}.get(ten, ten)
        return f"V-{ten}{voi}{moo}" + (f"-{cas}{num}{gen}" if moo == "P" and cas else f"-{per}{num}" if per and num else "")
    if cas and num: return f"{t}-{cas}{num}{gen}" + (f"-{deg}" if deg and t == "A" else "")
    return t
swete, names = collections.defaultdict(collections.Counter), set()
rows = [l.split() for p in sorted(glob.glob(f"{SWETE}/*.txt")) for l in open(p, encoding="utf-8")]
votes = collections.defaultdict(collections.Counter)
for r in rows:
    if len(r) >= 9 and r[8] == "morpheus":
        k = key(r[4]); swete[k][r[6], morph(r[1], r[2])] += 1
        for (s, _), n in nt.get(k, {}).items(): votes[r[6]][s] += 1
lemma = {}
for l in {l for c in swete.values() for l, _ in c}:
    top = votes[l].most_common(1); direct = bylemma.get(key(l))
    if top and top[0][1] >= .6 * sum(votes[l].values()) and not (direct and votes[l][direct] >= .3 * sum(votes[l].values())): lemma[l] = top[0][0]
    elif direct: lemma[l] = direct
for k in nt: bare[key(k, True)][max(nt[k].items(), key=lambda x: x[1])[0]] += sum(nt[k].values())
for k in swete:
    (l, m), n = swete[k].most_common(1)[0]
    if l in lemma: bare[key(k, True)][lemma[l], m] += n
stats = collections.Counter(); unknown = collections.Counter()
def tag(w, again=False):
    k = key(w)
    if not k: return None
    if k in nt: stats["nt"] += 1; return nt[k].most_common(1)[0][0]
    for (l, m), _ in swete.get(k, collections.Counter()).most_common(3):
        if l in lemma: stats["swete"] += 1; return lemma[l], m
    if not again and k[-1] in "ει": # an n that some editions add before a vowel
        t = tag(w.rstrip(",.;·:!’᾿") + "ν", True)
        if t[0]: return t
    if k in bylemma: stats["lemma"] += 1; return bylemma[k], ""
    b = bare.get(key(k, True))
    if b: stats["bare"] += 1; return b.most_common(1)[0][0]
    if again: return "", ""
    stats["none"] += 1; unknown[w] += 1; return ("", swete[k].most_common(1)[0][0][1] if k in swete else "")

files = {}; tagged = {}
# ---------- the Greek Old Testament
ORDER = [("GEN", "Genesis"), ("EXO", "Exodus"), ("LEV", "Leviticus"), ("NUM", "Numbers"), ("DEU", "Deuteronomy"), ("JOS", "Joshua"), ("JDG", "Judges"), ("RUT", "Ruth"), ("1SA", "1 Samuel (1 Kingdoms)"), ("2SA", "2 Samuel (2 Kingdoms)"), ("1KI", "1 Kings (3 Kingdoms)"), ("2KI", "2 Kings (4 Kingdoms)"), ("1CH", "1 Chronicles"), ("2CH", "2 Chronicles"), ("1ES", "1 Esdras"), ("EZR", "Ezra and Nehemiah"), ("TOB", "Tobit"), ("JDT", "Judith"), ("ESG", "Esther, with the Greek additions"), ("1MA", "1 Maccabees"), ("2MA", "2 Maccabees"), ("3MA", "3 Maccabees"), ("4MA", "4 Maccabees"), ("JOB", "Job"), ("PSA", "Psalms"), ("MAN", "Prayer of Manasseh"), ("PRO", "Proverbs"), ("ECC", "Ecclesiastes"), ("SNG", "Song of Solomon"), ("WIS", "Wisdom of Solomon"), ("SIR", "Sirach"), ("ISA", "Isaiah"), ("JER", "Jeremiah"), ("BAR", "Baruch"), ("LAM", "Lamentations"), ("LJE", "Letter of Jeremiah"), ("EZK", "Ezekiel"), ("DAG", "Daniel"), ("SUS", "Susanna"), ("BEL", "Bel and the Dragon"), ("HOS", "Hosea"), ("JOL", "Joel"), ("AMO", "Amos"), ("OBA", "Obadiah"), ("JON", "Jonah"), ("MIC", "Micah"), ("NAM", "Nahum"), ("HAB", "Habakkuk"), ("ZEP", "Zephaniah"), ("HAG", "Haggai"), ("ZEC", "Zechariah"), ("MAL", "Malachi")]
index, uses = [], collections.defaultdict(list)
def words(g):
    out = []
    for w in re.sub(r"\s+([,.;·:!’᾿])", r"\1", g).split():
        t = tag(w)
        if t is None:
            if out: out[-1][0] += w
            continue
        out.append([w, *t])
    return out
for code, name in ORDER:
    by = collections.defaultdict(list)
    for k in {**{k: 1 for k in english[code]}, **{k: 1 for k in greek[code]}}:
        g = greek[code].get(k) or (greek[code].get(re.sub(r"[a-z]+$", "", k)) if k not in greek[code] and re.search(r"[a-z]$", k) and re.sub(r"[a-z]+$", "", k) not in english[code] else "") or ""
        c, v = k.split(":"); ws = words(g); tagged[code, k] = ws; by[int(c)].append([v, english[code].get(k, ""), ws])
        for s in {w[1] for w in ws if w[1]}: uses[s].append(f"{code} {k}")
    num = lambda x: (int(re.match(r"\d+", x[0])[0]), x[0])
    for c, vs in by.items(): files[f"greek/{code}/{c}.json"] = sorted(vs, key=num)
    index.append([code, name, sorted(by)])
files["lxx.json"] = index; files["ancient.json"] = {"made": 1}
total = sum(v for k, v in stats.items()); print("Greek words", total, {k: round(v / total, 4) for k, v in stats.items()}, unknown.most_common(12))

# ---------- the Vulgate
VBOOKS = [*range(1, 17), 67, 68, *range(17, 23), 69, 70, 23, 24, 25, 71, *range(26, 40), 72, 73, *range(40, 67)]
MORE = {67: "Tobit", 68: "Judith", 69: "Wisdom", 70: "Sirach", 71: "Baruch", 72: "1 Maccabees", 73: "2 Maccabees"}
vul = load(f"{VUL}/old_testament.json") + load(f"{VUL}/new_testament.json"); assert len(vul) == len(VBOOKS) == 73
tidy = lambda t: re.sub(r"\s+([,.;:!?])", r"\1", re.sub(r"\s+", " ", t or "")).strip()
vindex, moved, lost = [], {}, collections.Counter()
for n, b in zip(VBOOKS, vul):
    keys, texts, sizes = [], [], []
    for c in b["chapters"]:
        out = {str(v["verseNumber"]): [tidy(v.get("textLatin")), tidy(v.get("text"))] for v in c["verses"]}
        files[f"latin/{n}/{c['chapterNumber']}.json"] = out; sizes.append(max(map(int, out)))
        for v, (_, e) in out.items(): keys.append(f"{c['chapterNumber']}:{v}"); texts.append(e)
    vindex.append([n, MORE.get(n) or books[n - 1]["name"], sizes])
    if n > 66: continue
    ours = {}
    for p in glob.glob(f"{DATA}/bsb/{n}/*.json"):
        for v, ks in load(p).items():
            if int(v): ours[int(os.path.basename(p)[:-5]), int(v)] = " ".join(k[0] for k in ks)
    order, got = match(ours, keys, texts); m = {}
    for (c, v), i in zip(order, got):
        k = keys[i] if i is not None else ""
        if k != f"{c}:{v}": m[f"{c}:{v}"] = k
        lost["none" if i is None else "moved" if k != f"{c}:{v}" else "same"] += 1
    if m: moved[n] = m
files["vulgate.json"] = sorted(vindex); files["latinmap.json"] = moved
print("Vulgate", dict(lost))

# ---------- how Greek and Hebrew words meet: IBM's first model of translation, run in both directions over the verses
HEB = "GEN EXO LEV NUM DEU JOS JDG RUT 1SA 2SA 1KI 2KI 1CH 2CH EZR NEH EST JOB PSA PRO ECC SNG ISA JER LAM EZK DAN HOS JOL AMO OBA JON MIC NAM HAB ZEP HAG ZEC MAL".split(); SRC = {"NEH": "EZR", "EST": "ESG", "DAN": "DAG"}
pairs, places = [], collections.defaultdict(list)
for n, b in enumerate(HEB, 1):
    for p in glob.glob(f"{DATA}/orig/{n}/*.json"):
        c = int(os.path.basename(p)[:-5]); lx = load(f"{DATA}/lxx/{n}/{c}.json") if os.path.exists(f"{DATA}/lxx/{n}/{c}.json") else {}
        for v, ws in load(p).items():
            if v not in lx: continue
            g = tagged.get((SRC.get(b, b), lx[v][0] or f"{c}:{v}")) or []
            h = [x for x in (plain(w["s"]) for w in ws) if x in gloss]; g = [w[1] for w in g if w[1]]
            if h and g: pairs.append((h, g))
def learn(pairs):
    """t[target][source]: the chance that source is put as target."""
    t = None
    for _ in range(6):
        c, n = collections.defaultdict(lambda: collections.defaultdict(float)), collections.defaultdict(float)
        for a, b in pairs:
            a = a + [""]
            for y in b:
                row = t.get(y) if t else None; w = [row.get(x, 1e-9) for x in a] if row else [1] * len(a); s = sum(w)
                for x, z in zip(a, w): c[y][x] += z / s; n[x] += z / s
        t = {y: {x: z / n[x] for x, z in r.items() if z / n[x] > 1e-6} for y, r in c.items()}
    return t
toG, toH = learn(pairs), learn([(g, h) for h, g in pairs]); meet = collections.defaultdict(collections.Counter)
for h, g in pairs:
    best = lambda t, a, y: max(range(len(a)), key=lambda i: t.get(y, {}).get(a[i], 0))
    gh = [best(toG, h, y) for y in g]; hg = [best(toH, g, x) for x in h]
    for j, i in enumerate(gh):
        if hg[i] == j: meet[g[j]][h[i]] += 1; meet[h[i]][g[j]] += 1
shards = collections.defaultdict(dict)
for s, m in meet.items():
    top = [[x, n] for x, n in m.most_common(8) if n > 1 or len(m) == 1 or m.total() < 6]
    shards[s[0] + str(number(s) // 100)][s] = [len(uses[s]) if s[0] == "G" else m.total(), top, uses[s][:400] if s[0] == "G" else []]
for s in uses:
    if s not in meet: shards["G" + str(number(s) // 100)][s] = [len(uses[s]), [], uses[s][:400]]
for k, v in shards.items(): files[f"meet/{k}.json"] = v
for s in ("G26", "G1343", "G2962", "G5484", "H2617", "H7225", "H1285"):
    if s in gloss or s in meet: print(s, gloss.get(s), [(gloss.get(x, [x])[0], n) for x, n in meet[s].most_common(6)])
with zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for n in sorted(files):
        i = zipfile.ZipInfo(n, (2026, 12, 23, 0, 0, 0)); i.compress_type = zipfile.ZIP_DEFLATED
        z.writestr(i, json.dumps(files[n], ensure_ascii=False, separators=(",", ":")), compresslevel=9)
print(len(files), "files", os.path.getsize(OUT))
