"""Turns what collect.py collected about an artist or an album into short tags, its genres first."""
import re
from collections import Counter

# As Wikipedia calls them -> as people do.
SAME = {
    "hip hop": "hip-hop", "rapping": "hip-hop", "rap": "hip-hop", "east coast hip hop": "east coast hip-hop", "west coast hip hop": "west coast hip-hop",
    "alternative hip hop": "alternative hip-hop", "southern hip hop": "southern hip-hop", "gangsta rap": "gangsta rap", "jazz rap": "jazz rap",
    "contemporary r&b": "r&b", "rhythm and blues": "r&b", "rock and roll": "rock and roll", "rock & roll": "rock and roll", "rock n roll": "rock and roll",
    "electronica": "electronic", "electronic dance": "electronic dance music", "edm": "electronic dance music", "alternative": "alternative rock", "indie": "indie rock",
    "western classical": "classical", "european classical": "classical", "contemporary classical": "contemporary classical", "western art": "classical",
    "contemporary christian": "contemporary christian music", "worship": "contemporary worship music", "contemporary worship": "contemporary worship music",
    "traditional pop": "traditional pop", "vocal jazz": "vocal jazz", "jazz fusion": "jazz fusion", "fusion": "jazz fusion", "film": "film score", "soundtrack": "film score",
    "film scores": "film score", "film soundtrack": "film score", "score": "film score", "country and western": "country", "synthpop": "synth-pop", "electropop": "electropop",
    "house": "house", "drum and bass": "drum and bass", "drum n bass": "drum and bass", "dance": "dance", "dance-pop": "dance-pop", "trap (hip hop)": "trap",
    "heavy metal": "heavy metal", "metal": "heavy metal", "punk": "punk rock", "post-punk revival": "post-punk revival", "singer-songwriter": "singer-songwriter",
    "progressive": "progressive rock", "folk": "folk", "world": "world music", "latin": "latin", "ambient": "ambient", "new-age": "new age", "r&b/soul": "r&b", "roots reggae": "roots reggae",
    "lo-fi": "lo-fi", "low fidelity": "lo-fi", "childrens": "children's music", "children's": "children's music", "bachata": "bachata", "regional mexican": "regional mexican",
    "video game": "video game music", "emo pop": "emo pop", "new wave": "new wave", "neo-soul": "neo soul", "show tune": "musical theatre", "musical theater": "musical theatre",
    "instrumental hip hop": "instrumental hip-hop", "uk drill": "drill", "christmas": "christmas", "holiday": "christmas", "comedy": "comedy", "americana": "americana",
}
NOT_GENRES = re.compile(r"\b(record|recording|album|singer|songwriter$|composer|(?<!big )band|audio|instrument|label|nowrap|hlist|flatlist|plainlist|ubl|unbulleted|citation|needed|small|br|"
                        r"cite|web|url|title|article|efn|refn|list|see|and|early|later|various|spoken word album|\d{2,})\b|[\[\]&]?(nbsp|lt|gt);|https?:|[<>/]|\.com|[\"“”]")

# What a kind of music is usually put on for. Only for music that has no words written for it by hand.
MOODS = {
    "ambient": "calm, sleep, study, atmospheric, instrumental", "dark ambient": "dark, atmospheric, eerie", "drone": "atmospheric, hypnotic", "new age": "calm, sleep, meditation, spa",
    "space ambient": "calm, sleep, atmospheric", "cool jazz": "rainy day, late night, calm, coffee shop", "vocal jazz": "rainy day, coffee shop, dinner party, romantic",
    "smooth jazz": "calm, dinner party, late night", "jazz": "late night, coffee shop", "bossa nova": "coffee shop, calm, sunny, romantic, dinner party", "modal jazz": "late night, calm, rainy day",
    "bebop": "late night, virtuoso", "hard bop": "late night, smoky bar", "free jazz": "experimental, intense", "traditional pop": "romantic, dinner party, nostalgic, crooner", "easy listening": "calm, dinner party, nostalgic",
    "lo-fi": "study, chill, bedroom", "instrumental hip-hop": "study, chill, beats, instrumental", "trip hop": "late night, chill, moody, dark", "downtempo": "chill, late night, study", "chillwave": "chill, summer, dreamy, nostalgic",
    "chill-out": "chill, calm", "dream pop": "dreamy, late night, atmospheric", "shoegaze": "dreamy, wall of sound, moody", "slowcore": "sad, slow, rainy day", "post-rock": "atmospheric, instrumental, epic, study",
    "indie folk": "mellow, acoustic, autumn, coffee shop", "folk": "acoustic, storytelling, mellow", "contemporary folk": "acoustic, storytelling, mellow", "folk rock": "road trip, acoustic", "singer-songwriter": "acoustic, storytelling",
    "chamber pop": "lush, melancholic", "baroque pop": "lush, dramatic", "bedroom pop": "chill, bedroom, dreamy, late night", "indie pop": "upbeat, sunny", "neo soul": "chill, smooth, late night, romantic", "quiet storm": "romantic, late night, smooth",
    "soul": "soulful, romantic", "southern soul": "soulful, heartbreak", "motown": "feel-good, dance party", "funk": "groovy, dance party, feel-good", "disco": "dance party, feel-good, groovy", "nu-disco": "dance party, groovy", "house": "dance party, energetic",
    "deep house": "chill, late night, dance party", "tropical house": "summer, beach, chill", "techno": "dance party, hypnotic, energetic", "trance": "dance party, euphoric, energetic", "electronic dance music": "dance party, energetic, workout, festival",
    "big room house": "festival, energetic, workout", "dubstep": "energetic, workout, heavy bass", "drum and bass": "energetic, workout, heavy bass", "dance-pop": "dance party, upbeat, workout", "electropop": "dance party, upbeat", "synth-pop": "dance party, retro, neon",
    "synthwave": "retro, neon, night drive", "eurodance": "dance party, energetic", "hyperpop": "energetic, chaotic", "punk rock": "energetic, rebellious, angry", "hardcore punk": "angry, energetic, fast", "pop-punk": "energetic, teenage, upbeat",
    "pop punk": "energetic, teenage, upbeat", "emo": "angsty, sad, teenage", "screamo": "angry, angsty", "metalcore": "angry, heavy, workout", "deathcore": "angry, heavy", "heavy metal": "heavy, energetic, workout", "thrash metal": "angry, fast, heavy, workout",
    "death metal": "brutal, heavy, angry", "black metal": "dark, cold, intense", "doom metal": "dark, slow, heavy", "nu metal": "angry, heavy, workout", "power metal": "epic, fast, fantasy", "symphonic metal": "epic, dramatic", "progressive metal": "complex, heavy, virtuoso",
    "hard rock": "energetic, workout, loud guitars", "arena rock": "anthemic, sing-along, road trip", "classic rock": "road trip, sing-along", "southern rock": "road trip, barbecue", "heartland rock": "road trip, small town", "grunge": "angsty, raw, moody",
    "progressive rock": "complex, epic", "psychedelic rock": "trippy, dreamy", "psychedelic pop": "trippy, dreamy", "krautrock": "hypnotic, trippy", "gothic rock": "dark, moody", "post-punk": "dark, moody", "darkwave": "dark, moody, late night",
    "soft rock": "mellow, romantic, nostalgic", "yacht rock": "summer, smooth, chill", "surf rock": "beach, summer, retro", "rockabilly": "retro, dance party", "rock and roll": "retro, dance party, feel-good", "doo-wop": "retro, romantic, nostalgic",
    "country": "road trip, storytelling, small town", "country pop": "road trip, sing-along", "bro-country": "summer, party, trucks", "outlaw country": "road trip, whiskey, rebellious", "bluegrass": "acoustic, lively, front porch", "americana": "road trip, storytelling, acoustic",
    "alternative country": "road trip, melancholic", "honky-tonk": "heartbreak, whiskey, bar", "blues": "smoky bar, soulful, late night", "delta blues": "raw, front porch", "electric blues": "smoky bar, guitar solos", "blues rock": "road trip, guitar solos",
    "reggae": "summer, chill, beach, sunny", "roots reggae": "chill, spiritual, sunny", "dub": "chill, heavy bass", "ska": "upbeat, dance party", "dancehall": "dance party, summer", "reggaeton": "dance party, summer", "salsa": "dance party, lively", "bachata": "romantic, dance party",
    "cumbia": "dance party, lively", "latin pop": "dance party, summer, romantic", "bolero": "romantic, nostalgic", "flamenco": "passionate, guitar", "afrobeats": "dance party, summer, feel-good", "afrobeat": "groovy, dance party", "classical": "study, calm, instrumental",
    "baroque": "elegant, study, instrumental", "romantic": "dramatic, instrumental", "contemporary classical": "atmospheric, instrumental, study", "minimalism": "hypnotic, study, instrumental", "opera": "dramatic, powerful vocals", "choral": "spiritual, calm",
    "film score": "epic, cinematic, instrumental, study", "video game music": "instrumental, study, adventure", "gospel": "uplifting, spiritual, powerful vocals", "contemporary worship music": "worship, uplifting, prayer", "contemporary christian music": "uplifting, worship",
    "christian rock": "uplifting", "hip-hop": "confident", "gangsta rap": "street, hard-hitting", "conscious hip hop": "thoughtful", "jazz rap": "chill, smooth, thoughtful", "trap": "heavy bass, workout, hard-hitting", "drill": "hard-hitting, dark", "crunk": "party, energetic, workout",
    "hardcore hip hop": "hard-hitting, workout", "cloud rap": "dreamy, chill", "emo rap": "sad, angsty, late night", "k-pop": "dance party, upbeat, catchy", "j-pop": "upbeat, catchy", "city pop": "retro, summer, night drive", "bubblegum pop": "upbeat, catchy, happy",
    "teen pop": "upbeat, catchy, teenage", "power pop": "catchy, upbeat", "britpop": "anthemic, 1990s nostalgia", "sophisti-pop": "smooth, late night", "children's music": "kids, happy, sing-along", "musical theatre": "sing-along, dramatic", "industrial": "dark, aggressive",
    "industrial metal": "aggressive, heavy, workout", "industrial rock": "aggressive, dark", "idm": "complex, study, late night", "glitch": "experimental, study", "noise rock": "raw, loud, experimental", "noise": "harsh, experimental", "math rock": "complex, virtuoso", "stoner rock": "heavy, groovy, trippy",
    "celtic": "mystical, acoustic", "exotica": "tropical, retro, cocktail party", "lounge": "cocktail party, retro, calm", "swing": "dance party, retro, lively", "big band": "dance party, retro, lively", "ragtime": "retro, lively", "fado": "melancholic, romantic", "ballad": "romantic",
    "phonk": "night drive, heavy bass, workout", "vaporwave": "nostalgic, dreamy, retro", "sadcore": "sad, slow", "emo pop": "angsty, teenage", "chanson": "romantic, storytelling, coffee shop", "nu jazz": "chill, coffee shop, study", "acid jazz": "groovy, chill", "jazz fusion": "groovy, virtuoso",
    "tropical": "summer, beach", "comedy": "funny", "sea shanty": "sing-along, sea", "garage rock": "raw, energetic", "indie rock": "road trip", "art pop": "experimental, lush", "funk rock": "groovy, energetic", "disco polo": "party", "pop rock": "sing-along, upbeat", "adult contemporary": "romantic, mellow",
}
REAL = set(SAME.values()) | set(MOODS)
INSTRUMENTS = ("piano", "acoustic guitar", "saxophone", "trumpet", "violin", "cello", "harp", "flute", "banjo", "accordion", "synthesizer", "organ", "sitar", "harmonica", "ukulele", "double bass", "drums", "mandolin", "clarinet", "trombone", "vibraphone")
PLAYERS = {"pianist": "piano", "saxophonist": "saxophone", "trumpeter": "trumpet", "violinist": "violin", "cellist": "cello", "harpist": "harp", "flautist": "flute", "banjoist": "banjo", "accordionist": "accordion", "drummer": "drums", "jazz guitarist": "guitar",
           "classical guitarist": "guitar", "double-bassist": "double bass", "sitar": "sitar", "harmonica": "harmonica", "ukulele": "ukulele"}
AREAS = {
    "United States": "american", "United Kingdom": "british", "England": "british", "Scotland": "british", "Wales": "british", "Canada": "canadian", "Australia": "australian", "Ireland": "irish", "France": "french", "Germany": "german", "Italy": "italian", "Spain": "spanish",
    "Japan": "japanese", "South Korea": "south korean", "India": "indian", "China": "chinese", "Hong Kong": "hong kong", "Taiwan": "taiwanese", "Mexico": "mexican", "Brazil": "brazilian", "Argentina": "argentine", "Sweden": "swedish", "Denmark": "danish", "Norway": "norwegian",
    "Finland": "finnish", "Netherlands": "dutch", "Belgium": "belgian", "Poland": "polish", "Russia": "russian", "Turkey": "turkish", "Israel": "israeli", "Thailand": "thai", "Indonesia": "indonesian", "Philippines": "filipino", "South Africa": "south african", "Iran": "iranian",
    "New Zealand": "new zealand", "Iceland": "icelandic", "Colombia": "colombian", "Puerto Rico": "puerto rican", "Jamaica": "jamaican", "Cuba": "cuban", "Nigeria": "nigerian", "Austria": "austrian", "Switzerland": "swiss", "Portugal": "portuguese", "Greece": "greek", "Ukraine": "ukrainian",
}
MORE = [
    (r"christmas albums", "christmas"), (r"live albums", "live"), (r"concept albums", "concept album"), (r"instrumental albums", "instrumental"), (r"debut albums", "debut album"), (r"lullab", "sleep"), (r"\btribute albums", "tribute"), (r"covers albums", "covers"),
    (r"acoustic music|unplugged", "acoustic"), (r"albums about death|about grief", "grief"), (r"break-?ups?|divorce", "heartbreak"), (r"halloween", "halloween"), (r"protest songs", "protest"), (r"one-man|multi-instrumentalist", "one-man band"),
    (r"\bboy bands", "boy band"), (r"girl groups", "girl group"), (r"musical duos", "duo"), (r"sibling|family bands", "family band"), (r"a cappella", "a cappella"), (r"lgbt|queer", "lgbtq"), (r"composers", "composer"), (r"yodel", "yodeling"), (r"comedy musicians|musical comedians", "comedy"),
]
FEMALE = re.compile(r"\bwomen\b.*(singer|musician|rapper|guitarist|songwriter|vocalist)|\bfemale\b.*(singer|musician|rapper|vocalist)|female-fronted|all-female|girl groups", re.I)


def genre(g):
    g = re.sub(r"\s*\((?:music|genre|music genre|musical genre|jazz)\)", "", g.replace("_", " ").replace("–", "-").replace("’", "'")).strip(" .;:'()")
    g = re.sub(r"^(?:american|british) (?=folk|rock|country)", "", g)
    if g not in ("contemporary christian music", "electronic dance music", "world music", "children's music", "contemporary worship music", "video game music"):
        g = re.sub(r" music$", "", g)
    g = SAME.get(g, g)
    return g if g in REAL or (2 < len(g) < 32 and not NOT_GENRES.search(g)) else ""


def genres(x):
    return list(dict.fromkeys(filter(None, map(genre, x["g"]))))


class Tagger:
    def __init__(self, all):
        """Which genres there are: those that enough pages name."""
        often = Counter(g for x in all for g in genres(x))
        self.known = {g for g, n in often.items() if n >= 8} | set(MOODS)
        self.short = {g for g in self.known if len(g) > 2}
        # Longest first: "indie folk" before "folk".
        plain = lambda g: re.escape(g).replace(r"\-", "[- ]")
        self.find = re.compile(r"\b(" + "|".join(plain(g) for g in sorted(self.short, key=len, reverse=True)) + r")\b")
        self.by_plain = {g.replace("-", " "): g for g in self.known}

    def genres(self, x):
        named = [g for g in genres(x) if g in self.known][:6]
        # Categories: "American indie folk groups", "Modal jazz albums".
        seen = Counter()
        for c in x["c"]:
            c = c.lower()
            if re.search(r"award|record|label|chart|people|alumni|hall of fame|festival|produced by|award|song|works|adaptations", c):
                continue
            c = c.replace("rhythm and blues", "r&b").replace("hip hop", "hip-hop").replace("rappers", "hip-hop").replace(" metal ", " heavy metal ") if "heavy" not in c else c
            for m in self.find.finditer(c):
                seen[self.by_plain.get(m.group(1).replace("-", " "), m.group(1))] += 1
        rest = [g for g, _ in seen.most_common(6) if g not in named and g in self.known]
        return named + rest[: max(1, 5 - len(named))]


def tags(genres, x, about, hand, decades):
    """The genres, then what it is good for, where and when it is from, and what else its categories say."""
    out = list(genres) + hand
    if not hand:
        moods = Counter()
        for n, g in enumerate(genres[:4]):
            for k, m in enumerate(MOODS.get(g, "").split(", ")):
                if m:
                    moods[m] += 1 / (1 + 0.4 * n + 0.1 * k)
        out += [m for m, _ in moods.most_common(6)]
    cats = " | ".join(x["c"])
    out += [t for pattern, t in MORE if re.search(pattern, cats, re.I)]
    if FEMALE.search(cats):
        out.append("female vocals")
    out += [i for i in INSTRUMENTS if any(i == y for y in x["i"][:2]) and i not in ("drums", "synthesizer")]
    out += [i for p, i in PLAYERS.items() if re.search(rf"\b{p}s?\b", cats, re.I)]
    if about.get("area") in AREAS:
        out.append(AREAS[about["area"]])
    return list(dict.fromkeys(out + decades))
