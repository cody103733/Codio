//! Which sources auto-play tries, in which order.
//!
//! Order of a ranked list:
//! 1. Sources that start right away and fit: by quality tier (the preferred one first, see `quality_order`), inside a
//!    tier Dolby Vision first (when the TV shows it), then debrid-cached, then the addon's own order.
//! 2. Sources over the bitrate limit (a smooth 1080p beats a stalling 4K remux).
//! 3. Sources the debrid service still has to download (they take minutes, so they come after everything that can
//!    start now, whatever their quality), when "Prefer instant" is on.
//!
//! Then, whatever the above: sources whose audio is only in another language go after all others, and files that look
//! like another show go last of all. Files of another episode or season, and excluded words, are never tried.

use crate::episode::{source_fit, Want};
use crate::language::language_rank;
use crate::quality::{
    is_cached, is_excluded, is_playable_dolby_vision, is_uncached, parse_keywords, parse_quality, parse_runtime_minutes,
    parse_size_gb, Quality, QUALITIES,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BehaviorHints {
    pub filename: Option<String>,
    pub binge_group: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct DeepLinks {
    pub player: Option<String>,
}

/// A source as addons (and the engine) describe it. Only the fields ranking reads.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stream {
    pub name: Option<String>,
    pub title: Option<String>,
    pub description: Option<String>,
    pub behavior_hints: Option<BehaviorHints>,
    pub deep_links: Option<DeepLinks>,
    pub addon_name: Option<String>,
    pub url: Option<String>,
    pub info_hash: Option<String>,
    /// Native apps pass what the engine already worked out about a source: its quality, whether it is debrid-cached
    /// and its place in auto-play's ranking (0 = what Play would pick). Addons never send these.
    pub quality: Option<String>,
    pub cached: Option<bool>,
    pub rank: Option<i64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FallbackMode {
    /// Preferred first, then the next lower qualities, then higher ones, then sources that don't say.
    Closest,
    /// Preferred first, then only lower qualities, then sources that don't say (never a known bigger file).
    Lower,
    /// Only the preferred quality.
    Exact,
}

/// The auto-play settings ranking reads (the rest of autoPlaySettings is ignored here).
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub preferred_quality: String,
    pub fallback_mode: FallbackMode,
    pub prefer_cached: bool,
    pub exclude_keywords: String,
    pub max_attempts: f64,
    pub max_bitrate_mbps: f64,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            preferred_quality: "1080p".into(),
            fallback_mode: FallbackMode::Closest,
            prefer_cached: true,
            exclude_keywords: "CAM, HDCAM, TS, TELESYNC, HDTS, TC, SCR".into(),
            max_attempts: 8.0,
            max_bitrate_mbps: 0.0,
        }
    }
}

impl Default for FallbackMode {
    fn default() -> Self {
        FallbackMode::Closest
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Options {
    /// The title's runtime ("2h 58min"), for the bitrate estimate.
    pub runtime: Option<String>,
    /// The viewer's audio language (profile setting, e.g. "eng").
    pub audio_language: Option<String>,
    /// The episode the sources were found for.
    pub want: Option<Want>,
    /// This screen shows real Dolby Vision: playable Dolby Vision sources go first inside a quality.
    pub dolby_vision: bool,
    /// Only http(s) sources (Codio plays no torrents).
    pub http_only: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Candidate {
    pub link: String,
    pub label: String,
    pub quality: Option<Quality>,
    pub cached: bool,
    /// Estimated average bitrate in Mbit/s (from the size in the source's text and the runtime), if known.
    pub mbps: Option<f64>,
}

/// All of a source's text, as one string (name, title, description, file name, binge group).
pub fn stream_text(s: &Stream) -> String {
    let hints = s.behavior_hints.as_ref();
    [
        s.name.as_deref(),
        s.title.as_deref(),
        s.description.as_deref(),
        hints.and_then(|h| h.filename.as_deref()),
        hints.and_then(|h| h.binge_group.as_deref()),
    ]
    .into_iter()
    .flatten()
    .filter(|p| !p.is_empty())
    .collect::<Vec<_>>()
    .join(" \n ")
}

fn label(s: &Stream) -> String {
    let name = s.name.as_deref().unwrap_or("").split_whitespace().collect::<Vec<_>>().join(" ");
    let parts: Vec<&str> = [s.addon_name.as_deref().unwrap_or(""), name.as_str()].into_iter().filter(|p| !p.is_empty()).collect();
    if parts.is_empty() {
        "Source".into()
    } else {
        parts.join(" · ")
    }
}

/// Order in which quality tiers are tried. `None` means "quality unknown".
pub fn quality_order(preferred: Quality, mode: FallbackMode) -> Vec<Option<Quality>> {
    let h = preferred.height();
    let lower = QUALITIES.into_iter().filter(|q| q.height() < h).map(Some);
    let higher = QUALITIES.into_iter().rev().filter(|q| q.height() > h).map(Some);
    let mut order = vec![Some(preferred)];
    match mode {
        FallbackMode::Exact => {}
        FallbackMode::Lower => {
            order.extend(lower);
            order.push(None);
        }
        FallbackMode::Closest => {
            order.extend(lower);
            order.extend(higher);
            order.push(None);
        }
    }
    order
}

struct Item {
    index: usize,
    candidate: Candidate,
    uncached: bool,
    dv: bool,
    lang: u8,
    fit: u8,
}

/// The ordered list of sources auto-play should try.
pub fn rank_streams(streams: &[Stream], settings: &Settings, options: &Options) -> Vec<Candidate> {
    let keywords = parse_keywords(&settings.exclude_keywords);
    let minutes = options.runtime.as_deref().and_then(parse_runtime_minutes);
    let max_mbps = if settings.max_bitrate_mbps > 0.0 { settings.max_bitrate_mbps } else { 0.0 };
    let preferred = Quality::parse_name(&settings.preferred_quality).unwrap_or(Quality::Q1080);
    let order = quality_order(preferred, settings.fallback_mode);
    let want = options.want.as_ref();

    let items: Vec<Item> = streams
        .iter()
        .filter(|s| s.deep_links.as_ref().and_then(|d| d.player.as_ref()).is_some())
        .filter(|s| {
            !options.http_only || s.url.as_deref().is_some_and(|u| {
                let u = u.get(..8).unwrap_or(u).to_ascii_lowercase();
                u.starts_with("http://") || u.starts_with("https://")
            })
        })
        .enumerate()
        .filter_map(|(index, s)| {
            let text = stream_text(s);
            let fit = source_fit(&text, want);
            if fit >= 2 || is_excluded(&text, &keywords) {
                return None;
            }
            let mbps = match (parse_size_gb(&text), minutes) {
                (Some(size), Some(m)) if m >= 20 => Some(size * 8000.0 / (m as f64 * 60.0)),
                _ => None,
            };
            Some(Item {
                index,
                candidate: Candidate {
                    link: s.deep_links.as_ref().unwrap().player.clone().unwrap(),
                    label: label(s),
                    quality: parse_quality(&text),
                    cached: is_cached(&text),
                    mbps,
                },
                uncached: is_uncached(&text),
                dv: options.dolby_vision && is_playable_dolby_vision(&text),
                lang: language_rank(&text, options.audio_language.as_deref()),
                fit,
            })
        })
        .collect();

    let too_fast = |i: &Item| max_mbps > 0.0 && i.candidate.mbps.is_some_and(|m| m > max_mbps);
    let waits = |i: &Item| settings.prefer_cached && i.uncached && !i.candidate.cached;
    let cache_score = |i: &Item| if !settings.prefer_cached || i.candidate.cached { 0 } else { 1 };

    let mut seen = HashSet::new();
    let (mut ready, mut over, mut waiting): (Vec<&Item>, Vec<&Item>, Vec<&Item>) = (vec![], vec![], vec![]);
    for tier in &order {
        let mut in_tier: Vec<&Item> = items.iter().filter(|i| i.candidate.quality == *tier).collect();
        in_tier.sort_by_key(|i| (!i.dv, cache_score(i), i.index));
        for item in in_tier {
            if !seen.insert(item.candidate.link.as_str()) {
                continue;
            }
            if waits(item) {
                waiting.push(item);
            } else if too_fast(item) {
                over.push(item);
            } else {
                ready.push(item);
            }
        }
    }
    let mut result: Vec<&Item> = ready.into_iter().chain(over).chain(waiting).collect();
    // Stable: another show last, then audio only in another language, otherwise as above.
    result.sort_by_key(|i| (i.fit, i.lang));
    let keep = if settings.max_attempts.is_finite() { settings.max_attempts.max(1.0) as usize } else { 1 };
    result.into_iter().take(keep).map(|i| i.candidate.clone()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(name: &str, link: &str) -> Stream {
        Stream {
            name: Some(name.into()),
            deep_links: Some(DeepLinks { player: Some(link.into()) }),
            url: Some(format!("https://debrid.example/{link}")),
            addon_name: Some("Addon".into()),
            ..Default::default()
        }
    }

    fn links(c: &[Candidate]) -> Vec<&str> {
        c.iter().map(|c| c.link.as_str()).collect()
    }

    fn opts() -> Options {
        Options { http_only: true, ..Default::default() }
    }

    #[test]
    fn preferred_quality_first_then_lower_then_higher() {
        let streams = [s("4K", "a"), s("720p", "b"), s("1080p", "c"), s("no tag", "d"), s("480p", "e")];
        let r = rank_streams(&streams, &Settings::default(), &opts());
        assert_eq!(links(&r), ["c", "b", "e", "a", "d"]);
    }

    #[test]
    fn lower_mode_keeps_untagged_sources_last() {
        let streams = [s("4K", "a"), s("no tag", "d"), s("1080p", "c")];
        let settings = Settings { fallback_mode: FallbackMode::Lower, ..Default::default() };
        assert_eq!(links(&rank_streams(&streams, &settings, &opts())), ["c", "d"]);
        let settings = Settings { fallback_mode: FallbackMode::Exact, ..Default::default() };
        assert_eq!(links(&rank_streams(&streams, &settings, &opts())), ["c"]);
    }

    #[test]
    fn instant_before_waiting_across_qualities() {
        let streams = [s("[TB download] 1080p", "slow"), s("[TB+] 720p", "fast720"), s("1080p", "plain")];
        let r = rank_streams(&streams, &Settings::default(), &opts());
        assert_eq!(links(&r), ["plain", "fast720", "slow"]);
        let off = Settings { prefer_cached: false, ..Default::default() };
        assert_eq!(links(&rank_streams(&streams, &off, &opts())), ["slow", "plain", "fast720"]);
    }

    #[test]
    fn cached_first_inside_a_quality() {
        let streams = [s("1080p", "plain"), s("⚡ 1080p", "fast")];
        assert_eq!(links(&rank_streams(&streams, &Settings::default(), &opts())), ["fast", "plain"]);
    }

    #[test]
    fn bitrate_limit() {
        let streams = [s("4K 💾 80 GB", "remux"), s("4K 💾 15 GB", "web"), s("1080p 💾 8 GB", "hd")];
        let settings = Settings { preferred_quality: "2160p".into(), max_bitrate_mbps: 70.0, ..Default::default() };
        let options = Options { runtime: Some("2h".into()), ..opts() };
        let r = rank_streams(&streams, &settings, &options);
        assert_eq!(links(&r), ["web", "hd", "remux"]);
        assert!((r[0].mbps.unwrap() - 16.666).abs() < 0.01);
    }

    #[test]
    fn excluded_words_wrong_episodes_and_torrents() {
        let mut torrent = s("1080p", "t");
        torrent.url = None;
        let streams = [s("HDCAM 1080p", "cam"), s("Show S01E02 1080p", "wrong"), torrent, s("Show S01E01 720p", "ok")];
        let options = Options { want: Some(Want { name: Some("Show".into()), season: Some(1), episode: Some(1) }), ..opts() };
        assert_eq!(links(&rank_streams(&streams, &Settings::default(), &options)), ["ok"]);
    }

    #[test]
    fn other_language_and_other_show_last() {
        let streams = [s("Other S01E01 1080p", "other"), s("Show S01E01 1080p KOREAN", "kor"), s("Show S01E01 720p", "ok")];
        let options = Options { want: Some(Want { name: Some("Show".into()), season: Some(1), episode: Some(1) }), ..opts() };
        assert_eq!(links(&rank_streams(&streams, &Settings::default(), &options)), ["ok", "kor", "other"]);
    }

    #[test]
    fn dolby_vision_first_when_the_tv_shows_it() {
        let streams = [s("⚡ 4K HDR", "hdr"), s("4K DV", "dv"), s("4K DV REMUX", "remux")];
        let settings = Settings { preferred_quality: "2160p".into(), ..Default::default() };
        assert_eq!(links(&rank_streams(&streams, &settings, &opts())), ["hdr", "dv", "remux"]);
        let options = Options { dolby_vision: true, ..opts() };
        assert_eq!(links(&rank_streams(&streams, &settings, &options)), ["dv", "hdr", "remux"]);
    }

    #[test]
    fn duplicates_and_attempt_limit() {
        let streams = [s("1080p", "a"), s("1080p", "a"), s("720p", "b"), s("480p", "c")];
        let settings = Settings { max_attempts: 2.0, ..Default::default() };
        assert_eq!(links(&rank_streams(&streams, &settings, &opts())), ["a", "b"]);
    }
}
