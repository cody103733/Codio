"""Makes titles.bin, the movie data the apps download: python3 build.py WORK MODEL OUT

WORK: what gather.py collected. MODEL: folder with model.onnx and tokenizer.json (all-MiniLM-L6-v2, see model.py).
Every title gets its tags (Wikipedia's categories, plus the ones written by hand in descriptions.txt), a year, genres,
how well known it is, and one vector for what it is about. core/examples/pack.rs writes the file itself.
"""
import hashlib, json, math, os, re, subprocess, sys, time
from collections import Counter

import numpy as np

import gather, tags as T

MOST = 40_000
HERE = os.path.dirname(os.path.abspath(__file__))
NOT_FOR_US = re.compile(r"pornograph|hardcore|upcoming|unreleased|unproduced|unaired|cancelled films", re.I)
unit = lambda x: x / np.maximum(np.linalg.norm(x, axis=-1, keepdims=True), 1e-9)


class Embedder:
    """Text -> numbers, remembering what it has done: a refresh only does what changed."""

    def __init__(self, model, store):
        import onnxruntime as ort
        from tokenizers import Tokenizer

        opt = ort.SessionOptions()
        opt.intra_op_num_threads = os.cpu_count()
        self.run = ort.InferenceSession(f"{model}/model.onnx", opt).run
        tk = Tokenizer.from_file(f"{model}/tokenizer.json")
        tk.truncation = tk.padding = None
        tk = tk.compile() if hasattr(tk, "compile") else tk
        self.ids = lambda t: (lambda i: i if len(i) <= 128 else i[:127] + [102])(list(tk.encode(t).ids))
        self.store, self.have = store, {}
        if os.path.exists(store):
            z = np.load(store)
            self.have = dict(zip(z["k"].tolist(), z["v"]))

    def __call__(self, texts):
        key = [hashlib.md5(t.encode()).hexdigest() for t in texts]
        left = sorted({k: t for k, t in zip(key, texts) if k not in self.have}.items(), key=lambda x: len(x[1]))
        start = time.time()
        for i in range(0, len(left), 32):
            some = left[i : i + 32]
            e = [self.ids(t) for _, t in some]
            n = max(map(len, e))
            ids = np.array([x + [0] * (n - len(x)) for x in e])
            mask = np.array([[1] * len(x) + [0] * (n - len(x)) for x in e])
            h = self.run(None, {"input_ids": ids, "attention_mask": mask, "token_type_ids": np.zeros_like(ids)})[0]
            v = unit((h * mask[..., None]).sum(1) / mask.sum(1, keepdims=True)).astype(np.float16)
            self.have.update(zip([k for k, _ in some], v))
            if i // 32 % 200 == 199:
                print(f"{i + 32}/{len(left)} texts, {time.time() - start:.0f} s", flush=True)
                self.save()
        if left:
            self.save()
        return np.array([self.have[k] for k in key], np.float32)

    def save(self):
        np.savez(self.store + ".new.npz", k=np.array(list(self.have)), v=np.array(list(self.have.values())))
        os.replace(self.store + ".new.npz", self.store)


def one_form(lists, own):
    """{tag: the form to use}: "zombie" and "zombies" become whichever is in descriptions.txt, or is used most."""
    often = Counter(g for l in lists for g in l)

    def stem(w):
        for end, to in (("ies", "y"), ("ie", "y"), ("ches", "ch"), ("shes", "sh"), ("s", "")):
            if w.endswith(end) and len(w) > len(end) + 2 and not w.endswith(("ss", "us", "is")):
                return w[: -len(end)] + to
        return w

    best = {}
    for g in sorted(often, key=lambda g: (g not in own, -often[g], g)):
        best.setdefault(" ".join(stem(w) for w in g.replace("-", " ").split()), g)
    return {g: best[" ".join(stem(w) for w in g.replace("-", " ").split())] for g in often}


def by_hand():
    out = {}
    path = f"{HERE}/descriptions.txt"
    for line in open(path) if os.path.exists(path) else []:
        title, _, words = line.strip().partition("|")
        if words:
            out[title] = [w.strip().lower() for w in words.split(",") if w.strip()]
    return out


def popularity(all, views):
    """Readers and languages together, 0 to 1. A page read far more than its languages explain (a name that is also
    something else, like "XXX") is held back."""
    seen = [t for t in all if views.get(t)]
    x = np.array([math.log1p(all[t]["links"]) for t in seen])
    y = np.array([math.log1p(views[t]) for t in seen])
    a, b = np.polyfit(x, y, 1)
    spread = (y - a * x - b).std()
    out = {}
    for t, o in all.items():
        link = math.log1p(o["links"])
        guess = a * link + b
        # Not looked up yet: a little below what its languages say.
        read = min(math.log1p(views[t]), guess + 2.5 * spread) if views.get(t) else guess - 0.5 * spread
        out[t] = read + 0.9 * link
    return out


def name_of(title):
    return re.sub(r"\s*\((?:[^()]*\b(?:film|films|series|serial|miniseries|show|TV|television|special|franchise|anime|sitcom|documentary|program|programme|season)\b[^()]*|\d{4}[^()]*)\)$", "", title)


def main(work, model, out):
    all, text = gather.load(work), gather.texts(work)
    views = json.load(open(f"{work}/views.json"))
    hand = by_hand()
    lost = [t for t in hand if t not in text]
    if lost:
        print(len(lost), "descriptions fit no page:", lost[:10])
    this_year = time.gmtime().tm_year
    pop = popularity({t: o for t, o in all.items() if t in text}, views)
    chosen, ids = [], set()
    for t in sorted(pop, key=lambda t: -pop[t]):
        o, x = all[t], text[t]
        if o["imdb"] in ids or any(NOT_FOR_US.search(c) for c in x["c"]):
            continue
        cats = x["c"]
        debut, film = any("series debuts" in c for c in cats), any(re.search(r"^\d{4} .*films", c) for c in cats)
        series = debut if debut != film else o["kind"] == "series"
        y = T.year(cats, x["s"], x["l"], series)
        g = list(dict.fromkeys(hand.get(t, []) + T.tags(cats)))
        if y == 0 or y > this_year or not g:
            continue
        ids.add(o["imdb"])
        chosen.append(dict(imdb=o["imdb"], series=series, name=name_of(t), year=y, genres=T.genres(cats), popularity=pop[t], tags=g, page=t))
        if len(chosen) == MOST:
            break
    top, low = chosen[0]["popularity"], chosen[-1]["popularity"]
    own = {g for h in hand.values() for g in h}
    form = one_form([c["tags"] for c in chosen], own)
    for c in chosen:
        c["tags"] = list(dict.fromkeys(form[g] for g in c["tags"]))
    own = {form.get(g, g) for g in own}
    often = Counter(g for c in chosen for g in c["tags"])
    for c in chosen:
        c["popularity"] = round((c["popularity"] - low) / (top - low), 4)
        c["tags"] = [g for g in c["tags"] if often[g] > 1 or g in own]
    vocabulary = sorted({g for c in chosen for g in c["tags"]})
    print(len(chosen), "titles,", len(vocabulary), "tags,", sum(c["page"] in hand for c in chosen), "described by hand", flush=True)

    embed = Embedder(model, f"{work}/embedded.npz")
    tag_vectors = embed(vocabulary)
    about = embed([", ".join(c["tags"]) or c["name"] for c in chosen])
    story = embed([(text[c["page"]]["p"] or text[c["page"]]["l"])[:900] for c in chosen])
    v = unit(unit(about) + unit(story))
    mean = v.mean(0)

    tmp = os.path.abspath(f"{work}/pack")
    os.makedirs(tmp, exist_ok=True)
    for c in chosen:
        del c["page"]
    json.dump({"version": int(time.strftime("%Y%m%d", time.gmtime())), "tags": vocabulary, "titles": chosen}, open(f"{tmp}/titles.json", "w"))
    np.concatenate([mean[None], tag_vectors, v]).astype("<f4").tofile(f"{tmp}/vectors.f32")
    subprocess.run(["cargo", "run", "--release", "--quiet", "--example", "pack", "--", f"{tmp}/titles.json", f"{tmp}/vectors.f32", os.path.abspath(out)],
                   cwd=f"{HERE}/../core", check=True)
    print(out, os.path.getsize(out), "bytes")


if __name__ == "__main__":
    main(*sys.argv[1:4])
