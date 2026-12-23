#!/usr/bin/env python3
"""Early church writers on each verse, for data/fathers.zip.

Usage: python3 -I tools/fathers.py COMMENTARIES_DATABASE DATA OUT.zip [TEXTS_PER_VERSE]
Writes fathers.json (the writers) and fathers/BOOK/CHAPTER.json: [verse, last verse, writer, work, translation, text].

COMMENTARIES_DATABASE: a copy of github.com/HistoricalChristianFaith/Commentaries-Database (public domain).
DATA: the unpacked data folder (books.json).

That collection also holds translations made by a program and texts still under copyright. Only the works
named here are taken: old English translations made by people, printed long enough ago to be free to use.
"""
import collections, json, os, re, sys, tomllib, unicodedata, zipfile
from urllib.parse import unquote

SCHAFF, OXFORD = 'Nicene and Post-Nicene Fathers, 1886-1900', 'Library of the Fathers, Oxford, 1838-1881'
ANTE = 'Ante-Nicene Fathers, 1885-1897'
# writer -> (work as a pattern on its path, the translation it comes from)
WORKS = {
    'Thomas Aquinas': [(r'Catena Aurea/', 'Catena Aurea, edited by J. H. Newman, 1841')],
    'Augustine of Hippo': [(r'(ON THE PSALMS|TRACTATES ON JOHN|The City of God|Sermons on Selected Lessons of the New Testament|The Harmony of the Gospels|On The Trinity|Reply to Faustus the Manichaean|Confessions|On the Merits and Forgiveness of Sins, and on the Baptism of Infants|Ten Homilies on the First Epistle of John|On Christian Doctrine|OUR LORD\'S SERMON ON THE MOUNT|On Baptism|On the Spirit and the Letter|A Treatise on the Predestination of the Saints|A Treatise on Grace and Free Will|A Treatise Against Two Letters of the Pelagians|A Treatise on the Grace of Christ, and on Original Sin|On the Soul and Its Origin|Of Holy Virginity|On Nature and Grace, Against Pelagius)(/|\.html)', SCHAFF)],
    'John Chrysostom': [(r'Homilies/(?!On First)', SCHAFF), (r'(TREATISE ON THE PRIESTHOOD|An Exhortation to Theodore After His Fall)', SCHAFF)],
    'Cyril of Alexandria': [(r'Commentary on the Gospel of Luke\.html', 'R. Payne Smith, 1859'), (r'Commentary on the Gospel of John/', 'P. E. Pusey and T. Randell, 1874-1885'), (r'(Five tomes against Nestorius|That Christ is One)', 'P. E. Pusey, 1881')],
    'Jerome': [(r'Letters/letter_(?!(?:0(?:18|19|20|21|25|26|28|29|30|34|35|36|37|56|59|64|65|67|72|73|74|78)|1(?:04|06|1\d|19|20|21|24|29|31|32|34|37|39|4\d|50|55)))', SCHAFF), (r'(Against Jovinianus|Against the Pelagians)', SCHAFF)],
    'Ambrose of Milan': [(r'Letters/', 'H. Walford, Library of the Fathers, 1881, and H. de Romestin, 1896'), (r'(Exposition of the Christian Faith|On the Holy Spirit|ON THE DUTIES OF THE CLERGY|On the Decease of His Brother|Concerning Virgins|Concerning the Mysteries)', SCHAFF)],
    'Gregory the Dialogist': [(r'Morals on the Book of Job/', OXFORD), (r'(THE BOOK OF PASTORAL RULE|Register of Epistles)', SCHAFF)],
    'Origen of Alexandria': [(r'Commentary on John/Book (1|2|4|5|6|10)\.html', ANTE), (r'Commentary on Matthew/Book (1|2|10|11|12|13|14)\.html', ANTE), (r'(Against Celsus|De Principiis)', ANTE)],
    'Basil of Caesarea': [(r'(Letters|The Hexaemeron)/', SCHAFF), (r'ON THE SPIRIT', SCHAFF)],
    'Gregory of Nazianzus': [(r'Orations/Oration (?!4\.|5\.)', SCHAFF)],
    'Gregory of Nyssa': [(r'(Against Eunomius|Answer to Eunomius|On Virginity|On the Baptism of Christ|On the Faith|On the Making of Man|On the Soul and the Resurrection|The Great Catechism|On the Holy Trinity|On "Not Three)', SCHAFF)],
    'Athanasius of Alexandria': [(r'(Four Discourses Against the Arians|Letters of Athanasius|On the Incarnation of the Word|Defence of His Flight)', SCHAFF)],
    'Hilary of Poitiers': [(r'(On the Trinity|Homilies on the Psalms)', SCHAFF)],
    'Leo the Great': [(r'(Sermons|Letters)/', SCHAFF)],
    'Cyril of Jerusalem': [(r'CATECHETICAL LECTURES', SCHAFF)],
    'John Cassian': [(r'', SCHAFF)],
    'John Damascene': [(r'An Exact Exposition of the Orthodox Faith', SCHAFF)],
    'Theodoret of Cyrus': [(r'Commentary on Romans\.html', 'The Christian Remembrancer, 1839-1840'), (r'Dialogues', SCHAFF)],
    'Aphrahat the Persian Sage': [(r'The Demonstrations\.html', SCHAFF)],
    'Eusebius of Caesarea': [(r'The Proof of the Gospel', 'W. J. Ferrar, 1920'), (r'THE CHURCH HISTORY', SCHAFF), (r'Theophania', 'S. Lee, 1843')],
    'Macarius of Egypt': [(r'Fifty Spiritual Homilies\.html', 'A. J. Mason, 1921')],
    'Cosmas Indicopleustes': [(r'The Christian Topography', 'J. W. McCrindle, 1897')],
    'Hippolytus of Rome': [(r'(Fragments - |On Christ and Antichrist|The Refutation of All Heresies)', ANTE)],
    'Clement of Alexandria': [(r'(The Stromata Book (?!3)|The Instructor|Fragments)', ANTE)],
    'Tyrannius Rufinus': [(r"A Commentary on the Apostles' Creed", SCHAFF)],
}
for w in ['Tertullian', 'Irenaeus', 'Justin Martyr', 'Clement of Rome', 'Polycarp of Smyrna', 'Epistle of Barnabas', 'Theophilus of Antioch', 'Tatian the Assyrian', 'Athenagoras of Athens', 'Lucius Caecilius Firmianus Lactantius', 'Archelaus of Carrhae']:
    WORKS[w] = [(r'(?!Pseudo|The Proof of the Apostolic|.*\.pdf)', ANTE)]
WORKS['Ignatius of Antioch'] = [(r'Epistle to .*(?<!SYRIAC)\.html', ANTE)]
WORKS['Cyprian'] = [(r'(Letters|Treatise )', ANTE)]
WORKS['Methodius of Olympus'] = [(r'The Banquet of the Ten Virgins', ANTE)]
WORKS['Novatian'] = [(r'(A Treatise of Novatian|On the Jewish)', ANTE)]
WORKS['Victorinus of Pettau'] = [(r'Commentary on the Apocalypse', ANTE)]
WORKS['Shepherd of Hermas'] = [(r'Translation-ANF', ANTE)]
WORKS['Dionysius of Alexandria'] = [(r'', ANTE)]
WORKS = {w: [(re.compile(p), t) for p, t in l] for w, l in WORKS.items()}

NAMES = {'Gregory the Dialogist': 'Gregory the Great', 'Lucius Caecilius Firmianus Lactantius': 'Lactantius', 'Tyrannius Rufinus': 'Rufinus', 'Aphrahat the Persian Sage': 'Aphrahat', 'Epistle of Barnabas': 'Letter of Barnabas', 'Shepherd of Hermas': 'The Shepherd of Hermas'}


def translation(url):
    if 'HistoricalChristianFaith' not in url and 'historicalchristian.faith' not in url or 'file=' not in url:
        return None
    writer, _, work = unquote(unquote(url.split('file=')[1])).split('#')[0].split('&')[0].partition('/')
    for p, t in WORKS.get(writer, []):
        if p.match(work):
            return t, writer, work
    return None


def main(db, data, out):
    books = {b['name']: b['n'] for b in json.load(open(f'{data}/books.json'))}
    books['Song of Solomon'] = 22
    rows = []
    for writer in sorted(os.listdir(db)):
        d = f'{db}/{writer}'
        if not os.path.isfile(f'{d}/metadata.toml'):
            continue
        year = int(tomllib.load(open(f'{d}/metadata.toml', 'rb')).get('default_year', 9999))
        for f in os.listdir(d):
            m = re.fullmatch(r'(.+) (\d+)_(\d+)(?:-(?:(\d+)_)?(\d+))?\.toml', f)
            if not m:
                continue
            b = books.get(m[1]) or books.get(m[1] + 's')
            if not b:
                continue
            try:
                got = tomllib.load(open(f'{d}/{f}', 'rb')).get('commentary', [])
            except tomllib.TOMLDecodeError:
                continue
            for e in got:
                t = translation(e.get('source_url', ''))
                if not t or year > 800:
                    continue
                c, v = int(m[2]), int(m[3])
                z = (int(m[4] or c), int(m[5] or v))
                rows.append({'a': b * 10**6 + c * 1000 + v, 'z': b * 10**6 + z[0] * 1000 + z[1], 'writer': writer, 'year': int(e.get('time') or year), 'by': t[0], 'src': t[1], 'title': e.get('source_title', ''), 'as': e.get('append_to_author_name', ''), 'q': unicodedata.normalize('NFC', e['quote']).strip()})
    return rows


# name as shown -> years, and who it was (written by Claude)
WHO = {
    'Ambrose of Milan': ('about 339-397', 'Bishop of Milan, a preacher and hymn writer who baptized Augustine.'),
    'Aphrahat the Persian Sage': ('about 280-345', 'The earliest Syriac writer whose work is kept, a Christian in the Persian Empire.'),
    'Archelaus of Carrhae': ('3rd-4th century', 'Named as the bishop in a written debate against the teaching of Mani.'),
    'Athanasius of Alexandria': ('about 296-373', 'Bishop of Alexandria who defended the full deity of Christ and was exiled five times for it.'),
    'Athenagoras of Athens': ('about 133-190', 'A philosopher who wrote to the emperor in defense of the Christians.'),
    'Augustine of Hippo': ('354-430', 'Bishop of Hippo in North Africa. No early writer shaped western Christianity more.'),
    'Basil of Caesarea': ('about 330-379', 'Bishop in Cappadocia who wrote on the Holy Spirit and cared for the poor.'),
    'Bede': ('about 673-735', 'An English monk and historian who gathered the teaching of earlier writers.'),
    'Clement of Alexandria': ('about 150-215', 'Teacher in Alexandria who set the Christian faith beside Greek learning.'),
    'Clement of Rome': ('died about 99', 'A leader of the church in Rome. His letter to Corinth is one of the oldest Christian writings outside the New Testament.'),
    'Cosmas Indicopleustes': ('6th century', 'A merchant from Alexandria who sailed the Red Sea and Indian Ocean and later became a monk.'),
    'Cyprian': ('about 210-258', 'Bishop of Carthage who led his church through persecution and died a martyr.'),
    'Cyril of Alexandria': ('about 376-444', 'Bishop of Alexandria, known for his teaching on the one person of Christ.'),
    'Cyril of Jerusalem': ('about 313-386', 'Bishop of Jerusalem whose lectures prepared people for baptism.'),
    'Dionysius of Alexandria': ('died 264', 'Bishop of Alexandria and a student of Origen.'),
    'Epistle of Barnabas': ('about 70-132', 'An early Christian letter by an unknown writer.'),
    'Eusebius of Caesarea': ('about 260-339', 'Bishop of Caesarea who wrote the first history of the church.'),
    'Gregory of Nazianzus': ('about 329-390', 'Bishop and preacher, called “the Theologian” for his sermons on the Trinity.'),
    'Gregory of Nyssa': ('about 335-395', 'Bishop in Cappadocia and younger brother of Basil.'),
    'Gregory the Dialogist': ('about 540-604', 'Bishop of Rome who wrote a long work on Job and a guide for pastors.'),
    'Hilary of Poitiers': ('about 310-367', 'Bishop in Gaul who wrote on the Trinity in Latin.'),
    'Hippolytus of Rome': ('about 170-235', 'A teacher in Rome who wrote some of the oldest Christian commentaries.'),
    'Ignatius of Antioch': ('died about 108', 'Bishop of Antioch who wrote seven letters on his way to die in Rome.'),
    'Irenaeus': ('about 130-202', 'Bishop of Lyons, taught by Polycarp, who wrote against the Gnostics.'),
    'Jerome': ('about 342-420', 'Translator of the Latin Bible, who lived and worked in Bethlehem.'),
    'John Cassian': ('about 360-435', 'A monk who brought the teaching of the Egyptian desert to Gaul.'),
    'John Chrysostom': ('about 347-407', 'Preacher in Antioch and bishop of Constantinople. His name means “golden mouth”.'),
    'John Damascene': ('about 675-749', 'A monk near Jerusalem who gathered the teaching of the Greek writers in one book.'),
    'Justin Martyr': ('about 100-165', 'A philosopher who defended the Christians before the emperor and died for his faith.'),
    'Leo the Great': ('about 400-461', 'Bishop of Rome, known for his sermons on the feasts and on the two natures of Christ.'),
    'Lucius Caecilius Firmianus Lactantius': ('about 250-325', 'A Latin teacher who advised the emperor Constantine.'),
    'Macarius of Egypt': ('about 300-391', 'A desert monk. The homilies under his name may come from a writer in Syria.'),
    'Methodius of Olympus': ('died about 311', 'A bishop who wrote on purity and the resurrection.'),
    'Novatian': ('about 200-258', 'A Roman elder who wrote on the Trinity and later led a separate, stricter church.'),
    'Origen of Alexandria': ('about 185-253', 'The most learned Bible scholar of the early church. Some of his ideas were later rejected.'),
    'Polycarp of Smyrna': ('about 69-155', 'Bishop of Smyrna who, by early report, had known the apostle John.'),
    'Pseudo-Chrysostom': ('5th-6th century', 'An unknown writer whose work on Matthew was long thought to be by Chrysostom.'),
    'Remigius of Rheims': ('about 437-533', 'Bishop of Reims. Notes under his name may be by Remigius of Auxerre, who lived later.'),
    'Shepherd of Hermas': ('about 100-160', 'A book of visions and parables read widely in the early church.'),
    'Tatian the Assyrian': ('about 120-180', 'A student of Justin who wove the four Gospels into one.'),
    'Tertullian': ('about 155-220', 'A lawyer-like writer in Carthage, the first to write much theology in Latin.'),
    'Theodoret of Cyrus': ('about 393-458', 'Bishop in Syria whose commentaries keep close to the plain sense.'),
    'Theophilus of Antioch': ('died about 185', 'Bishop of Antioch, the first known to use the word “Trinity”.'),
    'Titus of Bostra': ('died about 378', 'Bishop in Arabia who wrote on Luke.'),
    'Tyrannius Rufinus': ('about 344-411', 'A monk who translated Greek Christian writers into Latin.'),
    'Victorinus of Pettau': ('died about 304', 'Bishop in what is now Slovenia, who wrote the oldest Latin commentary on Revelation.'),
}
FIRST = {'Augustine of Hippo': 3, 'John Chrysostom': 3}
for w in ['Cyril of Alexandria', 'Jerome', 'Ambrose of Milan', 'Gregory the Dialogist', 'Basil of Caesarea', 'Athanasius of Alexandria', 'Irenaeus', 'Origen of Alexandria', 'Bede', 'Theodoret of Cyrus', 'Hilary of Poitiers', 'Leo the Great', 'Gregory of Nazianzus']:
    FIRST[w] = 2
# works that explain a book of the Bible in order
ON = re.compile(r'Homily|Homilies|Exposition on Psalm|Commentary|Tractates|Catena|Morals|Harmony|Sermon on the Mount')
CITE = re.compile(r'\((?=[^()]*(?:\d|\bsup\b|\bocc\b|\bap\.|\bloc\b|\bCat\b|\bc\.|\bin\b [A-Z]))(?![^()]*\b(?:the|and|that|which|is|was|of|to)\b)[^()]{2,70}\)\s*')
MAX = 2600  # letters of one text


def clean(r):
    q = r['q'].replace('\r', '')
    if r['src'] == 'Thomas Aquinas':
        q = CITE.sub('', q)
    q = re.sub(r'[ \t]+', ' ', re.sub(r'\n\s*\n\s*', '\n', q)).strip()
    if len(q) > MAX:  # to the end of a sentence
        at = max(q.rfind(x, 0, MAX) for x in ('. ', '.\n', '? ', '! ', '." ', '?" '))
        q = q[:at + 1 if at > MAX * .6 else MAX].rstrip() + ' …'
    return q


def score(r):
    n, s = len(r['q']), FIRST.get(r['writer'], 1)
    s += 3.2 if ON.search(r['title']) else 0
    s -= 2.5 if n < 200 else .8 if n < 320 else 0
    s -= min(1.5, max(0, n - 1800) / 1800)
    return s - min(1.5, (r['z'] - r['a']) / 8)


def choose(rows, most):
    """The best few texts for each verse, from as many writers as there are."""
    at = collections.defaultdict(list)
    for r in rows:
        r['q'] = clean(r)
        if len(r['q']) >= 90 and r['writer'] in WHO and r['year'] < 800:
            at[r['a']].append(r)
    out = []
    for a, l in at.items():
        got, used, seen = [], collections.Counter(), []
        while l and len(got) < most:
            r = max(l, key=lambda r: (score(r) - 2.6 * used[r['writer']], r['title'], r['q']))
            l.remove(r)
            if got and score(r) - 2.6 * used[r['writer']] < -1.5:
                break
            words = set(re.findall(r'\w{4,}', r['q'].lower()))
            if any(len(words & w) > .6 * min(len(words), len(w)) for w in seen):  # the same text from another work
                continue
            seen.append(words)
            used[r['writer']] += 1
            got.append(r)
        out += got
    return out


def pack(rows, out):
    writers = sorted({r['writer'] for r in rows}, key=lambda w: next(r['year'] for r in rows if r['writer'] == w))
    works = sorted({(r['title'].replace('Catena Aurea by Aquinas', 'Catena Aurea, collected by Thomas Aquinas'), r['by']) for r in rows})
    bys = sorted({w[1] for w in works})
    nw, nk = {w: i for i, w in enumerate(writers)}, {w: i for i, w in enumerate(works)}
    chapters, count = collections.defaultdict(list), [collections.defaultdict(collections.Counter) for _ in writers]
    for r in sorted(rows, key=lambda r: r['a']):  # the best first within a verse, as chosen
        c = r['a'] // 1000
        t = r['title'].replace('Catena Aurea by Aquinas', 'Catena Aurea, collected by Thomas Aquinas')
        chapters[c].append([r['a'] % 1000, r['z'] - c * 1000 if r['z'] // 1000 == c else 999, nw[r['writer']], t, bys.index(r['by']), r['q']])
        count[nw[r['writer']]][c // 1000][c % 1000] += 1
    index = {'by': bys, 'writers': [{'name': NAMES.get(w, w), 'years': WHO[w][0].replace('-', '\u2013'), 'who': WHO[w][1], 'at': {b: sorted(cs) for b, cs in sorted(count[i].items())}, 'n': sum(sum(cs.values()) for cs in count[i].values())} for i, w in enumerate(writers)]}
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        def add(name, v):
            i = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0)); i.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(i, json.dumps(v, ensure_ascii=False, separators=(',', ':')), compresslevel=9)
        add('fathers.json', index)
        for c, l in sorted(chapters.items()):
            add(f'fathers/{c // 1000}/{c % 1000}.json', l)
    return index


if __name__ == '__main__':
    rows = main(*sys.argv[1:4])
    kept = choose(rows, int(sys.argv[4]) if len(sys.argv) > 4 else 8)
    pack(kept, sys.argv[3])
    print(f'{len(kept):,} of {len(rows):,} texts on {len({r["a"] for r in kept}):,} verses, {sum(len(r["q"]) for r in kept) / 1e6:.1f} million letters, {os.path.getsize(sys.argv[3]) / 1e6:.1f} MB')
