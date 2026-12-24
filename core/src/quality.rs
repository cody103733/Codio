//! What a source's text says about it: quality, size, debrid cache state, Dolby Vision.

use crate::scan::{alnum, alpha, at, digit, digits, has_word, run, space};
use crate::util::{has_any, int, Lazy};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Quality {
    #[serde(rename = "2160p")]
    Q2160,
    #[serde(rename = "1440p")]
    Q1440,
    #[serde(rename = "1080p")]
    Q1080,
    #[serde(rename = "720p")]
    Q720,
    #[serde(rename = "480p")]
    Q480,
}

/// Highest first.
pub const QUALITIES: [Quality; 5] = [Quality::Q2160, Quality::Q1440, Quality::Q1080, Quality::Q720, Quality::Q480];

impl Quality {
    pub fn height(self) -> u32 {
        match self {
            Quality::Q2160 => 2160,
            Quality::Q1440 => 1440,
            Quality::Q1080 => 1080,
            Quality::Q720 => 720,
            Quality::Q480 => 480,
        }
    }
    pub fn parse_name(name: &str) -> Option<Quality> {
        QUALITIES.into_iter().find(|q| q.name() == name)
    }
    pub fn name(self) -> &'static str {
        match self {
            Quality::Q2160 => "2160p",
            Quality::Q1440 => "1440p",
            Quality::Q1080 => "1080p",
            Quality::Q720 => "720p",
            Quality::Q480 => "480p",
        }
    }
}

/// The first quality the text names, best first ("2160p", "4K", "UHD", …) as a word of its own. `None` when it names
/// none.
pub fn parse_quality(text: &str) -> Option<Quality> {
    let table: [(Quality, &[&str]); 5] = [
        (Quality::Q2160, &["2160p", "4k", "uhd"]),
        (Quality::Q1440, &["1440p", "2k", "qhd"]),
        (Quality::Q1080, &["1080p", "1080i", "fhd"]),
        (Quality::Q720, &["720p"]),
        (Quality::Q480, &["576p", "480p", "360p", "240p", "sd", "dvdrip"]),
    ];
    let lower = text.to_ascii_lowercase();
    table.into_iter().find(|(_, words)| words.iter().any(|w| has_word(&lower, w, alnum))).map(|(q, _)| q)
}

/// Debrid services' tags: "[RD+]" (cached), "[RD download]" (not yet).
const SERVICES: [&str; 12] = ["rd", "ad", "pm", "dl", "tb", "oc", "ed", "en", "pkp", "dls", "st", "trb"];

/// "[RD+]" .. "[TRB+]" (`lower` is lower-cased).
fn service_tag(lower: &str, after: &[&str]) -> bool {
    let s = lower.as_bytes();
    lower.match_indices('[').any(|(i, _)| {
        SERVICES.iter().any(|code| at(s, i + 1, code) && after.iter().any(|a| at(s, i + 1 + code.len(), a)))
    })
}

/// The debrid service already has it ("[RD+]", "⚡", "instant", "cached"): it starts right away.
pub fn is_cached(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    lower.contains('⚡') || has_word(&lower, "instant", alpha) || has_word(&lower, "cached", alpha) || service_tag(&lower, &["+]"])
}

/// The debrid service would still have to download it ("[TB download]", "⏳", "uncached"): minutes, not seconds.
pub fn is_uncached(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    lower.contains('⏳') || has_word(&lower, "uncached", alpha) || service_tag(&lower, &["download]", " download]"])
}

/// The source's only sound seems to be Dolby TrueHD ("TrueHD 5.1", "True-HD.7.1"): no other format is named beside it.
pub fn is_only_truehd(text: &str) -> bool {
    const OTHERS: [&str; 11] = ["ac3", "eac3", "ddp", "dd5", "dd2", "dd7", "dts", "aac", "flac", "opus", "lpcm"];
    let lower = text.to_ascii_lowercase();
    let words: Vec<&str> = lower.split(|c: char| !c.is_ascii_alphanumeric()).filter(|w| !w.is_empty()).collect();
    let truehd = words.iter().any(|w| w.starts_with("truehd")) || words.windows(2).any(|w| w[0] == "true" && w[1].starts_with("hd"));
    truehd && !words.iter().any(|w| *w == "dd" || OTHERS.iter().any(|o| w.starts_with(o)))
}

/// "💾 58.3 GB", "Size: 4.2GB", "1.1 TB" -> size in GB. The first number followed by a unit that ends there
/// (`([0-9]+(?:[.,][0-9]+)?)\s*(TB|GB|MB|TiB|GiB|MiB)` and no letter after).
pub fn parse_size_gb(text: &str) -> Option<f64> {
    let s = text.as_bytes();
    let mut i = 0;
    while i < s.len() {
        if !s[i].is_ascii_digit() {
            i += 1;
            continue;
        }
        let start = i;
        let mut end = start + digits(s, start);
        i = end;
        if matches!(s.get(end), Some(b'.' | b',')) && digit(s.get(end + 1)) {
            end += 1 + digits(s, end + 1);
        }
        let u = end + run(s, end, |b| space(Some(b)));
        let unit = ["tb", "gb", "mb", "tib", "gib", "mib"].into_iter().find(|unit| {
            s.get(u..u + unit.len()).is_some_and(|t| t.eq_ignore_ascii_case(unit.as_bytes())) && !alpha(s.get(u + unit.len()))
        });
        let Some(unit) = unit else { continue };
        let value: f64 = text[start..end].replace(',', ".").parse().ok()?;
        if !value.is_finite() || value <= 0.0 {
            return None;
        }
        return Some(match unit.as_bytes()[0] {
            b't' => value * 1000.0,
            b'm' => value / 1000.0,
            _ => value,
        });
    }
    None
}

static CLOCK: Lazy = Lazy::new(r"([0-9]+):([0-9]{2})(?::([0-9]{2}))?");
static HOURS: Lazy = Lazy::new(r"(?i)([0-9]+)\s*h");
static MINUTES: Lazy = Lazy::new(r"(?i)([0-9]+)\s*m");
static BARE: Lazy = Lazy::new(r"^\s*([0-9]+)\s*$");

/// "178 min", "2h 58min", "2 h 58 m", "1:58:00" -> minutes.
pub fn parse_runtime_minutes(runtime: &str) -> Option<i64> {
    if let Some(c) = CLOCK.get().captures(runtime) {
        return Some(if c.get(3).is_some() {
            int(&c[1]) * 60 + int(&c[2])
        } else {
            int(&c[1])
        });
    }
    let h = HOURS.get().captures(runtime).map(|c| int(&c[1]) * 60).unwrap_or(0);
    let m = MINUTES.get().captures(runtime).map(|c| int(&c[1])).unwrap_or(0);
    if h + m > 0 {
        return Some(h + m);
    }
    BARE.get().captures(runtime).map(|c| int(&c[1]))
}

/// Comma separated words ("CAM, TS, …") -> trimmed, non-empty words.
pub fn parse_keywords(value: &str) -> Vec<String> {
    value.split(',').map(|w| w.trim().to_string()).filter(|w| !w.is_empty()).collect()
}

/// The text names one of the keywords as a word of its own (any case).
pub fn is_excluded(text: &str, keywords: &[String]) -> bool {
    let hay = text.to_ascii_lowercase();
    let alnum = |c: Option<char>| c.is_some_and(|c| c.is_ascii_alphanumeric());
    keywords.iter().any(|k| {
        let k = k.to_ascii_lowercase();
        hay.match_indices(&k).any(|(i, _)| !alnum(hay[..i].chars().next_back()) && !alnum(hay[i + k.len()..].chars().next()))
    })
}

/// `\bword\b` (ASCII word characters) in lower-cased text.
fn word(lower: &str, w: &str) -> bool {
    has_word(lower, w, |b| b.is_some_and(|b| b.is_ascii_alphanumeric() || *b == b'_'))
}

/// One of " ._-" or nothing, then `rest`: the length matched, if it matched.
fn sep_then(s: &[u8], i: usize, rest: &str) -> Option<usize> {
    if matches!(s.get(i), Some(b' ' | b'.' | b'_' | b'-')) && at(s, i + 1, rest) {
        Some(1 + rest.len())
    } else if at(s, i, rest) {
        Some(rest.len())
    } else {
        None
    }
}

/// A Dolby Vision source a TV can show as real Dolby Vision. Blu-ray remuxes (Profile 7, TrueHD) only play as HDR10
/// on Android TVs, so they don't count.
pub fn is_playable_dolby_vision(text: &str) -> bool {
    let t = text.to_ascii_lowercase().replace('_', " ");
    if !has_any(&t, &["dv", "dovi", "dolby"]) {
        return false;
    }
    let s = t.as_bytes();
    let dv = word(&t, "dv") || word(&t, "dovi") || t.match_indices("dolby").any(|(i, _)| sep_then(s, i + 5, "vision").is_some());
    dv && !(t.contains("remux") || word(&t, "bdmv") || word(&t, "iso") || complete_bluray(&t))
}

/// `\bcomplete[ ._-]?(?:uhd[ ._-]?)?blu-?ray\b`
fn complete_bluray(t: &str) -> bool {
    let s = t.as_bytes();
    let w = |b: Option<&u8>| b.is_some_and(|b| b.is_ascii_alphanumeric() || *b == b'_');
    t.match_indices("complete").any(|(i, _)| {
        if w(i.checked_sub(1).and_then(|j| s.get(j))) {
            return false;
        }
        let mut j = i + 8;
        if matches!(s.get(j), Some(b' ' | b'.' | b'_' | b'-')) && (at(s, j + 1, "uhd") || at(s, j + 1, "blu")) {
            j += 1;
        }
        if at(s, j, "uhd") {
            j += 3;
            if matches!(s.get(j), Some(b' ' | b'.' | b'_' | b'-')) && at(s, j + 1, "blu") {
                j += 1;
            }
        }
        if !at(s, j, "blu") {
            return false;
        }
        j += 3;
        if s.get(j) == Some(&b'-') && at(s, j + 1, "ray") {
            j += 1;
        }
        at(s, j, "ray") && !w(s.get(j + 3))
    })
}

/// "hdr" + optional separator + "10" at `i`: the end.
fn hdr10_at(s: &[u8], i: usize) -> Option<usize> {
    if !at(s, i, "hdr") {
        return None;
    }
    let j = i + 3;
    if matches!(s.get(j), Some(b' ' | b'.' | b'_' | b'-')) && at(s, j + 1, "10") {
        return Some(j + 3);
    }
    at(s, j, "10").then_some(j + 2)
}

/// "HDR10+", "HDR10 Plus".
fn says_hdr10_plus(t: &str) -> bool {
    let s = t.as_bytes();
    t.match_indices("hdr").any(|(i, _)| {
        hdr10_at(s, i).is_some_and(|j| {
            let k = if matches!(s.get(j), Some(b' ' | b'.' | b'_' | b'-')) && (s.get(j + 1) == Some(&b'+') || at(s, j + 1, "plus")) { j + 1 } else { j };
            s.get(k) == Some(&b'+') || at(s, k, "plus")
        })
    })
}

/// The picture a source's text names: "Dolby Vision", "HDR10+", "HDR10", "HLG", "HDR", or None (the badge on the
/// Sources list and in the player). The same words Android TV read with its own patterns since 1.4.13.
pub fn video_tag(text: &str) -> Option<&'static str> {
    let t = text.to_ascii_lowercase().replace('_', " ");
    let s = t.as_bytes();
    let w = |b: Option<&u8>| b.is_some_and(|b| b.is_ascii_alphanumeric() || *b == b'_');
    if word(&t, "dv") || word(&t, "dovi") || t.match_indices("dolby").any(|(i, _)| sep_then(s, i + 5, "vision").is_some()) {
        Some("Dolby Vision")
    } else if says_hdr10_plus(&t) {
        Some("HDR10+")
    } else if t.match_indices("hdr").any(|(i, _)| !w(i.checked_sub(1).and_then(|j| s.get(j))) && hdr10_at(s, i).is_some_and(|j| !w(s.get(j)))) {
        Some("HDR10")
    } else if word(&t, "hlg") {
        Some("HLG")
    } else if word(&t, "hdr") {
        Some("HDR")
    } else {
        None
    }
}

/// What is left of a Dolby Vision source when its Dolby Vision layer isn't used (VLC): HDR10+, HLG, else HDR10.
pub fn base_video_tag(text: &str) -> &'static str {
    let t = text.to_ascii_lowercase().replace('_', " ");
    if says_hdr10_plus(&t) {
        "HDR10+"
    } else if word(&t, "hlg") {
        "HLG"
    } else {
        "HDR10"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn qualities() {
        assert_eq!(parse_quality("Movie.2160p.WEB-DL"), Some(Quality::Q2160));
        assert_eq!(parse_quality("Torrentio\n4K DV"), Some(Quality::Q2160));
        assert_eq!(parse_quality("Movie 1080p"), Some(Quality::Q1080));
        assert_eq!(parse_quality("Movie [720P]"), Some(Quality::Q720));
        assert_eq!(parse_quality("DVDRip"), Some(Quality::Q480));
        assert_eq!(parse_quality("x1080p"), None);
        assert_eq!(parse_quality("4kids"), None);
        assert_eq!(parse_quality("nothing here"), None);
    }

    #[test]
    fn sizes() {
        assert_eq!(parse_size_gb("💾 58.3 GB"), Some(58.3));
        assert_eq!(parse_size_gb("Size: 4,2GB"), Some(4.2));
        assert_eq!(parse_size_gb("1.1 TB"), Some(1100.0));
        assert_eq!(parse_size_gb("700 MB"), Some(0.7));
        assert_eq!(parse_size_gb("4.2GBs then 3 GB"), Some(3.0));
        assert_eq!(parse_size_gb("0 GB"), None);
        assert_eq!(parse_size_gb("no size"), None);
    }

    #[test]
    fn runtimes() {
        assert_eq!(parse_runtime_minutes("178 min"), Some(178));
        assert_eq!(parse_runtime_minutes("2h 58min"), Some(178));
        assert_eq!(parse_runtime_minutes("2 h 58 m"), Some(178));
        assert_eq!(parse_runtime_minutes("1:58:00"), Some(118));
        assert_eq!(parse_runtime_minutes("45"), Some(45));
        assert_eq!(parse_runtime_minutes("soon"), None);
    }

    #[test]
    fn cache_marks() {
        assert!(is_cached("[RD+] Torrentio"));
        assert!(is_cached("⚡ TorBox"));
        assert!(is_cached("Instant"));
        assert!(!is_cached("Uncached"));
        assert!(is_uncached("[TB download]"));
        assert!(is_uncached("⏳ waiting"));
        assert!(is_uncached("uncached"));
    }

    #[test]
    fn keywords() {
        let k = parse_keywords("CAM, HDCAM, TS ,, TC");
        assert_eq!(k, vec!["CAM", "HDCAM", "TS", "TC"]);
        assert!(is_excluded("Movie.2024.HDCAM.x264", &k));
        assert!(is_excluded("Movie TS 720p", &k));
        assert!(!is_excluded("Movie.Camera.1080p", &k));
        assert!(!is_excluded("mkv.tsx", &["ts".into()]));
    }

    #[test]
    fn video_tags() {
        assert_eq!(video_tag("Movie.2160p.DV.HDR10.mkv"), Some("Dolby Vision"));
        assert_eq!(video_tag("🎞 HDR10+ | 4K"), Some("HDR10+"));
        assert_eq!(video_tag("Movie HDR10 Plus"), Some("HDR10+"));
        assert_eq!(video_tag("Movie.HDR.10.WEB"), Some("HDR10"));
        assert_eq!(video_tag("Movie.HDR10bit"), None);
        assert_eq!(video_tag("Movie HLG"), Some("HLG"));
        assert_eq!(video_tag("4K HDR"), Some("HDR"));
        assert_eq!(video_tag("1080p SDR"), None);
        assert_eq!(base_video_tag("DV HDR10+"), "HDR10+");
        assert_eq!(base_video_tag("DV"), "HDR10");
    }

    #[test]
    fn dolby_vision() {
        assert!(is_playable_dolby_vision("Movie.2160p.DV.HDR10.mkv"));
        assert!(is_playable_dolby_vision("Dolby Vision WEB-DL"));
        assert!(!is_playable_dolby_vision("Movie.2160p.DV.REMUX"));
        assert!(!is_playable_dolby_vision("Movie.2160p.HDR10"));
    }
}

#[cfg(test)]
mod same_as_regex {
    use crate::oracle::{quality as old, texts};

    #[test]
    fn every_text() {
        for t in texts(30_000) {
            assert_eq!(super::parse_quality(&t).map(|q| q.name()), old::parse_quality(&t).map(|q| q.name()), "{t:?}");
            assert_eq!(super::is_cached(&t), old::is_cached(&t), "{t:?}");
            assert_eq!(super::is_uncached(&t), old::is_uncached(&t), "{t:?}");
            assert_eq!(super::parse_size_gb(&t), old::parse_size_gb(&t), "{t:?}");
            assert_eq!(super::is_playable_dolby_vision(&t), old::is_playable_dolby_vision(&t), "{t:?}");
        }
    }
}
