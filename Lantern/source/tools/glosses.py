"""Rewrites gloss.json in reference.zip so that each word is labelled by its most used sense.
Some Hebrew numbers begin with a place name that uses the word (H7462, "House of Shepherds",
is really "to pasture"). Run after build_data.py:  python3 tools/glosses.py data"""
import collections, json, os, re, sys, zipfile

DATA = sys.argv[1]
count = collections.Counter()
with zipfile.ZipFile(f"{DATA}/original.zip") as z:
    for name in z.namelist():
        if name.startswith("orig/"):
            for words in json.loads(z.read(name)).values():
                count.update(w["s"] for w in words)
path = f"{DATA}/reference.zip"
src = zipfile.ZipFile(path)
lex = {}
for name in src.namelist():
    if name.startswith("lex/"):
        lex.update(json.loads(src.read(name)))
gloss, changed = json.loads(src.read("gloss.json")), 0
for strong, entries in lex.items():
    if strong not in gloss or len(entries) < 2:
        continue
    # Senses with the same meaning are counted together. The first one wins a tie.
    total = collections.Counter()
    for e in entries:
        total[e[4]] += count[e[0]]
    best = max(entries, key=lambda e: total[e[4]])
    if ":" in best[4] and best[4].split(":")[0] == gloss[strong][2].split(":")[0]:
        continue  # shades of one meaning
    if best[4] != gloss[strong][2] and total[best[4]] > total[gloss[strong][2]]:
        print(strong, gloss[strong][2], "->", best[4])
        gloss[strong] = [best[1], best[2], best[4]] + gloss[strong][3:]
        changed += 1
with zipfile.ZipFile(path + ".new", "w", zipfile.ZIP_DEFLATED, compresslevel=9) as out:
    for name in src.namelist():
        out.writestr(name, json.dumps(gloss, ensure_ascii=False, separators=(",", ":")) if name == "gloss.json" else src.read(name))
src.close()
os.replace(path + ".new", path)
print(changed, "labels changed")
