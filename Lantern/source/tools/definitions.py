"""What each word meant in its own time, from two public domain dictionaries.

Hebrew: the unabridged Brown-Driver-Briggs lexicon. It gives related words in
neighboring languages and lists the verses that belong to each sense.
Greek: Liddell-Scott-Jones (through STEPBible), which dates its sources.

Usage: python3 definitions.py <bdb rows json> <folder with the unzipped data packs> <words folder> <out folder>
Writes defs/<shard>.json, which belongs in data/reference.zip (zip -9 -r reference.zip defs). Entry keys:
  d, w  hand-written definition and reasons (see words.py)
  n     1 if d was put together from the name records (see names.py)
  c     related words: [[language, meaning or ""], ...]; cr = 1 if from the root
  s     senses: Hebrew [meaning, ...]; Greek [[meaning, first century, in LXX, in NT], ...]
  v     Hebrew only: {sense number: [verse ids]}
"""
import collections
import glob
import html
import json
import os
import re
import sys
import unicodedata
from html.parser import HTMLParser

import names
import words

sys.setrecursionlimit(10000)

# ---------------------------------------------------------------- verse numbers
# The lexicon uses the numbering of the Hebrew Bible, the app the English one.
TITLE1 = set([*range(3, 10), 12, 13, *range(18, 23), 30, 31, 34, 36, *range(38, 43), *range(44, 50), *range(51, 66),
              *range(67, 71), 75, 76, 77, 80, 81, 83, 84, 85, 88, 89, 92, 102, 108, 140, 142])
SHIFT = {(1, 32): [(1, 1, 31, 55), (2, 99, 32, 1)], (2, 7): [(26, 29, 8, 1)], (2, 8): [(1, 99, 8, 5)], (2, 21): [(37, 37, 22, 1)],
         (2, 22): [(1, 99, 22, 2)], (3, 5): [(20, 26, 6, 1)], (3, 6): [(1, 99, 6, 8)], (4, 17): [(1, 15, 16, 36), (16, 28, 17, 1)],
         (4, 30): [(1, 1, 29, 40), (2, 99, 30, 1)], (4, 25): [(19, 19, 26, 1)], (5, 13): [(1, 1, 12, 32), (2, 99, 13, 1)],
         (5, 23): [(1, 1, 22, 30), (2, 99, 23, 1)], (5, 28): [(69, 69, 29, 1)], (5, 29): [(1, 99, 29, 2)],
         (9, 21): [(1, 1, 20, 42), (2, 99, 21, 1)], (9, 24): [(1, 1, 23, 29), (2, 99, 24, 1)], (10, 19): [(1, 1, 18, 33), (2, 99, 19, 1)],
         (11, 5): [(1, 14, 4, 21), (15, 32, 5, 1)], (11, 22): [(44, 99, 22, 43)], (12, 12): [(1, 1, 11, 21), (2, 99, 12, 1)],
         (13, 5): [(27, 41, 6, 1)], (13, 6): [(1, 99, 6, 16)], (13, 12): [(5, 99, 12, 4)], (14, 1): [(18, 18, 2, 1)],
         (14, 2): [(1, 99, 2, 2)], (14, 13): [(23, 23, 14, 1)], (14, 14): [(1, 99, 14, 2)], (16, 3): [(33, 38, 4, 1)],
         (16, 4): [(1, 99, 4, 7)], (16, 10): [(1, 1, 9, 38), (2, 99, 10, 1)], (18, 40): [(25, 32, 41, 1)], (18, 41): [(1, 99, 41, 9)],
         (21, 4): [(17, 17, 5, 1)], (21, 5): [(1, 99, 5, 2)], (22, 7): [(1, 1, 6, 13), (2, 99, 7, 1)], (23, 8): [(23, 23, 9, 1)],
         (23, 9): [(1, 99, 9, 2)], (23, 64): [(1, 99, 64, 2)], (24, 8): [(23, 23, 9, 1)], (24, 9): [(1, 99, 9, 2)],
         (26, 21): [(1, 5, 20, 45), (6, 99, 21, 1)], (27, 3): [(31, 33, 4, 1)], (27, 4): [(1, 99, 4, 4)], (27, 6): [(1, 1, 5, 31), (2, 99, 6, 1)],
         (28, 2): [(1, 2, 1, 10), (3, 99, 2, 1)], (28, 12): [(1, 1, 11, 12), (2, 99, 12, 1)], (28, 14): [(1, 1, 13, 16), (2, 99, 14, 1)],
         (29, 3): [(1, 5, 2, 28)], (29, 4): [(1, 99, 3, 1)], (32, 2): [(1, 1, 1, 17), (2, 99, 2, 1)], (33, 4): [(14, 14, 5, 1)],
         (33, 5): [(1, 99, 5, 2)], (34, 2): [(1, 1, 1, 15), (2, 99, 2, 1)], (38, 2): [(1, 4, 1, 18), (5, 99, 2, 1)], (39, 3): [(19, 24, 4, 1)]}


def english(b, c, v):
    if b == 19:
        return 19000000 + c * 1000 + max(0, v - (2 if c in (51, 52, 54, 60) else 1 if c in TITLE1 else 0))
    for a, z, cc, vv in SHIFT.get((b, c), []):
        if a <= v <= z:
            return b * 1000000 + cc * 1000 + vv + v - a
    return b * 1000000 + c * 1000 + v


# ---------------------------------------------------------------- Hebrew
LANGS = {"Arabic": "Arabic", "Assyrian": "Assyrian", "Babylonian": "Babylonian", "Akkadian": "Assyrian", "Aramaic": "Aramaic",
         "Biblical Aramaic": "Aramaic", "Old Aramaic": "Aramaic", "Egyptian Aramaic": "Aramaic", "Zinjirli": "Old Aramaic (Zinjirli)", "Syriac": "Syriac",
         "Phoenician": "Phoenician", "Phœnician": "Phoenician", "Punic": "Punic", "Ethiopic": "Ethiopic", "Sabean": "Sabaean (south Arabia)",
         "Sabaean": "Sabaean (south Arabia)", "Moabite": "Moabite", "Palmyrene": "Palmyrene", "Nabataean": "Nabataean", "Nabatean": "Nabataean",
         "Late Hebrew": "later Hebrew", "New Hebrew": "later Hebrew", "Egyptian": "Egyptian", "Persian": "Persian", "Old Persian": "Persian",
         "Mandean": "Mandaean", "Samaritan": "Samaritan", "Coptic": "Coptic", "Sumerian": "Sumerian", "Canaanite": "Canaanite"}
LANG = re.compile(r"(?<![A-Za-z])(" + "|".join(sorted(map(re.escape, LANGS), key=len, reverse=True)) + r")(?![A-Za-z])")


class Entry(HTMLParser):
    """Splits an entry into points, each a list of ('t' text | 'h' meaning | 'r' verses)."""

    def __init__(self):
        super().__init__()
        self.points = []
        self.stack = []
        self.open([])
        self.skip = 0
        self.skipdiv = self.inref = self.hl = self.bold = False

    def open(self, _):
        p = {"label": "", "t": []}
        self.points.append(p)
        self.stack.append(p)

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag in ("sup", "sub", "h1") or tag == "div" and a.get("class") == "navigation":
            self.skip += 1
            self.skipdiv = tag == "div"
        elif self.skip:
            return
        elif tag == "div":
            self.open([])
        elif tag == "ref":
            self.inref = True
            if a.get("b", "").isdigit():
                b, c, v, w = (int(a.get(k) or 0) for k in ("b", "cbegin", "vbegin", "vend"))
                if a.get("cend") != a.get("cbegin"):
                    w = v
                self.stack[-1]["t"].append(("r", [english(b, c, x) for x in range(v, min(max(w, v), v + 4) + 1)]))
        elif tag in ("highlight", "highlightword"):
            self.hl = True
            self.stack[-1]["t"].append(("h", ""))
        elif tag == "b":
            self.bold = True

    def handle_endtag(self, tag):
        if tag in ("sup", "sub", "h1") and self.skip:
            self.skip -= 1
        elif tag == "div" and self.skip and self.skipdiv:
            self.skip -= 1
        elif self.skip:
            return
        elif tag == "div" and len(self.stack) > 1:
            self.stack.pop()
        elif tag == "ref":
            self.inref = False
        elif tag in ("highlight", "highlightword"):
            self.hl = False
        elif tag == "b":
            self.bold = False

    def handle_data(self, d):
        if self.skip or self.inref:
            return
        p = self.stack[-1]
        if self.hl and p["t"] and p["t"][-1][0] == "h":
            p["t"][-1] = ("h", p["t"][-1][1] + d)
        elif self.bold and not p["label"] and len(d) < 14 and not any(k == "t" and x.strip() for k, x in p["t"]):
            p["label"] = d.strip(" .")
        else:
            p["t"].append(("t", d))


def bare(s):
    return "".join(c for c in unicodedata.normalize("NFD", s) if "א" <= c <= "ת")


# Latin and German words that the lexicon sets in the same type as its meanings.
FOREIGN = re.compile(r"\b(Participle|Imperfect|Perfect|Infinitive|Imperative|read|ibid|et|cum|sine|est|der|die|das|von|und|den|q\.e|sq|ii|iii|usque|vel|sive|aut|esse|non|apud|loc)\b")


NOT_MEANINGS = set("""id a b c the of to by with and in is or be f t my his no from true active passive plural absolute construct
infinitiveabsolute plural intensive impersonal reflexive intransitive transitive causative figurative figuratively literal literally
specifically above below often also but as for infin participles subject object followed late early rare poetic""".split()) | {"plural intensive", "verb", "suffix", "noun", "adverb", "passive participle", "from the", "of the", "infinitive absolute", "with infinitive"}
VOCAB = set()


def known(t):
    """True when the words are English, not the Latin or German the lexicon also quotes."""
    w = [x for x in re.findall(r"[a-z]+", t.lower()) if len(x) > 2]
    return not w or sum(x in VOCAB or x.rstrip("s") in VOCAB for x in w) >= .7 * len(w)


def meaning(t):
    t = re.sub(r"\s+", " ", t).strip(" ,;:.=—-()[]?").replace("covt.", "covenant").replace("shew", "show")
    t = re.sub(r"^[a-z]\) ", "", t)
    t = re.sub(r"\([^)]*$", "", t).strip(" ,;")
    if not 2 <= len(t) <= 90 or not re.fullmatch(r"[A-Za-z][A-Za-z ,;:'’()\-./?!]*", t) or FOREIGN.search(t):
        return ""
    if len(t) > 64 or re.search(r"\b(thou|thy|thee|hath|doth|shalt|I|he|she|they|we)\b", t) or re.match(r"(and|my|his|her|their|if|only) ", t):
        return ""
    if t.lower() in NOT_MEANINGS or not known(t):
        return ""
    return t


def cognates(tokens):
    """[[language, meaning]] read from the opening lines of an entry."""
    found, waiting, size = {}, [], 0
    for kind, x in tokens:
        if kind == "r":
            continue
        if kind == "h":
            m = meaning(x)
            if m and waiting:
                for l in waiting:
                    if not found.get(l):
                        found[l] = m
                waiting = []
            continue
        size += len(x)
        if size > 1500:
            break
        # within a clause the languages share one meaning; "id." means the same meaning
        for i, clause in enumerate(re.split(r"[;—]", x)):
            if i:
                for l in waiting:
                    found.setdefault(l, "")
                waiting = []
            waiting += [LANGS[m[1]] for m in LANG.finditer(clause)]
            if re.search(r"\bid\b", clause):
                for l in waiting:
                    found.setdefault(l, "")
                waiting = []
    for l in waiting:
        found.setdefault(l, "")
    order = ["Assyrian", "Babylonian", "Phoenician", "Moabite", "Canaanite", "Egyptian", "Old Aramaic (Zinjirli)", "Aramaic", "Arabic"]
    return sorted(([l, m] for l, m in found.items()), key=lambda x: order.index(x[0]) if x[0] in order else 99)


def derived(word, root):
    """The firm letters of the root all stand in the word, in order."""
    it = iter(bare(word).translate(FINAL))
    firm = [c for c in root.translate(FINAL) if c not in "אהוינ"]
    return len(root) >= 2 and all(c in it for c in firm)


FINAL = str.maketrans("ךםןףץ", "כמנפצ")


def hebrew(rows, lemmas, occ):
    """{strong: {"c":…, "cr":…, "s":…, "v":…}}"""
    out, root, rootword, stats = {}, None, "", collections.Counter()
    spelled = collections.defaultdict(list)
    for s in occ:
        for w in {bare(x) for x in lemmas.get(s, []) if s[0] == "H"} - {""}:
            spelled[w].append(s)
    for bid, strongs, body in rows:
        e = Entry()
        e.feed(body)
        head = e.points[0]["t"]
        text = "".join(x for k, x in head if k == "t")[:400]
        cog = cognates(head)
        if "√" in text[:200] or "verb" in text[:60]:
            root = cog
            rootword = next((bare(w) for w in re.findall(r"[֐-׿]+", text)[:3] if len(bare(w)) >= 2), "")
        elif re.search(r"\b(foreign|loan)[- ]?word", text):
            root = None
        ids = re.findall(r"H\d+", strongs)
        first = [bare(w) for w in re.findall(r"[֐-׿]+", text)[:4]]
        mine = [s for s in ids if {bare(x) for x in lemmas.get(s, [])} & set(first[:3]) - {""}] or (ids if len(ids) == 1 and len(first) else [])
        # the rows are not always filed under the right number: let the verses decide
        cited = [v for p in e.points for k, x in p["t"] if k == "r" for v in x]
        if len(cited) >= 3:
            for w in first[:2]:
                for s in spelled.get(w, []):
                    if s not in mine and sum(v in occ[s] for v in cited) >= .6 * len(cited):
                        mine = mine + [s]
        for s in mine:
            d = out.setdefault(s, {"s": [], "v": collections.defaultdict(list), "c": []})
            if cog and not d["c"]:
                d["c"] = cog
            elif root and not d["c"] and re.search(r"\b(noun|adjective)\b", text) and "proper name" not in text and any(derived(x, rootword) for x in lemmas.get(s, [])):
                d["c"], d["cr"] = root, 1
            verses = occ.get(s, set())
            for p in e.points:
                sense, lead, fresh = None, "", True
                for kind, x in p["t"]:
                    if kind == "t" and re.search(r"\\ \\ [a-z]\.", x):
                        fresh = True
                    if kind == "h" and fresh:
                        m = meaning(x)
                        if m:
                            fresh = False
                            if not lead:
                                lead = m
                            sense = m if m == lead or len(lead) > 40 else f"{lead}: {m}"
                            if sense not in d["s"]:
                                d["s"].append(sense)
                    if kind == "r" and sense and p["label"]:
                        for v in x:
                            stats["refs"] += 1
                            if v in verses:
                                stats["ok"] += 1
                                d["v"][d["s"].index(sense)].append(v)
    print("Hebrew verse references that hold the word:", stats["ok"], "of", stats["refs"])
    return out


# ---------------------------------------------------------------- Greek
def century(t):
    """Signed century of the earliest dated source in a passage (-8 = 8th c. BC)."""
    c = [(-1 if m[2] == "BC" else 1) * int(m[1]) for m in re.finditer(r"(\d+)(?:st|nd|rd|th) c\.(BC|AD)", t)]
    return min(c) if c else 0


GRAMMAR = re.compile(r"^(to )?(be|the|a|an|of|and|or|in|at|with|by|for|from|on|as|it|is|that)$", re.I)


def greek(t):
    out = []
    t = t.split("<br />", 1)[-1]
    for part in re.split(r"<Level\d><b>__[^<]*</b></Level\d>", t):
        marks = " ".join(re.findall(r"<small>([^<]*)</small>", part))
        ms = []
        for m in re.findall(r"<b>([^<]*)</b>", part):
            m = re.sub(r"\s+", " ", html.unescape(m)).strip(" ,;:.=—-()[]?")
            if 2 <= len(m) <= 80 and re.fullmatch(r"[A-Za-z][A-Za-z ,;:'’()\-./?!]*", m) and not GRAMMAR.match(m) and m not in ms:
                ms.append(m)
        if ms:
            out.append(["; ".join(ms[:3]), century(marks), int("LXX" in marks), int("NT" in marks)])
    # senses known only from later writers say nothing about the first century
    keep = [s for s in out if s[1] <= 1 and s[1] != 0 or s[2] or s[3]]
    return (keep or out)[:14]


def main(bdb, data, wordsdir, dest):
    read = lambda pat: {k: v for f in glob.glob(f"{data}/{pat}/*.json") for k, v in json.load(open(f, encoding="utf-8")).items()}
    conc, lex, lsj = read("conc"), read("lex"), read("lsj")
    for f in glob.glob(f"{data}/lex/*.json") + glob.glob(f"{data}/KJV/*/*.json") + glob.glob(f"{data}/YLT/*/*.json"):
        VOCAB.update(re.findall(r"[a-z]{3,}", open(f, encoding="utf-8").read().lower()))
    lemmas = {k: [x[1] for x in v] for k, v in lex.items()}
    occ = {k: {o[0] for o in v["o"]} for k, v in conc.items()}
    defs = hebrew(json.load(open(bdb, encoding="utf-8"))[1:], lemmas, occ)
    defs = {k: v for k, v in defs.items() if k in conc}
    for k, t in lsj.items():
        if k in conc:
            s = greek(t)
            if s:
                defs[k] = {"s": s}
    for k, e in words.load(wordsdir).items():
        if not e["w"]:
            e["w"] = [[".", names.reason(k, lex[k], conc[k])]]
        defs.setdefault(k, {"s": []}).update(e)
    for k in conc:
        if k in lex and not defs.get(k, {}).get("d") and all((x[3] or "").startswith("N:") for x in lex[k]):
            defs.setdefault(k, {"s": []}).update(d=names.describe(k, lex[k], conc[k]), n=1, w=[[".", names.reason(k, lex[k], conc[k])]])
    shards = collections.defaultdict(dict)
    for k, d in defs.items():
        d = {a: b for a, b in d.items() if b}
        if d:
            shards[k[0] + str(int(k[1:]) // 100)][k] = d
    os.makedirs(f"{dest}/defs", exist_ok=True)
    for k, v in shards.items():
        json.dump(v, open(f"{dest}/defs/{k}.json", "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    for L, name in (("H", "Hebrew"), ("G", "Greek")):
        ks = [k for k in conc if k[0] == L]
        have = [k for k in ks if k in defs and (defs[k].get("s") or defs[k].get("d") or defs[k].get("c"))]
        n = sum(conc[k]["n"] for k in ks)
        print(name, len(have), "of", len(ks), "words;", round(sum(conc[k]["n"] for k in have) / n, 3), "of uses")
    print("Hebrew words with related languages:", sum(1 for k, d in defs.items() if d.get("c")))
    return defs, conc


if __name__ == "__main__":
    main(*sys.argv[1:5])
