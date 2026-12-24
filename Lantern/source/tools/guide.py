"""Checks guide/*.txt and packs them into guide.json, for the passage guide.
   python3 guide.py DATA_DIR OUT_DIR
   Each book: "# Name", then writer, date, to, setting, about, themes, outline, then one line per chapter:
   number|title|outline as "1-5 text; 6-9 text"|what to know. Written for Lantern by Claude (AI).
   Where Christians differ on a book, both views follow the writer, each with its reasons: held (the traditional view,
   always first), other, and see (where a reader can check them). ask is the question, when it is not who wrote the book."""
import sys, re, json, glob, os
DATA, OUT = sys.argv[1:3]
books = json.load(open(f"{DATA}/books.json")); by = {b["name"]: b for b in books}
here = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "guide")
FIELDS = ["writer", "date", "to", "setting", "about", "themes", "outline"]
VIEWS = ["ask", "held", "other", "see"]
out, bad = {}, []
for f in sorted(glob.glob(here + "/*.txt")):
    cur = None
    for n, line in enumerate(open(f, encoding="utf-8"), 1):
        line = line.rstrip("\n"); at = f"{os.path.basename(f)}:{n}"
        if not line.strip(): continue
        if "—" in line or "–" in line or "→" in line: bad.append(f"{at} dash")
        if line.startswith("# "):
            b = by.get(line[2:].strip())
            if not b: bad.append(f"{at} unknown book"); cur = None; continue
            cur = out[b["n"]] = {"c": {}}; continue
        m = re.match(r"(\w+): (.+)", line)
        if m and m[1] in FIELDS + VIEWS: cur[m[1]] = m[2]; continue
        p = line.split("|")
        if len(p) != 4 or not p[0].isdigit(): bad.append(f"{at} not a chapter line: {line[:50]}"); continue
        c = int(p[0]); last = b["v"][c - 1] if c <= b["ch"] else 0; parts = []; want = 1
        for x in p[2].split("; "):
            m = re.match(r"(\d+)(?:-(\d+))? (.+)", x)
            if not m: bad.append(f"{at} {b['name']} {c} outline: {x}"); continue
            a, z = int(m[1]), int(m[2] or m[1])
            if a != want or z < a: bad.append(f"{at} {b['name']} {c}: starts at {a}, expected {want}")
            want = z + 1; parts.append([a, z, m[3]])
        if want != last + 1: bad.append(f"{at} {b['name']} {c}: ends at {want - 1}, chapter has {last}")
        if c in cur["c"]: bad.append(f"{at} twice")
        cur["c"][c] = [p[1], parts, p[3]]
for b in books:
    g = out.get(b["n"])
    if not g: bad.append(f"missing {b['name']}"); continue
    bad += [f"{b['name']} lacks {k}" for k in FIELDS if k not in g]
    if any(k in g for k in VIEWS) and not all(k in g for k in ("held", "other", "see")): bad.append(f"{b['name']} needs held, other and see together")
    gone = [c for c in range(1, b["ch"] + 1) if c not in g["c"]]
    if gone: bad.append(f"{b['name']} lacks chapters {gone}")
    want = (1, 1); parts = []
    for x in g.get("outline", "").split("; "):
        m = re.match(r"(\d+)(?::(\d+))?(?:-(\d+)(?::(\d+))?)? (.+)", x)
        if not m: bad.append(f"{b['name']} book outline: {x}"); continue
        a = (int(m[1]), int(m[2] or 1)); V = b["v"]
        if b["ch"] == 1: a = (1, int(m[1])); z = (1, int(m[3] or m[1]))
        elif m[2] and m[3] and not m[4]: z = (a[0], int(m[3]))   # 1:1-15
        elif m[2] and not m[3]: z = a
        else: z = (int(m[3] or m[1]), int(m[4]) if m[4] else V[int(m[3] or m[1]) - 1])
        if a != want: bad.append(f"{b['name']} book outline starts at {a}, expected {want}")
        want = (z[0] + 1, 1) if z[1] >= V[z[0] - 1] else (z[0], z[1] + 1)
        parts.append([a[0] * 1000 + a[1], z[0] * 1000 + z[1], m[5]])
    if want != (b["ch"] + 1, 1): bad.append(f"{b['name']} book outline ends before {want}")
    g["outline"] = parts; g["themes"] = g.get("themes", "").split("; ")
print("\n".join(bad) or "all good")
print(len(out), "books", sum(len(g["c"]) for g in out.values()), "chapters")
def curl(v):
    """Straight quotes to curly ones, in every text of the guide."""
    if isinstance(v, str):
        v = re.sub(r'(^|[\s(\[—])"', r"\1“", v).replace('"', "”")
        return re.sub(r"(^|[\s(\[“])'", r"\1‘", v).replace("'", "’")
    if isinstance(v, dict): return {k: curl(x) for k, x in v.items()}
    return [curl(x) for x in v] if isinstance(v, list) else v


out = curl(out)
json.dump(out, open(f"{OUT}/guide.json", "w"), ensure_ascii=False, separators=(",", ":"))
