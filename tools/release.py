"""The lists that let Lantern update itself (update.go).

    python3 tools/release.py program
        prints the mark of the source that the program itself is made from. When it is the same, a new version
        differs only in its pages and texts, and the iPhone app can take it over without SideStore.
    python3 tools/release.py pc FOLDER VERSION [COMMIT]
        lists every file in FOLDER, which is the Lantern folder of a Windows build. Without COMMIT it is the list
        that goes into the folder as version.json. With the commit that holds the folder it is update.json.
    python3 tools/release.py phone VERSION [COMMIT IPA]
        lists the pages and packs of this repository, as they are in the iPhone app (version.json), or with
        COMMIT, a commit of this branch, and the name of the app's file, for update.json.
"""
import hashlib, json, os, re, sys

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NONE = '0' * 40


def sha(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for b in iter(lambda: f.read(1 << 20), b''):
            h.update(b)
    return h.hexdigest()


def program():
    """What the iPhone app's program is built from: Go for iOS, Swift, and what goes with them."""
    names = ['go.mod', 'go.sum', 'ios/App.swift', 'ios/Reader.swift', 'ios/Info.plist', 'ios/icon/icon.png', 'tools/shrink.py']
    for d in ('.', 'library'):
        for n in sorted(os.listdir(os.path.join(HERE, d))):
            if not n.endswith('.go') or n.endswith(('_test.go', '_windows.go')):
                continue
            first = open(os.path.join(HERE, d, n), encoding='utf-8').readline()
            if first.startswith('//go:build') and '!ios' in first:
                continue
            names.append(n if d == '.' else f'{d}/{n}')
    h = hashlib.sha256()
    for n in sorted(names):
        h.update(f'{n} {sha(os.path.join(HERE, n))}\n'.encode())
    return h.hexdigest()[:16]


def entry(path, full):
    return {'path': path, 'sum': sha(full), 'size': os.path.getsize(full)}


def under(folder, sub=''):
    for d, dirs, files in os.walk(os.path.join(folder, sub)):
        dirs.sort()
        for n in sorted(files):
            full = os.path.join(d, n)
            yield os.path.relpath(full, folder).replace(os.sep, '/'), full


def later():
    text = open(os.path.join(HERE, 'tools/shrink.py'), encoding='utf-8').read()
    return set(re.findall(r"'([^']+\.zip)'", re.search(r'^LATER = \{(.*?)\}', text, re.M | re.S).group(1)))


def main(a):
    if a[0] == 'program':
        return print(program())
    if a[0] == 'pc':
        folder, version, commit = a[1], a[2], a[3] if len(a) > 3 else ''
        files = [entry(p, f) for p, f in under(folder) if p != 'version.json' and not p.startswith('update/')]
        assert any(f['path'] == 'Lantern.exe' for f in files), 'no Lantern.exe'
        out = {'version': version, 'program': program(), 'base': (commit or NONE) + '/Lantern/', 'files': files}
    else:
        version, commit = a[1], a[2] if len(a) > 2 else ''
        added, files = later(), []
        for sub in ('web', 'data', 'library-packs'):
            for p, f in under(HERE, sub):
                if sub != 'web' and not p.endswith('.zip'):
                    continue
                e = entry(p, f)
                if p in added:
                    if not commit:
                        continue  # not inside the app
                    e['later'] = True
                files.append(e)
        out = {'version': version, 'program': program(), 'base': (commit or NONE) + '/', 'files': files}
        if commit:
            out['app'] = a[3]
    json.dump(out, sys.stdout, indent=1)
    print()


main(sys.argv[1:])
