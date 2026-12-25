"""Collects what the music data is made of: python3 collect.py WORK

  WORK/slice_*.csv     every artist and album with a MusicBrainz id                      Wikidata (CC0)
  WORK/heard_*.json    how many people listen to each                                    ListenBrainz (CC0)
  WORK/pages.json      the English Wikipedia page of the best known ones                 Wikidata (CC0)
  WORK/about_*.json    name, year, country; an album's artist                            MusicBrainz (CC0), through ListenBrainz
  WORK/text/*.json     genres, instruments, categories, first paragraphs and style       Wikipedia (CC BY-SA 4.0)

MusicBrainz' own tags and genres are left out: those are for non-commercial use only. What is already in WORK is kept,
so it can be stopped and started again; delete a file to fetch it again.
"""
import json, os, re, sys, threading, time, urllib.error, urllib.request

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "titles"))
from gather import at_once, pages, post, strip  # noqa: E402  (titles/gather.py)

WIKIDATA = "https://query.wikidata.org/sparql"
LISTENBRAINZ = "https://api.listenbrainz.org/1/"
KINDS = {"artist": "P434", "album": "P436"}
# How many of each to look up a page for, and how many with a page to keep.
LOOK, KEEP = 60_000, 24_000
SLICE = 60_000


def sparql(query):
    return post(WIKIDATA, {"query": query}, "text/csv").replace("\r", "").strip().split("\n")[1:]


def listenbrainz(path, body=None):
    """One call, slowing down when ListenBrainz says so."""
    err = None
    for t in range(8):
        try:
            head = {"User-Agent": "CodioTunes/1.0 (music data builder)", "Content-Type": "application/json"}
            r = urllib.request.urlopen(urllib.request.Request(LISTENBRAINZ + path, body and json.dumps(body).encode(), head), timeout=60)
            j = json.load(r)
            if int(r.headers.get("X-RateLimit-Remaining") or 9) < 4:
                time.sleep(float(r.headers.get("X-RateLimit-Reset-In") or 3))
            return j
        except Exception as e:
            err = e
            time.sleep(3 * (t + 1))
    raise err


def save(path, j):
    json.dump(j, open(path + ".new", "w"))
    os.replace(path + ".new", path)


def ids(work, kind):
    """{MusicBrainz id: its Wikidata ids}, the oldest first: a newer one with the same id is an anniversary edition or a side project."""
    prop, out = KINDS[kind], {}
    total = int(sparql(f"SELECT (COUNT(*) AS ?n) WHERE {{ ?a wdt:{prop} ?m }}")[0])
    for at in range(0, total, SLICE):
        path = f"{work}/slice_{prop}_{at}.csv"
        if not os.path.exists(path):
            rows = sparql(f"SELECT ?a ?m WHERE {{ SERVICE bd:slice {{ ?a wdt:{prop} ?m. bd:serviceParam bd:slice.offset {at}; bd:slice.limit {SLICE} }} }}")
            open(path, "w").write("item,id\n" + "\n".join(rows))
        for line in open(path).read().split("\n")[1:]:
            item, _, m = line.strip().partition(",")
            if re.fullmatch(r"[0-9a-f-]{36}", m):
                out.setdefault(m, set()).add(item.rsplit("/", 1)[1])
    return {m: sorted(q, key=lambda x: int(x[1:])) for m, q in out.items()}


def heard(work, kind, known):
    """{MusicBrainz id: how many people listen}"""
    path, lock = f"{work}/heard_{kind}.json", threading.Lock()
    out = json.load(open(path)) if os.path.exists(path) else {}
    left = [m for m in known if m not in out]
    name = {"artist": "artist", "album": "release-group"}[kind]
    field = name.replace("-", "_") + "_mbid"

    def do(some):
        got = dict.fromkeys(some, 0)
        got.update((x[field], x["total_user_count"] or 0) for x in listenbrainz("popularity/" + name, {field + "s": some}))
        with lock:
            out.update(got)

    at_once([left[i : i + 1000] for i in range(0, len(left), 1000)], do, 3)
    save(path, out)
    return out


def find_pages(work):
    """{page title: {id, kind, heard}}, the best known first"""
    path = f"{work}/pages.json"
    if os.path.exists(path):
        return json.load(open(path))
    out = {}
    for kind in KINDS:
        known = ids(work, kind)
        people = heard(work, kind, known)
        best = sorted((m for m in known if people[m] > 0), key=lambda m: -people[m])[:LOOK]
        print(kind, len(known), "known,", len(best), "looked up", flush=True)
        title = {}
        for i in range(0, len(best), 2000):
            items = " ".join("wd:" + q for m in best[i : i + 2000] for q in known[m])
            for row in sparql(f"SELECT ?a ?t WHERE {{ VALUES ?a {{ {items} }} ?w schema:about ?a; schema:isPartOf <https://en.wikipedia.org/>; schema:name ?t }}"):
                item, _, t = row.partition(",")
                title[item.rsplit("/", 1)[1]] = t[1:-1].replace('""', '"') if t.startswith('"') else t
        kept = 0
        for m in best:
            t = next((title[q] for q in known[m] if q in title), None)
            if t and t not in out and kept < KEEP:
                out[t] = {"id": m, "kind": kind, "heard": people[m]}
                kept += 1
    save(path, out)
    return out


def about(work, kind, wanted):
    path, lock = f"{work}/about_{kind}.json", threading.Lock()
    out = json.load(open(path)) if os.path.exists(path) else {}
    left = [m for m in wanted if m not in out]

    def do(some):
        got = {}
        if kind == "artist":
            for x in listenbrainz("metadata/artist/?artist_mbids=" + ",".join(some)):
                if x:
                    got[x["artist_mbid"]] = {"name": x["name"], "from": x.get("begin_year"), "to": x.get("end_year"), "area": x.get("area"), "type": x.get("type")}
        else:
            for m, x in listenbrainz("metadata/release_group/?inc=artist&release_group_mbids=" + ",".join(some)).items():
                by = x.get("artist") or {}
                g = x["release_group"]
                got[m] = {"name": g["name"], "date": g.get("date"), "type": g.get("type"), "by": by.get("name"),
                          "artist": ((by.get("artists") or [{}])[0]).get("artist_mbid")}
        with lock:
            out.update(got)
            if len(out) % 2000 < 50:
                save(path, out)

    at_once([left[i : i + 50] for i in range(0, len(left), 50)], do, 3)
    save(path, out)
    return out


def field(s, name):
    """What the infobox says for `name`, up to the next field."""
    m = re.search(r"\n?\|\s*" + name + r"\s*=(.*?)(?=\n\s*\|\s*[\w ]+=|\n\}\}|\|\s*[a-z_]+\s*=)", s, re.S | re.I)
    return re.sub(r"<!--.*?-->|<ref[^>/]*/>|<ref.*?</ref>", "", m.group(1), flags=re.S) if m else ""


def names(s):
    """The entries of a list: links first, else what stands between the bullets."""
    links = [x.split("|")[0].split("#")[0] for x in re.findall(r"\[\[([^\]]+)\]\]", s)]
    rest = re.sub(r"\[\[[^\]]*\]\]", "", s)
    rest = [x for x in re.split(r"[*|{}\n,•·]|<br\s*/?>", rest)]
    return [x.strip().lower() for x in links + rest if 1 < len(x.strip()) < 40 and "=" not in x]


STYLE = r"\n==+\s*[^=\n]*(?:musical style|artistry|style|influences|composition|music and lyrics|\bmusic\b|lyrics|themes|sound)[^=\n]*==+\s*\n(.*?)(?=\n==|\Z)"


def parse(s):
    style = re.search(STYLE, s, re.S | re.I)
    short = re.search(r"\{\{Short description\|([^}|]+)", s, re.I)
    return {
        "g": names(field(s, "genres?")),
        "i": names(field(s, "instruments?")),
        "o": strip(field(s, "origin") or field(s, "birth_place"))[:100],
        "c": re.findall(r"\[\[Category:\s*([^\]|]+)", s),
        "l": strip(re.split(r"\n==[^=]", s, maxsplit=1)[0])[:1200],
        "m": strip(style.group(1))[:1500] if style else "",
        "s": short.group(1) if short else "",
    }


def texts(work):
    import glob

    out = {}
    for f in glob.glob(f"{work}/text/*.json"):
        out.update(json.load(open(f)))
    return out


def fetch_texts(work, titles):
    os.makedirs(f"{work}/text", exist_ok=True)
    have = texts(work)
    left = [t for t in titles if t not in have]
    n = int(time.time())

    def do(i):
        out = {}
        for p in pages(prop="revisions", rvprop="content", rvslots="main", titles="|".join(left[i : i + 50])):
            if p.get("revisions"):
                out[p["title"]] = parse(p["revisions"][0]["slots"]["main"]["content"])
        json.dump(out, open(f"{work}/text/{n}_{i}.json", "w"))

    at_once(range(0, len(left), 50), do)


if __name__ == "__main__":
    work = sys.argv[1]
    found = find_pages(work)
    for kind in KINDS:
        about(work, kind, [o["id"] for o in found.values() if o["kind"] == kind])
    # Best known first, so a stopped run has the ones that matter.
    # Twice: Wikipedia turns some away when it's busy.
    for _ in range(2):
        fetch_texts(work, sorted(found, key=lambda t: -found[t]["heard"]))
    print(len(found), "pages", flush=True)
