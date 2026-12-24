#!/usr/bin/env python3
"""Checks and packs the teaching texts in teach/: illustrations, courses and questions.
Usage: python3 tools/teach.py DATA_DIR OUT_DIR   (DATA_DIR holds books.json)"""
import json, os, re, sys

here = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'teach')
data, out = sys.argv[1:3]
books = json.load(open(os.path.join(data, 'books.json')))
names = {b['name']: i + 1 for i, b in enumerate(books)}
names['Psalm'] = 19
TOOLS = {'word', 'say', 'guide', 'outline', 'atlas', 'timeline', 'find', 'study', 'preach', 'subjects', 'senses', 'diagram', 'quotes', 'manuscripts', 'gospels', 'sermons'}
SAME = {'say': 'word', 'outline': 'guide', 'preach': 'study'}


def lines(name):
    for n, l in enumerate(open(os.path.join(here, name), encoding='utf-8'), 1):
        l = l.strip()
        if l and not l.startswith('#'):
            yield f'{name}:{n}', l


def reading(where, text):
    m = re.fullmatch(r'(.+?) (\d+)(?::(\d+)(?:-(\d+))?)?', text)
    assert m and m[1] in names, f'{where}: {text}'
    b, c = names[m[1]], int(m[2])
    v, z = int(m[3] or 1), int(m[4] or m[3] or 0)
    assert c <= books[b - 1]['ch'] and max(v, z) <= books[b - 1]['v'][c - 1], f'{where}: {text}'
    return [b * 1000000 + c * 1000 + v, b * 1000000 + c * 1000 + z if z else 0, text.replace('-', '–')]


def typo(s):
    """Curly quotation marks and apostrophes."""
    s = re.sub(r'(^|[\s(])"', r'\1“', s).replace('"', '”')
    return re.sub(r"(^|[\s(“])'", r'\1‘', s).replace("'", '’')


stories = []
for where, l in lines('illustrations.txt'):
    p = [x.strip() for x in l.split('|')]
    assert len(p) == 3, where
    stories.append({'n': typo(p[0]), 'g': [x.strip() for x in p[1].split(';')], 't': typo(p[2])})

courses = []
for where, l in lines('courses.txt'):
    if l.startswith('== '):
        title, read, tool = [x.strip() for x in l[3:].split('|')]
        kind, text = tool.split(':', 1)
        assert kind in TOOLS, where
        courses[-1]['lessons'].append({'title': typo(title), 'read': [reading(where, x.strip()) for x in read.split(';')], 'tool': SAME.get(kind, kind), 'try': typo(text.strip()), 'text': []})
    elif l.startswith('= '):
        i, title, about = [x.strip() for x in l[2:].split('|')]
        courses.append({'id': i, 'title': typo(title), 'about': typo(about), 'lessons': []})
    elif l.startswith('? '):
        ask, *answers, why = [typo(x.strip()) for x in l[2:].split('|')]
        assert len(answers) == 3 and 'q' not in courses[-1]['lessons'][-1], where
        courses[-1]['lessons'][-1]['q'] = {'ask': ask, 'answers': answers, 'why': why}
    else:
        courses[-1]['lessons'][-1]['text'].append(typo(l))
for c in courses:
    for l in c['lessons']:
        assert l['text'] and l['q'], l['title']

questions, book = {}, 0
for part in sorted(f for f in os.listdir(here) if f.startswith('questions')):
    for where, l in lines(part):
        if l.startswith('= '):
            book = names[l[2:]]
            assert book not in questions, where
            questions[book] = []
            continue
        n, rest = l.split(' ', 1)
        assert int(n) == len(questions[book]) + 1, f'{where}: chapter {n}'
        q = [typo(x.strip()) for x in rest.split('|')]
        assert len(q) == 2 and all(re.search(r'[?.”]$', x) for x in q), f'{where}: {l}'
        questions[book].append(q)
for b, info in enumerate(books, 1):
    if len(questions.get(b, [])) != info['ch']:
        print('questions missing:', info['name'], len(questions.get(b, [])), 'of', info['ch'])

os.makedirs(out, exist_ok=True)
for name, value in (('illustrations', stories), ('courses', courses), ('questions', questions)):
    json.dump(value, open(os.path.join(out, name + '.json'), 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
print(len(stories), 'illustrations,', sum(len(c['lessons']) for c in courses), 'lessons,', sum(len(q) for q in questions.values()), 'chapters with questions')
