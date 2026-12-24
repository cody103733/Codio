"""Builds data/core.zip from the open source texts. Usage:
   python3 -I build_data.py STEP_DIR BSB_DIR XREF_TSV PLAINTEXT_DIR OUT_DIR"""
import sys, re, glob, json, zipfile, collections, difflib
STEP, BSB, XREF, TXT, OUT = sys.argv[1:6]
BOOKS = "GEN EXO LEV NUM DEU JOS JDG RUT 1SA 2SA 1KI 2KI 1CH 2CH EZR NEH EST JOB PSA PRO ECC SNG ISA JER LAM EZK DAN HOS JOL AMO OBA JON MIC NAM HAB ZEP HAG ZEC MAL MAT MRK LUK JHN ACT ROM 1CO 2CO GAL EPH PHP COL 1TH 2TH 1TI 2TI TIT PHM HEB JAS 1PE 2PE 1JN 2JN 3JN JUD REV".split()
OSIS = "Gen Exod Lev Num Deut Josh Judg Ruth 1Sam 2Sam 1Kgs 2Kgs 1Chr 2Chr Ezra Neh Esth Job Ps Prov Eccl Song Isa Jer Lam Ezek Dan Hos Joel Amos Obad Jonah Mic Nah Hab Zeph Hag Zech Mal Matt Mark Luke John Acts Rom 1Cor 2Cor Gal Eph Phil Col 1Thess 2Thess 1Tim 2Tim Titus Phlm Heb Jas 1Pet 2Pet 1John 2John 3John Jude Rev".split()
NAMES = "Genesis|Exodus|Leviticus|Numbers|Deuteronomy|Joshua|Judges|Ruth|1 Samuel|2 Samuel|1 Kings|2 Kings|1 Chronicles|2 Chronicles|Ezra|Nehemiah|Esther|Job|Psalms|Proverbs|Ecclesiastes|Song of Solomon|Isaiah|Jeremiah|Lamentations|Ezekiel|Daniel|Hosea|Joel|Amos|Obadiah|Jonah|Micah|Nahum|Habakkuk|Zephaniah|Haggai|Zechariah|Malachi|Matthew|Mark|Luke|John|Acts|Romans|1 Corinthians|2 Corinthians|Galatians|Ephesians|Philippians|Colossians|1 Thessalonians|2 Thessalonians|1 Timothy|2 Timothy|Titus|Philemon|Hebrews|James|1 Peter|2 Peter|1 John|2 John|3 John|Jude|Revelation".split("|")
IDX = {b: i + 1 for i, b in enumerate(BOOKS)}
IDX.update({o.upper(): i + 1 for i, o in enumerate(OSIS)})
vid = lambda b, c, v: b * 1000000 + c * 1000 + v
def bookno(s): return IDX[s.upper()]
packs = {}
def pack(name):
    top = name.split("/")[0]
    p = "original" if top == "orig" else "bibles" if top in ("tags", "bsb", "KJV", "ASV", "YLT") else "reference"
    if p not in packs: packs[p] = zipfile.ZipFile(f"{OUT}/{p}.zip", "w", zipfile.ZIP_DEFLATED, compresslevel=9)
    return packs[p]
def put(name, obj): pack(name).writestr(name, json.dumps(obj, ensure_ascii=False, separators=(",", ":")))
def simple(s):
    m = re.match(r"([HG])0*(\d+)", s); return m and m[1] + m[2]
clean = lambda s: re.sub(r"\s+", " ", s).strip()

# ---------- original texts
orig = collections.defaultdict(list); alts = {}; morphs = set()
for f in sorted(glob.glob(STEP + "/Translators*NT/TAHOT*")):
    for line in open(f, encoding="utf-8-sig"):
        m = re.match(r"(\w+)\.(\d+)\.(\d+)(?:\([^)]*\)|\[[^\]]*\]|\{[^}]*\})*#(\d+)=(\S+)\t", line)
        if not m: continue
        c = line.rstrip("\n").split("\t")
        typ = m[5]
        text = c[1]; codes = c[4]
        main = re.findall(r"\{(H\d+\w?)\}", codes)
        if not main: main = [x for x in re.findall(r"H\d+\w?", codes) if not x.startswith("H90")] or re.findall(r"H\d+\w?", codes)
        if not main: continue
        exp = c[11] if len(c) > 11 else ""
        sub = re.search(r"\{%s=([^=}]*)=([^}]*)\}" % main[0], exp)
        lemma, sense = (sub[1], sub[2]) if sub else ("", "")
        # pieces: prefix / stem / suffix, each with its own code and gloss
        tx = re.sub(r"\\.*$", "", text).split("/"); cd = re.sub(r"\\.*$", "", codes).split("/"); gl = c[3].split("/")
        parts = []
        if len(tx) > 1 and len(tx) == len(cd):
            for i in range(len(tx)): parts.append([tx[i], cd[i].strip("{}"), clean(gl[i]) if i < len(gl) else ""])
        text = re.sub(r"[/\\]", "", text)
        w = {"t": text, "x": c[2].replace("/", ""), "g": clean(c[3].replace("/", " ")), "s": main[0], "m": c[5], "l": lemma, "c": sense}
        if len(main) > 1: w["s2"] = main[1:]
        if parts: w["p"] = parts
        if typ[0] == "X": w["e"] = 2
        for seg_i, seg in enumerate(c[5].split("/")):
            morphs.add(seg if seg_i == 0 else c[5][0] + seg)
        k = vid(bookno(m[1]), int(m[2]), int(m[3]))
        alts[(k, len(orig[k]))] = {simple(x) for x in re.findall(r"H\d+", codes + " " + c[8] + " " + c[9]) if not x.startswith("H90")} | ({"H4480"} if "H9006" in codes else set()) | ({"H7945"} if "H9007" in codes else set())
        orig[k].append(w)
for f in sorted(glob.glob(STEP + "/Translators*NT/TAGNT*")):
    for line in open(f, encoding="utf-8-sig"):
        m = re.match(r"(\w+)\.(\d+)\.(\d+)(?:\([^)]*\)|\[[^\]]*\]|\{[^}]*\})*#(\d+)=(\S+)\t", line)
        if not m: continue
        c = line.rstrip("\n").split("\t")
        g = re.match(r"(.*?)\s*\((.*)\)\s*$", c[1])
        text, tr = (g[1], g[2]) if g else (c[1], "")
        sm = [x.split("=") for x in c[3].split(" + ")]
        s, mo = sm[0][0].strip(), (sm[0][1] if len(sm[0]) > 1 else "").strip()
        lem = c[4].split("=")
        w = {"t": text, "x": tr, "g": clean(c[2]), "s": s, "m": mo, "l": lem[0].strip(), "c": clean(c[9]) if len(c) > 9 else ""}
        if len(sm) > 1: w["s2"] = [x[0].strip() for x in sm[1:]]
        for x in sm: 
            if len(x) > 1: morphs.add(x[1].strip())
        if not re.search(r"[Nn]", m[5]): w["e"] = 1
        if len(c) > 6 and c[6].strip(): w["v"] = clean(c[6])
        k = vid(bookno(m[1]), int(m[2]), int(m[3]))
        alts[(k, len(orig[k]))] = {simple(x) for x in re.findall(r"G\d+", " ".join([c[3]] + c[11:13]))}
        orig[k].append(w)
print("orig verses", len(orig), "words", sum(map(len, orig.values())))

# ---------- ESV word tags (positions only, no ESV text)
PRON = {}
for n in "1700 1691 1698 3427 3450 3165 1473 2248 2249 2254 2257".split(): PRON["G" + n] = {"G1473", "G2249"}
for n in "4671 4675 4571 5209 5210 5213 5216 4771".split(): PRON["G" + n] = {"G4771", "G5210"}
for n in "2076 1488 1526 1498 2070 2258 5600 5607 1511 1510 2071 2077 2468 5605".split(): PRON["G" + n] = {"G1510"}
for a, b in (("3708", "1492"), ("3739", "3778"), ("3778", "5124"), ("3778", "5023"), ("1492", "6063"), ("3004", "2036"), ("3004", "2046"), ("4183", "4119"), ("5613", "3739"), ("3756", "3361"), ("3956", "0537"), ("3440", "3441"), ("2046", "3004"), ("3757", "3739")):
    PRON.setdefault("G" + a.lstrip("0"), {"G" + a.lstrip("0")}).add("G" + b.lstrip("0")); PRON.setdefault("G" + b.lstrip("0"), {"G" + b.lstrip("0")}).add("G" + a.lstrip("0"))
for grp in ("2088 2063 2090 2097 428 1454", "2009 2005 3588", "1992 1931 1933 1961 2007", "3541 3602", "7534 7535"):
    for a in grp.split(): PRON["H" + a] = {"H" + x for x in grp.split()}
tags = {}; hit = miss = 0; missed = collections.Counter()
raw = open(glob.glob(STEP + "/Tagged-Bibles/TTESV*")[0], encoding="utf-8-sig").read()
for line in raw.splitlines():
    m = re.match(r"\$(\w+) (\d+):(\d+)\t(.*)", line)
    if not m: continue
    k = vid(bookno({"Song": "SNG", "Ezek": "EZK", "Joel": "JOL", "Nah": "NAM"}.get(m[1], m[1])), int(m[2]), int(m[3]))
    ot = k < 40000000; L = "H" if ot else "G"
    need = collections.Counter(L + x.lstrip("0") for x in re.findall(r"<(\d+)>", m[4]))
    words = orig.get(k, []); used = set(); out = []; prev = 0
    for t in m[4].split("\t"):
        if "=" not in t: continue
        p, s = t.split("=", 1)
        pos = []; num = None
        for q in p.split("+"):
            if not q.isdigit(): continue
            n = int(q)
            if len(q) >= 3 and not (prev < n <= prev + 8): num = n
            else: pos.append(n); prev = n
        links = []
        for sx in re.findall(r"<(\d+)>", s):
            code = L + sx.lstrip("0"); want = {code} | PRON.get(code, set())
            c1 = [i for i in range(len(words)) if i not in used and words[i].get("e", 0) == 0 and simple(words[i]["s"]) in want]
            c2 = [i for i in range(len(words)) if i not in used and alts[(k, i)] & want]
            c3 = [i for i in range(len(words)) if alts[(k, i)] & want]
            every = [i for i in range(len(words)) if words[i].get("e", 0) != 2 and simple(words[i]["s"]) in want]
            if len(every) == need[code] and len(want) == 1: c1 = [i for i in every if i not in used]
            pick = (c1 or c2 or c3 or [-1])[0]
            if pick >= 0: used.add(pick); hit += 1
            else: miss += 1; missed[code] += 1
            links.append([code, pick])
        e = [pos, links]
        if num is not None: e.append(num)
        out.append(e)
    tags[k] = out
print("ESV tags linked", hit, "unlinked", miss, "%.1f%%" % (100 * hit / (hit + miss)), missed.most_common(25))

# ---------- BSB with word links
IRR = {"gave":"give","given":"give","went":"go","gone":"go","goes":"go","came":"come","said":"say","says":"say","saw":"see","seen":"see","took":"take","taken":"take","made":"make","did":"do","done":"do","does":"do","knew":"know","known":"know","men":"man","women":"woman","children":"child","brought":"bring","spoke":"speak","spoken":"speak","told":"tell","found":"find","left":"leave","sent":"send","stood":"stand","sat":"sit","slew":"slay","slain":"slay","fell":"fall","fallen":"fall","ate":"eat","eaten":"eat","gods":"god","was":"be","were":"be","is":"be","are":"be","am":"be","been":"be","being":"be","has":"have","had":"have","having":"have","kept":"keep","built":"build","dwelt":"dwell","fled":"flee","heard":"hear","held":"hold","led":"lead","lost":"lose","meant":"mean","met":"meet","paid":"pay","rose":"rise","risen":"rise","sought":"seek","sold":"sell","struck":"strike","taught":"teach","thought":"think","understood":"understand","wrote":"write","written":"write","chose":"choose","chosen":"choose","drew":"draw","drawn":"draw","gathered":"gather","feet":"foot","lives":"life","wives":"wife","dead":"dead","began":"begin","begun":"begin","bore":"bear","born":"bear","broke":"break","broken":"break","became":"become","swore":"swear","sworn":"swear","threw":"throw","thrown":"throw","laid":"lay","lay":"lie","put":"put","brothers":"brother","brethren":"brother"}
def stem(w):
    w = w.lower().replace("’", "'"); w = re.sub(r"'s?$", "", w)
    if w in IRR: return IRR[w]
    for suf, rep, n in (("iness","y",3),("ies","y",3),("ied","y",3),("sses","ss",2),("shes","sh",2),("ches","ch",2),("xes","x",2),("ing","",4),("ed","",3),("s","",3)):
        if w.endswith(suf) and len(w) - len(suf) >= n - 0 and not w.endswith(("ss","us","is") if suf == "s" else ("eed",)):
            w = w[: len(w) - len(suf)] + rep
            if suf in ("ing", "ed") and len(w) > 2 and w[-1] == w[-2] and w[-1] not in "lsz": w = w[:-1]
            break
    return w[:-1] if w.endswith("e") and len(w) > 3 else w
STOP = set("a an the and or of to in on at by for with from his her their its my your our he she it they we you i him them us me that this these those who which whom be is are was were been am will shall would should may might can could has have had do did does not o then so but as into unto upon out up down also even now own there let one's himself themselves".split())
def norm(ph):
    ph = re.sub(r"\[[^\]]*\]", " ", ph); ph = re.sub(r"[^\w’'\- ]", " ", ph); ws = ph.split()
    a, b = 0, len(ws)
    while a < b and ws[a].lower() in STOP: a += 1
    while b > a and ws[b - 1].lower() in STOP: b -= 1
    ws = ws[a:b] if b > a else ws
    return " ".join(ws[:4])
bsb = collections.defaultdict(list); conc = collections.defaultdict(list)
rows = collections.defaultdict(list)
for f in glob.glob(BSB + "/output/base/*/*.tsv"):
    for i, line in enumerate(open(f, encoding="utf-8")):
        if i == 0: continue
        c = line.rstrip("\n").split("\t") + [""] * 3
        rows[vid(bookno(c[0]), int(c[1]), int(c[2]))].append(c)
for k, rs in rows.items():
    by = sorted(range(len(rs)), key=lambda i: float(rs[i][3] or 0))
    title = orig.get(k - 1, []) if (k % 1000 == 1 and k // 1000000 == 19) else []
    o = [(0, i, w) for i, w in enumerate(title)] + [(1, i, w) for i, w in enumerate(orig.get(k, []))]
    a = [rs[i][5] for i in by]; b = [simple(w["s"]) for _, _, w in o]
    link = {}
    for op, i1, i2, j1, j2 in difflib.SequenceMatcher(None, a, b, autojunk=False).get_opcodes():
        if op == "equal" or (op == "replace" and i2 - i1 == j2 - j1):
            for d in range(i2 - i1): link[by[i1 + d]] = o[j1 + d]
    toks = {0: [], 1: []}; cur = 0 if title else 1
    for i, c in enumerate(rs):
        tx = c[6].strip()
        if i in link: cur = link[i][0]
        blank = tx in ("-", "", "vvv", ". . .", "…")
        if c[5]: conc[c[5]].append((k, None if blank else norm(tx)))
        if blank and not c[7].strip(): continue
        toks[cur].append(["" if blank else tx.replace("[", "").replace("]", ""), c[7].strip(), c[5], link[i][1] if i in link else -1])
    if toks[0]: bsb[k - 1] = toks[0]
    bsb[k] = toks[1]
def roman():
    d = {n: i + 1 for i, n in enumerate(NAMES)}; d.update({"Psalm": 19, "Revelation of John": 66, "Song of Songs": 22})
    for i, n in enumerate(NAMES):
        for r, a in (("I ", "1 "), ("II ", "2 "), ("III ", "3 ")):
            if n.startswith(a): d[r + n[2:]] = i + 1
    return d
full = {}
for line in open(TXT + "/BSB.txt", encoding="utf-8-sig"):
    m = re.match(r"== (.+) (\d+) ==", line)
    if m: cb, cc = roman().get(m[1]), int(m[2]); continue
    m = re.match(r"(\d+)\. (.*)", line)
    if m and cb: full[vid(cb, cc, int(m[1]))] = m[2].strip()
lack = [k for k in full if k not in bsb and full[k]]
print("bsb verses", len(bsb), "text file", len(full), "filled without word links", len(lack), lack[:12])
fixed = kept = 0
for k, toks in bsb.items():
    t = full.get(k); title = bsb.get(k - 1) if k % 1000 == 1 and k // 1000000 == 19 else None
    if not t: continue
    at, new, ok = 0, [], True
    if title:  # the running text prints a psalm's title inside verse 1
        for w in title:
            for x in re.findall(r"[\w’'-]+", w[0]):
                i = t.find(x, at)
                if 0 <= i <= at + 12: at = i + len(x)
        while at < len(t) and at and t[at] in ".,;: ": at += 1
    start = at
    for w in toks:
        if not w[0]: continue
        words = re.findall(r"[\w’'-]+", w[0]); a = None; pos = at
        for x in words:
            i = t.find(x, pos)
            if i < 0 or i > pos + 8 or re.search(r"\w", t[pos:i]): ok = False; break
            if a is None: a = i
            pos = i + len(x)
        if not ok or a is None: ok = False; break
        new.append([a, pos, w]); at = pos
    if not ok or re.search(r"\w", t[at:]): kept += 1; continue
    out = []
    for i, (a, b, w) in enumerate(new):
        end = new[i + 1][0] if i + 1 < len(new) else len(t)
        gap = t[b:end]; m = re.match(r"\S*", gap); after = m[0]; before = gap[len(after):].strip() if i + 1 < len(new) else gap[len(after):].strip()
        lead = t[start:a].strip() if i == 0 else out_lead
        out_lead = before
        out.append([lead + t[a:b], after] + w[2:])
    bsb[k] = out; fixed += 1
print("BSB punctuation restored", fixed, "left as is", kept)
for k in lack: bsb[k] = [[full[k], "", "", -1]]
plain = {}
def load_plain(code):
    d = {}; b = ch = None
    names = roman(); names.update({"Psalm": 19, "Revelation of John": 66, "Song of Songs": 22})
    for r, a in (("I ", "1 "), ("II ", "2 "), ("III ", "3 ")):
        for n in NAMES:
            if n.startswith(a): names[r + n[2:]] = NAMES.index(n) + 1
    for line in open(f"{TXT}/{code}.txt", encoding="utf-8-sig"):
        m = re.match(r"== (.+) (\d+) ==", line)
        if m: b, ch = names.get(m[1]), int(m[2]); continue
        m = re.match(r"(\d+)\. (.*)", line)
        if m and b: d[vid(b, ch, int(m[1]))] = m[2].strip()
    print(code, len(d)); return d
for code in ("KJV", "ASV", "YLT"): plain[code] = load_plain(code)

# ---------- write by chapter
chapters = collections.defaultdict(lambda: collections.defaultdict(dict))
for name, src in (("orig", orig), ("tags", tags), ("bsb", bsb), *plain.items()):
    for k, v in src.items(): chapters[name][k // 1000][k % 1000] = v
for name, d in chapters.items():
    for bc, verses in d.items(): put(f"{name}/{bc // 1000}/{bc % 1000}.json", verses)
nch = [0] * 66; vc = collections.defaultdict(dict)
for k in bsb:
    b, c, v = k // 1000000, k // 1000 % 1000, k % 1000
    nch[b - 1] = max(nch[b - 1], c); vc[b][c] = max(vc[b].get(c, 0), v)
put("books.json", [{"n": i + 1, "id": BOOKS[i], "osis": OSIS[i], "name": NAMES[i], "ch": nch[i], "v": [vc[i + 1].get(c, 0) for c in range(1, nch[i] + 1)]} for i in range(66)])

# ---------- concordance + English index
eng = collections.defaultdict(collections.Counter); shard = collections.defaultdict(dict)
for s, occ in conc.items():
    groups = collections.defaultdict(collections.Counter)
    for k, r in occ:
        if r: groups[" ".join(map(stem, r.split()))][r.lower() if not r[0].isupper() or len(r) < 2 else r] += 1
    order = sorted(groups, key=lambda g: -sum(groups[g].values()))
    ix = {g: i for i, g in enumerate(order)}
    rend = []
    for g in order:
        rend.append([groups[g].most_common(1)[0][0], sum(groups[g].values()), g])
        for w in set(g.split()): eng[w][s] += sum(groups[g].values())
    seq = sorted((k, ix[" ".join(map(stem, r.split()))] if r else -1) for k, r in occ)
    shard[s[0] + str(int(s[1:]) // 100)][s] = {"n": len(occ), "r": rend[:60], "o": [list(x) for x in seq]}
for k, v in shard.items(): put(f"conc/{k}.json", v)
kv = collections.defaultdict(dict)
for k in plain["KJV"]: b, c, v = k // 1000000, k // 1000 % 1000, k % 1000; kv[b][c] = max(kv[b].get(c, 0), v)
put("kjv-verses.json", [[kv[b][c] for c in sorted(kv[b])] for b in range(1, 67)])
put("eng.json", {w: [[s, n] for s, n in c.most_common(30)] for w, c in eng.items() if len(w) > 1})

# ---------- lexicons
def lex(path, big=False):
    d = collections.defaultdict(list)
    for line in open(path, encoding="utf-8-sig"):
        c = line.rstrip("\n").split("\t")
        if len(c) < 8 or not re.match(r"[HG]\d+", c[0]): continue
        ds = re.match(r"([HG]\d+\w?)\s*=\s*(.*)", c[1])
        if not ds: continue
        rel = ds[2].strip()
        d[simple(c[0])].append([ds[1], c[3].strip(), c[4].strip(), c[5].strip(), c[6].strip(), c[7].strip(), (rel + " " + c[2].strip().strip(",")).strip() if rel else ""])
    return d
short = collections.defaultdict(dict)
gl = {}
for f in glob.glob(STEP + "/Lexicons/TBES*"):
    for s, e in lex(f).items():
        short[s[0] + str(int(s[1:]) // 100)][s] = e
        gl[s] = [e[0][1], e[0][2], e[0][4]]
for k, v in short.items(): put(f"lex/{k}.json", v)
put("gloss.json", gl)
lsj = collections.defaultdict(dict)
for f in glob.glob(STEP + "/Lexicons/TFLSJ*"):
    for s, e in lex(f).items():
        if s in gl and "LSJ has no entry" not in e[0][5]:
            t = re.sub(r'<a href="javascript:void\(0\)" title="[^"]*">([^<]*)</a>', r"<small>\1</small>", e[0][5])
            lsj[s[0] + str(int(s[1:]) // 100)][s] = t
for k, v in lsj.items(): put(f"lsj/{k}.json", v)

# ---------- morphology in words
md = {}
for f in glob.glob(STEP + "/Morphology codes/TE*"):
    for line in open(f, encoding="utf-8-sig"):
        c = line.rstrip("\n").split("\t")
        if len(c) > 1 and c[0].strip() in morphs and c[1].startswith("Function"): md[c[0].strip()] = clean(c[1])
print("morph codes", len(morphs), "explained", len(md), [m for m in morphs if m not in md][:20])
put("morph.json", md)

# ---------- cross references
xr = collections.defaultdict(list)
def ref(s):
    b, c, v = s.split("."); return vid(bookno(b), int(c), int(v))
for i, line in enumerate(open(XREF, encoding="utf-8")):
    if i == 0: continue
    a, b, n = line.split("\t")[:3]
    if int(n) < 1: continue
    p = b.split("-"); xr[ref(a)].append([int(n), ref(p[0])] + ([ref(p[1])] if len(p) > 1 else []))
xc = collections.defaultdict(dict)
for k, v in xr.items(): xc[k // 1000][k % 1000] = [x[1:] + [] for x in sorted(v, reverse=True)[:30]]
for bc, v in xc.items(): put(f"xref/{bc // 1000}/{bc % 1000}.json", v)
for p in packs.values(): p.close()
