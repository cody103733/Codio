"""Makes places.json and people.json for the map, the family pages and the timeline.
   python3 atlas.py STEP_DIR GEO_DIR OUT_DIR
   Places: OpenBible.info Bible-Geocoding-Data (CC BY 4.0), ancient.jsonl.
   People: STEPBible TIPNR (CC BY 4.0). Reformatted; relations kept as given there."""
import sys, re, json, glob, collections
STEP, GEO, OUT = sys.argv[1:4]
OSIS = "Gen Exod Lev Num Deut Josh Judg Ruth 1Sam 2Sam 1Kgs 2Kgs 1Chr 2Chr Ezra Neh Esth Job Ps Prov Eccl Song Isa Jer Lam Ezek Dan Hos Joel Amos Obad Jonah Mic Nah Hab Zeph Hag Zech Mal Matt Mark Luke John Acts Rom 1Cor 2Cor Gal Eph Phil Col 1Thess 2Thess 1Tim 2Tim Titus Phlm Heb Jas 1Pet 2Pet 1John 2John 3John Jude Rev".split()
STP = "Gen Exo Lev Num Deu Jos Jdg Rut 1Sa 2Sa 1Ki 2Ki 1Ch 2Ch Ezr Neh Est Job Psa Pro Ecc Sng Isa Jer Lam Ezk Dan Hos Jol Amo Oba Jon Mic Nam Hab Zep Hag Zec Mal Mat Mrk Luk Jhn Act Rom 1Co 2Co Gal Eph Php Col 1Th 2Th 1Ti 2Ti Tit Phm Heb Jas 1Pe 2Pe 1Jn 2Jn 3Jn Jud Rev".split()
IDX = {b: i + 1 for i, b in enumerate(OSIS)}; IDX.update({b: i + 1 for i, b in enumerate(STP)})
def ref(s):
    m = re.match(r"(\w+)\.(\d+)\.(\d+)", s.strip())
    return IDX[m[1]] * 1000000 + int(m[2]) * 1000 + int(m[3]) if m and m[1] in IDX else 0
plain = lambda s: re.sub(r"\s+", " ", re.sub(r"<[^>]*>|\s*\([^()]*(?:see article|references)[^()]*\)", "", s or "")).strip()
write = lambda name, v: open(f"{OUT}/{name}", "w", encoding="utf-8").write(json.dumps(v, ensure_ascii=False, separators=(",", ":")))

# ---------- the name records
recs = []; cur = None; kind = None
for line in open(glob.glob(f"{STEP}/Proper Nouns/TIPNR*")[0], encoding="utf-8-sig"):
    m = re.match(r"\$=+\s*(PERSON|PLACE|OTHER)", line)
    if m: kind = m[1]; cur = None; continue
    if line.startswith("$"): kind = cur = None; continue
    if not kind: continue
    c = [x.strip() for x in line.rstrip("\n").split("\t")]
    if cur is None and re.match(r"[^\s–@][^@]*@.+=[HG]\d", c[0]) and len(c) > 7:
        u, st = c[0].rsplit("=", 1)
        cur = dict(kind=kind, u=u, name=u.split("@")[0].replace("_", " "), st=st, c=c, s=[], v=set(), also=[], brief="", short=""); recs.append(cur)
    elif cur and line.startswith("–") and not c[0].startswith("– Total"):
        if len(c) > 4 and re.match(r"[HG]\d+", c[2]) and "LXX" not in c[0]:
            s = re.match(r"[HG]\d+[A-Z]*", c[2])[0]
            if s not in cur["s"] and not cur["kind"] == "OTHER": cur["s"].append(s)
            cur["v"].update(filter(None, (ref(r) for r in c[4].split(";"))))
            nm = c[1].split("@")[0].split("|")[0].replace("_", " ")
            if nm != cur["name"] and nm not in cur["also"]: cur["also"].append(nm)
    elif cur and line.startswith("@Brief="): cur["brief"] = plain(line.split("=", 1)[1]).strip("\t ")
    elif cur and line.startswith("@Short="): cur["short"] = plain(line.split("=", 1)[1]).strip("\t ")
by = {}
for r in recs: by.setdefault(r["u"], r)

# ---------- people
people = {}
def links(s):
    out = []
    for x in re.split(r",\s*|\s\+\s*", s):
        x = x.strip(" +"); q = "?" if "(?)" in x else ""; a = "a" if "(a)" in x else "d" if "(d)" in x else ""
        x = re.sub(r"\([^)]*\)", "", x).strip()
        if not x or "@" not in x: continue
        r = by.get(x)
        out.append([r["st"] if r else "", x.split("@")[0].replace("_", " "), q + a])
    return out
for r in recs:
    c = r["c"]
    if r["kind"] != "PERSON": continue
    typ = c[8] if len(c) > 8 else ""
    era = re.search(r"living (.+)$", c[1]); role = re.sub(r"\s*living .+$", "", c[1])
    people[r["st"]] = {k: v for k, v in dict(n=r["name"], x="f" if "Female" in typ else "g" if "Group" in typ else "m", e=re.sub(r"^at the time (of (the )?)?|\s+-.*|and Divided.*| and Conquest", "", era[1]).strip() if era else "", r=role if role not in ("Man", "Woman", "Male", "Female") else "", b=r["brief"], d=r["short"],
        p=links(c[2]), i=links(c[3]), m=links(c[4]), k=links(c[5]), t=plain(c[6]).strip("> "), v=sorted(r["v"]), s=r["s"], a=r["also"][:6]).items() if v}
print(len(people), "people", collections.Counter(p.get("e") for p in people.values()).most_common(40))
# The record for Judah mixes the man with the tribe and the kingdom.
judah = people["H3063G"]
judah.pop("a", None)
judah["d"] = "Judah was the fourth son of Jacob and Leah. The tribe, the southern kingdom and later the province of Judea took his name, so many verses listed here mean the people or the land."
write("people.json", people)

# ---------- places
tp = [r for r in recs if r["kind"] == "PLACE"]
at = collections.defaultdict(list)
for r in tp:
    for v in r["v"]: at[v].append(r)
places = []; joined = 0; used = set()
for line in open(f"{GEO}/ancient.jsonl", encoding="utf-8"):
    a = json.loads(line); vs = sorted({ref(v["osis"]) for v in a.get("verses", [])} - {0})
    if not vs: continue
    name = re.sub(r" \d+$", "", a["friendly_id"]); sites = []; unknown = 0
    for i in a["identifications"]:
        score = i["score"]["time_total"]; lone = not i["score"].get("time_values")
        d = plain(i["description"])
        res = next((r for r in i["resolutions"] if r.get("lonlat")), None)
        if not res:
            if not sites and i is a["identifications"][0]: unknown = 1
            continue
        if score < 60 and sites: continue
        lon, lat = map(float, res["lonlat"].split(","))
        sites.append([round(lon, 4), round(lat, 4), 1000 if lone else score, re.sub(r"(?<=[a-z]) \d+$", "", d)[:90]])
    # the same place in the name records: shares verses and a similar name
    key = lambda s: re.sub(r"[^a-z]", "", s.lower())
    n = collections.Counter(id(r) for v in vs for r in at[v]); best = None
    for r in {id(r): r for v in vs for r in at[v]}.values():
        names = {key(x) for x in [r["name"], *r["also"]]}; k = key(name)
        same = k in names or any(len(x) > 3 and (x.startswith(k[:5]) or k.startswith(x[:5])) for x in names)
        share = n[id(r)] / min(len(vs), len(r["v"]))
        if same and share > .3 or share > .8 and n[id(r)] > 2:
            sc = share + (k in names) + n[id(r)] / 1000
            if not best or sc > best[0]: best = (sc, r)
    p = dict(n=name, k=a["types"][0] if a["types"][0] != "special" else (a["types"] + ["place"])[1], v=vs, at=sites[:5])
    if unknown: p["u"] = 1
    if best: joined += 1; r = best[1]; used.add(id(r)); p["s"] = r["s"]; p["d"] = r["short"] or r["brief"]
    places.append(p)
print(len(places), "places,", joined, "joined,", sum(not p["at"] for p in places), "without a site; name records not on the map:", [r["name"] for r in tp if id(r) not in used and len(r["v"]) > 5])
write("places.json", places)
