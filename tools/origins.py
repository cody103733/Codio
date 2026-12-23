"""Packs where every Greek and Hebrew word comes from.   python3 origins.py DATA_DIR STRONGS_DIR OUT_DIR
   STRONGS_DIR holds strongs-greek-dictionary.js and strongs-hebrew-dictionary.js from https://github.com/openscriptures/strongs
   (Strong's dictionaries, 1890, public domain; the JSON files are CC BY-SA, Open Scriptures). Their derivations are put into plain
   English here. origins/*.txt corrects or adds to them for important words (written by Claude, an AI).
   OUT_DIR/origins/G1.json: number -> {t: text, n: 1 when the text is from origins/, e: English words, k: words built from it}.
   In a text, {G26} stands for the word itself, and {G26*} for the word with its meaning."""
import collections, json, os, re, sys, unicodedata
DATA, STRONGS, OUT = sys.argv[1:4]
HERE = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'origins')
gloss = json.load(open(f'{DATA}/gloss.json', encoding='utf-8'))
os.makedirs(f'{OUT}/origins', exist_ok=True)


def nfc(s):
    return unicodedata.normalize('NFC', s)


def dictionary(name):
    s = open(f'{STRONGS}/{name}', encoding='utf-8').read()
    return json.loads(s[s.index('= {') + 2:s.rindex('}') + 1])


# Strong's wording -> plain English, in this order
PLAIN = [(r'\bapparently a primary (verb|word|particle|noun)', r'probably a basic \1, not built from another'), (r'\bperhaps a primary (verb|word)', r'perhaps a basic \1, not built from another'),
         (r'^a primary (verb|word|particle|noun|preposition|adverb|pronoun)$', r'a basic \1, not built from another'), (r'\ba primary\b', 'a basic'), (r'^a primitive root$', 'a basic Hebrew root'), (r'\ba primitive root\b', 'a basic root'), (r'\ba primitive\b', 'a basic'),
         (r'\bunused root of uncertain meaning\b', 'root of uncertain meaning that the Bible does not use'), (r'\ban unused root\b', 'a root that the Bible does not use'),
         (r'^of uncertain (affinity|derivation|origin)$', 'its origin is uncertain'), (r'^(probably )?of (\w+) (origin|derivation)$', r'\1a \2 word'), (r'^(probably )?of (\w+) origin (\{.*)$', r'\1from \2 \3'),
         (r'\bChaldee\b', 'Aramaic'), (r'\ba foreign word\b', 'a word from another language'), (r'\bpatronymically from\b', 'a family name, from'), (r'\bpatronymic from\b', 'a family name, from'), (r'\bpatrial from\b', 'a name for people from the place'),
         (r'^corresponding to\b', 'the Aramaic form of'), (r'\bcorresponding to\b', 'that matches'), (r'\bdenominative from\b', 'made from the noun'), (r'\bmiddle voice (of|from)\b', r'the middle form \1'), (r'\bactive voice (of|from)\b', r'the active form \1'),
         (r'\bby reduplication from\b', 'made by doubling'), (r'\bby transposition for\b', 'with letters changed around, from'), (r'^for\b', 'another form of'), (r'\bcontracted from\b', 'a shorter form of'), (r'\bprolonged from\b', 'a longer form of'),
         (r'\bintensive from\b', 'a stronger form of'), (r'\bpresumed (derivative|compound)', r'supposed \1'), (r'\bthe base of\b', 'the root of'), (r'\bakin to\b', 'related to'), (r'\bdiminutive of\b', 'a small form of'),
         (r'^feminine (from|of)\b', r'the feminine \1'), (r'^neuter (from|of)\b', r'the neuter \1'), (r'^(passive|active|feminine passive|feminine active) participle of\b', r'the \1 participle of'), (r'^plural of\b', 'the plural of'), (r'^comparative of\b', 'the comparative of'), (r'^adverb from\b', 'the adverb from')]


def plain(raw, aramaic, letter):
    """The derivation in Strong's words -> plain English, or '' when the old file lost a part of it."""
    s = re.sub(r'\s+', ' ', raw).strip()
    s = re.sub(r'^\(Aramaic\)\s*', '', s)
    s = re.sub(r'^\((strictly|properly)[^()]*\)\s*', '', s)
    s = re.sub(r'^(or|also) (\([^()]*\) )?[^;{}GH]*[\u0590-\u05ff][^;GH]*;\s*((or|also) [^;GH]*[\u0590-\u05ff][^;GH]*;\s*)*', '', s)  # other spellings
    s = re.sub(r'(?<=[ -~] )(\d{3,4})\b(?!:)', letter + r'\1', s).replace('(Aramaic) ', '').replace('corresp. to', 'corresponding to')
    if re.match(r'\(|or\b|also\b|once\b|sometimes\b|rarely\b|[^a-z(]', s):  # notes on spelling come first
        m = re.search(r'\b(probably |apparently |perhaps )?(from|the same as|a primitive|feminine (from|of|passive|active)|passive participle|active participle|patronymically|patrial|of \w+ (derivation|origin))\b', s)
        s = s[m.start():] if m else ''
    s = s.replace('Jehovah', 'the Lord').replace('Jah ', 'the Lord ')
    s = re.sub(r',? i\.e\.?[ ;.]*$', '', s)
    s = re.sub(r'G1 \(Α\) \([^()]*\)', '{not}', s)
    s = re.sub(r'\b([GH])0*(\d+)(?:[ a-z]*)?\s*\([^()]*\)', r'{\1\2*}', s)
    s = re.sub(r'(?<!\{)\b([GH])0*(\d+)\b', r'{\1\2*}', s)
    s = re.sub(r'\((\{[^{}]*\})\)', r'\1', s).rstrip(' ;,.:')
    if re.search(r'with (through|in the|by)\b|orthograph|enclitic|prosthesis|abbreviat|interog|infix|prefix|dishevel|not used|[\u0590-\u05ff](?![^{]*\})|\d:\d', re.sub(r'\{[^{}]*\}', '', s)) or '()' in s or s.count('(') != s.count(')') or '<' in s or re.search(r'\bfrom$|\bof$|\band$|^(from|of|and) \(|\b(as|see)\)', s):
        return ''
    for a, b in PLAIN:
        s = re.sub(a, b, s)
    s = s.replace('{not}', 'a- (“not”)')
    if any(m not in gloss for m in re.findall(r'\{([GH]\d+)\*\}', s)):
        return ''
    s = re.sub(r'\bapparent a\b', 'apparently a', s, flags=re.I).replace('an obsolete (', 'an old word (')
    if letter == 'G':
        s = re.sub(r'\b(from|and|of|or|for) \((?!in the|by |probably)(?:the )?["“ ]*([a-z][^(){}]*?)["”]*\)', lambda m: '%s a word meaning “%s”' % (m[1], m[2].replace('"', '')), s)
    for a, b in (('contr. ', 'contraction '), ('eminine. p', 'eminine p'), ('ransp. for', 'he letters of'), ('edupl. from', 'oubled from')):
        s = s.replace(a, b)
    s = re.sub(r'^(?:t|T)he letters of (\{\w+\*\})', r'the same as \1, with its letters in another order', s).replace('Roubled', 'Doubled').replace('roubled from', 'doubled from')
    s = re.sub(r'^[Ii]\.e\. ', 'built from ', s)
    s = s.replace('the the ', 'the ').replace(' a a ', ' a ').replace('patronymical from', 'a family name, from').replace(' (as patrial)', '').replace('presumed', 'supposed').replace('does not use meaning', 'does not use, meaning').replace('a basic root to ', 'a basic root, to ').replace('from participle', 'from the participle')
    s = re.sub(r'^contraction\b', 'a contraction', re.sub(r'^neuter\b', 'the neuter', re.sub(r'^the same as (\{\w+\*\})(?=[.;]|$)', r'the same word as \1', s)))
    if not s or len(s) > 170 or re.search(r'\(2\)|otherwise unused|\bJah\b|\d(st|nd|rd|th)\b| [,.;]', s):
        return ''
    if aramaic and not s.startswith('the Aramaic'):
        s = 'Aramaic: ' + s
    return s[0].upper() + s[1:] + '.'


notes = {}
for letter, name in (('G', 'greek.txt'), ('H', 'hebrew.txt')):
    for n, line in enumerate(open(os.path.join(HERE, name), encoding='utf-8'), 1):
        if line.startswith('#') or not line.strip():
            continue
        head, note, english = [x.strip() for x in line.split('|')]
        number, word = head.split(' ', 1)
        k = letter + number
        assert k in gloss and k not in notes, f'{name}:{n}'
        if letter == 'G':
            assert nfc(word) == nfc(gloss[k][0].split(',')[0]), f'{name}:{n} {word} is {gloss[k][0]}'
        else:
            print(f'  {k} {word} = {gloss[k][2]}') if word.split()[-1].lower() not in gloss[k][2].lower() else None
        for m in re.findall(r'\{(\w+)\}', note):
            assert m in gloss, f'{name}:{n} {m}'
        assert note[0] == '=' and note[-1] in '.)”?', f'{name}:{n}'
        notes[k] = [note[1:].strip(), english]

out, kids, lost = {}, collections.defaultdict(list), []
for name in ('greek', 'hebrew'):
    for k, e in dictionary(f'strongs-{name}-dictionary.js').items():
        if k not in gloss:
            continue
        raw = e.get('derivation', '')
        t = plain(raw, '(Aramaic)' in raw, k[0])
        if k in notes:
            t = notes[k][0]
        if t:
            out[k] = {'t': t}
        else:
            lost.append(k)
        for m in re.findall(r'\{([GH]\d+)\*?\}', re.sub(r'[(]?compare.*', '', plain(raw, False, k[0]))):
            if m[0] == k[0] and m != k:
                kids[m].append(k)
uses = {}
for f in os.listdir(f'{DATA}/conc'):
    uses.update({k: len(v['o']) for k, v in json.load(open(f'{DATA}/conc/{f}', encoding='utf-8')).items()})
for k, (t, english) in notes.items():
    out.setdefault(k, {'t': t}).update({'n': 1}, **({'e': english} if english else {}))
for k, l in kids.items():
    out.setdefault(k, {})['k'] = sorted(set(l), key=lambda x: -uses.get(x, 0))[:12]
shards = collections.defaultdict(dict)
for k, v in out.items():
    shards[k[0] + str(int(k[1:]) // 100)][k] = v
for s, v in shards.items():
    json.dump(v, open(f'{OUT}/origins/{s}.json', 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
print(len(out), 'words,', len(notes), 'notes,', len(lost), 'without an origin')
