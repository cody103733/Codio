"""Makes tokens.bin and tags.json, the index behind the original-word and grammar search.
   python3 tokens.py DATA_DIR OUT_DIR   (DATA_DIR: unzipped data packs)
   tokens.bin, little endian, per verse: id u32, n u16, then n times: strong u16 (Greek + 20000), grammar u16, place in the verse u8.
   tags.json: {"tags": [...], "forms": [[tag numbers], ...]}, one row per grammar number."""
import sys, re, json, os, struct
DATA, OUT = sys.argv[1:3]
morph = json.load(open(f"{DATA}/morph.json")); books = json.load(open(f"{DATA}/books.json"))
POS = {"Verb": "verb", "Noun": "noun", "Adjective": "adjective", "Definite article": "article", "Adverb": "adverb", "Conjunction": "conjunction", "Preposition": "preposition", "Suffix": "pronoun"}
def tags(code):
    f = {}
    for x in re.sub(r"\(hence [^)]*\)", "", morph.get(code, "")).split(";"):
        k, _, v = x.partition("=")
        if v.strip(): f[k.strip()] = v.strip()
    full, out = morph.get(code, ""), []
    fn = f.get("Function", "")
    pos = "pronoun" if "ronoun" in fn else POS.get(fn, "particle" if fn else "")
    form = f.get("Form", "")
    if "article" in form: pos = "article"
    if "Numerical" in form or "Numeral" in f.get("Adj.Numb.", ""): out.append("number word")
    if pos: out.append(pos)
    if f.get("Name type") or form in ("Proper", "Gentilic", "Title") or code.startswith(("HNp", "HNg")): out.append("name")
    for t in ("present", "imperfect", "future", "aorist", "perfect", "pluperfect"):
        if re.fullmatch(rf"(2nd )?{t}", f.get("Tense", "").lower()): out.append(t)
    v = f.get("Voice", "")
    if "Deponent" in v: out.append("deponent")
    elif code[0] not in "HA" or "-" in code: out += [t for t in ("active", "middle", "passive") if t in v.lower()]
    m = (f.get("Mood", "") + " " + form).lower()
    if pos == "verb":
        for t in ("indicative", "subjunctive", "optative", "imperative", "infinitive", "participle"):
            if t in m and not (t == "indicative" and f.get("Stem")): out.append(t)
        if f.get("Stem"):
            out.append(re.sub(r"[^a-z]", "", f["Stem"].lower()))
            if form.startswith("Perfect"): out.append("perfect")
            if form.startswith("Imperfect") or form.startswith("Conjunction+"): out.append("imperfect")
            if form == "Consecutive Perfect": out.append("consecutive perfect")
            if form == "Consecutive Imperfect": out.append("consecutive imperfect")
            if form == "Participle passive": out.append("passive")
            if re.search(r"Mood=Cohortative", full): out.append("cohortative")
            if re.search(r"Mood=Jussive", full): out.append("jussive")
    for k in ("Case", "Gender", "State"):
        if f.get(k): out.append({"either gender": "common"}.get(f[k].lower(), f[k].lower()))
    n = " ".join((f.get("Number", ""), f.get("Person", ""))).lower()
    out += [t for t in ("singular", "plural", "dual") if t in n]
    out += [a for a, r in (("first person", "1st|first"), ("second person", "2nd|second"), ("third person", "3rd|third")) if re.search(r, n)]
    if f.get("Extra") in ("Comparative", "Superlative"): out.append(f["Extra"].lower())
    return list(dict.fromkeys(out))
names, forms, formno = [], [], {}
def form(code):
    if code not in formno:
        t = tags(code); names.extend(x for x in t if x not in names)
        formno[code] = len(forms); forms.append([names.index(x) for x in t])
    return formno[code]
num = lambda s: (20000 if s[0] == "G" else 0) + int(re.match(r"[HG]0*(\d+)", s)[1])
out, total = bytearray(), 0
for b in books:
    for c in range(1, b["ch"] + 1):
        p = f"{DATA}/orig/{b['n']}/{c}.json"
        if not os.path.exists(p): continue
        o = json.load(open(p))
        for v in sorted(o, key=int):
            toks = []
            for i, w in enumerate(o[v]):
                if w.get("e") == 1 or not re.match(r"[HG]\d", w["s"]): continue
                code = w["m"]
                if b["n"] < 40 and "/" in code:
                    parts = code.split("/"); at = next((k for k, x in enumerate(w.get("p", [])) if x[1] == w["s"]), None)
                    if at is None or at >= len(parts): at = max(range(len(parts)), key=lambda k: (parts[k][1 if k == 0 else 0:][:1] in "NVA", len(parts[k])))
                    code = parts[at] if at == 0 else code[0] + parts[at]
                toks.append((num(w["s"]), form(code), min(i, 255)))
            out += struct.pack("<IH", b["n"] * 1000000 + c * 1000 + int(v), len(toks))
            for t in toks: out += struct.pack("<HHB", *t)
            total += len(toks)
open(f"{OUT}/tokens.bin", "wb").write(out)
json.dump({"tags": names, "forms": forms}, open(f"{OUT}/tags.json", "w"), separators=(",", ":"))
print(total, "words", len(forms), "forms", names)
