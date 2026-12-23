#!/usr/bin/env python3
"""Creeds, confessions and catechisms, tied to the verses they cite, for data/confessions.zip.

Usage: python3 -I tools/confessions.py SOURCES DATA OUT.zip
SOURCES: a folder with copies of
  confessions-corpus   github.com/iandbuchanan/confessions-corpus   old printings, checked word by word against scans (public domain)
  creeds.json          github.com/NonlinearFruit/Creeds.json        where the Westminster proofs stand, and four Baptist texts (public domain)
  compendium           github.com/reformed-standards/compendium     where the Heidelberg and Shorter Catechism proofs stand
  1689Confession       github.com/BaptistSymbolics/1689Confession   where the 1689 proofs stand (CC0)
  open-christian-data  github.com/eve-coda/open-christian-data      Schaff's Creeds of Christendom, vol. 3 (public domain)
  1670 1722 273 6744   the GITenberg copies of Luther's Small and Large Catechisms, the Smalcald Articles and the Apology
DATA: the unpacked data folder (books.json).

Writes confessions.json: {docs: [{id, name, short, year, group, cite, note}], at: {book: {chapter: [[verse, last verse, doc, unit, paragraph, part]]}}}
and confessions/ID.json: {pages: [[name, first unit, last unit]], units: [{n: "1.6", h: heading, q: question, p: [paragraph: [[text, [[verse id, last verse id]]]]]}]}.
A part is the piece of a sentence that a proof belongs to, as the document itself marks it. Verse 0 stands for a whole chapter.

Creeds.json also holds wordings of the Heidelberg Catechism, Belgic Confession and Apostles' Creed that are still under
copyright, though it calls them public domain. They are not used. Of the texts here, only the place of a proof mark is
ever taken from a second copy; the words always come from the printing that is named.
"""
import collections, difflib, json, os, re, sys, tomllib, zipfile
import yaml

SRC, DATA, OUT = sys.argv[1:4]
BOOKS = json.load(open(f'{DATA}/books.json'))
VERSES = {b['n']: b['v'] for b in BOOKS}
bad = []

# ---- Scripture references, in every form these books print them ----
NAMES = '''Gen Ge|Exod Exo Ex|Lev|Num Numb|Deut Deu Dt|Josh Jos|Judg Jdg|Ruth|1Sam 1Sa|2Sam 2Sa|1Kgs 1Kings 1Ki 1Kin|2Kgs 2Kings 2Ki 2Kin|1Chr 1Chron 1Chronicles 1Ch|2Chr 2Chron 2Chronicles 2Ch|Ezra|Neh|Esth Est|Job|Ps Psa Psalm Psalms Psal Pss|Prov Pro Prv|Eccl Ecc Eccles|Song Cant Canticles SongofSolomon Sol|Isa Is Esa Esai Esaias|Jer|Lam|Ezek Eze Ez|Dan|Hos|Joel|Amos|Obad Ob|Jonah Jon|Mic|Nah|Hab|Zeph Zep|Hag|Zech Zec Zach|Mal|Matt Mat Mt|Mark Mar Mk|Luke Luk Lk|John Joh Jn|Acts Act|Rom Ro|1Cor|2Cor|Gal|Eph Ephes|Phil Philip|Col Coloss|1Thess 1Thes 1Th|2Thess 2Thes 2Th|1Tim|2Tim|Titus Tit|Phlm Philem Phile|Heb Hebr|Jas James Jam|1Pet 1Pe|2Pet 2Pe|1John 1Joh 1Jn|2John 2Joh 2Jn|3John 3Joh 3Jn|Jude|Rev Apoc'''.split('|')
BOOK = {a.lower(): i + 1 for i, l in enumerate(NAMES) for a in l.split()} | {b['name'].replace(' ', '').lower(): b['n'] for b in BOOKS} | {b['osis'].lower(): b['n'] for b in BOOKS}
ROMAN = {'i': 1, 'v': 5, 'x': 10, 'l': 50, 'c': 100}


def number(s):
    if s.isdigit(): return int(s)
    t = [ROMAN[c] for c in s.lower()]
    return sum(-n if i + 1 < len(t) and t[i + 1] > n else n for i, n in enumerate(t))


def span(b, c, v, z, where):
    """One verse or run of verses as [id, id], or None (and a complaint) when the Bible has no such verse."""
    if b not in VERSES or not 1 <= c <= len(VERSES[b]): bad.append(f'{where}: no chapter {b} {c}'); return None
    n = VERSES[b][c - 1]
    if v == 0: return [b * 1000000 + c * 1000, b * 1000000 + c * 1000]
    if v > n: bad.append(f'{where}: no verse {BOOKS[b - 1]["name"]} {c}:{v}'); return None
    if z > n or z < v: bad.append(f'{where}: ends at {BOOKS[b - 1]["name"]} {c}:{z}'); z = v
    return [b * 1000000 + c * 1000 + v, b * 1000000 + c * 1000 + z]


def osis(refs, where):
    """"1Cor.2.9-1Cor.2.10", "Ps.51", "1Sam.2.12,1Sam.2.17"."""
    out = []
    for r in ','.join(refs).split(','):
        r = r.strip()
        if not r: continue
        a, _, z = r.partition('-'); a = a.split('.'); z = z.split('.') if z else a; b = BOOK.get(a[0].lower())
        if not b: bad.append(f'{where}: {r}'); continue
        if len(a) == 2 and len(VERSES[b]) == 1: a = [a[0], '1', a[1]]; z = [z[0], '1', z[-1]]
        c, v = int(a[1]), int(a[2]) if len(a) > 2 else 0; c2, v2 = int(z[1]), int(z[2]) if len(z) > 2 else 0
        if c2 == c: out.append(span(b, c, v, v2 or v, where))
        elif v == 0: out += [span(b, x, 0, 0, where) for x in range(c, c2 + 1)]
        else: out += [span(b, c, v, VERSES[b][c - 1], where)] + [span(b, x, 1, VERSES[b][x - 1], where) for x in range(c + 1, c2)] + [span(b, c2, 1, v2, where)]
    return tidy(out)


def tidy(l):
    """Runs that touch become one, and nothing stands twice."""
    out = []
    for x in l:
        if not x: continue
        if out and x[0] % 1000 and out[-1][0] % 1000 and x[0] // 1000 == out[-1][0] // 1000 and out[-1][0] <= x[0] <= out[-1][1] + 1: out[-1][1] = max(out[-1][1], x[1])
        elif x not in out: out.append(list(x))
    return out


NAME = '|'.join(sorted({re.sub(r'^([123])', r'\1 ?', a) for l in NAMES for a in l.split()} | {b['name'].replace(' ', ' ?') for b in BOOKS}, key=len, reverse=True))
NUM = r'(?:\d+|[ivxlcIVXLC]+(?=[.,:]))'
VERSE = r'(?:\s?\d+(?:\s?[-–—]\s?\d+)?(?![:,.]\s?\d+\s?[:.])(?!\d|\s?(?:Cor|Tim|Pet|John|Thess|Sam|Kings|Chron|Joh)\b))'
CITE = re.compile(rf'(?<![A-Za-z0-9])({NAME})\.?,?\s?(?:chap\. ?)?({NUM})[.,:]\s?(?:ver\. ?)?(\d+(?:\s?[-–—]\s?\d+)?(?:,{VERSE}|\. ?\d+(?!\s?(?:Cor|Tim|Pet|John|Thess|Thes|Sam|Kings|Chron|Joh)\b)(?=[^\d:.,]|\.[^\d]|$))*)((?:;\s?{NUM}[.,:]\s?\d+(?:\s?[-–—]\s?\d+)?(?:,{VERSE})*)*)', re.I)


def inline(text, where):
    """Every reference printed in a sentence."""
    out = []
    for m in CITE.finditer(text):
        if m[1][0].islower(): continue
        b = BOOK[m[1].replace(' ', '').lower()]
        for c, vs in [(m[2], m[3])] + [tuple(re.split(r'[.,:]', x.strip(), maxsplit=1)) for x in m[4].split(';') if x.strip()]:
            for v in re.split(r'[,.]', vs):
                v = re.split(r'[-–—]', v.strip())
                if v[0].strip().isdigit(): out.append(span(b, number(c.strip()), int(v[0]), int(v[-1]), f'{where} "{m[0]}"'))
    return tidy(out)


# ---- Proof marks: from a second copy onto the words of the printing we use ----
norm = lambda w: re.sub(r"[^a-z0-9]", '', w.lower().replace('æ', 'e'))


def cut(text, marks, where):
    """text in parts, each ending where a mark stands. marks: [(how many words come before it, refs)], counted in `other`."""
    toks = [m for m in re.finditer(r'\S+', text)]; out = []; at = 0
    byend = collections.OrderedDict()
    for i, refs in marks: byend.setdefault(i, []).extend(refs)
    for i, refs in sorted(byend.items()):
        end = toks[min(i, len(toks)) - 1].end() if i > 0 else 0
        if end <= at:
            if out: out[-1][1] = tidy(out[-1][1] + refs); continue
            end = toks[0].end()
        out.append([text[at:end], tidy(refs)]); at = end
    if text[at:]: out.append([text[at:], []])
    return out


def carry(base, words, marks, where):
    """Moves marks counted in `words` to the same place in `base`."""
    b = [norm(t) for t in base.split()]; o = [norm(t) for t in words]
    sm = difflib.SequenceMatcher(None, o, b, autojunk=False); blocks = sm.get_matching_blocks(); r = sm.ratio()
    if r < .8 and marks: bad.append(f'{where}: the two copies differ ({r:.2f})')
    out = []
    for i, refs in marks:
        best = 0
        for x in blocks:
            if x.a < i and x.size: best = x.b + min(i - x.a, x.size); 
        gap = i - max([x.a + min(i - x.a, x.size) for x in blocks if x.a < i and x.size] or [0])
        out.append((best + (gap if gap and gap < 4 else 0), refs))
    return out


def marked(text, proofs, where, mark=r'\[(\w+)\]'):
    """Splits a text with [1] marks into its words and the places of the marks."""
    words, marks = [], []
    for i, piece in enumerate(re.split(mark, text)):
        if i % 2: marks.append((len(words), osis(proofs.get(piece) or [], where)))
        else: words += [w for w in piece.split() if norm(w)]
    return words, [m for m in marks if m[1]]


def whole(text):
    """Words that carry letters, so that a lone dash does not shift the count."""
    return re.sub(r'\s+([—–-])\s+', r' \1 ', text)


def sentences(text, where):
    """A text whose references are printed in it: each sentence that has some is a part of its own."""
    out = []
    ends = [m.end() for m in re.finditer(r'(?<![A-Z\d])(?<!\b[A-Z][a-z])(?<!\b[A-Z][a-z]{2})(?<!\b[A-Z][a-z]{3})(?<!\b[ivxlc])(?<!\b[ivxlc]{2})(?<!\b[ivxlc]{3})(?<!\b[ivxlc]{4})(?<!\bver)(?<!\bsq)(?<!sqq)(?<!etc)(?<!i\.e)[.?!][”’"\')\]]*\s+(?=[“‘"(\[A-Z])', text)]
    at = 0; pieces = []
    for e in ends + [len(text)]:
        if text[at:e]: pieces.append(text[at:e]); at = e
    for p in pieces:
        refs = inline(p, where)
        # A sentence that is only the reference belongs to the one before it.
        if refs and out and len(re.sub(r'[^A-Za-z]', '', CITE.sub('', p))) < 8 and not out[-1][1]: out[-1][0] += p; out[-1][1] = refs
        elif refs: out.append([p, refs])
        elif out and not out[-1][1]: out[-1][0] += p
        else: out.append([p, []])
    return out


curly = lambda t: re.sub(r"(^|[\s(\[“])'", r'\1‘', re.sub(r'(^|[\s(\[—‘])"', r'\1“', t).replace('"', '”')).replace("'", '’')
lone = lambda s: s[:1] + s[1:].lower() if len(s) > 1 and s.isupper() else s
def first(t):
    """Old printings set the first word in capitals: THE Holy Scripture."""
    return re.sub(r"^([A-Z])([A-Z]+)\b", lambda m: m[1] + m[2].lower(), t)


# ---- The documents ----
corpus = {d['id']: d for d in json.load(open(f'{SRC}/confessions-corpus/json/corpus.json'))['documents']}
creeds = lambda n: json.load(open(f'{SRC}/creeds.json/creeds/{n}.json'))['Data']
docs = []


def add(id, name, short, year, group, cite, units, note='', about=''):
    docs.append({'id': id, 'name': name, 'short': short, 'year': year, 'group': group, 'cite': cite, 'note': note, 'about': about, 'units': units})


def blocks(id):
    for c in corpus[id]['chapters']:
        for b in c['blocks']:
            if 'text' in b: yield c, b['ref'], b['text'].strip()


def qa(text):
    m = re.match(r'Q\. ?\d+\.? (.*?)\n+A\. ?(.*)$', text, re.S)
    return m[1].strip(), m[2].strip()


paras = lambda t: [p.strip() for p in re.split(r'\n\s*\n', t) if p.strip()]


def spread(text, marks, where):
    """Cuts a text of several paragraphs, keeping each paragraph's own marks."""
    out, n = [], 0
    for p in paras(text):
        k = len(p.split()); out.append(cut(p, [(i - n, r) for i, r in marks if n < i <= n + k or (i <= 0 and not n)], where)); n += k
    return out


# All churches
for id, c, name, year, about in [('apostles', 0, 'The Apostles’ Creed', 'about 200 to 700', 'Grew out of the creed used at baptism in Rome.'), ('nicene', 1, 'The Nicene Creed', '325 and 381', 'Written against the teaching that the Son was created.'), ('chalcedon', 2, 'The Definition of Chalcedon', '451', 'On Christ as truly God and truly man in one person.'), ('athanasian', 3, 'The Athanasian Creed', 'about 500', 'On the Trinity and on Christ. Named after Athanasius, though he did not write it.')]:
    ch = corpus['ecumenical-creeds']['chapters'][c]; us = []
    for i, b in enumerate(ch['blocks']):
        t = b['text'].strip(); t = re.sub(r'^\d+\. ', '', t)
        us.append({'r': name if len(ch['blocks']) == 1 else f'{name} {i + 1}', 'h': '', 'p': [[[p, []]] for p in paras(t)]})
    if len(us) > 1: us = [{'r': name, 'h': '', 'p': [x for u in us for x in u['p']]}]
    add(id, name, name.replace('The ', ''), year, 'All', 'Philip Schaff, The Creeds of Christendom, vol. 2 (New York: Harper & Brothers, 1919).', us, 'Words in brackets are Schaff’s, for wording that not every old copy has. The creeds cite no verses.', about)

# Baptist
toml = {}
for f in sorted(os.listdir(f'{SRC}/1689Confession/src')):
    if f.endswith('.toml'):
        try: t = tomllib.load(open(f'{SRC}/1689Confession/src/{f}', 'rb'))
        except Exception as e: bad.append(f'{f}: {e}'); continue
        if 'sections' in t: toml[f"{t.get('chapter')}.{t.get('paragraph')}"] = t['sections']


def lbc(ref, text):
    where = f'LBC {ref}'; words, marks = [], []
    for s in toml.get(ref) or []:
        words += [w for w in s['text'].split() if norm(w)]
        if s['verses'].strip():
            r = tidy([x for p in s['verses'].split(';') for x in verses(p, where)])
            if r: marks.append((len(words), r))
    got = carry(text, words, marks, where) if marks else []
    toks = text.split(); out = []
    for i, r in got:  # these marks stand somewhere on a printed line; the nearest stop is where they belong
        near = [j for j in range(max(1, i - 6), min(len(toks), i + 4) + 1) if re.search(r'[.,;:)]$', toks[j - 1])]
        out.append((min(near, key=lambda j: (abs(j - i), j > i)) if near else i, r))
    return spread(text, out, where)


def verses(p, where):
    p = re.sub(r'etc\.?|&', '', p).replace('.-', '-').strip(' .')
    if re.search(r'\d\. ', p): return [x for y in re.split(r'(?<=\d)\. ', p) for x in verses(re.sub(r'(\d),(\d+)$', r'\1:\2', y), where)]
    m = re.match(r'\s*((?:[123] )?[A-Za-z ]+?)\.? (\d+)(?::([\d, –-]+))?\s*$', p)
    one = re.match(r'(2 John|3 John|Jude|Obadiah|Philemon) ([\d,]+)$', p)
    if one: m = re.match(r'(.+?) (\d+):(.+)', f'{one[1]} 1:{one[2]}')
    if not m: 
        if p.strip(): bad.append(f'{where}: {p!r}')
        return []
    b = BOOK.get(m[1].replace(' ', '').lower())
    if not b: bad.append(f'{where}: book {m[1]}'); return []
    c, vs = int(m[2]), m[3]
    if vs is None: return [span(b, 1, c, c, where)] if len(VERSES[b]) == 1 else [span(b, c, 0, 0, where)]
    return [span(b, c, int(re.split('[-–]', v)[0]), int(re.split('[-–]', v)[-1]), where) for v in vs.replace(' ', '').split(',') if v]


us = []
for c, ref, t in blocks('london-baptist-confession'):
    n = ref.split()[-1]; t = first(re.sub(r'^\d+\. ?', '', t).replace('Chrift', 'Christ')); us.append({'r': f'1689 {n}', 'h': f"{c['key']}. {c['title']}", 'p': lbc(n, t)})
add('1689', 'Second London Baptist Confession', '1689 Baptist Confession', '1677, adopted 1689', 'Baptist', corpus['london-baptist-confession']['citation'], us, 'Spelling and capitals are those of the 1719 printing.', 'The confession of the Particular Baptists in England, built on the Westminster Confession.')


def catechism(name, short):
    out = []
    for q in creeds(name):
        t = re.sub(r'\s+(\[\d+\])', r'\1', q.get('AnswerWithProofs') or q['Answer']).replace('Chrift', 'Christ').replace('Refurrection', 'Resurrection'); where = f"{short} {q['Number']}"
        words, marks = marked(t, {str(p['Id']): p['References'] for p in q.get('Proofs') or []}, where)
        clean = curly(re.sub(r'\[\d+\]', '', t).strip()).replace(',,', ','); clean = clean if re.search(r'[.!?”’)]$', clean) else clean + '.'
        out.append({'r': f"{short} {q['Number']}", 'h': '', 'q': curly(q['Question']), 'p': spread(clean, carry(clean, words, marks, where), where)})
    return out


add('1695', 'The Baptist Catechism of 1695', '1695 Baptist Catechism', '1695', 'Baptist', 'A Brief Instruction in the Principles of Christian Religion (London, 1695).', catechism('1695_baptist_catechism', '1695 Catechism'), '', 'Printed for the churches of the 1689 confession.')
add('keach', 'Keach’s Catechism', 'Keach’s Catechism', '1693', 'Baptist', 'Keach’s Catechism, also called The Baptist Catechism, in a later printing.', catechism('keachs_catechism', 'Keach'), '', 'A Baptist form of the Shorter Catechism. It carries the name of Benjamin Keach, though William Collins probably wrote it.')
add('puritan', 'Spurgeon’s Puritan Catechism', 'Puritan Catechism', '1855', 'Baptist', 'C. H. Spurgeon, A Catechism, with Proofs (London, 1855).', catechism('puritan_catechism', 'Puritan Catechism'), '', 'Spurgeon drew it up for his church from the Shorter Catechism and the Baptist Catechism.')

nh = json.load(open(f'{SRC}/open-christian-data/data/structured-text/creeds-of-christendom-vol-3.json'))['data']['sections'][2]['children'][1]['children'][1]
SLIPS = [('PERSEl’ERANCE', 'PERSEVERANCE'), ('GOl’ERNMENT', 'GOVERNMENT'), (' winch ', ' which '), ('proceeded always', 'preceded always')]  # slips of the scanning program, set right by the sense
us = []; l = nh['content_blocks'][1:]
for head, text in zip(l[::2], l[1::2]):
    for a, z in SLIPS: head, text = head.replace(a, z), text.replace(a, z)
    n = len(us) + 1; t = head.split('. ', 1)[1].rstrip('.').title().replace("'S", '’s'); us.append({'r': f'New Hampshire {n}', 'h': f"{n}. {re.sub(r' (Of|The|And|To|In) ', lambda m: m[0].lower(), re.sub(r' (Of|The|And|To|In) ', lambda m: m[0].lower(), t))}", 'p': [[[curly(p), []]] for p in paras(text)]})
add('newhampshire', 'New Hampshire Confession', 'New Hampshire Confession', '1833', 'Baptist', 'Philip Schaff, The Creeds of Christendom, vol. 3 (New York: Harper & Brothers, 1919).', us, 'Schaff’s printing does not say which verse belongs to which line, so this text is here to read and does not appear under a verse.', 'Widely used by Baptists in America, and the pattern for the Baptist Faith and Message.')
add('abstract', 'Abstract of Principles', 'Abstract of Principles', '1858', 'Baptist', 'Abstract of Principles, The Southern Baptist Theological Seminary, 1858.', [{'r': f"Abstract {a['Article']}", 'h': a['Title'].replace('. ', '. ', 1), 'p': [[[curly(p).replace('life-not', 'life—not').replace('Christ-in', 'Christ—in'), []]] for p in paras(a['Content'])]} for a in creeds('abstract_of_principles')], 'It cites no verses, so it is here to read.', 'The first confession that Southern Baptists wrote for themselves, still signed by the teachers of the seminary in Louisville.')

# Presbyterian
wcf = {f"{c['Chapter']}.{s['Section']}": s for c in creeds('westminster_confession_of_faith') for s in c['Sections']}
WEST = corpus['westminster-confession']['citation']; us = []
for c, ref, t in blocks('westminster-confession'):
    n = ref.split()[-1]; t = re.sub(r'^\d+\. ?', '', t); s = wcf[n]
    words, marks = marked(s['ContentWithProofs'], {str(p['Id']): p['References'] for p in s.get('Proofs') or []}, ref)
    us.append({'r': ref, 'h': f"{c['key']}. {c['title']}", 'p': spread(t, carry(t, words, marks, ref), ref)})
add('wcf', 'Westminster Confession of Faith', 'Westminster Confession', '1646', 'Presbyterian', WEST, us, '', 'Written by an assembly of ministers called by the English Parliament, and the standard of Presbyterian churches since.')


def westminster(id, get):
    out = []
    for c, ref, t in blocks(id):
        q, a = qa(t); words, marks = get(int(ref.split()[-1]), ref); out.append({'r': ref, 'h': '', 'q': q, 'p': spread(a, carry(a, words, marks, ref), ref)})
    return out


wlc = {q['Number']: q for q in creeds('westminster_larger_catechism')}
add('wlc', 'Westminster Larger Catechism', 'Larger Catechism', '1647', 'Presbyterian', WEST, westminster('westminster-larger-catechism', lambda n, w: marked(wlc[n]['AnswerWithProofs'], {str(p['Id']): p['References'] for p in wlc[n]['Proofs']}, w)), '', 'For those who already know the basics. Its long answers on the Ten Commandments cite verses line by line.')
wsc = {q['number']: q for q in yaml.safe_load(open(f'{SRC}/compendium/data/westminster/wsc.yaml'))['questions']}
add('wsc', 'Westminster Shorter Catechism', 'Shorter Catechism', '1647', 'Presbyterian', WEST, westminster('westminster-shorter-catechism', lambda n, w: marked(wsc[n]['answer'], {k: v or [] for k, v in (wsc[n].get('verses') or {}).items()}, w)), '', 'For beginners and children. Many have learned it by heart.')

# Dutch Reformed
RCA = corpus['heidelberg-catechism']['citation'].replace(' […]', '')
hc = {q['number']: q for d in yaml.safe_load(open(f'{SRC}/compendium/data/three-forms-of-unity/heidelberg-catechism.yaml'))['days'] for q in d['questions']}
us = []
for c, ref, t in blocks('heidelberg-catechism'):
    q, a = qa(t); n = int(ref.split()[-1]); words, marks = marked(hc[n]['answer'], {k: v or [] for k, v in (hc[n].get('verses') or {}).items()}, ref)
    p = spread(a, carry(a, words, marks, ref), ref)
    us.append({'r': f'Heidelberg {n}', 'h': c['title'], 'q': q, 'p': p})
add('heidelberg', 'Heidelberg Catechism', 'Heidelberg Catechism', '1563', 'Dutch Reformed', RCA, us, '', 'Written in Germany for the Palatinate, and taught in 52 parts, one for each Lord’s Day.')
add('belgic', 'Belgic Confession', 'Belgic Confession', '1561', 'Dutch Reformed', RCA, [{'r': f"Belgic {c['key']}", 'h': f"{c['key']}. {c['title']}", 'p': [sentences(p, ref) for p in paras(t)]} for c, ref, t in blocks('belgic-confession')], 'This printing names only a few verses.', 'Written by Guido de Brès, who was put to death for his faith in 1567.')
add('dort', 'Canons of Dort', 'Canons of Dort', '1619', 'Dutch Reformed', corpus['canons-of-dort']['citation'], [{'r': ref.replace('CD', 'Dort'), 'h': c['heading'].replace('Chapter ', '').replace('Chapters ', '') + (' (errors rejected)' if 'RE' in ref else ''), 'p': [sentences(p, ref) for p in paras(re.sub(r'^\d+\. ?', '', t))]} for c, ref, t in blocks('canons-of-dort')], '', 'The answer of an international synod to the followers of Arminius.')

# Lutheran
add('augsburg', 'Augsburg Confession', 'Augsburg Confession', '1530', 'Lutheran', corpus['augsburg-confession']['citation'], [{'r': 'Augsburg ' + ref.split()[-1].replace('Pref.', 'Preface'), 'h': c['heading'], 'p': [sentences(p, ref) for p in paras(t)]} for c, ref, t in blocks('augsburg-confession')], '', 'Read before the emperor in 1530. The chief confession of the Lutheran churches.')


def book(n, start, end):
    t = open([f'{SRC}/{n}/{x}' for x in os.listdir(f'{SRC}/{n}') if x.startswith(n) and x.endswith('.txt')][0], encoding='utf-8', errors='replace').read().replace('\r', '')
    a = t.index(start); return t[a:t.index(end, a)]


flow = lambda t: curly(re.sub(r'\s+', ' ', t.replace('_', '')).strip())
def slices(t):
    """The blocks of a plain text file: what stands between empty lines."""
    return [b.strip() for b in re.split(r'\n[ \t]*\n', t) if b.strip()]


ORD = 'First Second Third Fourth Fifth Sixth Seventh Eighth Ninth Tenth'.split()
us = []; part = ''
SC = book('1670', 'I. The Ten Commandments\n', 'Appendix II\n').split('Appendix I\n')[0]
for a in ('And lead us not into temptation. (Matthew 6:12)', 'But set us free from the Evil One. ( Matthew 6:12)'): assert a in SC; SC = SC.replace(a, a.replace('6:12', '6:13'))  # a slip in the copy: both stand in verse 13
for b in slices(SC):
    lines = b.split('\n')
    if re.match(r'[IV]+\. ', b): part = re.sub(r'^[IV]+\. ', '', lines[0]); us.append({'r': f'Small Catechism, {part}', 'h': '', 'p': []}); continue
    m = re.match(rf'The ({"|".join(ORD)}) (Commandment|Article|Request)$|Introduction$', lines[0])
    if m: us.append({'r': f"Small Catechism, {part}: {lines[0]}", 'h': lines[1] if len(lines) > 1 else '', 'p': []}); continue
    if lines[0] == 'The Conclusion to the Commandments': us.append({'r': f'Small Catechism, {part}: Conclusion', 'h': '', 'p': []}); continue
    if len(b) < 110 and b.endswith('?') and '\n' not in b: us[-1]['p'].append([[flow(b), [], 1]]); continue
    us[-1]['p'].append(sentences(flow(b.lstrip('>')).replace('--', '—').replace(' - ', '–').replace(' Amen', ' Amen'), us[-1]['r']))
for u in us:  # the reference after a petition or commandment, "(Matthew 6:12)", stands in brackets
    for p in u['p']:
        for x in p: x[0] = x[0].replace('( ', '(').replace(' )', ')')
us = [u for u in us if u['p']]
add('small', 'Luther’s Small Catechism', 'Small Catechism', '1529', 'Lutheran', 'Martin Luther, The Small Catechism, translated by Robert E. Smith (Fort Wayne: Project Wittenberg, 2004).', us, 'The translator gave this version to the public domain.', 'Written for fathers to teach at home, after Luther visited churches and found how little people knew.')

us = []; part = ''
for b in slices(book('1722', 'Part First. The Ten Commandments.', 'This text was converted to ASCII')):
    t = flow(b)
    if b.startswith('Part First'): part = 'The Ten Commandments'; continue
    if b in ('Part Third. OF PRAYER.', 'Part Fourth.'): part = 'Prayer' if 'PRAYER' in b else 'Baptism'; us.append({'r': f'Large Catechism, {part}', 'h': '', 'p': []}); continue
    if b == 'Part Second. OF THE CREED.': part = 'The Creed'; us.append({'r': 'Large Catechism, The Creed', 'h': '', 'p': []}); continue
    if b == 'OF BAPTISM.' or b == "The Lord's Prayer.": continue
    if b == 'OF THE SACRAMENT OF THE ALTAR.': part = 'The Sacrament of the Altar'; us.append({'r': f'Large Catechism, {part}', 'h': '', 'p': []}); continue
    if b == 'Conclusion': continue
    m = re.match(r'(The [A-Z]\w+(?: and (?:Tenth|Last))? (?:Commandments?|Petition)|Article I+|Conclusion of the Ten Commandments)\.?$', b)
    if m: us.append({'r': f'Large Catechism, {part}: {m[1]}' if 'Conclusion' not in b else 'Large Catechism, Conclusion of the Ten Commandments', 'h': '', 'p': []}); continue
    us[-1]['p'].append(sentences(t, us[-1]['r']))
# Luther explains these verses without naming them; the place is given with the words he quotes.
QUOTED = {'First C': 'Exod.20.3', 'Second C': 'Exod.20.7', 'Third C': 'Exod.20.8', 'Fourth C': 'Exod.20.12', 'Fifth C': 'Exod.20.13', 'Sixth C': 'Exod.20.14', 'Seventh C': 'Exod.20.15', 'Eighth C': 'Exod.20.16', 'Ninth and': 'Exod.20.17', 'First P': 'Matt.6.9', 'Second P': 'Matt.6.10', 'Third P': 'Matt.6.10', 'Fourth P': 'Matt.6.11', 'Fifth P': 'Matt.6.12', 'Sixth P': 'Matt.6.13', 'Seventh and': 'Matt.6.13'}
us = [u for u in us if u['p']]
for u in us:
    for k, r in QUOTED.items():
        if f': The {k}' in u['r']: x = u['p'][0]; x[0][1] = tidy(osis([r], u['r']) + x[0][1])
add('large', 'Luther’s Large Catechism', 'Large Catechism', '1529', 'Lutheran', 'Martin Luther, The Large Catechism, translated by F. Bente and W. H. T. Dau, in Triglot Concordia (St. Louis: Concordia, 1921).', us, 'Luther quotes the Ten Commandments and the Lord’s Prayer without naming the verse. Lantern adds it.', 'Sermons turned into a book for pastors and heads of households.')

us = []; part = ''
for b in slices(book('273', 'THE FIRST PART', 'Dr. Martin Luther subscribed')):
    lines = b.split('\n')
    m = re.match(r'THE (FIRST|SECOND|THIRD) PART', b)
    if m: part = {'FIRST': 'Part 1', 'SECOND': 'Part 2', 'THIRD': 'Part 3'}[m[1]]; us.append({'r': f'Smalcald, {part}', 'h': '', 'p': []}); continue
    if part == 'Part 2' and re.match(r'Article [IV]+:', b): n = lines[0]; us.append({'r': f"Smalcald, {part}, {n.split(':')[0]}", 'h': n.split(': ')[1].rstrip('.'), 'p': []}); continue
    m = re.match(r'([IVX]+)\. (Of|How) ', b)
    if part == 'Part 3' and m and len(b) < 90: us.append({'r': f'Smalcald, {part}, Article {m[1]}', 'h': flow(b.split('. ', 1)[1]).rstrip('.'), 'p': []}); continue
    if part == 'Part 1' and re.match(r'Treats', b): continue
    us[-1]['p'].append(sentences(flow(b), us[-1]['r']))
add('smalcald', 'Smalcald Articles', 'Smalcald Articles', '1537', 'Lutheran', 'Martin Luther, The Smalcald Articles, translated by F. Bente and W. H. T. Dau, in Triglot Concordia (St. Louis: Concordia, 1921).', [u for u in us if u['p']], '', 'What Luther would not give up, written for a church council.')

us = []; n = ''
for b in slices(book('6744', 'Article I: _Of God._', 'Part 37')):
    if re.match(r'(Part|PART) \d+$', b): continue
    m = re.match(r'Articles? ([IVX]+)[^:]*: +_(.+)_$', re.sub(r'\s+', ' ', b))
    if m: n = f'{number(m[1])}'; n = '7 and 8' if n == '7' and 'Articles' in b else n; us.append({'r': f'Apology {n}', 'h': flow(m[2]).rstrip('.'), 'p': []}); continue
    if re.match(r'_[^_]{5,90}_$', b.replace('\n', ' ')): us.append({'r': f'Apology {n}', 'h': flow(b).rstrip('.'), 'p': []}); continue
    us[-1]['p'].append(sentences(flow(b), us[-1]['r']))
add('apology', 'Apology of the Augsburg Confession', 'Apology of the Augsburg Confession', '1531', 'Lutheran', 'Philip Melanchthon, Apology of the Augsburg Confession, translated by F. Bente and W. H. T. Dau, in Triglot Concordia (St. Louis: Concordia, 1921).', [u for u in us if u['p']], '', 'Melanchthon’s defense of the Augsburg Confession, point by point.')

# ---- What each place is called, and what stands together on a page ----
def named(d):
    pages = []
    for i, u in enumerate(d['units']):
        r, h = u.pop('r'), curly(u.get('h', '')); id = d['id']; last = pages[-1] if pages else None
        if len(d['units']) == 1: u['n'] = ''; name = d['name']
        elif 'q' in u:
            u['n'] = r.split()[-1]
            if h: name = h; u['h'] = h
            else: name = f'Questions {i // 10 * 10 + 1}–{min(i // 10 * 10 + 10, len(d["units"]))}'
        elif id in ('1689', 'wcf'): u['n'] = r.split()[-1]; name = h
        elif id == 'dort': u['n'] = r.split(' ', 1)[1].replace(' RE ', ', error '); name = h
        elif id in ('belgic', 'newhampshire', 'abstract', 'augsburg'): u['n'] = 'Preface' if 'Preface' in r else 'article ' + r.split()[-1]; name = h
        elif id == 'small':
            part, _, x = r.split(', ', 1)[1].partition(': '); u['n'] = f'{x or part}{": " + h if h else ""}'; name = part; h = part if x else ''
        elif id == 'large': part, _, x = r.split(', ', 1)[1].partition(': '); u['n'] = f'{part}, {x}' if x else part; name = f'{part}: {x}' if x else part; h = ''
        elif id == 'smalcald': u['n'] = r.split(', ', 1)[1]; name = f"{u['n']}{': ' + h if h else ''}"
        else: n = r.split(' ', 1)[1]; u['n'] = f'article {n}'; name = f'{n}. {h}'
        u['h'] = h
        if last and last[0] == name: last[2] = i
        else: pages.append([name, i, i])
    return pages


# ---- The index by verse, and the pack ----
at = collections.defaultdict(lambda: collections.defaultdict(list)); count = collections.Counter(); seen = collections.defaultdict(set)
for d, doc in enumerate(docs):
    for u, unit in enumerate(doc['units']):
        for p, para in enumerate(unit['p']):
            for i, x in enumerate(para):
                assert isinstance(x[0], str) and (x[0] or len(para) == 1), (unit['r'], para)
                for a, z in x[1]:
                    count[doc['id']] += 1; seen[doc['id']].add(a); at[a // 1000000][a // 1000 % 1000].append([a % 1000, z % 1000, d, u, p, i])
os.makedirs(os.path.dirname(OUT) or '.', exist_ok=True)
dump = lambda x: json.dumps(x, ensure_ascii=False, separators=(',', ':'))
with zipfile.ZipFile(OUT, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    def put(n, s): i = zipfile.ZipInfo(n, (2026, 1, 1, 0, 0, 0)); i.compress_type = zipfile.ZIP_DEFLATED; i.external_attr = 0o644 << 16; z.writestr(i, s)
    head = []
    for d in docs:
        pages = named(d); us = d.pop('units'); head.append({k: v for k, v in d.items() if v} | {'n': len(us), 'refs': count[d['id']]})
        put(f"confessions/{d['id']}.json", dump({'pages': pages, 'units': [{k: ([[y if y[1] or len(y) > 2 else [y[0]] for y in q] for q in v] if k == 'p' else v) for k, v in ({**u, 'h': curly(u['h']), **({'q': curly(u['q'])} if 'q' in u else {}), 'p': [[[curly(y[0])] + y[1:] for y in q] for q in u['p']]}).items() if v} for u in us]}))
    put('confessions.json', dump({'docs': head, 'at': {b: {c: sorted(l, key=lambda x: (x[2], x[3], x[4], x[5])) for c, l in sorted(cs.items())} for b, cs in sorted(at.items())}}))
for b in bad: print(b)
for h in head: print(h['id'], h['n'], 'units', h['refs'], 'references')
print(sum(count.values()), 'references,', len({(b, c, v) for b in at for c in at[b] for x in at[b][c] for v in range(x[0], x[1] + 1)}), 'verses,', os.path.getsize(OUT), 'bytes,', len(bad), 'complaints')
