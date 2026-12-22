"""Read the hand-written word entries in words/*.txt.

    @G25                      Strong's number
    d: ...                    what the word meant in its own time
    w love|beloved: ...       why an English wording that matches was chosen

Less common words have the short form, one line each. A reason without a
pattern goes with every wording:

    G4043 | definition | reason
    G4043 | definition | walk|step :: reason | liv|behav :: another reason

A reason that is only "=" stands for SAME: the English word says what the
original says and there is nothing to explain.

Names (names*.txt) may leave out the reason. definitions.py then explains the
spelling, see names.py.

A pattern matches at the start of an English word. Plain items of one or two
letters, and the short words in WHOLE, must match a whole word. An item that
starts with a hyphen may match inside a word (-self in "himself").
"""
import glob
import os
import re

WHOLE = set("for and but not his her him the all one any who out off too how its let god has had was are you why own ran war far".split())


SAME = "English has a word with the same meaning, so the translation is direct."


def pattern(p):
    out = []
    for item in p.split("|"):
        if item.startswith("-"):
            out.append(item[1:])
        elif item.startswith("^") or item == "." or item.startswith(("n'", "'")):
            out.append(item)
        elif re.fullmatch(r"[a-z]{1,2}", item) or item in WHOLE:
            out.append(r"\b" + item + r"\b")
        else:
            out.append(r"\b" + item)
    return "|".join(out)


def load(folder):
    """{strong: {"d": text, "w": [[pattern, text], ...]}}"""
    entries, key = {}, None
    for path in sorted(glob.glob(os.path.join(folder, "*.txt"))):
        for n, line in enumerate(open(path, encoding="utf-8"), 1):
            line = line.rstrip("\n")
            where = f"{path}:{n}"
            if not line:
                continue
            short = re.match(r"([GH]\d+) \| ", line)
            if short:
                if " | " not in line[len(short[0]):] and not os.path.basename(path).startswith("names"):
                    raise ValueError(f"{where}: no reason")
                k, d, *ws = line.split(" | ")
                if k in entries or not d.strip():
                    raise ValueError(f"{where}: repeated or incomplete entry {k}")
                fix = lambda t: t.strip().replace("'", "’")
                entries[k] = {"d": fix(d), "w": []}
                for w in ws:
                    p, sep, text = w.partition(" :: ")
                    p, text = (pattern(p.strip()), text) if sep else (".", w)
                    re.compile(p)
                    entries[k]["w"].append([p, SAME if text.strip() == "=" else fix(text)])
                continue
            if line[0] == "@":
                key = line[1:]
                if not re.fullmatch(r"[GH]\d+", key) or key in entries:
                    raise ValueError(f"{where}: bad or repeated entry {key}")
                entries[key] = {"d": "", "w": []}
            elif line.startswith("d: "):
                entries[key]["d"] = line[3:].strip().replace("'", "’")
            elif line.startswith("w "):
                p, sep, text = line[2:].partition(": ")
                if not sep or not text.strip():
                    raise ValueError(f"{where}: no text")
                p = pattern(p.strip())
                re.compile(p)
                entries[key]["w"].append([p, text.strip().replace("'", "’")])
            else:
                raise ValueError(f"{where}: {line[:40]}")
    for key, e in entries.items():
        if not e["d"]:
            raise ValueError(f"{key} is incomplete")
    return entries
