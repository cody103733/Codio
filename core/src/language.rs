//! Which sources have audio in the viewer's language, from the release name and the addon's text.
//!
//! Sources that only name another language ("KOREAN", 🇰🇷) are tried after all others, so a Korean-only release isn't
//! picked when an English, dubbed or dual-audio one exists. Releases that don't say are assumed to be fine.

use crate::scan::{at, run};
use crate::util::{has_any, replace_with_tail, Lazy};
use std::collections::HashSet;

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

// Subtitle names come out of the text before languages are read. Hand-written: the regexes they replace (kept in
// src/oracle for the tests) were most of the time ranking took.

fn lower(b: Option<&u8>) -> bool {
    b.is_some_and(u8::is_ascii_lowercase)
}

fn sep(b: Option<&u8>, seps: &[u8]) -> bool {
    b.is_some_and(|b| seps.contains(b))
}

/// Puts " " in place of each range (sorted, not overlapping).
fn blank(t: &str, ranges: &[(usize, usize)]) -> String {
    let mut out = String::with_capacity(t.len());
    let mut last = 0;
    for &(a, b) in ranges {
        out.push_str(&t[last..a]);
        out.push(' ');
        last = b;
    }
    out.push_str(&t[last..]);
    out
}

/// "eng subs", "English hardsub", "eng.subtitles": `[a-z]+[ .\-]*(?:hard[ .\-]?)?(?:sub|subs|subbed|subtitles?)(?=[^a-z]|$)`.
fn drop_subs_after(t: &str) -> String {
    let s = t.as_bytes();
    // The "sub…" word at `i` and its end, when no letter follows it.
    let sub_word = |i: usize| {
        ["sub", "subs", "subbed", "subtitle", "subtitles"].iter().find_map(|w| (at(s, i, w) && !lower(s.get(i + w.len()))).then_some(i + w.len()))
    };
    // "hard " and the "sub…" word at `i`.
    let rest = |i: usize| {
        if at(s, i, "hard") {
            if sep(s.get(i + 4), b" .-") {
                if let Some(end) = sub_word(i + 5) {
                    return Some(end);
                }
            }
            if let Some(end) = sub_word(i + 4) {
                return Some(end);
            }
        }
        sub_word(i)
    };
    let mut ranges = Vec::new();
    let mut p = 0;
    while p < s.len() {
        if !lower(s.get(p)) {
            p += 1;
            continue;
        }
        let r = p + run(s, p, u8::is_ascii_lowercase);
        // The longest first word that works.
        let found = (p + 1..=r).rev().find_map(|e| if e == r { rest(e + run(s, e, |b| b" .-".contains(b))) } else { rest(e) });
        match found {
            Some(end) => {
                ranges.push((p, end));
                p = end;
            }
            None => p = r,
        }
    }
    blank(t, &ranges)
}

/// "subs: english", "subtitles eng": `(?:sub|subs|subtitles?)[ .:\-]*[a-z]+`.
fn drop_subs_before(t: &str) -> String {
    let s = t.as_bytes();
    let mut ranges = Vec::new();
    let mut from = 0;
    while let Some(i) = t[from..].find("sub").map(|i| i + from) {
        let y = i + 3 + run(s, i + 3, |b| b" .:-".contains(b));
        let z = y + run(s, y, u8::is_ascii_lowercase);
        if z > y {
            ranges.push((i, z));
            from = z;
        } else {
            from = i + 1;
        }
    }
    blank(t, &ranges)
}

/// "sub", "subs", "esub" as words, with the character on each side: `(?:^|[^a-z])e?subs?(?:[^a-z]|$)`.
fn drop_sub_words(t: &str) -> String {
    let s = t.as_bytes();
    // "e?subs?" at `i` with no letter after: the end, with the next character.
    let body = |i: usize| {
        let i = if s.get(i) == Some(&b'e') && at(s, i + 1, "sub") { i + 1 } else { i };
        if !at(s, i, "sub") {
            return None;
        }
        let e = if s.get(i + 3) == Some(&b's') && !lower(s.get(i + 4)) { i + 4 } else { i + 3 };
        if lower(s.get(e)) {
            return None;
        }
        Some(e + t[e..].chars().next().map_or(0, char::len_utf8))
    };
    let mut ranges = Vec::new();
    let mut from = 0;
    let mut chars = t.char_indices().peekable();
    while let Some((p, c)) = chars.next() {
        if p < from {
            continue;
        }
        let hit = if p == 0 { body(0) } else { None }
            .map(|end| (0, end))
            .or_else(|| (!c.is_ascii_lowercase()).then(|| body(p + c.len_utf8()).map(|end| (p, end))).flatten());
        if let Some((a, end)) = hit {
            ranges.push((a, end));
            from = end;
        }
    }
    blank(t, &ranges)
}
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
        t = drop_subs_after(&t);
        t = drop_subs_before(&t);
        t = drop_sub_words(&t);
    }
    // The text's words (runs of a-z), looked up instead of searching the text once per language word.
    let plain: HashSet<&str> = t.split(|c: char| !c.is_ascii_lowercase()).filter(|w| !w.is_empty()).collect();
    let says = |words: &[&str]| {
        words.iter().any(|w| if w.bytes().all(|b| b.is_ascii_lowercase()) { plain.contains(w) } else { t.contains(w) })
    };
    if says(words_of(preferred)) {
        return 0;
    }
    let mut other = false;
    let mut dubs: Option<String> = None;
    for (code, words) in LANGS {
        if *code == preferred || !says(words) {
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

#[cfg(test)]
mod same_as_regex {
    use crate::oracle::{language as old, texts};

    #[test]
    fn every_text() {
        for t in texts(30_000) {
            let l = t.to_lowercase();
            if l.contains("sub") {
                let after = super::drop_subs_after(&l);
                assert_eq!(after, crate::util::replace_with_tail(old::SUBS_AFTER_TEST.get(), &l, " "), "after {l:?}");
                let before = super::drop_subs_before(&after);
                assert_eq!(before, old::SUBS_BEFORE_TEST.get().replace_all(&after, " "), "before {after:?}");
                assert_eq!(super::drop_sub_words(&before), old::SUB_WORD_TEST.get().replace_all(&before, " "), "word {before:?}");
            }
            for l in [Some("eng"), Some("kor"), Some("fr"), None] {
                assert_eq!(super::language_rank(&t, l), old::language_rank(&t, l), "{t:?} {l:?}");
            }
        }
    }
}
