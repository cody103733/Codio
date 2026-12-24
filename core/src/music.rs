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
fn fold(c: char) -> char {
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

/// Is `candidate` the recording `wanted`?
pub fn same_recording(wanted: &Track, candidate: &Track) -> bool {
    let isrc = |t: &Track| t.isrc.clone().filter(|i| !i.is_empty());
    let codes = (isrc(wanted), isrc(candidate));
    if let (Some(a), Some(b)) = &codes {
        if a.eq_ignore_ascii_case(b) {
            return true;
        }
    }
    // A popular song has many ISRCs (single, album, remaster, country), so two different ones don't say it's another
    // song: then title, artist and a known length on both sides must agree.
    let need_length = codes.0.is_some() && codes.1.is_some();
    let text = |s: &Option<String>| s.clone().unwrap_or_default();
    let title = normalise(&text(&wanted.title));
    if title.is_empty() || title != normalise(&text(&candidate.title)) {
        return false;
    }
    if !artist_matches(&text(&wanted.artist), &text(&candidate.artist)) {
        return false;
    }
    match (wanted.duration_ms.filter(|d| *d > 0.0), candidate.duration_ms.filter(|d| *d > 0.0)) {
        (Some(a), Some(b)) => (a - b).abs() <= DURATION_TOLERANCE_MS,
        _ => !need_length,
    }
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
