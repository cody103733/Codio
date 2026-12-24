//! Music: is a song an addon found the recording you wanted? (DESIGN.md "Music"). A wrong song is worse than none,
//! so only an exact answer counts: an equal ISRC, or the same title and artist (after tidying) and about the same
//! length.

use crate::util::Lazy;
use serde::Deserialize;

/// Lengths may differ by this much.
pub const DURATION_TOLERANCE_MS: f64 = 3000.0;

#[derive(Deserialize, Default, Clone)]
#[serde(default, rename_all = "camelCase")]
pub struct Track {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub isrc: Option<String>,
    pub duration_ms: Option<f64>,
}

/// The letter without its accent, for the accented Latin letters (others stay).
pub(crate) fn fold(c: char) -> char {
    const FROM: &str = "àáâãäåāăąçćĉċčďđèéêëēĕėęěĝğġģĥħìíîïĩīĭįıĵķĺļľŀłñńņňòóôõöøōŏőŕŗřśŝşšţťŧùúûüũūŭůűųŵýÿŷźżž";
    const TO: &str = "aaaaaaaaacccccddeeeeeeeeegggghhiiiiiiiiijklllllnnnnooooooooorrrssssttttuuuuuuuuuuwyyyzzz";
    match FROM.chars().position(|x| x == c) {
        Some(i) => TO.chars().nth(i).unwrap_or(c),
        None => c,
    }
}

static TAIL_IN_BRACKETS: Lazy = Lazy::new(r"\s*[(\[][^)\]]*(remaster|version|edit|mix|mono|stereo|deluxe|bonus|feat|ft\.|with)[^)\]]*[)\]]");
static TAIL_AFTER_DASH: Lazy = Lazy::new(r"\s+-\s+(remaster(ed)?( \d{4})?|\d{4} remaster(ed)?|mono|stereo|single version|radio edit)$");

/// Lower case, no accents, no "(Remastered 2011)" / "- Mono" style tails, no punctuation.
pub fn normalise(text: &str) -> String {
    let mut s: String = text
        .to_lowercase()
        .chars()
        .filter(|c| !('\u{300}'..='\u{36f}').contains(c))
        .map(fold)
        .map(|c| if c == 'ß' { 's' } else { c })
        .collect();
    if s.contains('(') || s.contains('[') {
        s = TAIL_IN_BRACKETS.get().replace_all(&s, "").into_owned();
    }
    if s.contains('-') {
        s = TAIL_AFTER_DASH.get().replace_all(&s, "").into_owned();
    }
    let s = s.replace('&', " and ");
    let mut out = String::with_capacity(s.len());
    let mut space = false;
    for c in s.chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            if space && !out.is_empty() {
                out.push(' ');
            }
            space = false;
            out.push(c);
        } else {
            space = true;
        }
    }
    out
}

fn artist_matches(wanted: &str, got: &str) -> bool {
    let bare = |s: &str| {
        let n = normalise(s);
        n.strip_prefix("the ").map(String::from).unwrap_or(n)
    };
    let (a, b) = (bare(wanted), bare(got));
    if a.is_empty() || b.is_empty() {
        return false;
    }
    a == b
        || a.starts_with(&format!("{b} "))
        || b.starts_with(&format!("{a} "))
        || a.contains(&format!(" {b} "))
        || b.contains(&format!(" {a} "))
}

/// The names in an artist credit: "Post Malone & Swae Lee", "Post Malone, Swae Lee" and "Post Malone feat. Swae Lee"
/// all name the same two.
fn names(credit: &str) -> Vec<String> {
    let mut s = format!(" {} ", credit.to_lowercase());
    for sep in [" feat. ", " feat ", " ft. ", " ft ", " featuring ", " with ", " and ", " x ", " vs. ", " vs ", "&", ";", "/", "(", ")", "+"] {
        s = s.replace(sep, " , ");
    }
    let mut out: Vec<String> = s.split(',').map(normalise).map(|n| n.strip_prefix("the ").map(String::from).unwrap_or(n)).filter(|n| !n.is_empty()).collect();
    out.sort();
    out.dedup();
    out
}

/// The same artists, or one credit names all of the other's (addons often give only the first artist).
fn artists_agree(wanted: &str, got: &str) -> bool {
    if artist_matches(wanted, got) {
        return true;
    }
    let (a, b) = (names(wanted), names(got));
    !a.is_empty() && !b.is_empty() && (a.iter().all(|n| b.contains(n)) || b.iter().all(|n| a.contains(n)))
}

/// Words that make a title another recording of the song.
const OTHER_RECORDING: [&str; 34] = [
    "remix", "live", "acoustic", "instrumental", "karaoke", "cover", "covers", "demo", "sped", "slowed", "reverb", "nightcore", "reprise", "unplugged",
    "session", "sessions", "tribute", "lullaby", "piano", "orchestral", "acapella", "cappella", "bootleg", "mashup", "medley", "interlude", "intro",
    "outro", "skit", "part", "pt", "vol", "concert", "rework",
];

/// A title without what follows it in brackets or after " - ", and that tail.
fn split_tail(title: &str) -> (String, String) {
    let cut = [title.find(" ("), title.find(" ["), title.find(" - ")].into_iter().flatten().min();
    match cut {
        Some(i) => (normalise(&title[..i]), plain_words(&title[i..])),
        None => (normalise(title), String::new()),
    }
}

/// Lower case letters and digits only, nothing left out (normalise drops "(... Remix)").
fn plain_words(s: &str) -> String {
    let t: String = s.to_lowercase().chars().map(|c| if c.is_alphanumeric() { c } else { ' ' }).collect();
    t.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// How well two titles agree: 0 the same, 1 the same but one has more behind it ("Sunflower" and "Sunflower
/// (Spider-Man: Into the Spider-Verse)": some services keep that part elsewhere), None another song or recording.
fn titles_agree(wanted: &str, got: &str) -> Option<u8> {
    // A remix, live or karaoke recording only for a title that says so too.
    let odd = |s: &str| -> Vec<&'static str> {
        let tail = split_tail(s).1;
        OTHER_RECORDING.iter().filter(|w| tail.split(' ').any(|t| t == **w)).copied().collect()
    };
    if odd(wanted) != odd(got) {
        return None;
    }
    let (a, b) = (normalise(wanted), normalise(got));
    if a.is_empty() || b.is_empty() {
        return None;
    }
    if a == b {
        return Some(0);
    }
    let ((a, ta), (b, tb)) = (split_tail(wanted), split_tail(got));
    let numbered = |t: &str| t.split(' ').any(|w| w.len() < 4 && w.parse::<u32>().is_ok());
    (!a.is_empty() && a == b && (ta.is_empty() != tb.is_empty()) && !numbered(&ta) && !numbered(&tb)).then_some(1)
}

/// How sure we are that `candidate` is the recording `wanted`: 0 its ISRC says so, 1 title, artist and length agree,
/// 2 the same with a shorter or longer title, None it isn't (or can't be told).
pub fn fit(wanted: &Track, candidate: &Track) -> Option<u8> {
    let isrc = |t: &Track| t.isrc.clone().filter(|i| !i.is_empty());
    let codes = (isrc(wanted), isrc(candidate));
    if let (Some(a), Some(b)) = &codes {
        if a.eq_ignore_ascii_case(b) {
            return Some(0);
        }
    }
    let text = |s: &Option<String>| s.clone().unwrap_or_default();
    let title = titles_agree(&text(&wanted.title), &text(&candidate.title))?;
    if !artists_agree(&text(&wanted.artist), &text(&candidate.artist)) {
        return None;
    }
    let length = match (wanted.duration_ms.filter(|d| *d > 0.0), candidate.duration_ms.filter(|d| *d > 0.0)) {
        (Some(a), Some(b)) => Some((a - b).abs() <= DURATION_TOLERANCE_MS),
        _ => None,
    };
    // A popular song has many ISRCs (single, album, remaster, country), so two different ones don't say it's another
    // song, but then the length must be known and agree.
    match length {
        Some(false) => None,
        None if codes.0.is_some() && codes.1.is_some() => None,
        _ => Some(1 + title),
    }
}

/// Is `candidate` the recording `wanted`?
pub fn same_recording(wanted: &Track, candidate: &Track) -> bool {
    fit(wanted, candidate).is_some()
}

/// The candidates that are the recording `wanted`, surest first (places in the list, at most `max`).
pub fn pick(wanted: &Track, candidates: &[Track], max: usize) -> Vec<usize> {
    let mut hits: Vec<(u8, usize)> = candidates.iter().enumerate().filter_map(|(i, c)| fit(wanted, c).map(|f| (f, i))).collect();
    hits.sort_unstable();
    hits.into_iter().take(max).map(|h| h.1).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t(title: &str, artist: &str, ms: f64) -> Track {
        Track { title: Some(title.into()), artist: Some(artist.into()), isrc: None, duration_ms: Some(ms) }
    }

    fn b_with(b: &Track, isrc: &str) -> Track {
        Track { isrc: Some(isrc.into()), ..b.clone() }
    }

    #[test]
    fn tidies_titles() {
        assert_eq!(normalise("Hey Jude - Remastered 2015"), "hey jude");
        assert_eq!(normalise("Hey Jude (Remastered 2009)"), "hey jude");
        assert_eq!(normalise("Beyoncé & Jay-Z"), "beyonce and jay z");
        assert_eq!(normalise("Señorita [feat. Someone]"), "senorita");
        assert_eq!(normalise("Live Forever (Live)"), "live forever live");
        assert_eq!(normalise("  ¿Qué?  "), "que");
    }

    #[test]
    fn titles_and_credits_written_differently() {
        let film = "Sunflower (Spider-Man: Into the Spider-Verse)";
        for (title, artist) in [
            ("Sunflower", "Post Malone"),
            ("Sunflower", "Post Malone, Swae Lee"),
            ("Sunflower", "Swae Lee & Post Malone"),
            ("Sunflower - Spider-Man: Into the Spider-Verse", "Post Malone"),
            (film, "Post Malone feat. Swae Lee"),
        ] {
            assert!(same_recording(&t(film, "Post Malone & Swae Lee", 158000.0), &t(title, artist, 157500.0)), "{title} / {artist}");
        }
        let film = t(film, "Post Malone & Swae Lee", 0.0);
        for (title, artist) in [
            ("Sunflower (Remix)", "Post Malone"),
            ("Sunflower (Karaoke Version)", "Post Malone"),
            ("Sunflower (Live)", "Post Malone"),
            ("Sunflower", "Rex Orange County"),
            ("Sunflower, Vol. 6", "Post Malone"),
        ] {
            assert!(!same_recording(&film, &t(title, artist, 0.0)), "{title} / {artist}");
        }
        assert!(!same_recording(&t("Song", "A", 0.0), &t("Song (Part 2)", "A", 0.0)));
        assert!(!same_recording(&t("Song", "A", 0.0), &t("Song (2)", "A", 0.0)));
        assert!(!same_recording(&t("Song (Night)", "A", 0.0), &t("Song (Day)", "A", 0.0)));
        assert!(!same_recording(&t("Song", "A", 100000.0), &t("Song (From the Film)", "A", 180000.0)));
        assert!(same_recording(&t("Hello (Live at the BBC)", "Adele", 0.0), &t("Hello (Live at the BBC)", "Adele", 0.0)));
        assert!(same_recording(&t("EARFQUAKE", "Tyler, The Creator", 0.0), &t("EARFQUAKE", "Tyler, The Creator", 0.0)));
    }

    #[test]
    fn surest_first() {
        let w = t("Sunflower", "Post Malone", 158000.0);
        let c = [t("Sunflower (From the Film)", "Post Malone", 158000.0), t("Other", "Post Malone", 158000.0), t("Sunflower", "Post Malone", 158000.0)];
        assert_eq!(pick(&w, &c, 3), [2, 0]);
    }

    #[test]
    fn same_song_or_not() {
        assert!(same_recording(&t("Hey Jude", "The Beatles", 431000.0), &t("Hey Jude - Remastered 2015", "Beatles", 429000.0)));
        assert!(!same_recording(&t("Hey Jude", "The Beatles", 431000.0), &t("Hey Jude", "The Beatles", 400000.0)));
        assert!(!same_recording(&t("Hey Jude", "The Beatles", 431000.0), &t("Hey Jude", "Wilson Pickett", 431000.0)));
        assert!(same_recording(&t("Song", "A", 1.0), &t("Song", "A feat. B", 1.0)));
        let mut a = t("X", "Y", 1.0);
        let mut b = t("Other", "Z", 99999.0);
        a.isrc = Some("usabc".into());
        b.isrc = Some("USABC".into());
        assert!(same_recording(&a, &b));
        // Another ISRC of the same song: fine when the length agrees too, not when it's unknown or differs.
        let mut c = t("X", "Y", 2000.0);
        c.isrc = Some("GBXYZ".into());
        assert!(same_recording(&a, &c));
        c.duration_ms = None;
        assert!(!same_recording(&a, &c));
        assert!(!same_recording(&a, &b_with(&b, "GBXYZ")));
    }
}
