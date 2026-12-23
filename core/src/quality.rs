//! What a source's text says about it: quality, size, debrid cache state, Dolby Vision.

use crate::util::{captures_with_tail, has_any, int, Lazy};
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

static Q2160: Lazy = Lazy::new(r"(?i)(?:^|[^a-zA-Z0-9])(?:2160p|4k|uhd)(?:[^a-zA-Z0-9]|$)");
static Q1440: Lazy = Lazy::new(r"(?i)(?:^|[^a-zA-Z0-9])(?:1440p|2k|qhd)(?:[^a-zA-Z0-9]|$)");
static Q1080: Lazy = Lazy::new(r"(?i)(?:^|[^a-zA-Z0-9])(?:1080p|1080i|fhd)(?:[^a-zA-Z0-9]|$)");
static Q720: Lazy = Lazy::new(r"(?i)(?:^|[^a-zA-Z0-9])(?:720p)(?:[^a-zA-Z0-9]|$)");
static Q480: Lazy = Lazy::new(r"(?i)(?:^|[^a-zA-Z0-9])(?:576p|480p|360p|240p|sd|dvdrip)(?:[^a-zA-Z0-9]|$)");

/// The first quality the text names, best first ("2160p", "4K", "UHD", …). `None` when it names none.
pub fn parse_quality(text: &str) -> Option<Quality> {
    // The words each pattern looks for, so most patterns never run (regexes are slow in WebAssembly).
    let table: [(Quality, &Lazy, &[&str]); 5] = [
        (Quality::Q2160, &Q2160, &["2160p", "4k", "uhd"]),
        (Quality::Q1440, &Q1440, &["1440p", "2k", "qhd"]),
        (Quality::Q1080, &Q1080, &["1080p", "1080i", "fhd"]),
        (Quality::Q720, &Q720, &["720p"]),
        (Quality::Q480, &Q480, &["576p", "480p", "360p", "240p", "sd", "dvdrip"]),
    ];
    let lower = text.to_ascii_lowercase();
    table.into_iter().find(|(_, re, words)| has_any(&lower, words) && re.get().is_match(text)).map(|(q, _, _)| q)
}

static CACHED: Lazy = Lazy::new(
    r"(?i)\[(?:RD|AD|PM|DL|TB|OC|ED|EN|PKP|DLS|ST|TRB)\+\]|⚡|(?:^|[^a-zA-Z])(?:instant|cached)(?:[^a-zA-Z]|$)",
);
static UNCACHED: Lazy = Lazy::new(
    r"(?i)\[(?:RD|AD|PM|DL|TB|OC|ED|EN|PKP|DLS|ST|TRB) ?download\]|⏳|(?:^|[^a-zA-Z])uncached(?:[^a-zA-Z]|$)",
);

/// The debrid service already has it ("[RD+]", "⚡", "instant", "cached"): it starts right away.
pub fn is_cached(text: &str) -> bool {
    has_any(&text.to_ascii_lowercase(), &["+]", "⚡", "instant", "cached"]) && CACHED.get().is_match(text)
}

/// The debrid service would still have to download it ("[TB download]", "⏳", "uncached"): minutes, not seconds.
pub fn is_uncached(text: &str) -> bool {
    has_any(&text.to_ascii_lowercase(), &["download]", "⏳", "uncached"]) && UNCACHED.get().is_match(text)
}

static SIZE: Lazy = Lazy::new(r"(?i)([0-9]+(?:[.,][0-9]+)?)\s*(TB|GB|MB|TiB|GiB|MiB)(?P<tail>[^a-zA-Z]|$)");

/// "💾 58.3 GB", "Size: 4.2GB", "1.1 TB" -> size in GB.
pub fn parse_size_gb(text: &str) -> Option<f64> {
    if !has_any(&text.to_ascii_lowercase(), &["tb", "gb", "mb", "tib", "gib", "mib"]) {
        return None;
    }
    let c = captures_with_tail(SIZE.get(), text).into_iter().next()?;
    let value: f64 = c.get(1)?.as_str().replace(',', ".").parse().ok()?;
    let unit = c.get(2)?.as_str().to_ascii_uppercase();
    if !value.is_finite() || value <= 0.0 {
        return None;
    }
    Some(if unit.starts_with('T') {
        value * 1000.0
    } else if unit.starts_with('M') {
        value / 1000.0
    } else {
        value
    })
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

static DV: Lazy = Lazy::new(r"(?i)(?-u:\b)dv(?-u:\b)|(?-u:\b)dovi(?-u:\b)|dolby[ ._-]?vision");
static REMUX: Lazy = Lazy::new(r"(?i)remux|(?-u:\b)bdmv(?-u:\b)|(?-u:\b)iso(?-u:\b)|(?-u:\b)complete[ ._-]?(?:uhd[ ._-]?)?blu-?ray(?-u:\b)");

/// A Dolby Vision source a TV can show as real Dolby Vision. Blu-ray remuxes (Profile 7, TrueHD) only play as HDR10
/// on Android TVs, so they don't count.
pub fn is_playable_dolby_vision(text: &str) -> bool {
    if !has_any(&text.to_ascii_lowercase(), &["dv", "dovi", "dolby"]) {
        return false;
    }
    let t = text.replace('_', " ");
    DV.get().is_match(&t) && !REMUX.get().is_match(&t)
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
    fn dolby_vision() {
        assert!(is_playable_dolby_vision("Movie.2160p.DV.HDR10.mkv"));
        assert!(is_playable_dolby_vision("Dolby Vision WEB-DL"));
        assert!(!is_playable_dolby_vision("Movie.2160p.DV.REMUX"));
        assert!(!is_playable_dolby_vision("Movie.2160p.HDR10"));
    }
}
