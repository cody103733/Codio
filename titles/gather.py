"""Collects what the movie data is made of: python3 gather.py WORK

  WORK/list_*.csv   every film and show with an IMDb id and an English Wikipedia page   Wikidata (CC0)
  WORK/text/*.json  categories, first paragraphs and plot of each page                  Wikipedia (CC BY-SA 4.0)
  WORK/views.json   how often each page was read in the last 60 days                    Wikipedia

"python3 gather.py WORK fresh" also asks again for the views of new and popular titles: the weekly refresh.
Nothing comes from IMDb or TMDB: neither lets its data be passed on. What is already in WORK is kept, so it can be
stopped and started again; delete a file to fetch it again. Views take hours, but build.py works with whatever is there.
"""
import csv, glob, gzip, json, os, queue, re, sys, threading, time, urllib.parse, urllib.request

# Views are slow to ask for; below this many, languages say enough.
MOST_VIEWS = 30_000
HEAD = {"User-Agent": "CodioTitles/1.0 (movie data builder)", "Accept-Encoding": "gzip"}
# Wikidata class -> kind, and how many languages have a page (big classes in slices, or the query runs out of time).
ALL = [(1, 400)]
CLASSES = {
    "Q11424": ("movie", [(2, 3), (4, 5), (6, 8), (9, 14), (15, 400)]),  # film
    "Q5398426": ("series", [(1, 2), (3, 5), (6, 400)]),  # television series
    **{c: ("movie", ALL) for c in ("Q506240", "Q202866", "Q24869", "Q29168811", "Q20650540", "Q220898", "Q93204")},
    **{c: ("series", ALL) for c in ("Q1259759", "Q63952888", "Q581714", "Q117467246", "Q15416")},
}


def post(url, form, accept=None):
    err = None
    for t in range(6):
        try:
            head = dict(HEAD, **({"Accept": accept} if accept else {}))
            r = urllib.request.urlopen(urllib.request.Request(url, urllib.parse.urlencode(form).encode(), head), timeout=90)
            b = r.read()
            return (gzip.decompress(b) if r.headers.get("Content-Encoding") == "gzip" else b).decode()
        except Exception as e:
            err = e
            time.sleep(4 * (t + 1))
    raise err


def pages(**ask):
    """The answers of Wikipedia for up to 50 titles, piece by piece."""
    more = {}
    while True:
        j = json.loads(post("https://en.wikipedia.org/w/api.php", dict(ask, format="json", formatversion="2", action="query", maxlag="5", **more)))
        if "error" in j:
            time.sleep(4)
            continue
        yield from j["query"]["pages"]
        if "continue" not in j:
            return
        more = j["continue"]


def lists(work):
    for c, (kind, slices) in CLASSES.items():
        for lo, hi in slices:
            path = f"{work}/list_{kind}_{c}_{lo}.csv"
            if not os.path.exists(path):
                text = post("https://query.wikidata.org/sparql", {"query": f"""SELECT ?item ?imdb ?links ?title WHERE {{
                    ?item wdt:P31 wd:{c}; wdt:P345 ?imdb; wikibase:sitelinks ?links. FILTER(?links>={lo} && ?links<={hi})
                    ?a schema:about ?item; schema:isPartOf <https://en.wikipedia.org/>; schema:name ?title. }}"""}, "text/csv")
                open(path, "w").write(text)


def load(work):
    """{page title: {imdb, kind, links}}"""
    out = {}
    for f in sorted(glob.glob(f"{work}/list_*.csv")):
        kind = os.path.basename(f).split("_")[1]
        for r in csv.DictReader(open(f)):
            if re.fullmatch(r"tt\d{7,9}", r["imdb"]):
                o = out.setdefault(r["title"], {"imdb": r["imdb"], "kind": kind, "links": 0})
                o["links"] = max(o["links"], int(r["links"]))
    return out


def texts(work):
    out = {}
    for f in glob.glob(f"{work}/text/*.json"):
        out.update(json.load(open(f)))
    return out


def strip(s):
    s = re.sub(r"<!--.*?-->|<ref[^>/]*/>|<ref.*?</ref>", "", s, flags=re.S)
    for _ in range(6):
        n = re.sub(r"\{\{[^{}]*\}\}", "", s)
        if n == s:
            break
        s = n
    s = re.sub(r"\{\|.*?\|\}", "", s, flags=re.S)
    s = re.sub(r"\[\[(?:File|Image):(?:[^\[\]]|\[\[[^\]]*\]\])*\]\]", "", s)
    s = re.sub(r"\[\[(?:[^\]|]*\|)?([^\]]*)\]\]", r"\1", s)
    s = re.sub(r"\[https?:\S+ ?([^\]]*)\]", r"\1", s)
    return re.sub(r"\s+", " ", re.sub(r"'{2,}|<[^>]+>|&nbsp;", " ", s)).strip()


PLOT = r"\n==\s*(?:Plot|Synopsis|Premise|Plot summary|Overview|Series overview|Story|Format|Summary)[^=\n]*==\s*\n(.*?)(?=\n==[^=]|\Z)"


def parse(s):
    plot = re.search(PLOT, s, re.S | re.I)
    short = re.search(r"\{\{Short description\|([^}|]+)", s)
    return {
        "c": re.findall(r"\[\[Category:\s*([^\]|]+)", s),
        "l": strip(re.split(r"\n==[^=]", s, maxsplit=1)[0])[:1500],
        "p": strip(plot.group(1))[:3000] if plot else "",
        "s": short.group(1) if short else "",
    }


def at_once(jobs, do, threads=4):
    todo = queue.Queue()
    for j in jobs:
        todo.put(j)

    def work():
        while True:
            try:
                j = todo.get_nowait()
            except queue.Empty:
                return
            try:
                do(j)
            except Exception as e:
                print("skipped", e, flush=True)
            if todo.qsize() % 50 == 0:
                print(todo.qsize(), "to go", flush=True)

    all = [threading.Thread(target=work) for _ in range(threads)]
    [t.start() for t in all]
    [t.join() for t in all]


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


def fetch_views(work, titles, again=()):
    path = f"{work}/views.json"
    views = json.load(open(path)) if os.path.exists(path) else {}
    left = [t for t in titles if t not in views or t in again]
    lock = threading.Lock()

    def do(some):
        got = dict.fromkeys(some, 0)
        for p in pages(prop="pageviews", pvipdays="60", titles="|".join(some)):
            got[p["title"]] = got.get(p["title"], 0) + sum(x or 0 for x in (p.get("pageviews") or {}).values())
        with lock:
            views.update(got)
            json.dump(views, open(path + ".new", "w"))
            os.replace(path + ".new", path)

    at_once([left[i : i + 50] for i in range(0, len(left), 50)], do)


if __name__ == "__main__":
    work = sys.argv[1]
    lists(work)
    all = load(work)
    # Pages in many languages first; a show needs fewer than a film to be known.
    order = sorted((t for t, o in all.items() if o["links"] >= 4 or o["kind"] == "series"), key=lambda t: -all[t]["links"])
    print(len(order), "titles", flush=True)
    fetch_texts(work, order)
    # New titles first: they are known in few languages yet, so only the views tell which ones matter.
    year = str(time.gmtime().tm_year - 2)
    new = {t for t, x in texts(work).items() if any(c[:4] >= year and c[:4].isdigit() and c[4:5] == " " for c in x["c"])}
    known = [t for t in order if t not in new][:MOST_VIEWS]
    fetch_views(work, sorted(new) + known, new | set(known[:3000]) if "fresh" in sys.argv else ())
