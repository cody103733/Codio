"""Checks subjects/themes.txt and packs it as subjects.json.   python3 subjects.py DATA_DIR OUT.json [gloss]
   With the word gloss it also lists every original word with its meaning, to check the numbers by eye."""
import sys, re, json, os
DATA, OUT = sys.argv[1:3]
SRC = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'subjects', 'themes.txt')
B = 'Gen Exo Lev Num Deu Jos Jdg Rut 1Sa 2Sa 1Ki 2Ki 1Ch 2Ch Ezr Neh Est Job Psa Pro Ecc Sng Isa Jer Lam Ezk Dan Hos Jol Amo Oba Jon Mic Nam Hab Zep Hag Zec Mal Mat Mrk Luk Jhn Act Rom 1Co 2Co Gal Eph Php Col 1Th 2Th 1Ti 2Ti Tit Phm Heb Jas 1Pe 2Pe 1Jn 2Jn 3Jn Jud Rev'.split()
books = json.load(open(f'{DATA}/books.json')); gloss = json.load(open(f'{DATA}/gloss.json'))
bad, out = [], []


def ref(s, name):
    m = re.fullmatch(r'(\w{3}) (\d+):(\d+)(?:-(\d+))?', s.strip())
    if not m or m[1] not in B: bad.append(f'{name}: {s}'); return None
    b, c, v, z = B.index(m[1]) + 1, int(m[2]), int(m[3]), int(m[4] or m[3])
    if c > books[b - 1]['ch'] or z > books[b - 1]['v'][c - 1] or z < v: bad.append(f'{name}: no such verse {s}'); return None
    return [b * 1000000 + c * 1000 + v, b * 1000000 + c * 1000 + z]


def curl(s): return re.sub('”([.,])', r'\1”', re.sub(r'(^|[\s(])"', r'\1“', s).replace('"', '”')).replace("'", '’')


for part in re.split(r'^@', re.sub(r'^#.*\n', '', open(SRC, encoding='utf-8').read(), flags=re.M), flags=re.M)[1:]:
    head, text, refs, words = part.strip().split('\n'); name, also, group, near = [x.strip() for x in head.split('|')]
    if re.search('[–—]', part): bad.append(f'{name}: dash')
    ws = [re.sub('([HG])0*', r'\1', w) for w in words.split()]
    bad += [f'{name}: no word {w}' for w in ws if w not in gloss]
    out.append({'n': curl(name), 'a': [curl(x.strip()) for x in also.split(';')], 'g': group, 'r': [curl(x.strip()) for x in near.split(';')], 't': curl(text), 'v': [ref(r, name) for r in refs.split(';')], 'w': ws})
names = {t['n'] for t in out}
if len(names) < len(out): bad.append('a name is used twice')
bad += [f"{t['n']}: no theme {r}" for t in out for r in t['r'] if r not in names]
if bad: sys.exit('\n'.join(bad))
json.dump(out, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
print(len(out), 'themes', os.path.getsize(OUT) // 1024, 'KB', sorted({t['g'] for t in out}))
if len(sys.argv) > 3:
    for t in out: print(t['n'], '|', ', '.join(f'{w} {gloss[w][2]}' for w in t['w']))
