"""Definitions and reasons for names, put together by rule.

reason()   explains how the English spelling follows the Hebrew or Greek sound
describe() turns a STEPBible name record into two or three plain sentences,
           for the names that have no hand-written entry in words/
"""
import html
import re

STARTS = "a an the one another".split()
ROLE = re.compile(r"^(eldest |second |third |younger |youngest |first |only |2nd |3rd |4th |5th |6th |7th |8th )?(son|daughter|king|father|mother|brother|sister|wife|head|chief|prince|descendant|grandson|captain|leader|priest|city|town|place|region|judge|ancestor|servant|founder|inhabitant|station|valley|member|area|village|river|mountain|people)s?\b", re.I)
ERA = {"the Patriarchs": "The Bible places him in the time of the patriarchs.",
       "Egypt and Wilderness": "The Bible places him in the time of the stay in Egypt and the desert.",
       "Exile and Return": "He lived in the time of the exile or the return, after 597 BC.",
       "the time before the Flood": "The Bible places him before the flood."}
# (Hebrew letters the name starts or ends with, word the recorded meaning must hold, note)
PARTS = [("^(יהו|יו)|(יה|יהו)$", "jehovah|jah|lord|yahweh", "Part of it is a short form of the LORD’s own name."),
         ("^אל|אל$", "god|el\\b", "“El” in it means “God”."),
         ("^אב", "father", "“Av” means “father”. In old names it often stands for God."),
         ("^אח", "brother", "“Ach” means “brother”. In old names it often stands for God or a protecting relative."),
         ("^עמי", "kinsman|people", "“Ammi” means “my kinsman” or “my people”."),
         ("בעל", "baal|lord|master", "“Baal” means “lord” and was also the name of Canaan’s storm god."),
         ("^בית", "house|place", "“Bet” means “house” and begins many place names, often from an old temple or a family."),
         ("^עין", "fount|spring|eye", "“En” means “spring”. Towns grew up where there was water."),
         ("^באר", "well", "“Beer” means “well”."),
         ("^חצר", "village|court|enclos", "“Chatsar” means a village without walls."),
         ("^קרי", "city|cities|town", "“Qiryah” means “town”."),
         ("^בן", "son", "“Ben” means “son”."),
         ("^גת", "press", "“Gat” means “winepress”."),
         ("^רמ", "height|hill|high", "It is from the word for “high”.")]


def bare(s):
    return "".join(c for c in s if "א" <= c <= "ת").translate(str.maketrans("ךםןףץ", "כמנפצ"))


def sound(entry):
    """ye.hu.dah to Yehudah, bet a.not to Bet Anot."""
    w = re.sub(r"[.'’()]", "", entry[2].split(",")[0]).strip()
    return re.sub(r"(^|[ -])(\w)", lambda m: m[1] + m[2].upper(), w)


def text(entry):
    return re.sub(r"[ \t]+", " ", html.unescape(re.sub(r"<br\s*/?>", "\n", re.sub(r"<(?!br)[^>]*>", "", entry[5], flags=re.I), flags=re.I)))


def lord(s):
    return re.sub(r"\bJah\b", "the LORD", re.sub(r"\bJehovah(?: \(Yahu\)| \(Yahweh\))?", "the LORD", s))


def common(name, entry):
    """The wording is a translation, such as "temple servants"."""
    low = name.lower()
    return not re.search(r"[A-Z]", name) and not any(x in low for x in (sound(entry).lower()[:4], re.sub(r"[^a-z]", "", entry[4].lower())[:4]) if x)


def wording(conc):
    r = conc.get("r") or [["", 0]]
    return re.sub(r"^(When|Then|And|But|So|Now|The|In|To|Of|For|Therefore) (?=[A-Z])", "", r[0][0])


def reason(strong, entries, conc):
    e, said, seen = entries[0], sound(entries[0]), wording(conc)
    name = (e[4] if common(seen, e) or not re.search("[A-Z]", seen) else seen).strip("` ")
    if re.search(r"(LG|PG|TG)$", e[3] or ""):
        if strong[0] == "H":
            return f"Hebrew adds -i to a place or family name to say where a person belongs. English does the same with endings such as “-ite” or “-an”, or says “of” with the place."
        return "The Greek ending says where a person belongs. English does the same with endings such as “-an”, or says “of” or “from” with the place."
    low, eng, notes = said.lower(), name.lower(), []
    if strong[0] == "H":
        if eng.startswith("j") and low.startswith("y"):
            notes.append("The English J stands for a Hebrew Y sound. J was once said like Y.")
        elif "j" in eng and "y" in low:
            notes.append("The English J inside it stands for a Hebrew Y sound.")
        if low.startswith("sh") and eng.startswith("s") and not eng.startswith("sh"):
            notes.append("The Hebrew begins with “sh”. Greek has no such sound, and English took the plain S from there.")
        if low.startswith("ts") and eng[:1] in "zst" and not eng.startswith("ts"):
            notes.append(f"English writes {eng[0].upper()} for a Hebrew “ts” sound.")
        if "v" in low and "b" in eng and "b" not in low[:1]:
            notes.append("Hebrew has one letter for b and v, so English has a B where the Hebrew is said with v.")
        if low.startswith("ch") and not eng.startswith("ch"):
            notes.append(f"The Hebrew begins with a rough “ch”, as in “Bach”, which English softens{' to H' if eng.startswith('h') else ''}.")
        if low.startswith("q") and eng[:1] in "ck":
            notes.append(f"English writes {eng[0].upper()} for the deep Hebrew K.")
        if low.endswith("yah") and eng.endswith("iah"):
            notes.append("The ending “-iah” is the Hebrew “-yah”.")
    else:
        heb = re.search(r"Heb\.?:? ?([֐-׿]+)", entries[0][5])
        if heb:
            notes.append("It is a Hebrew name in Greek letters, so English may follow either the Greek spelling or the one from the Old Testament.")
        if low[:1] in "ih" and eng.startswith("j"):
            notes.append("The J goes back to a Greek and Latin I.")
        if low.endswith("os") and eng.endswith("us"):
            notes.append("The ending “-us” is the Latin form of the Greek “-os”.")
        if low.startswith("k") and eng.startswith("c"):
            notes.append("English writes C for the Greek K, as Latin did.")
        if "u" in low and "y" in eng and "y" not in low:
            notes.append("English writes Y for the Greek letter upsilon.")
    if common(seen, e) and seen:
        return f"This is a name or title in the original, {said}. Translators can keep it as a name or put its meaning, as in “{seen}”."
    return " ".join([f"A name is carried over by its sound, {said}, and not translated."] + notes[:2])


def meaning(t):
    m = re.search(r"=\s*[\"“]([^\"”]*)[\"”]", t)
    return lord(m[1]).split(":")[0].strip(" .") if m else ""


def points(t):
    """What the record says the name belongs to: ["a son of Anak", ...]."""
    out, begun = [], False
    for line in t.split("\n"):
        line = line.strip()
        if "§" in line or re.search(r"=\s*\"", line):
            begun = True
            continue
        m = re.match(r"(\d+)([a-z]\d*)?\) ?(.*)", line)
        if m and m[2] or not line or re.match(r"(Also named|Another |Group of|Combined|son of:|brother of:|father of:|half-|mother of:|sister of:|daughter of:|married)", line) or re.search(r"H\d{4}", line):
            continue
        if begun:
            s = lord(re.sub(r"\s*\(?\b\d* ?[1-3]?[A-Z][a-z]{1,2}\.? ?\d+[:.][\d; ,:-]*\)?", "", m[3] if m else line)).strip(" .;,")
            s = re.sub(r"[;,]? *(probably |perhaps |maybe |may be )?(the )?same as [^;]*$", "", s)
            if len(s) > 3:
                out.append(s)
    return out


def phrase(s):
    if ROLE.match(s) and not s.split()[0].lower().endswith("s"):
        return "the " + s if re.match(r"(eldest|youngest|only|first|second|third|father|mother|king|2nd|3rd|\dth)", s) else ("an " if s[0].lower() in "aeio" else "a ") + s[0].lower() + s[1:]
    return s


def short(s, n=170):
    if len(s) <= n:
        return s
    cut = re.split(r"[;,(]", s[:n])
    return (", ".join(x.strip() for x in cut[:-1]) or s[:n].rsplit(" ", 1)[0]).rstrip(" ,;")


def describe(strong, entries, conc):
    e = entries[0]
    t, said, kind = text(e), sound(e), e[3] or ""
    who, mean = [phrase(short(x)) for x in points(t)], meaning(t)
    woman = kind.startswith("N:N-F")
    out = []
    if kind.endswith("G"):
        what = who[0] if who else ""
        m = re.match(r"(?:Someone|People) (?:descended from|living in|from) ([^,<\n(]+)", t.strip())
        base = m[1].strip(" .") if m else ""
        out.append(f"{said} names a person by family or home" + (f": {what}." if what else f": someone from {base}." if base else "."))
    elif len(who) > 1:
        men = kind.endswith("P")
        more = f", and {len(who) - 3} more" if len(who) > 3 else ""
        out.append(f"{said} is the name of {len(who)} {'people' if men else 'places or people'}: " + "; ".join(who[:3]) + more + ".")
    elif who:
        s = who[0]
        out.append(f"{said} was {s}." if s.split()[0].lower() in STARTS else f"{said}: {s}.")
    else:
        kin = re.search(r"(son|daughter) of: ([^;\n(]+)", t)
        what = "a place" if kind.endswith("L") else "a woman" if woman else "a man" if kind.endswith("P") else "a name"
        out.append(f"{said} was {what}" + (f", {kin[1]} of {kin[2].strip()}." if kin else " in the Bible’s records."))
    if mean and not re.search(r"\?$", mean):
        out.append(f"The name is explained as “{mean}”.")
        for pat, word, note in PARTS:
            if re.search(pat, bare(e[1].split(",")[0].replace("־", ""))) and re.search(word, mean.lower().replace("the lord", "jehovah")):
                out.append(note)
                break
    era = re.search(r"living at (?:the time of )?([^,;\n]+)", t)
    if era and len(who) < 2 and era[1].strip() in ERA and kind.endswith("P"):
        s = ERA[era[1].strip()]
        out.append(re.sub(r"\bHe\b", "She", s.replace(" him ", " her ")) if woman else s)
    return " ".join(out)
