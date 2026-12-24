//! Does a source look like the episode (and show) it was found for?
//!
//! Addons that search by name sometimes return files of another episode, another season or a different show with a
//! similar name. With the source list hidden nobody sees the file name, so auto-play would start the wrong thing (and,
//! binge watching overnight, carry on from there).

use crate::util::{captures_with_tail, has_any, int, Lazy};
use serde::Deserialize;

#[derive(Clone, Debug, Default, Deserialize)]
pub struct Want {
    /// The show's name, e.g. "The Office". Optional: without it only the episode is checked.
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub season: Option<i64>,
    #[serde(default)]
    pub episode: Option<i64>,
}

/// 0 = fits (or can't tell), 1 = probably another show (try it last), 2 = another episode or season (never auto-play).
pub type Fit = u8;

const SMALL_WORDS: &[&str] = &["the", "a", "an", "and", "of", "in", "on", "to", "at", "for", "de", "la", "le", "el", "us", "uk"];

fn words(text: &str) -> Vec<String> {
    text.to_lowercase()
        .replace('&', " and ")
        .replace(['\'', '’'], "")
        .split(|c: char| !(c.is_ascii_lowercase() || c.is_ascii_digit()))
        .filter(|w| !w.is_empty())
        .map(str::to_string)
        .collect()
}

fn big_words(text: &str) -> Vec<String> {
    words(text).into_iter().filter(|w| !SMALL_WORDS.contains(&w.as_str())).collect()
}

// "S02E05", "s2e5", "S02E05-E06", "S02E05E06", "2x05", "S02 E05"
static EPISODE: Lazy = Lazy::new(concat!(
    r"(?i)(?P<b1>^|[^a-zA-Z0-9])s(?P<s>[0-9]{1,2})[ ._\-]?e(?P<e>[0-9]{1,3})(?:(?:[ ._]?-[ ._]?e?|[ ._]?e)(?P<e2>[0-9]{1,3}))?(?P<tail>[^0-9]|$)",
    r"|(?P<b2>^|[^a-zA-Z0-9])(?P<xs>[0-9]{1,2})x(?P<xe>[0-9]{2,3})(?P<tail2>[^0-9]|$)"
));
// Season packs: "S02", "S01-S05", "S01-05", "Season 2", "Seasons 1-3"
static SEASON: Lazy = Lazy::new(concat!(
    r"(?i)(?:^|[^a-zA-Z0-9])(?:s(?P<a>[0-9]{1,2})(?:[ ._\-]*-[ ._\-]*s?(?P<b>[0-9]{1,2}))?",
    r"|seasons?[ ._\-]*(?P<c>[0-9]{1,2})(?:[ ._\-]*(?:-|to|&)[ ._\-]*(?P<d>[0-9]{1,2}))?)(?P<tail>[^a-zA-Z0-9]|$)"
));
static COMPLETE: Lazy = Lazy::new(r"(?i)complete|integrale|all[ ._\-]seasons");
static VIDEO_FILE: Lazy = Lazy::new(r"(?i)\.(?:mkv|mp4|avi|m4v|webm|ts)$");
// "[SubsPlease] Psycho-Pass - 05 (1080p).mkv", "Psycho-Pass - 05v2 [1080p]"
static ABSOLUTE: Lazy = Lazy::new(r"^\s*(?:\[[^\]]*\]\s*)?(.+?)\s+-\s+[0-9]{1,4}(?:v[0-9])?(?P<tail>[\s.\[(]|$)");

struct Found {
    season: i64,
    from: i64,
    to: i64,
    at: usize,
}

/// Episode tags in the text. The two look-aheads of the original pattern are its `tail` groups.
fn episodes_in(text: &str) -> Vec<Found> {
    let mut found = Vec::new();
    // Every tag has an "e" or an "x" followed by digits.
    let lower = text.to_ascii_lowercase();
    let b = lower.as_bytes();
    let tagged = b.windows(2).any(|w| (w[0] == b'e' || w[0] == b'x') && w[1].is_ascii_digit());
    if !tagged {
        return found;
    }
    let re = EPISODE.get();
    let mut at = 0;
    while at <= text.len() {
        let Some(c) = re.captures_at(text, at) else { break };
        let whole = c.get(0).unwrap();
        let tail = c.name("tail").or(c.name("tail2")).map(|t| t.start()).unwrap_or(whole.end());
        if let Some(s) = c.name("s") {
            let from = int(&c["e"]);
            let to = c.name("e2").map(|e| int(e.as_str()).max(from)).unwrap_or(from);
            found.push(Found { season: int(s.as_str()), from, to, at: c.name("b1").unwrap().end() });
        } else {
            let e = int(&c["xe"]);
            found.push(Found { season: int(&c["xs"]), from: e, to: e, at: c.name("b2").unwrap().end() });
        }
        at = if tail > whole.start() { tail } else { whole.end().max(whole.start() + 1) };
        while at < text.len() && !text.is_char_boundary(at) {
            at += 1;
        }
    }
    found
}

fn seasons_in(text: &str) -> Vec<(i64, i64)> {
    let lower = text.to_ascii_lowercase();
    if !lower.as_bytes().windows(2).any(|w| w[0] == b's' && w[1].is_ascii_digit()) && !lower.contains("season") {
        return Vec::new();
    }
    captures_with_tail(SEASON.get(), text)
        .into_iter()
        .map(|c| {
            let from = int(c.name("a").or(c.name("c")).unwrap().as_str());
            let to = c.name("b").or(c.name("d")).map(|b| int(b.as_str()).max(from)).unwrap_or(from);
            (from, to)
        })
        .collect()
}

/// The show's name as the file gives it: the words before the episode tag on that line.
fn title_fits(text: &str, at: usize, name: Option<&str>) -> bool {
    let Some(name) = name else { return true };
    let show = big_words(name);
    if show.is_empty() {
        return true; // a name in another alphabet, or only small words: can't tell
    }
    let line_start = text[..at].rfind('\n').map(|i| i + 1).unwrap_or(0);
    let file = big_words(&text[line_start..at]);
    if file.is_empty() {
        return true; // nothing before the tag ("S02E05 - Pilot.mkv")
    }
    file.iter().any(|w| show.contains(w))
}

/// 2 = anime numbering for another show, 1 = a file named after another show, 0 = fits or can't tell.
fn other_show(text: &str, name: Option<&str>) -> Fit {
    let Some(name) = name else { return 0 };
    let show = big_words(name);
    if show.is_empty() {
        return 0;
    }
    let shares = |list: &[String]| list.iter().any(|w| show.contains(w));
    for raw in text.split('\n') {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        // Only on a file name or a "[Group] …" release line: "Size - 2.1 GB" is not an episode.
        let is_file = line.contains('.') && VIDEO_FILE.get().is_match(line);
        if is_file || line.starts_with('[') {
            if let Some(c) = captures_with_tail(ABSOLUTE.get(), line).into_iter().next() {
                let title: Vec<String> =
                    big_words(&c[1]).into_iter().filter(|w| !w.bytes().all(|b| b.is_ascii_digit())).collect();
                if !title.is_empty() {
                    return if shares(&title) { 0 } else { 2 };
                }
            }
        }
        if is_file {
            return if shares(&big_words(line)) { 0 } else { 1 };
        }
    }
    0
}

pub fn source_fit(text: &str, want: Option<&Want>) -> Fit {
    let Some(want) = want else { return 0 };
    let (Some(season), Some(episode)) = (want.season, want.episode) else { return 0 };
    if season <= 0 {
        return 0;
    }
    let name = want.name.as_deref();
    let found = episodes_in(text);
    if !found.is_empty() {
        let Some(hit) = found.iter().find(|f| f.season == season && episode >= f.from && episode <= f.to) else {
            return 2;
        };
        return if title_fits(text, hit.at, name) { 0 } else { 1 };
    }
    // No SxxExx tag: still look at the file's name. Anime numbering ("[Group] Psycho-Pass - 05 (1080p).mkv") of
    // another show never plays, and a file named after another show goes last.
    let other = other_show(text, name);
    if other > 0 {
        return other;
    }
    if has_any(&text.to_ascii_lowercase(), &["complete", "integrale", "all"]) && COMPLETE.get().is_match(text) {
        return 0;
    }
    let packs = seasons_in(text);
    if !packs.is_empty() && !packs.iter().any(|(from, to)| season >= *from && season <= *to) {
        return 2;
    }
    0
}

/// "tt0386676:2:5" -> season 2, episode 5 (None for movies and ids without a season). IMDb episodes
/// ("tt…:season:episode") and TMDB ones ("tmdb:…:season:episode"); others (Kitsu) count episodes without seasons.
pub fn want_from_video_id(video_id: &str, name: Option<&str>) -> Option<Want> {
    let parts: Vec<&str> = video_id.split(':').collect();
    let imdb = parts.len() == 3 && parts[0].len() > 2 && parts[0].starts_with("tt") && parts[0][2..].bytes().all(|b| b.is_ascii_digit());
    let tmdb = parts.len() == 4 && parts[0] == "tmdb";
    if !imdb && !tmdb {
        return None;
    }
    let num = |s: &str| -> Option<i64> {
        let digits: String = s.chars().take_while(|c| c.is_ascii_digit()).collect();
        digits.parse().ok()
    };
    let season = num(parts[parts.len() - 2])?;
    let episode = num(parts[parts.len() - 1])?;
    if season <= 0 {
        return None;
    }
    Some(Want { name: name.map(str::to_string), season: Some(season), episode: Some(episode) })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn w(name: &str, s: i64, e: i64) -> Want {
        Want { name: Some(name.into()), season: Some(s), episode: Some(e) }
    }

    #[test]
    fn episodes() {
        let want = w("The Office", 2, 5);
        assert_eq!(source_fit("The.Office.US.S02E05.1080p.mkv", Some(&want)), 0);
        assert_eq!(source_fit("The Office S02E06 1080p", Some(&want)), 2);
        assert_eq!(source_fit("The Office S03E05", Some(&want)), 2);
        assert_eq!(source_fit("Office 2x05", Some(&want)), 0);
        assert_eq!(source_fit("The.Office.S02E04-E06.mkv", Some(&want)), 0);
        assert_eq!(source_fit("The.Office.S02E04E05.mkv", Some(&want)), 0);
        assert_eq!(source_fit("Parks.and.Rec.S02E05.mkv", Some(&want)), 1);
        assert_eq!(source_fit("S02E05 - Halloween.mkv", Some(&want)), 0);
        assert_eq!(source_fit("Torrentio\nThe Office S02E05", None), 0);
    }

    #[test]
    fn packs() {
        let want = w("The Office", 2, 5);
        assert_eq!(source_fit("The Office S01-S03 1080p", Some(&want)), 0);
        assert_eq!(source_fit("The Office Season 3", Some(&want)), 2);
        assert_eq!(source_fit("The Office Seasons 1-3", Some(&want)), 0);
        assert_eq!(source_fit("The Office Complete Series", Some(&want)), 0);
        assert_eq!(source_fit("The Office S03 1080p", Some(&want)), 2);
    }

    #[test]
    fn anime_and_other_shows() {
        let want = w("Psych", 1, 5);
        assert_eq!(source_fit("[SubsPlease] Psycho-Pass - 05 (1080p).mkv", Some(&want)), 2);
        assert_eq!(source_fit("Torrentio\nPsycho-Pass.mkv", Some(&want)), 1);
        assert_eq!(source_fit("Torrentio\nPsych.Episode.Five.mkv", Some(&want)), 0);
        assert_eq!(source_fit("Size - 2.1 GB", Some(&want)), 0);
    }

    #[test]
    fn video_ids() {
        let want = want_from_video_id("tt0386676:2:5", Some("The Office")).unwrap();
        assert_eq!((want.season, want.episode), (Some(2), Some(5)));
        assert!(want_from_video_id("tmdb:2316:1:3", None).is_some());
        assert!(want_from_video_id("tt0111161", None).is_none());
        assert!(want_from_video_id("kitsu:1:5", None).is_none());
        assert!(want_from_video_id("tt1:0:1", None).is_none());
    }
}

/// What Play/Resume on a title plays: {type, id, videos: [{id, season, episode}], full (details loaded), entry:
/// {videoId, offset, duration} | null}. Returns {"videoId": ...}, or {"wait": true} for a show whose episode list
/// hasn't loaded yet: a show's own id is never a video to play (an addon answers it with some other video, and that
/// progress would be saved over the show's place in the library).
pub fn play_target(a: &serde_json::Value) -> serde_json::Value {
    use serde_json::json;
    let id = a["id"].as_str().unwrap_or("");
    let empty = vec![];
    let videos = a["videos"].as_array().unwrap_or(&empty);
    if a["type"].as_str() == Some("movie") {
        return json!({ "videoId": id });
    }
    if videos.is_empty() {
        return if a["full"].as_bool().unwrap_or(false) { json!({ "videoId": id }) } else { json!({ "wait": true }) };
    }
    let vid = |v: &serde_json::Value| v["id"].as_str().unwrap_or("").to_string();
    let e = &a["entry"];
    if let Some(last) = e["videoId"].as_str() {
        if let Some(i) = videos.iter().position(|v| v["id"].as_str() == Some(last)) {
            let (off, dur) = (e["offset"].as_f64().unwrap_or(0.0), e["duration"].as_f64().unwrap_or(0.0));
            if dur > 0.0 && off / dur > 0.92 && i + 1 < videos.len() {
                return json!({ "videoId": vid(&videos[i + 1]) });
            }
            return json!({ "videoId": last });
        }
    }
    let first = videos.iter().find(|v| v["season"].as_i64().unwrap_or(0) > 0).unwrap_or(&videos[0]);
    json!({ "videoId": vid(first) })
}

#[cfg(test)]
mod play_target_tests {
    use super::play_target;
    use serde_json::json;

    #[test]
    fn never_the_show_id() {
        assert_eq!(play_target(&json!({"type": "series", "id": "tt1", "videos": []}))["wait"], true);
        let vids = json!([{"id": "tt1:0:1", "season": 0}, {"id": "tt1:1:1", "season": 1}, {"id": "tt1:1:2", "season": 1}]);
        assert_eq!(play_target(&json!({"type": "series", "id": "tt1", "videos": vids, "entry": null}))["videoId"], "tt1:1:1");
        let e = json!({"videoId": "tt1:1:1", "offset": 95, "duration": 100});
        assert_eq!(play_target(&json!({"type": "series", "id": "tt1", "videos": vids, "entry": e}))["videoId"], "tt1:1:2");
        assert_eq!(play_target(&json!({"type": "movie", "id": "tt2"}))["videoId"], "tt2");
    }
}
