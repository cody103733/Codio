"""Makes library packs from modern works under open licenses (CC BY-SA 4.0), as published by the Bible Aquifer.
   python3 -I tools/scholars.py SOURCE OUT
   SOURCE holds these repositories of github.com/BibleAquifer, each with its eng/json folder:
     AquiferOpenStudyNotes, AquiferOpenStudyNotesBookIntros, AquiferOpenStudyNotesThemes, AquiferOpenStudyNotesProfiles,
     AquiferOpenBibleDictionary (adapted by Mission Mutual from Tyndale Open Resources, © 2023 Tyndale House Publishers),
     SILOpenTranslatorsNotes (© 2024 SIL International), BiblicaStudyNotes (© 2023 Biblica).
   Pictures, colors and links between the works are left out, and references become links to the text."""
import collections, glob, html, json, os, re, sys, zipfile
from html.parser import HTMLParser
SRC, OUT = sys.argv[1:3]
OSIS = "Gen Exod Lev Num Deut Josh Judg Ruth 1Sam 2Sam 1Kgs 2Kgs 1Chr 2Chr Ezra Neh Esth Job Ps Prov Eccl Song Isa Jer Lam Ezek Dan Hos Joel Amos Obad Jonah Mic Nah Hab Zeph Hag Zech Mal Matt Mark Luke John Acts Rom 1Cor 2Cor Gal Eph Phil Col 1Thess 2Thess 1Tim 2Tim Titus Phlm Heb Jas 1Pet 2Pet 1John 2John 3John Jude Rev".split()
books = json.load(zipfile.ZipFile(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data", "reference.zip")).open("books.json"))
TERMS = 50  # library.TermsPerFile
osis = lambda r: (int(r[:2]), int(r[2:5]), int(r[5:8]))
SAME = {"p": "p", "h1": "h4", "h2": "h4", "h3": "h4", "h4": "h4", "h5": "h4", "h6": "h4", "strong": "b", "b": "b", "em": "i", "i": "i", "ul": "ul", "ol": "ul", "li": "li", "blockquote": "blockquote", "sup": "sup", "tr": "p"}


class Clean(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True); self.out, self.stack, self.skip = [], [], 0
    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag in ("img", "figure", "figcaption", "video", "script", "style"):
            if tag not in ("img",): self.skip += 1
            return
        if tag == "br": self.out.append("<br>"); return
        t = SAME.get(tag)
        if a.get("class") == "bible-ref" and re.fullmatch(r"\d{8}", a.get("data-start-ref", "")):
            s, e = osis(a["data-start-ref"]), osis(a.get("data-end-ref") or a["data-start-ref"])
            if 1 <= s[0] <= 66 and 1 <= e[0] <= 66:
                ref = "%s.%d.%d" % (OSIS[s[0] - 1], s[1], s[2]) + ("" if e == s else "-%s.%d.%d" % (OSIS[e[0] - 1], e[1], e[2]))
                self.out.append(f'<a data-ref="{ref}">'); self.stack.append((tag, "a")); return
        if tag in ("td", "th"): self.out.append(" "); t = None
        if t: self.out.append(f"<{t}>")
        self.stack.append((tag, t))
    def handle_endtag(self, tag):
        if tag in ("figure", "figcaption", "video", "script", "style"): self.skip = max(0, self.skip - 1); return
        while self.stack:
            t, o = self.stack.pop()
            if o: self.out.append(f"</{o}>")
            if t == tag: break
    def handle_data(self, d):
        if not self.skip: self.out.append(html.escape(d.replace("\u00a0", " "), quote=False))


left = []


def clean(s):
    p = Clean(); p.feed(s or ""); p.close(); t = "".join(p.out)
    t = re.sub(r"\s+", " ", t.replace("¶", "")); t = re.sub(r"<li>\s*<p>((?:(?!</?(?:p|ul|li)>).)*)</p>\s*</li>", r"<li>\1</li>", t)
    if "ESV" in t:  # the ESV's text may not be passed on, so what quotes it is left out
        t = re.sub(r"<(p|li|blockquote|h4)>((?:(?!<(?:p|li|blockquote|ul|h4)>).)*?)</\1>", lambda m: "" if "ESV" in m[2] else m[0], t)
        if "ESV" in t: left.append(len(t)); return ""
    for _ in range(3): t = re.sub(r"<(p|b|i|li|ul|h4)>\s*</\1>", "", t)
    return re.sub(r">\s+<(/?(?:p|ul|li|h4|blockquote))", r"><\1", t).strip()


def articles(repo):
    for f in sorted(glob.glob(f"{SRC}/{repo}/eng/json/*.json")):
        for a in json.load(open(f, encoding="utf-8")):
            if a["language"] == "eng": yield a


def write(meta, files):
    with zipfile.ZipFile(f"{OUT}/{meta['id']}.zip", "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for n, v in [("meta.json", meta), *files]:
            i = zipfile.ZipInfo(n, (2026, 12, 23, 0, 0, 0)); i.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(i, json.dumps(v, ensure_ascii=False, separators=(",", ":")), compresslevel=9)
    print(meta["id"], meta["count"], meta.get("books") and len(meta["books"]), os.path.getsize(f"{OUT}/{meta['id']}.zip"))


def commentary(meta, repo, intro=None):
    by = collections.defaultdict(list); n = 0
    for a in articles(repo):
        m = re.fullmatch(r"(\d{8})(?:-(\d{8}))?", a["index_reference"]); text = clean(a["content"])
        if not m or not text: continue
        s, e = osis(m[1]), osis(m[2] or m[1]); n += 1
        last = books[s[0] - 1]["v"]
        if s[0] != e[0]: e = (s[0], len(last), last[-1])
        for c in range(s[1], min(e[1], len(last)) + 1):  # a note on several chapters is shown in each of them
            by[s[0], c].append([s[2] if c == s[1] else 1, min(e[2], last[c - 1]) if c == e[1] else last[c - 1], text])
    for a in articles(intro) if intro else []:
        b = int(re.search(r"\d+", a["index_reference"])[0][:2]); text = clean(a["content"])
        if text: by[b, 1].insert(0, [0, 0, text]); n += 1
    files = [(f"{b}/{c}.json", sorted(by[b, c], key=lambda x: (x[0], -x[1]))) for b, c in sorted(by)]
    write({**meta, "kind": "commentary", "license": "CC BY-SA 4.0", "books": sorted({b for b, _ in by}), "count": n}, files)


def dictionary(meta, repos):
    all = {}
    for r in repos:
        for a in articles(r):
            t = clean(a["content"]); k = html.unescape(a["title"]).strip().upper()
            if t: all[k] = all[k] + "<h4>In the study notes</h4>" + re.sub(r"^<h4>[^<]*</h4>", "", t) if k in all else t if t.startswith("<h4>") else f"<h4>{html.escape(a['title'], quote=False)}</h4>{t}"
    terms = sorted(all)
    write({**meta, "kind": "dictionary", "license": "CC BY-SA 4.0", "count": len(terms)}, [("index.json", terms)] + [(f"t/{i // TERMS}.json", [all[k] for k in terms[i:i + TERMS]]) for i in range(0, len(terms), TERMS)])


T = "Adapted in 2026 by Mission Mutual from the Tyndale Open {}, © 2023 Tyndale House Publishers. Converted for Lantern."
commentary({"id": "openstudy", "name": "Open Study Notes", "about": T.format("Study Notes")}, "AquiferOpenStudyNotes", "AquiferOpenStudyNotesBookIntros")
commentary({"id": "silnotes", "name": "Open Translator’s Notes", "about": "© 2024 SIL International. Converted for Lantern."}, "SILOpenTranslatorsNotes")
commentary({"id": "biblica", "name": "Biblica Study Notes", "about": "© 2023 Biblica, Inc. Converted for Lantern."}, "BiblicaStudyNotes")
dictionary({"id": "opendict", "name": "Open Bible Dictionary", "about": T.format("Bible Dictionary and Study Notes")}, ["AquiferOpenBibleDictionary", "AquiferOpenStudyNotesThemes", "AquiferOpenStudyNotesProfiles"])
print("notes left out because they quote the ESV", len(left))
