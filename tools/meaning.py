"""Step 2 of search by meaning: python3 meaning.py TEXTS_DIR OUT_DIR   (TEXTS_DIR: the output of meaning_texts.py)
   Each verse keeps the place the language model gave it, moved a little towards its neighbors and
   the topics it is listed under. The model itself is too big to ship, so each word gets one fixed place, chosen
   (least squares) so that the average of a sentence's words lands where the model put the sentence.
   Checks itself with test/meaning.txt."""
import sys, re, json, os, struct
import numpy as np, scipy.sparse as sp, scipy.sparse.linalg as sla
from tokenizers import Tokenizer
SRC, OUT, MODEL = sys.argv[1:4]; DIM = int(sys.argv[4]) if len(sys.argv) > 4 else 160
os.makedirs(OUT, exist_ok=True); here = os.path.dirname(os.path.abspath(__file__))
t = json.load(open(f'{SRC}/texts.json')); L = lambda n: np.load(f'{SRC}/{n}.npy').astype(np.float32)
unit = lambda m: m / np.maximum(np.linalg.norm(m, axis=1, keepdims=True), 1e-9)
W, H, V, A, X, O = (L(n) for n in ('words', 'heads', 'verses', 'around', 'extra', 'ours')); at = {v: i for i, v in enumerate(t['ids'])}

# ---------- the verses
rows, cols, vals = [], [], []
for h, (refs, much) in enumerate([(r, 1) for r in t['refs']] + [(o[1], o[2]) for o in t['ours']]):
    refs = sorted(set(refs))
    for r in refs: rows.append(at[r]); cols.append(h); vals.append(much / (1 + len(refs)) ** .5)
topics = sp.csr_matrix((vals, (rows, cols)), shape=(len(V), len(H) + len(O)), dtype=np.float32) @ np.vstack([H, O])
D = unit(V + .35 * A + unit(topics) * (np.linalg.norm(topics, axis=1, keepdims=True) > 0))

# ---------- the words
tok = Tokenizer.from_file(f'{MODEL}/tokenizer.json'); tok.no_padding(); tok.no_truncation()
texts = [o[0] for o in t['ours']] + t['heads'] + t['verses'] + t['extra']; Y = np.vstack([O, H, V, X]); weight = np.r_[np.full(len(O), 3.), np.full(len(H), 2.), np.full(len(V), 1.), np.full(len(X), 1.)].astype(np.float32)
keep = [i for i, s in enumerate(tok.id_to_token(i) for i in range(len(W))) if re.fullmatch(r'(##)?[a-z0-9]+', s)]
new = np.full(len(W), -1); new[keep] = range(len(keep))
rows, cols = [], []
for i, e in enumerate(tok.encode_batch(texts, add_special_tokens=False)):
    ids = [new[k] for k in e.ids if new[k] >= 0]; rows += [i] * len(ids); cols += ids
C = sp.csr_matrix((np.ones(len(rows), np.float32), (rows, cols)), shape=(len(texts), len(keep))); C.sum_duplicates()
count = np.asarray((C > 0).sum(0)).ravel(); E = W[keep] - W[keep].mean(0)
E = unit(E) * (1 / (1 + count / len(texts) / 3e-3))[:, None]  # rare words say more than common ones
mean = Y.mean(0); Yc = Y - .0 * mean
for turn in range(4):  # the length of each sentence's sum is free, so it is set again after every round
    size = 1 / np.maximum(np.linalg.norm(C @ E, axis=1), 1e-6); B = sp.diags(size * weight ** .5) @ C; T = Yc * (weight ** .5)[:, None]
    G = (B.T @ B + sp.identity(len(keep)) * .6).tocsr(); R = B.T @ T + .6 * E; M = sp.diags(1 / G.diagonal())
    def solve(k): return sla.cg(G, R[:, k], x0=E[:, k], rtol=1e-3, maxiter=60, M=M)[0]
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(4) as pool: E = np.stack(list(pool.map(solve, range(E.shape[1]))), 1).astype(np.float32)
    P = unit(C @ E); print('round', turn + 1, 'mean cosine', round(float((P[:60000] * Y[:60000]).sum(1).mean()), 3), flush=True)

# ---------- fewer and smaller numbers: DIM for each word and verse, four bits each
def small(m):
    size = np.abs(m).max(1) / 7 * .75; size[size == 0] = 1e-9; return size, np.clip(np.rint(m / size[:, None]), -7, 7).astype(np.int8)
def packed(n): n = (n + 8).astype(np.uint8); return (n[:, ::2] | n[:, 1::2] << 4).tobytes()
def report(name, place, D):
    B = 'Gen Exo Lev Num Deu Jos Jdg Rut 1Sa 2Sa 1Ki 2Ki 1Ch 2Ch Ezr Neh Est Job Psa Pro Ecc Sng Isa Jer Lam Ezk Dan Hos Jol Amo Oba Jon Mic Nam Hab Zep Hag Zec Mal Mat Mrk Luk Jhn Act Rom 1Co 2Co Gal Eph Php Col 1Th 2Th 1Ti 2Ti Tit Phm Heb Jas 1Pe 2Pe 1Jn 2Jn 3Jn Jud Rev'.split()
    top5 = first = n = 0; worst = []
    for l in open(f'{here}/../test/meaning.txt'):
        if l[0] == '#' or '|' not in l: continue
        q, good = l.split('|'); want = set()
        for r in good.split(';'):
            b, c, v, z = re.fullmatch(r'\s*(\w{3}) (\d+):(\d+)(?:-(\d+))?\s*', r).groups(); want |= set(range(B.index(b) * 1000000 + 1000000 + int(c) * 1000 + int(v), B.index(b) * 1000000 + 1000000 + int(c) * 1000 + int(z or v) + 1))
        got = [t['ids'][i] for i in np.argsort(-(D @ place(q.strip())))[:10]]; ok = [g in want for g in got]; n += 1; first += any(ok[:3]); top5 += sum(ok[:5]) / 5
        if not any(ok[:5]): worst.append((q.strip(), got[:5]))
    print(f'{name}: a good verse in the first 3 for {first} of {n}; {100 * top5 / n:.0f}% of the first 5 are good', flush=True); return worst
def words(q): return [new[k] for k in tok.encode(q.lower(), add_special_tokens=False).ids if new[k] >= 0]
report('full size', lambda q: (lambda v: v / np.linalg.norm(v))(E[words(q)].sum(0)), D)
base = np.linalg.eigh(D.T @ D)[1][:, ::-1][:, :DIM]; size, eq = small(E @ base); _, dq = small(D @ base)
bad = report(f'{DIM} numbers', lambda q: (lambda v: v / np.linalg.norm(v))((eq[words(q)] * size[words(q)][:, None]).sum(0)), unit(dq.astype(np.float32)))
for b in bad: print('  missed:', *b)
open(f'{OUT}/words.txt', 'w').write('\n'.join(tok.id_to_token(i) for i in keep) + '\n')
with open(f'{OUT}/words.bin', 'wb') as f: f.write(struct.pack('<II', len(keep), DIM) + size.astype('<f4').tobytes() + packed(eq))
with open(f'{OUT}/verses.bin', 'wb') as f: f.write(struct.pack('<II', len(D), DIM) + np.array(t['ids'], '<u4').tobytes() + packed(dq))
print(len(keep), 'words', sum(os.path.getsize(f'{OUT}/{n}') for n in ('words.txt', 'words.bin', 'verses.bin')) // 1024, 'KB')
