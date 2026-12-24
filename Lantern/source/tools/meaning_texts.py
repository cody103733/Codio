"""Step 1 of search by meaning: collects the texts and has a small language model (MiniLM) place each one in a space of meaning.
   python3 meaning_texts.py DATA PACKS GUIDE MODEL OUT
   DATA: the unzipped data packs. PACKS: library-packs. MODEL: all-MiniLM-L6-v2 as ONNX (Apache 2.0),
     https://chroma-onnx-models.s3.amazonaws.com/all-MiniLM-L6-v2/onnx.tar.gz
   Only the public domain Berean Standard Bible and the included public domain books are read, never the ESV.
   meaning.py then makes the files for data/more.zip from the result."""
import sys, re, json, zipfile, html, collections, os, time
import numpy as np, onnxruntime as ort
from tokenizers import Tokenizer
DATA, PACKS, GUIDE, MODEL, OUT = sys.argv[1:6]
os.makedirs(OUT, exist_ok=True)
OSIS = "Gen Exod Lev Num Deut Josh Judg Ruth 1Sam 2Sam 1Kgs 2Kgs 1Chr 2Chr Ezra Neh Esth Job Ps Prov Eccl Song Isa Jer Lam Ezek Dan Hos Joel Amos Obad Jonah Mic Nah Hab Zeph Hag Zech Mal Matt Mark Luke John Acts Rom 1Cor 2Cor Gal Eph Phil Col 1Thess 2Thess 1Tim 2Tim Titus Phlm Heb Jas 1Pet 2Pet 1John 2John 3John Jude Rev".split()
ABBR = "Ge Ex Le Nu De Jos Jud,Jdg Ru 1Sa 2Sa 1Ki 2Ki 1Ch 2Ch Ezr Ne Es Job Ps Pr Ec So,Ca Isa Jer La Eze Da Ho Joe Am Ob Jon Mic Na Hab Zep Hag Zec Mal Mt Mr Lu Joh Ac Ro 1Co 2Co Ga Eph Php Col 1Th 2Th 1Ti 2Ti Tit Phm Heb Jas 1Pe 2Pe 1Jo 2Jo 3Jo Jude Re".split()
BOOK = {o: i + 1 for i, o in enumerate(OSIS)} | {x: i + 1 for i, a in enumerate(ABBR) for x in a.split(",")}

# ---------- the Bible, verse by verse
verses = {}
for b in range(1, 67):
    for c in sorted((int(f[:-5]) for f in os.listdir(f"{DATA}/bsb/{b}"))):
        for v, t in json.load(open(f"{DATA}/bsb/{b}/{c}.json")).items():
            text = re.sub(r"\s+", " ", "".join(k[0] + k[1] for k in t)).strip()
            if v.isdigit() and int(v) and text: verses[b * 1000000 + c * 1000 + int(v)] = text
ids = sorted(verses)
around = [" ".join(verses[i + d] for d in (-1, 0, 1) if i + d in verses) for i in ids]

# ---------- topic headings and the verses they name
heads = collections.OrderedDict()  # heading -> verse ids
def add(text, refs):
    text = re.sub(r"(: )?(general )?(scriptures|scripture references)( (concerning|relating to|related to|about))?( the subject)?$|\((this word|general)[^)]*\)|: \d+\.", ":", html.unescape(re.sub(r"<[^>]*>", " ", text)), flags=re.I); text = re.sub(r"\s+", " ", text).strip(" .,;:-→"); text = re.sub(r"\s+([,.;:])", r"\1", text)
    if 2 < len(text) < 220: heads.setdefault(text, []).extend(r for r in refs if r in verses)
def pack(name):
    with zipfile.ZipFile(f"{PACKS}/{name}.zip") as z:
        keys = json.loads(z.read("index.json")); rows = []
        for n in sorted((f for f in z.namelist() if f.startswith("t/")), key=lambda f: int(f[2:-5])): rows += json.loads(z.read(n))
        return list(zip(keys, rows))
def tidy(k): k = re.sub(r"\s*\(\d+\)", "", k).lower(); m = re.match(r"(.*), (the|a|of|his|to|under|toward.*|of the)$", k); return (m[2] + " " + m[1]) if m else k
def osis(s):
    out = []
    for m in re.finditer(r'data-ref="(\w+)\.(\d+)\.(\d+)(?:-(\w+)\.(\d+)\.(\d+))?"', s):
        if m[1] in BOOK:
            a = BOOK[m[1]] * 1000000 + int(m[2]) * 1000 + int(m[3]); z = a + max(0, int(m[6]) - int(m[3])) if m[6] and m[5] == m[2] else a
            out += range(a, min(z, a + 11) + 1)
    return out
def chain(s):
    out, b, c = [], 0, 0
    for part in re.split(r"[;,]", s):
        m = re.match(r"\s*(?:((?:[1-3] ?)?[A-Z][a-z]+)\.? ?)?(?:(\d+):)?(\d+)(?:-(\d+))?\s*$", part)
        if not m: continue
        if m[1]: b = BOOK.get(m[1].replace(" ", ""), 0)
        if m[2]: c = int(m[2])
        elif m[1]: c = 0
        if b and c: a = b * 1000000 + c * 1000 + int(m[3]); out += range(a, a + min(10, max(0, int(m[4] or 0) - int(m[3]))) + 1)
    return out
for key, body in pack("nave"):
    k = tidy(key); add(k, osis(body) if len(osis(body)) < 60 else [])
    for part in re.split(r"<br>|→", body):
        refs = osis(part); text = re.split(r"<a |\(<a ", part)[0]
        if refs and re.search(r"[a-z]{3}", text): add(f"{k}: {html.unescape(re.sub('<[^>]*>', '', text)).strip().rstrip('.')}", refs)
for key, body in pack("torrey"):
    k = tidy(key); add(k, [])
    for m in re.finditer(r"- ([^<]+)<br>\s*((?:<a [^>]*>[^<]*</a>[^<]*)+)", body): add(f"{k}: {m[1]}", chain("; ".join(re.findall(r">([^<]*)</a>", m[2]))))

# ---------- other texts, only to teach the word list
extra = collections.OrderedDict()
def more(t):
    t = re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]*>", " ", t))).strip()
    for s in re.split(r"(?<=[.!?;]) ", t):
        if 12 < len(s) < 240: extra[s] = 1
for n, take in (("easton", 700), ("smith", 500), ("isbe", 500), ("hitchcock", 90)):
    for k, body in pack(n): extra[tidy(k)] = 1; more(re.sub(r"<[^>]*>", " ", body)[:take])
for f in sorted(os.listdir(GUIDE)):
    if f.endswith(".txt"): more(open(f"{GUIDE}/{f}").read().replace("\n", ". ").replace("|", ". "))
with zipfile.ZipFile(f"{PACKS}/mhcc.zip") as z:
    for n in z.namelist():
        if re.match(r"\d+/\d+\.json$", n):
            for e in json.loads(z.read(n)): more(re.sub(r"<[^>]*>", " ", e[2])[:800])
# the way people ask
topics = [h for h in heads if ":" not in h and len(h.split()) < 4]
for i, t in enumerate(topics):
    extra[["what does the bible say about %s", "verses about %s", "how should I think about %s", "help with %s", "why is there %s"][i % 5] % t] = 1

# ---------- Lantern's own subject pages, questions and chapter outlines, which count for more than the old topic lists
here = os.path.dirname(os.path.abspath(__file__)); ours = []; USFM = "Gen Exo Lev Num Deu Jos Jdg Rut 1Sa 2Sa 1Ki 2Ki 1Ch 2Ch Ezr Neh Est Job Psa Pro Ecc Sng Isa Jer Lam Ezk Dan Hos Jol Amo Oba Jon Mic Nam Hab Zep Hag Zec Mal Mat Mrk Luk Jhn Act Rom 1Co 2Co Gal Eph Php Col 1Th 2Th 1Ti 2Ti Tit Phm Heb Jas 1Pe 2Pe 1Jn 2Jn 3Jn Jud Rev".split()
def usfm(s):
    out = []
    for r in s.split(";"):
        b, c, v, z = re.fullmatch(r"\s*(\w{3}) (\d+):(\d+)(?:-(\d+))?\s*", r).groups(); a = (USFM.index(b) + 1) * 1000000 + int(c) * 1000
        out += [a + n for n in range(int(v), int(z or v) + 1) if a + n in verses]
    return out
lines = lambda f: [l.rstrip("\n") for l in open(f) if l.strip() and l[0] != "#"]
theme = lines(f"{here}/../subjects/themes.txt")
for i in (i for i, l in enumerate(theme) if l[0] == "@"):
    names = [x.strip() for x in (theme[i][1:].split("|")[0] + ";" + theme[i].split("|")[1]).split(";") if x.strip()]
    ours += [(x, usfm(theme[i + 2]), 3) for x in names + [f"{names[0]}: {x}" for x in re.split(r"(?<=[.!?]) ", theme[i + 1])]]
for l in lines(f"{here}/../subjects/asks.txt"): ways, refs = l.split("|"); ours += [(x.strip(), usfm(refs), 5) for x in ways.split(";")]
b = 0
for f in sorted(os.listdir(GUIDE)):
    for l in open(f"{GUIDE}/{f}") if re.match(r"0\d-", f) else ():
        if l.startswith("# "): b += 1
        elif m := re.match(r"(\d+)\|([^|]*)\|([^|]*)\|", l):
            for x in re.finditer(r"(\d+)(?:-(\d+))? ([^;]+)", m[3]): a = b * 1000000 + int(m[1]) * 1000; ours.append((f"{m[2]}: {x[3].strip()}", [a + n for n in range(int(x[1]), int(x[2] or x[1]) + 1) if a + n in verses], 3))
assert b == 66

tok = Tokenizer.from_file(f"{MODEL}/tokenizer.json"); tok.enable_truncation(96); tok.enable_padding(); so = ort.SessionOptions(); so.intra_op_num_threads = 4
net = ort.InferenceSession(f"{MODEL}/model.onnx", so)
def embed(texts, name):
    if os.path.exists(f"{OUT}/{name}.npy") and len(np.load(f"{OUT}/{name}.npy", mmap_mode="r")) == len(texts): return  # empty OUT to start again
    order = np.argsort([len(t) for t in texts]); out = np.zeros((len(texts), 384), np.float32); t0 = time.time()
    for i in range(0, len(texts), 64):
        part = order[i:i + 64]; e = tok.encode_batch([texts[j] for j in part]); a = np.array([x.ids for x in e], np.int64); m = np.array([x.attention_mask for x in e], np.int64)
        y = net.run(None, {"input_ids": a, "attention_mask": m, "token_type_ids": np.zeros_like(a)})[0]; y = (y * m[..., None]).sum(1) / m.sum(1, keepdims=True)
        out[part] = y / np.linalg.norm(y, axis=1, keepdims=True)
    np.save(f"{OUT}/{name}.npy", out.astype(np.float16)); print(name, len(texts), round(time.time() - t0), "s", flush=True)
json.dump({"ids": ids, "verses": [verses[i] for i in ids], "heads": list(heads), "refs": list(heads.values()), "extra": list(extra), "ours": ours}, open(f"{OUT}/texts.json", "w"))
print(len(ids), len(heads), sum(map(len, heads.values())), len(extra), flush=True)
vocab = json.load(open(f"{MODEL}/tokenizer.json"))["model"]["vocab"]
embed([w for w, _ in sorted(vocab.items(), key=lambda x: x[1])], "words")
embed([o[0] for o in ours], "ours"); embed(list(heads), "heads"); embed([verses[i] for i in ids], "verses"); embed(around, "around"); embed(list(extra), "extra")
