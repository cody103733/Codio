"""Repacks Lantern's zip files for the iPhone app, about a quarter smaller.

Each zip keeps its entries, compressed with Zstandard (zip method 93) and a dictionary
made for that zip. phone.go reads them. Needs the zstandard package.
Usage: python3 tools/shrink.py OUT data library-packs   (writes OUT/data, OUT/library-packs, OUT/dict)
"""
import glob, os, random, struct, sys, zipfile
from concurrent.futures import ProcessPoolExecutor
import zstandard as z


# too large for the app's file; the app gets these when they are asked for (extra.go)
LATER = {'data/fathers.zip', 'data/ancient.zip', 'data/grammar.zip', 'data/spurgeon.zip', 'library-packs/openstudy.zip', 'library-packs/silnotes.zip', 'library-packs/biblica.zip', 'library-packs/opendict.zip'}


def pack(job):
    n, src, out, dicts = job
    with zipfile.ZipFile(src) as q:
        files = [(i.filename.encode(), i.CRC, q.read(i)) for i in q.infolist() if not i.is_dir()]
    plain = z.ZstdCompressor(level=19)
    best, words = [plain.compress(b) for _, _, b in files], None
    if len(files) > 50:
        random.seed(1)
        samples = [b[:60000] for _, _, b in random.sample(files, min(len(files), 400))]
        d = z.train_dictionary(110000, samples, dict_id=1000 + n)
        c = z.ZstdCompressor(level=19, dict_data=d)
        other = [c.compress(b) for _, _, b in files]
        if sum(map(len, other)) + len(d.as_bytes()) < sum(map(len, best)):
            best, words = other, d.as_bytes()
    central, at = [], 0
    with open(out, 'wb') as f:
        for (name, crc, raw), b in zip(files, best):
            both = struct.pack('<HHHHHIIIHH', 63, 0x800, 93, 0, 0x21, crc, len(b), len(raw), len(name), 0)
            central.append(b'PK\1\2' + struct.pack('<H', 63) + both + struct.pack('<HHHII', 0, 0, 0, 0, at) + name)
            f.write(b'PK\3\4' + both + name + b)
            at += 30 + len(name) + len(b)
        end = b''.join(central)
        f.write(end + b'PK\5\6' + struct.pack('<HHHHIIH', 0, 0, len(files), len(files), len(end), at, 0))
    if words:
        with open(f'{dicts}/{n}.zd', 'wb') as f:
            f.write(words)
    with zipfile.ZipFile(out) as q:
        assert len(q.infolist()) == len(files) < 65535
    return os.path.getsize(src), os.path.getsize(out) + len(words or b'')


if __name__ == '__main__':
    out, folders = sys.argv[1], sys.argv[2:]
    os.makedirs(f'{out}/dict', exist_ok=True)
    jobs = []
    for d in folders:
        os.makedirs(f'{out}/{d}', exist_ok=True)
        for p in sorted(glob.glob(f'{d}/*.zip')):
            if p.replace(os.sep, '/') in LATER:
                continue
            jobs.append((len(jobs) + 1, p, f'{out}/{d}/{os.path.basename(p)}', f'{out}/dict'))
    with ProcessPoolExecutor() as e:
        sizes = list(e.map(pack, sorted(jobs, key=lambda j: -os.path.getsize(j[1]))))
    print('%.1f MB, was %.1f MB' % (sum(b for _, b in sizes) / 1e6, sum(a for a, _ in sizes) / 1e6))
