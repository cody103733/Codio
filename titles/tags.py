"""Turns Wikipedia's categories ("1990s Christmas comedy films", "Films set in country houses") into short tags."""
import re

# Who made it, where it was shown and what it won say nothing about what it is about.
DROP = re.compile(
    r"directed by|produced by|scored by|screenplays? by|written by|pre-produced|live-action|\bserial drama|\bshot (in|at|on)\b|filmed|award|winner|nominee|controvers|inducted|studio|pictures|"
    r"entertainment|productions|warner|paramount|universal|columbia|20th century|lionsgate|metro-goldwyn|new line|touchstone|miramax|dimension films|"
    r"gaumont|path[eé]\b|amblin|\bhbo|netflix|hulu|amazon|apple tv|imax|dolby|4dx|3d films|motion capture|articles|adapted into|films whose|\bworks |banned|"
    r"censored|\blost |rediscovered|remake|debut|\bfinal |sequel|prequel|franchise|created by|executive|starring|distributed|released|\busing|with live action|"
    r"in color|original programming|network|channel|\bbbc|\bitv|\bsky |\babc |\bnbc|\bcbs|\bfox |the cw|endings|video clips|black-and-white|multilingual|dubbed|"
    r"language films$|cast member|golden|academy|festival|soundtrack|upcoming|screenlife|cinemascope|technicolor|collaboration|legendary|premiere|syndicat|"
    r"streaming|based on works|by the|interquel|reboot|(series|shows|films) by|directors?'? |english-language|unfinished|split-?screen|nonlinear|anthology film|"
    r"two-part|direct-to|two-reel|short film|\bvideos?\b|\bstubs?\b|use dmy|webarchive|cs1|films with |rated |scientology|\bemmy|bafta|peabody|crunchyroll|toei|toho|"
    r"funimation|sentai|\bmadhouse|bones \(|\bjoint|co-production|anime (and|television)|manga adapted|adapted from|\bdvd|seasons?\b|\bepisodes?\b|cancelled|revived|"
    r"united artists|mosfilm|lenfilm|televisa|mbc tv|broadcasting system|new hollywood|surviving|\bcolou?r$|postponed|spinoffs?|\binc\.|shot by|edited by|culture of|"
    r"original screenplays|re-releases|\bneon\b|cj enm|existentialist|hyperlink|characters?$|minute|hour|related to|in popular culture|cultural|\bseries \d|\bipl\b|films about films$",
    re.I,
)
NATIONS = {
    "American": "american", "British": "british", "English": "british", "Scottish": "british", "Welsh": "british", "Canadian": "canadian", "Australian": "australian",
    "New Zealand": "new zealand", "Irish": "irish", "French": "french", "German": "german", "West German": "german", "East German": "german", "Italian": "italian",
    "Spanish": "spanish", "Japanese": "japanese", "South Korean": "korean", "Korean": "korean", "Indian": "indian", "Chinese": "chinese", "Hong Kong": "hong kong",
    "Taiwanese": "taiwanese", "Mexican": "mexican", "Brazilian": "brazilian", "Argentine": "argentine", "Swedish": "swedish", "Danish": "danish",
    "Norwegian": "norwegian", "Finnish": "finnish", "Dutch": "dutch", "Belgian": "belgian", "Swiss": "swiss", "Austrian": "austrian", "Polish": "polish", "Czech": "czech",
    "Russian": "russian", "Soviet": "russian", "Hungarian": "hungarian", "Turkish": "turkish", "Israeli": "israeli", "Thai": "thai", "Indonesian": "indonesian",
    "Philippine": "filipino", "Filipino": "filipino", "South African": "south african", "Egyptian": "egyptian", "Iranian": "iranian",
}
NATION = "(" + "|".join(sorted(NATIONS, key=len, reverse=True)) + ")"
STUDIOS = {
    "disney": r"\bdisney\b", "pixar": r"\bpixar\b", "marvel": r"marvel (cinematic|studios|entertainment|comics)", "dc comics": r"\bdc (comics|extended|studios|universe|films)",
    "studio ghibli": r"studio ghibli", "dreamworks": r"dreamworks animation", "a24": r"\ba24\b", "star wars": r"star wars", "blumhouse": r"blumhouse",
}
# In the order of GENRES in core/src/titles.rs.
GENRES = {
    "Horror": r"horror|slasher|splatter", "Science fiction": r"science fiction|cyberpunk|space opera|sci-fi", "Fantasy": r"\bfantasy\b|isekai",
    "Superhero": r"superhero", "Western": r"\bwesterns?\b(?! asia)|western \(genre\)", "War": r"\bwar (films?|drama|comedy|epic|television|adventure)|anti-war",
    "Musical": r"\bmusicals?\b", "Mystery": r"\bmystery\b|whodunit|detective (films|television|fiction)", "Crime": r"\bcrime\b|gangster|heist|police procedural|neo-noir|film noir|mafia",
    "Thriller": r"thriller", "Romance": r"\bromance\b|romantic", "Animation": r"animated|animation|\banime\b", "Documentary": r"documentar|docuseries",
    "Reality": r"\breality (television|tv|competition)|game shows?|dating (and|reality)|cooking (television|competition)", "Biography": r"biographical|biopic",
    "Historical": r"\bhistorical\b|period (films|television|drama)|costume drama", "Sport": r"\bsports?\b|(football|baseball|basketball|boxing|racing|hockey|wrestling) (films|television)",
    "Action": r"\baction\b|martial arts|kung fu", "Adventure": r"\badventure\b|swashbuckler", "Comedy": r"comed|sitcom|parod|\bsatir", "Family": r"children's|\bfamily (films|television)|preschool",
    "Drama": r"\bdramas?\b|melodrama|soap opera|telenovela",
}
KIND = r"\b(feature films?|films?|movies?|television specials?|television series|television shows?|TV series|miniseries|television|series|shows?)\b"


def genres(cats):
    text = "\n".join(c for c in cats if not re.search(r"characters|based on|award|novels", c, re.I))
    out = [g for g, r in GENRES.items() if re.search(r, text, re.I)]
    return out


def tags(cats):
    """[tag], the plain subjects first, then genres, studios and countries."""
    out, extra = [], [g.lower() for g in genres(cats)]
    all = "\n".join(cats)
    extra += [n for n, r in STUDIOS.items() if re.search(r, all, re.I)]
    for m in re.finditer(r"^(?:\d{4}s? )?" + NATION + r"\b(?!-language).*(?:films|series|shows|specials)", all, re.M):
        extra.append(NATIONS[m.group(1)])
    if re.search(r"based on (actual|true) events|films about real people|based on real people", all, re.I):
        extra.append("true story")
    for c in cats:
        if DROP.search(c):
            continue
        t = re.sub(r"\s*\(.*?\)", "", c)
        t = re.sub(r"^\w[\w ]*-language ", "", re.sub(r"\b\d{4}s?\b ?", "", t))
        for _ in range(3):
            t = re.sub("^" + NATION + r"\b ", "", t)
        about = re.match(r"(?:.*?)(?:films|series|shows|fiction|movies|animation|television)\s+(?:about|involving|featuring|depicting)\s+(.+)", t, re.I)
        place = re.match(r"(?:.*)(?:films|series|shows|television)\s+(?:set|taking place)\s+(?:in|on|at|during|aboard)\s+(.+)", t, re.I)
        within = re.match(r"(.+?) in (?:television|films?|fiction|animation|anime)$", t, re.I)
        if within:
            t = within.group(1)
        elif about:
            t = about.group(1)
        elif place:
            t = re.sub("^the ", "", place.group(1), flags=re.I)
            if re.search(r"\d", t):
                continue
            t = "set in " + t
        else:
            t = re.sub(KIND, "", t, flags=re.I).strip()
            if re.match(r"based on", t, re.I):
                m = re.search(r"true|actual|novel|comic|video game|fairy tale|toys|mythology", t, re.I)
                if not m:
                    continue
                t = "based on " + {"true": "true story", "actual": "true story"}.get(m.group(0).lower(), m.group(0).lower() + ("s" if m.group(0)[-1] not in "sy" else ""))
        t = re.sub(r"\s+", " ", re.sub("^" + NATION + " ", "", t)).strip(" ,-–").lower().replace("–", "-")
        if t.endswith(" in") or t.endswith(" of") or t.startswith(("in ", "of ", "by ", "from ", "on ", "at ")):
            continue
        if t in ("true story", "based on true story"):
            t = "true story"
        if 2 < len(t) < 50 and t not in out and t not in extra and not re.fullmatch(r"(in|of|the|and|independent|english|language|teen|epic|\W)*", t):
            out.append(t)
    return list(dict.fromkeys(out[:28] + extra))


def year(cats, short, lead, series):
    want = r"\b(\d{4}) .*(television series debuts|series debuts|web series|anime television)" if series else r"^(\d{4}) .*films|^(\d{4}) .*television specials"
    found = [int(next(g for g in m.groups() if g and g.isdigit())) for c in cats for m in [re.search(want, c, re.I)] if m]
    if not found:
        m = re.search(r"\b(19\d\d|20\d\d)\b", short) or re.search(r"\b(19\d\d|20\d\d)\b", lead[:400])
        found = [int(m.group(1))] if m else []
    return min(found) if found else 0
