#!/usr/bin/env python3
"""Spurgeon's sermons beside the passage he preached on, for data/spurgeon.zip.

Usage: python3 -I tools/spurgeon.py SERMONS JSON DATA OUT.zip
SERMONS: a copy of github.com/lyteword/chspurgeon-sermons (CC0): the texts.
JSON: a copy of github.com/elcafe7/spurgeon-json (CC0): dates, places, and the Spurgeon Gems wording to compare with.
DATA: the unpacked data folder (books.json).

Writes spurgeon.json: {sermons: [[number, title, volume, "2024-01-31 or year", when and where, [[verse id, last]], original wording? 1 or 0]],
at: {book: {chapter: [[verse, last verse, sermon]]}}} and spurgeon/NUMBER.json: {q: [[text, reference]], p: [paragraph]}.
A paragraph that begins "# " is a heading, and one that begins "> " is a poem or a quotation, one line to a line.

The wording. SERMONS calls itself original throughout, but most of volumes 6 to 63 is the modern-English edition that Emmett
O'Donnell made for Spurgeon Gems (www.spurgeongems.org): "you" for "thee", "He" for "he". That site lets anyone pass it on free
of charge, unchanged and with its name given. So each sermon is measured, marked as one or the other, and never changed. A sermon
counts as original when it still has thee, thou, hath and the like, and differs from the Spurgeon Gems text as the old printings do.
"""
import collections, concurrent.futures as cf, datetime, glob, json, os, re, sys, zipfile

SERMONS, JSON, DATA, OUT = sys.argv[1:5]
BOOKS = json.load(open(f'{DATA}/books.json')); V = {b['n']: b['v'] for b in BOOKS}
NAME = {b['name']: b['n'] for b in BOOKS} | {'Psalm': 19, 'Solomon\'s Song': 22, 'Song of Songs': 22, 'Canticles': 22}
PLACES = {'Metropolitan Taberacle': 'Metropolitan Tabernacle', 'Metrotropolitan Tabernacle': 'Metropolitan Tabernacle', 'Free Tabernacle': '', 'Exeter': 'Exeter Hall', 'New Park Chapel': 'New Park Street Chapel', 'A Communion Service At Mentone': 'Mentone', 'Opening Of Upton Chapel': 'Upton Chapel', 'Home': '', 'Baptist Chapel': ''}
words = lambda t: re.findall(r'[a-z]+', t.lower())


def shingles(t, n=6):
    w = words(t); return {' '.join(w[i:i + n]) for i in range(len(w) - n)}


def refs(s):
    """[[first verse id, last verse id]] of "Philippians 3:13,14" or "Isaiah 2:2 and Micah 4:1", or [] when it is no reference."""
    out = []; b = c = None
    s = re.sub(r'\(.*?\)|\.$', '', s).strip()
    for part in re.split(r' and |; ?', s):
        m = re.match(rf'(?:({"|".join(sorted(NAME, key=len, reverse=True))}) )?(?:(\d+):)?(\d+(?:[-–]\d+(?::\d+)?)?(?:, ?\d+(?:[-–]\d+)?)*)$', part.strip())
        if not m or not (m[1] or b): return []
        b = NAME[m[1]] if m[1] else b; one = len(V[b]) == 1
        if m[2]: c = int(m[2])
        elif one: c = 1
        elif m[1]: # a whole chapter
            x = int(re.match(r'\d+', m[3])[0])
            if x <= len(V[b]): out.append([b * 1000000 + x * 1000 + 1, b * 1000000 + x * 1000 + V[b][x - 1]])
            continue
        for v in re.split(r', ?', m[3]):
            a, _, z = v.replace('–', '-').partition('-'); a = int(a); c2 = c
            if ':' in z: c2, z = map(int, z.split(':'))
            z = int(z or a)
            if not (1 <= c <= len(V[b]) and c2 <= len(V[b]) and a <= V[b][c - 1]): return []
            z = min(z, V[b][c2 - 1]); x, y = b * 1000000 + c * 1000 + a, b * 1000000 + c2 * 1000 + z
            if y < x: return []
            if out and out[-1][1] + 1 == x: out[-1][1] = y
            else: out.append([x, y])
    return out


MONTHS = 'JANUARY FEBRUARY MARCH APRIL MAY JUNE JULY AUGUST SEPTEMBER OCTOBER NOVEMBER DECEMBER'.split()


def delivered(head, n, notes):
    """The day and the time of day a sermon was preached, from the line printed over it.
    Many also print the Sunday that the sermon was "intended for reading" or the day it was published. Those are not taken,
    and neither is a day that falls outside his ministry or on another day of the week than the line says."""
    head = re.sub(r'\s+', ' ', head.upper().replace('’', "'")); i = head.find('DELIVERED'); 
    if i < 0: return '', ''
    line = re.split(r'INTENDED FOR|PUBLISHED ON|(?<=\d{4})\. |[“"]', head[i:])[0][:260]
    day = re.search(r"(LORD'S[- ]DAY|SABBATH|SUNDAY|MONDAY|TUESDAY|WEDNESDAY|THURSDAY|FRIDAY|SATURDAY)[, ]*(MORNING|EVENING|AFTERNOON|NIGHT)?", line); name = ''
    if day: name = 'Sunday' if day[1][:4] in ("LORD", "SABB", "SUND") else day[1].capitalize()
    when = ' '.join([name, (day[2] or '').lower()]).strip() if day else ''
    m = re.search(rf"({'|'.join(MONTHS)}) (\d{{1,2}})(?:ST|ND|RD|TH)?,? (\d{{4}})", line)
    if not m: return '', when
    try: x = datetime.date(int(m[3]), MONTHS.index(m[1]) + 1, int(m[2]))
    except ValueError: notes.append(f'{n}: no such day {m[0]}'); return '', when
    if not '1854-01-01' <= x.isoformat() <= '1891-06-07': notes.append(f'{n}: {x} is outside his ministry'); return '', when
    if name and x.strftime('%A') != name: notes.append(f'{n}: {x} was not a {name}'); return '', when
    return x.isoformat(), when


def volume(v):
    path = f'{JSON}/new-park-street-pulpit/new-park-street-pulpit-vol-{v:02d}.json' if v < 7 else f'{JSON}/metropolitan-tabernacle-pulpit/metropolitan-tabernacle-pulpit-vol-{v:02d}.json'
    book = json.load(open(path)); gems = collections.defaultdict(list); out = []; notes = []
    for s in book['sermons']: gems[int(re.match(r'\d+', str(s['sermon_number']))[0])].append(s)
    for f in glob.glob(f'{SERMONS}/volume-{v}/sermon*.md'):
        n = re.search(r'sermon[-_](.*)\.md', f)[1]; lines = open(f, encoding='utf-8').read().split('---', 2)[2].strip().split('\n')
        title = lines[0].split('|', 1)[1].strip(); quotes, paras, cur = [], [], []; started = False
        def end():
            nonlocal cur, started
            if not cur: return
            q = cur[0].startswith('>'); l = [re.sub(r'(?<!\w)\*(\S[^*]*)\*(?!\w)', r'\1', x[1:].strip() if q else x.strip()) for x in cur]; l = [x for x in l if x]; cur = []
            if not l: return
            if q and not started and len(l) > 1: quotes.append([' '.join(l[:-1]), l[-1]]); return
            started = True; paras.append('> ' + '\n'.join(l) if q else re.sub(r'^#+ ', '# ', ' '.join(l)))
        for l in lines[1:]:
            if not l.strip(): end()
            elif cur and l.startswith('>') != cur[0].startswith('>'): end(); cur = [l]
            else: cur.append(l)
        end()
        at = []; keep = []
        for t, r in quotes:
            x = refs(r)
            if x or not keep and not paras: at += [y for y in x if y not in at]
            if x: keep.append([t, r])
            else: paras.insert(0, '> ' + '\n'.join([t, r])) # a verse of a hymn
        k = int(re.match(r'\d+', n)[0]); same = gems.get(k, []); g = next((s for s in same if words(s['title']) == words(title)), same[0] if same else None)
        if not at and g:
            for t in g['texts_taken']: at += refs(t['reference_display'] or '')
        body = ' '.join(p for p in paras if p[0] not in '>#'); w = max(1, len(words(body)))
        old = len(re.findall(r'\b(?:thee|thou|thy|thine|ye|hath|doth|saith)\b', body, re.I)) * 1000 / w
        mine = shingles(body); like = max([len(mine & shingles(s['text'])) / max(1, len(mine)) for s in same] or [0])
        d = (g or {}).get('delivered') or {}; iso, when = delivered(g['text'][:900], n, notes) if g else ('', '')
        if not at: notes.append(f'{n}: no passage ({title})')
        place = PLACES.get(d.get('venue') or '', d.get('venue') or '')
        curly = lambda t: re.sub(r"(^|[\s(\[“—-])'", r'\1‘', re.sub(r'(^|[\s(\[—-])"', r'\1“', t, flags=re.M).replace('"', '”'), flags=re.M).replace("'", '’').replace('--', '—')
        out.append(([n, curly(title), v, iso or str(book['preaching_year'] or ''), [when, place], at, int(old > 1 or old >= .6 and like < .92)], {'q': [[curly(t), r] for t, r in keep], 'p': [curly(p) for p in paras]}, len(words(' '.join(paras)))))
    return out, notes


if __name__ == '__main__':
    with cf.ProcessPoolExecutor() as e: got = list(e.map(volume, range(1, 64)))
    all = sorted((x for g, _ in got for x in g), key=lambda x: (int(re.match(r'\d+', x[0][0])[0]), x[0][0])); at = collections.defaultdict(lambda: collections.defaultdict(list))
    for i, (s, _, _) in enumerate(all):
        for a, z in s[5]:
            b = a // 1000000
            for c in range(a // 1000 % 1000, z // 1000 % 1000 + 1): at[b][c].append([a % 1000 if c == a // 1000 % 1000 else 1, z % 1000 if c == z // 1000 % 1000 else V[b][c - 1], i])
    dump = lambda x: json.dumps(x, ensure_ascii=False, separators=(',', ':'))
    with zipfile.ZipFile(OUT, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        def put(n, s): i = zipfile.ZipInfo(n, (2026, 1, 1, 0, 0, 0)); i.compress_type = zipfile.ZIP_DEFLATED; i.external_attr = 0o644 << 16; z.writestr(i, s)
        put('spurgeon.json', dump({'sermons': [s for s, _, _ in all], 'at': {b: {c: sorted(l) for c, l in sorted(cs.items())} for b, cs in sorted(at.items())}}))
        for s, t, _ in all: put(f'spurgeon/{s[0]}.json', dump(t))
    notes = [n for _, l in got for n in l]; print('\n'.join(notes[:60]))
    print(len(all), 'sermons,', sum(s[6] for s, _, _ in all), 'in the original wording,', sum(not s[5] for s, _, _ in all), 'without a passage,', sum(len(s[3]) == 10 for s, _, _ in all), 'with a day,', sum(n for _, _, n in all), 'words,', sum(len(c) for c in at.values()), 'chapters,', os.path.getsize(OUT), 'bytes,', len(notes), 'notes')
