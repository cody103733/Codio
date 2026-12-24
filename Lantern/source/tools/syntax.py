"""Makes data/grammar.zip: every sentence of the Bible as clauses within clauses, with the job of each part.

Usage: python3 tools/syntax.py MACULA-GREEK/Nestle1904/lowfat MACULA-HEBREW/WLC/lowfat OUT.zip
From MACULA Greek and MACULA Hebrew, copyright Biblica, CC BY 4.0. grammar/<book>/<chapter>.json is a list of
sentences. A sentence is a clause. A clause is {"c": role, "k": [items]}, a part of it {"r": role, "k": [items]},
and a word [place, text, Strong's number (W for the Hebrew "and"), English, who is meant]. A place is a verse, or "chapter:verse" when the
sentence runs over from another chapter.
"""
import collections, glob, json, os, re, sys, zipfile
import xml.etree.ElementTree as E

CODES = """GEN EXO LEV NUM DEU JOS JDG RUT 1SA 2SA 1KI 2KI 1CH 2CH EZR NEH EST JOB PSA PRO ECC SNG ISA JER LAM EZK DAN HOS JOL AMO
OBA JON MIC NAM HAB ZEP HAG ZEC MAL MAT MRK LUK JHN ACT ROM 1CO 2CO GAL EPH PHP COL 1TH 2TH 1TI 2TI TIT PHM HEB JAS 1PE 2PE 1JN 2JN 3JN JUD REV""".split()
ID = "{http://www.w3.org/XML/1998/namespace}id"
ROLES = {"s", "v", "vc", "o", "o2", "io", "p", "adv", "aux", "pp"}
number = lambda i: int(re.sub(r"\D", "", i))
clean = lambda g: re.sub(r"\s+", " ", (g or "").replace(".", " ").replace("_", " ").replace("(dm)", "").replace("(the)", "")).strip(" -")


class Book:
    def __init__(self, words, hebrew):
        self.hebrew, self.words = hebrew, {number(w.get(ID)): w for w in words}

    def english(self, w): return clean(w.get("gloss") or w.get("english"))

    def who(self, w):
        """The noun that a pronoun or a verb without a subject points to."""
        out = []
        for i in (w.get("referent") or w.get("participantref") or w.get("subjref") or "").split():
            seen = set()
            while (x := self.words.get(number(i))) is not None and x.get("class") != "noun" and i not in seen:
                seen.add(i); i = (x.get("referent") or x.get("participantref") or x.get("subjref") or i).split()[0]
            if x is not None and x.get("class") == "noun":
                g = re.sub(r"^(?:(?:of|to|the|a|an|in|by|with|for|O|and)\b|\[[^\]]*\])\s*", "", self.english(x))
                g = re.sub(r"^(?:the|a|an)\s+", "", g).strip(" ,.;")
                if g and g not in out: out.append(g)
        return ", ".join(out[:3])

    def word(self, w):
        n = number(w.get(ID)); m = re.match(r"\d+", w.get("strong") or w.get("strongnumberx") or "")
        small = self.hebrew and w.get("class") in ("prep", "art", "cj", "om", "suffix", "rel") and not w.get("after", "").strip(" ") and not w.get("after")
        code = ("H" if self.hebrew else "G") + str(int(m[0])) if m else ""
        if self.hebrew and re.search("[a-z]", w.get("strongnumberx") or "") and (w.get("class") in ("cj", "art", "prep", "x", "ptcl", "rel") or w.get("pos") == "suffix"):
            code = {"cj": "W", "rel": "H834"}.get(w.get("class"), "")  # Strong's has no number for what is written onto a word; W: "and"
        after = w.get("after") or ""; text = (w.text or "").strip()
        verb = w.get("class") == "verb"
        return {"n": n, "ref": w.get("ref"), "t": text + after.strip(), "s": code, "g": self.english(w), "w": self.who(w),
                "glue": self.hebrew and not after, "small": small, "verb": verb, "class": "suffix" if w.get("pos") == "suffix" else w.get("class")}

    def items(self, e):
        """The words, parts and clauses that an element stands for."""
        role = (e.get("role") or "").split(",")[0]; role = role if role in ROLES else ""
        if e.tag == "w":
            w = self.word(e); return [{"r": role, "k": [w]}] if role else [w]
        if e.tag not in ("wg", "sentence"): return []
        kids = sorted((i for k in e for i in self.items(k)), key=first)
        if not kids: return []
        if e.get("class") != "cl" and e.tag == "wg":
            clauses = [k for k in kids if "c" in k]; parts = [k for k in kids if "r" in k]
            if e.get("class") is None and clauses and (len(clauses) > 1 or parts):  # clauses side by side
                kids = lead(kids)
                return [{"c": role, "k": kids}] if role else kids
            if e.get("class") == "relp" and len(clauses) == 1 and not parts:  # "which" belongs to its clause
                c = clauses[0]; c["k"] = sorted(c["k"] + [k for k in kids if k is not c], key=first); kids = [c]
            if role and len(kids) == 1 and "c" in kids[0]: kids[0]["c"] = role; return kids
            return [{"r": role, "k": kids}] if role else kids
        clauses = [k for k in kids if "c" in k]; parts = [k for k in kids if "r" in k]
        if clauses and not parts:
            if len(clauses) == 1:  # words that lead into one clause
                c = clauses[0]; c["k"] = sorted(c["k"] + [k for k in kids if k is not c], key=first); c["c"] = role or c["c"]; return [c]
            kids = lead(kids); return [{"c": role, "k": kids}] if role else kids
        flat = words(kids)
        if not role and len(flat) < 5 and flat and flat[0]["class"] == "det" and not clauses: return flat  # "the ones believing"
        return [{"c": role, "k": kids}]


def words(kids): return [w for k in kids for w in (words(k["k"]) if "k" in k else [k])]
def first(k): return k["n"] if "n" in k else min(map(first, k["k"]))

def lead(kids):
    """A connecting word goes into the clause it leads into."""
    out, held = [], []
    for k in kids:
        if "n" in k: held.append(k)
        elif "c" in k and held: k["k"] = sorted(held + k["k"], key=first); held = []; out.append(k)
        else: out += held + [k]; held = []
    return out + held

def finish(kids, book, chapter, subject=False):
    out, run, kids = [], [], kids[:]
    for i in range(len(kids) - 1, 0, -1):  # an ending that means "him" stays with its verb
        a, b = kids[i - 1], kids[i]
        if a.get("r") in ("v", "p", "s") and "r" in b and "n" in a["k"][-1] and a["k"][-1]["glue"] and a["k"][-1]["class"] != "cj" and all(x.get("class") == "suffix" for x in b["k"]): kids[i - 1:i + 1] = [{"r": a["r"], "k": a["k"] + b["k"]}]
    def flush():
        if run:
            main = next((x for x in run if x["verb"]), None) or next((x for x in run if x["class"] in ("noun", "adj")), None) or next((x for x in run if not x["small"]), run[-1])
            c, v = map(int, re.search(r"(\d+):(\d+)", run[0]["ref"]).groups())
            w = [v if c == chapter else f"{c}:{v}", "".join(x["t"] for x in run), main["s"], " ".join(x["g"] for x in run if x["g"])]
            who = next((x["w"] for x in run if x["w"] and not (x["verb"] and subject)), "")
            if re.search(r"\b(we|us|our|ours|ourselves|you all)\b", w[3], re.I): who = ""
            if who and who.lower() not in w[3].lower(): w.append(who)
            out.append(w); run.clear()
    for k in kids:
        if "k" in k:
            flush()
            has = any(x.get("r") == "s" for x in k["k"]) if "c" in k else subject
            y = {"c" if "c" in k else "r": k.get("c", k.get("r")), "k": finish(k["k"], book, chapter, has)}
            if "c" in y and not y["c"] and len(y["k"]) == 1 and isinstance(y["k"][0], dict) and "c" in y["k"][0]: y = y["k"][0]
            out.append(y)
        else:
            run.append(k)
            if not k["glue"] or k["class"] == "cj": flush()
    flush(); return out


def main(greek, hebrew, out):
    files, count = collections.defaultdict(list), collections.Counter()
    jobs = [(p, False) for p in sorted(glob.glob(f"{greek}/*.xml"))] + [(p, True) for p in sorted(glob.glob(f"{hebrew}/*.xml"))]
    for path, heb in jobs:
        root = E.parse(path).getroot(); book = Book([w for w in root.iter("w")], heb)
        for s in root.iter("sentence"):
            kids = lead(sorted((i for k in s for i in book.items(k)), key=first))
            if not kids: continue
            top = kids[0] if len(kids) == 1 and "c" in kids[0] else {"c": "", "k": kids}
            refs = [re.match(r"(\w+) (\d+):", w["ref"]) for w in words([top])]
            for code, c in sorted({(m[1], int(m[2])) for m in refs}):
                f = finish([top], book, c); files[CODES.index(code) + 1, c].append(f[0]); count[heb] += 1
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        def add(n, x):
            i = zipfile.ZipInfo(n, (2026, 12, 23, 0, 0, 0)); i.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(i, json.dumps(x, ensure_ascii=False, separators=(",", ":")), compresslevel=9)
        add("grammar.json", {"sentences": sum(count.values())})
        for (b, c), l in sorted(files.items()): add(f"grammar/{b}/{c}.json", l)
    print(len(files), "chapters", dict(count), os.path.getsize(out))


if __name__ == "__main__": main(*sys.argv[1:])
