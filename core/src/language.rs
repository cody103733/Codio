//! Which sources have audio in the viewer's language, from the release name and the addon's text.
//!
//! Sources that only name another language ("KOREAN", 🇰🇷) are tried after all others, so a Korean-only release isn't
//! picked when an English, dubbed or dual-audio one exists. Releases that don't say are assumed to be fine.

use crate::util::{has_any, replace_with_tail, Lazy};

const LANGS: &[(&str, &[&str])] = &[
    ("eng", &["english", "eng", "🇬🇧", "🇺🇸"]),
    ("spa", &["spanish", "spa", "esp", "español", "espanol", "castellano", "latino", "🇪🇸", "🇲🇽"]),
    ("fre", &["french", "fre", "fra", "français", "francais", "truefrench", "vff", "vfq", "vf2", "🇫🇷"]),
    ("ger", &["german", "ger", "deu", "deutsch", "🇩🇪"]),
    ("ita", &["italian", "ita", "italiano", "🇮🇹"]),
    ("por", &["portuguese", "por", "português", "portugues", "🇵🇹", "🇧🇷"]),
    ("nld", &["dutch", "nld", "dut", "nederlands", "flemish", "🇳🇱"]),
    ("pol", &["polish", "pol", "polski", "🇵🇱"]),
    ("rus", &["russian", "rus", "русский", "🇷🇺"]),
    ("tur", &["turkish", "tur", "türkçe", "turkce", "🇹🇷"]),
    ("ara", &["arabic", "ara", "🇸🇦", "🇦🇪", "🇪🇬"]),
    ("hin", &["hindi", "hin", "🇮🇳"]),
    ("jpn", &["japanese", "jpn", "jap", "🇯🇵"]),
    ("kor", &["korean", "kor", "🇰🇷"]),
    ("zho", &["chinese", "zho", "chi", "chs", "cht", "mandarin", "cantonese", "🇨🇳", "🇹🇼", "🇭🇰"]),
];

const ALIAS: &[(&str, &str)] = &[
    ("en", "eng"), ("es", "spa"), ("fr", "fre"), ("fra", "fre"), ("de", "ger"), ("deu", "ger"), ("it", "ita"),
    ("pt", "por"), ("nl", "nld"), ("dut", "nld"), ("pl", "pol"), ("ru", "rus"), ("tr", "tur"), ("ar", "ara"),
    ("hi", "hin"), ("ja", "jpn"), ("ko", "kor"), ("zh", "zho"), ("chi", "zho"),
];

/// The profile's audio language ("eng", "en", "fra", …) as one of LANGS' codes; English when unknown.
pub fn preferred_code(language: Option<&str>) -> &'static str {
    let code = language.filter(|l| !l.is_empty()).unwrap_or("eng").to_lowercase();
    if let Some((c, _)) = LANGS.iter().find(|(c, _)| *c == code) {
        return c;
    }
    ALIAS.iter().find(|(a, _)| *a == code).map(|(_, c)| *c).unwrap_or("eng")
}

fn words_of(code: &str) -> &'static [&'static str] {
    LANGS.iter().find(|(c, _)| *c == code).map(|(_, w)| *w).unwrap_or(&[])
}

fn is_letter(c: Option<char>) -> bool {
    c.is_some_and(|c| c.is_ascii_lowercase())
}

/// Plain words must stand alone ("eng" not in "length"); flags and accented words just have to appear.
fn mentions(t: &str, words: &[&str]) -> bool {
    words.iter().any(|w| {
        if w.bytes().all(|b| b.is_ascii_lowercase()) {
            t.match_indices(w).any(|(i, _)| !is_letter(t[..i].chars().next_back()) && !is_letter(t[i + w.len()..].chars().next()))
        } else {
            t.contains(w)
        }
    })
}

static SUBS_AFTER: Lazy = Lazy::new(r"[a-z]+[ .\-]*(?:hard[ .\-]?)?(?:sub|subs|subbed|subtitles?)(?P<tail>[^a-z]|$)");
static SUBS_BEFORE: Lazy = Lazy::new(r"(?:sub|subs|subtitles?)[ .:\-]*[a-z]+");
static SUB_WORD: Lazy = Lazy::new(r"(?:^|[^a-z])e?subs?(?:[^a-z]|$)");
static DUBBED: Lazy = Lazy::new(r"[ .\-]*dub(?:bed)?(?P<tail>[^a-z]|$)");
static MULTI_OTHER: Lazy = Lazy::new(r"(?:^|[^a-z])(?:multi[ .\-]?audio|dual(?:[ .\-]?audio)?|dubbed|dub)(?:[^a-z]|$)");

/// "multi" on its own (not "multi subs"), "multi audio", "dual", "dubbed", "dub".
fn says_multi_audio(t: &str) -> bool {
    if has_any(t, &["multi", "dual", "dub"]) && MULTI_OTHER.get().is_match(t) {
        return true;
    }
    t.match_indices("multi").any(|(i, _)| {
        if is_letter(t[..i].chars().next_back()) {
            return false;
        }
        let rest = &t[i + 5..];
        let subs_next = rest.starts_with("sub") || (rest.starts_with([' ', '.', '-']) && rest[1..].starts_with("sub"));
        !subs_next && !is_letter(rest.chars().next())
    })
}

/// 0: fine (the viewer's language, dubbed / multi-audio, or not said); 1: audio only in another language.
pub fn language_rank(text: &str, audio_language: Option<&str>) -> u8 {
    let preferred = preferred_code(audio_language);
    // Subtitle languages say nothing about the audio: "ENG subs", "Subs: English", "ESub".
    let mut t = text.to_lowercase().replace('_', " ");
    if t.contains("sub") {
        t = replace_with_tail(SUBS_AFTER.get(), &t, " ");
        t = SUBS_BEFORE.get().replace_all(&t, " ").into_owned();
        t = SUB_WORD.get().replace_all(&t, " ").into_owned();
    }
    if mentions(&t, words_of(preferred)) {
        return 0;
    }
    let mut other = false;
    let mut dubs: Option<String> = None;
    for (code, words) in LANGS {
        if *code == preferred || !mentions(&t, words) {
            continue;
        }
        other = true;
        // "Hindi Dubbed", "ITA dub": dubbed into that other language.
        if !t.contains("dub") {
            continue;
        }
        let dubs = dubs.get_or_insert_with(|| replace_with_tail(DUBBED.get(), &t, "\u{1}"));
        let marked: Vec<String> = words.iter().map(|w| format!("{w}\u{1}")).collect();
        let marked: Vec<&str> = marked.iter().map(String::as_str).collect();
        if mentions(dubs, &marked) {
            return 1;
        }
    }
    if !other {
        return 0;
    }
    // Another language named, but a dubbed, dual or multi-audio release usually has the viewer's too.
    if says_multi_audio(&t) { 0 } else { 1 }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranks() {
        assert_eq!(language_rank("Movie.2024.1080p.WEB-DL", Some("eng")), 0);
        assert_eq!(language_rank("Movie.2024.KOREAN.1080p", Some("eng")), 1);
        assert_eq!(language_rank("Movie 🇰🇷", Some("eng")), 1);
        assert_eq!(language_rank("Movie.2024.KOREAN.ENG.1080p", Some("eng")), 0);
        assert_eq!(language_rank("Movie.2024.KOREAN.DUAL.1080p", Some("eng")), 0);
        assert_eq!(language_rank("Movie.2024.KOREAN.MULTi-AUDIO.1080p", Some("eng")), 0);
        assert_eq!(language_rank("Movie.2024.Hindi.Dubbed.1080p", Some("eng")), 1);
        assert_eq!(language_rank("Movie.2024.MULTI.1080p.FRENCH", Some("eng")), 0);
        assert_eq!(language_rank("Movie.2024.FRENCH.MULTI.SUBS", Some("eng")), 1);
        assert_eq!(language_rank("Movie.2024.KOREAN.ENG.SUBS", Some("eng")), 1);
        assert_eq!(language_rank("Movie.2024.1080p ESub Spanish", Some("spa")), 0);
        assert_eq!(language_rank("Movie.FRENCH.1080p", Some("fr")), 0);
        assert_eq!(language_rank("Movie.ENGLISH.1080p", Some("fr")), 1);
        // Same as the JavaScript original: "subs: english, korean" reads as subtitle names, so nothing is said about audio.
        assert_eq!(language_rank("Subs: English, Korean audio", Some("eng")), 0);
    }

    #[test]
    fn codes() {
        assert_eq!(preferred_code(None), "eng");
        assert_eq!(preferred_code(Some("FRA")), "fre");
        assert_eq!(preferred_code(Some("xx")), "eng");
    }
}
