"""Packs who is speaking, the Old Testament in the New, manuscript differences, the Gospels side by side
and the Greek Old Testament into data/deeper.zip.
   python3 deeper.py DATA_DIR LXX_DIR OUT.zip
   DATA_DIR: the files of bibles.zip, original.zip and reference.zip together. LXX_DIR: the output of greek_ot.py.
   The sources are in deeper/."""
import sys, re, json, os, difflib, functools, unicodedata, zipfile
DATA, LXX, OUT = sys.argv[1:4]
SRC = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'deeper')
B = 'Gen Exo Lev Num Deu Jos Jdg Rut 1Sa 2Sa 1Ki 2Ki 1Ch 2Ch Ezr Neh Est Job Psa Pro Ecc Sng Isa Jer Lam Eze Dan Hos Joe Amo Oba Jon Mic Nam Hab Zep Hag Zec Mal Mat Mrk Luk Jhn Act Rom 1Co 2Co Gal Eph Php Col 1Th 2Th 1Ti 2Ti Tit Phm Heb Jas 1Pe 2Pe 1Jn 2Jn 3Jn Jud Rev'.split()
books = json.load(open(f'{DATA}/books.json'))
bad = []


@functools.lru_cache(None)
def chapter(kind, b, c):
    p = f'{LXX if kind == "lxx" else DATA + "/" + kind}/{b}/{c}.json'
    return json.load(open(p)) if os.path.exists(p) else {}


def parse(s):
    m = re.fullmatch(r'(\w{3}) (\d+):(\d+)(?:-(?:(\d+):)?(\d+))?', s.strip())
    if not m: bad.append(f'not a reference: {s}'); return [0, 0]
    b, c, v = B.index(m[1]) + 1, int(m[2]), int(m[3]); c2, v2 = int(m[4] or c), int(m[5] or v)
    for x, y in ((c, v), (c2, v2)):
        if x > books[b - 1]['ch'] or y > books[b - 1]['v'][x - 1]: bad.append(f'no such verse: {s}')
    if (c2, v2) < (c, v): bad.append(f'backwards: {s}')
    return [b * 1000000 + c * 1000 + v, b * 1000000 + c2 * 1000 + v2]


def curl(s):
    s = re.sub(r'(^|[\s(\[])"', r'\1“', s).replace('"', '”')
    s = re.sub('”([.,])', r'\1”', s)
    return re.sub(r"(^|[\s(\[“])'", r'\1‘', s).replace("'", '’')


def lines(name):
    for n, l in enumerate(open(f'{SRC}/{name}', encoding='utf-8'), 1):
        l = l.rstrip('\n')
        if re.search('[–—→]', l): bad.append(f'{name}:{n} dash')
        if l and l[0] != '#': yield n, l


# ---------- who is speaking
names, turns = {}, []
idx = lambda s: [names.setdefault(x, len(names)) for x in s.split(' & ')] if s else []
for n, l in lines('speeches.tsv'):
    at, who, to = l.split('\t')
    m = re.fullmatch(r'(\w{3}) (\d+):(\d+)\.(\d+)-(\d+):(\d+)\.(\d+)', at); b = B.index(m[1]) + 1; r = [int(x) for x in m.groups()[1:]]
    if not str(r[1]) in chapter('orig', b, r[0]): bad.append(f'speeches.tsv:{n} no verse')
    turns.append([b * 1000000 + r[0] * 1000 + r[1], r[2], b * 1000000 + r[3] * 1000 + r[4], r[5], idx(curl(who)), idx(curl(to))])
speeches = {'names': list(names), 'turns': turns}

# ---------- the Old Testament in the New
def bare(s): return re.sub(r'[^α-ω]', '', ''.join(c for c in unicodedata.normalize('NFD', s.lower()) if not unicodedata.combining(c)).replace('ς', 'σ'))


lemma = {}
for bk in range(40, 67):
    for c in range(1, books[bk - 1]['ch'] + 1):
        for ws in chapter('orig', bk, c).values():
            for w in ws: lemma.setdefault(bare(w['t']), bare(w.get('l') or w['t']))
SMALL = {bare(x) for x in 'ὁ καί δέ ἐν εἰς ἐκ ἐγώ σύ αὐτός οὗτος ὅς εἰμί γάρ ὅτι οὐ μή ἐπί πρός ἀπό διά κατά ἀλλά τέ ἄν ὡς περί μετά ὑπό παρά τίς τις ἐάν εἰ ἵνα πᾶς'.split()}


def alike(a, z):
    """Words that two Greek texts share, as positions: in the same order, or any word that is not a common little one."""
    m = difflib.SequenceMatcher(None, a, z, autojunk=False); x, y = set(), set()
    for i, j, n in m.get_matching_blocks():
        run = range(n)
        if any(a[i + k] not in SMALL for k in run): x |= {i + k for k in run}; y |= {j + k for k in run}
    other = {w for w in a if len(w) > 3 and w not in SMALL} & set(z)
    return x | {i for i, w in enumerate(a) if w in other}, y | {i for i, w in enumerate(z) if w in other}


def span(kind, a, z):
    b = a // 1000000
    for c in range(a // 1000 % 1000, z // 1000 % 1000 + 1):
        for v, t in sorted(chapter(kind, b, c).items(), key=lambda x: int(x[0])):
            i = b * 1000000 + c * 1000 + int(v)
            if a <= i <= z and int(v): yield i, t


uses = []
for n, l in lines('ot-in-nt.txt'):
    p = [x.strip() for x in l.split('|')]
    if len(p) != 4 or p[2] not in ('q', 'a'): bad.append(f'ot-in-nt.txt:{n}'); continue
    here = parse(p[0]); nt = [(i, k, lemma[bare(w['t'])]) for i, ws in span('orig', *here) for k, w in enumerate(ws) if w.get('e') != 1]
    marks, src = {}, []
    for s in p[1].split(';'):
        a, z = parse(s); lx = [(i, k, lemma.get(bare(w), bare(w))) for i, t in span('lxx', a, z) for k, w in enumerate(t[1].split())]
        x, y = alike([w[2] for w in nt], [w[2] for w in lx]) if lx and z - a < 40 and here[1] - here[0] < 12 else ((), ())
        there = {}
        for k in y: there.setdefault(lx[k][0], []).append(lx[k][1])
        for k in x: marks.setdefault(nt[k][0], set()).add(nt[k][1])
        src.append([a, z, {k: sorted(v) for k, v in there.items()}])
    uses.append([*here, src, 1 if p[2] == 'q' else 0, curl(p[3]), {k: sorted(v) for k, v in marks.items()}])
uses.sort(key=lambda u: u[:2])

# ---------- where ancient copies differ
differ, cur = [], None
for n, l in lines('manuscripts.txt'):
    if l[0] == '@':
        p = [x.strip() for x in l[1:].split('|')]; cur = [*parse(p[0]), curl(p[1]), int(p[2]), []]; differ.append(cur)
    else: cur[4].append(curl(l))
bad += [f'manuscripts.txt {d[2]}: {len(d[4])} parts' for d in differ if len(d[4]) != 4]
differ.sort(key=lambda d: d[:2])

# ---------- the Gospels side by side
events = []
for n, l in lines('gospels.txt'):
    if l[0] == '=': events.append([curl(l[1:].strip()), []]); continue
    p = [x.strip() for x in l.split('|')]
    if len(p) != 6: bad.append(f'gospels.txt:{n}'); continue
    events[-1][1].append([curl(p[0]), [parse(f'{g} {r}') if r else 0 for g, r in zip(('Mat', 'Mrk', 'Luk', 'Jhn'), p[1:5])], curl(p[5])])

if bad: sys.exit('\n'.join(bad))
with zipfile.ZipFile(OUT, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as f:
    def put(name, data): f.writestr(zipfile.ZipInfo(name, (2026, 1, 1, 0, 0, 0)), json.dumps(data, ensure_ascii=False, separators=(',', ':')), zipfile.ZIP_DEFLATED, 9)
    put('speeches.json', speeches); put('quotes.json', uses); put('manuscripts.json', differ); put('gospels.json', events)
    for b in range(1, 40):
        for c in range(1, books[b - 1]['ch'] + 1): put(f'lxx/{b}/{c}.json', chapter('lxx', b, c))
print(len(turns), 'speeches,', len(names), 'names,', len(uses), 'uses of the Old Testament,', len(differ), 'differences,', sum(len(s[1]) for s in events), 'events,', os.path.getsize(OUT) // 1000, 'KB')
