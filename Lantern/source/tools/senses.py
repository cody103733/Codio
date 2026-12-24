"""Packs the meanings of every Greek and Hebrew word, and which meaning each verse has.   python3 senses.py DATA_DIR UBS_DIR TAHOT_DIR OUT_DIR
   UBS_DIR holds UBSGreekNTDic-v1.1-en.JSON, UBSGreekNTDicLexicalDomains-v1.1-en.JSON, UBSHebrewDic-v0.9.4-en.JSON and
   UBSHebrewDicLexicalDomains-v0.9.4-en.JSON from https://github.com/ubsicap/ubs-open-license (CC BY-SA 4.0, United Bible Societies).
   TAHOT_DIR: the four TAHOT files of STEPBible-Data (CC BY), which say where Hebrew Bibles number a verse differently.
   OUT_DIR/senses/G1.json: number -> {m: [[short meaning, definition, group]], u: one letter for each use, in the order of the
   concordance (conc/): A is the first meaning, . is unknown}.   OUT_DIR/senses/groups.json: [[name, group above, G or H, [[number, meaning]]]]"""
import sys, re, json, os, collections
DATA, UBS, TAHOT, OUT = sys.argv[1:5]; os.makedirs(f'{OUT}/senses', exist_ok=True)
read = lambda f: json.load(open(f, encoding='utf-8-sig'))
LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
def tidy(s):
    s = re.sub(r'\{[LD]:([^<}]*)(<[^>]*>)?\}', r'\1', s or ''); s = re.sub(r'\{[^}]*\}', '', s); s = re.sub(r'\|[a-z]\*?|\[[a-z]\]', '', s)
    s = re.sub(r'\s+([,.;:)])', r'\1', re.sub(r'\s+', ' ', s)).strip(' =;'); return re.sub(r'\s*[–—]\s*', ', ', s) if re.search(r'\s[–—]\s', s) else s
uses = collections.defaultdict(list)  # every word of the Bible in order: number -> verse ids
for shard in os.listdir(f'{DATA}/conc'):
    for s, e in read(f'{DATA}/conc/{shard}').items(): uses[s] = [o[0] for o in e['o']]
USFM = 'Gen Exo Lev Num Deu Jos Jdg Rut 1Sa 2Sa 1Ki 2Ki 1Ch 2Ch Ezr Neh Est Job Psa Pro Ecc Sng Isa Jer Lam Ezk Dan Hos Jol Amo Oba Jon Mic Nam Hab Zep Hag Zec Mal'.split()
ours = {}  # Hebrew verse -> English verse
for f in os.listdir(TAHOT):
    for b, c, v, hc, hv in re.findall(r'^(\w{3})\.(\d+)\.(\d+)\((\d+)\.(\d+)\)', open(f'{TAHOT}/{f}', encoding='utf-8').read(), flags=re.M):
        k = (USFM.index(b) + 1) * 1000000; ours.setdefault(k + int(hc) * 1000 + int(hv), k + int(c) * 1000 + int(v))
groups, at, words = [], {}, {}; told = collections.Counter()
for lang, name in (('G', 'UBSGreekNTDic{}-v1.1-en.JSON'), ('H', 'UBSHebrewDic{}-v0.9.4-en.JSON')):
    for d in read(f'{UBS}/' + name.format('LexicalDomains')):
        code = d['Code']; label = tidy(d['SemanticDomainLocalizations'][0]['Label']).replace('’', "'"); up = at.get((lang, code[:-3]), -1)
        at[lang, code] = len(groups); groups.append([re.sub(r'\s*\[[^\]]*\]$', '', label).replace("'", '’'), up, lang, []])
    for e in read(f'{UBS}/' + name.format('')):
        for code in dict.fromkeys(re.sub(r'^([GH])0*(\d+).*', r'\1\2', c) for c in e['StrongCodes'] or []):
            if code not in uses: told['number not in the text'] += 1; continue
            w = words.setdefault(code, {'m': [], 'refs': []})
            for b in e['BaseForms']:
                for m in b['LEXMeanings'] or []:
                    s = (m['LEXSenses'] or [{}])[0]; short = tidy(', '.join(g for g in s.get('Glosses') or [] if g)); long = tidy(s.get('DefinitionShort') or s.get('DefinitionLong'))
                    if not short and not long: continue
                    dom = [d for d in (m['LEXSubDomains'] or []) + (m['LEXDomains'] or []) if (lang, d['DomainCode']) in at]; g = at[lang, dom[0]['DomainCode']] if dom else -1
                    if len(w['m']) == len(LETTERS): told['too many meanings'] += 1; continue
                    w['m'].append([short, long if long.lower() != short.lower() else '', g])
                    for r in m['LEXReferences'] or []: r = re.sub(r'\D.*', '', r); v = int(r[:3]) * 1000000 + int(r[3:6]) * 1000 + int(r[6:9]); w['refs'].append((ours.get(v, v), int(r[9:14]), len(w['m']) - 1))
known = total = 0; shards = collections.defaultdict(dict)
for code, w in words.items():
    here = collections.defaultdict(list)
    for v, n, m in sorted(set(w['refs'])): here[v].append(m)
    seen, line, many = collections.Counter(), '', collections.Counter(uses[code])
    for v in uses[code]:
        l = here.get(v, []); k = seen[v]; seen[v] += 1
        m = -1 if not l else l[0] if len(set(l)) == 1 else l[k] if len(l) == many[v] else -1  # two meanings in one verse: only when the counts agree
        if m < 0 and len(w['m']) == 1: m = 0
        line += LETTERS[m] if m >= 0 else '.'; known += m >= 0
    total += len(line); shards[code[0] + str(int(code[1:]) // 100)][code] = {'m': w['m'], 'u': line}
    for i, m in enumerate(w['m']):
        if m[2] >= 0: groups[m[2]][3].append([code, i])
assert all(os.path.exists(f'{DATA}/conc/{s}.json') for s in shards)
for s, d in shards.items(): json.dump(d, open(f'{OUT}/senses/{s}.json', 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
json.dump(groups, open(f'{OUT}/senses/groups.json', 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
print(len(words), 'words', sum(len(w['m']) for w in words.values()), 'meanings', len(groups), 'groups', f'{known:,} of {total:,} uses placed', f'({sum(map(len, uses.values())):,} in the Bible)', dict(told))
