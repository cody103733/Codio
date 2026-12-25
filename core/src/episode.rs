//! Does a source look like the episode (and show) it was found for?
//!
//! Addons that search by name sometimes return files of another episode, another season or a different show with a
//! similar name. With the source list hidden nobody sees the file name, so auto-play would start the wrong thing (and,
//! binge watching overnight, carry on from there).

use crate::scan::{alnum, at, digit, digits, number, run, space};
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

// Episode tags: "S02E05", "s2e5", "S02E05-E06", "S02E05E06", "2x05", "S02 E05". The regex these scanners replaced
// (kept in src/oracle for the tests):
//   (^|[^a-zA-Z0-9])s([0-9]{1,2})[ ._\-]?e([0-9]{1,3})(?:(?:[ ._]?-[ ._]?e?|[ ._]?e)([0-9]{1,3}))?(?=[^0-9]|$)
//   | (^|[^a-zA-Z0-9])([0-9]{1,2})x([0-9]{2,3})(?=[^0-9]|$)

struct Found {
    season: i64,
    from: i64,
    to: i64,
    at: usize,
}

/// A run of `min..=max` digits at `i` that is not followed by another digit: its end.
fn digits_between(s: &[u8], i: usize, min: usize, max: usize) -> Option<usize> {
    let n = digits(s, i);
    (n >= min && n <= max).then_some(i + n)
}

fn is_sep(b: Option<&u8>, seps: &[u8]) -> bool {
    b.is_some_and(|b| seps.contains(b))
}

/// "S02E05…" at `q` (an "s"): (season, first episode, last episode, end).
fn sxxexx(s: &[u8], q: usize) -> Option<(i64, i64, i64, usize)> {
    let season_end = digits_between(s, q + 1, 1, 2)?;
    let e = season_end + usize::from(is_sep(s.get(season_end), b" ._-"));
    if !matches!(s.get(e), Some(b'e' | b'E')) {
        return None;
    }
    let ep_end = digits_between(s, e + 1, 1, 3)?;
    let season = number(&s[q + 1..season_end]);
    let from = number(&s[e + 1..ep_end]);
    // A second episode: "-E06", " - 06", "E06", ".e06".
    let second = |i: usize| digits_between(s, i, 1, 3).map(|end| (i, end));
    let dash = || {
        let i = ep_end + usize::from(is_sep(s.get(ep_end), b" ._"));
        if s.get(i) != Some(&b'-') {
            return None;
        }
        let i = i + 1 + usize::from(is_sep(s.get(i + 1), b" ._"));
        let i = i + usize::from(matches!(s.get(i), Some(b'e' | b'E')));
        second(i)
    };
    let e_only = || {
        let i = ep_end + usize::from(is_sep(s.get(ep_end), b" ._"));
        matches!(s.get(i), Some(b'e' | b'E')).then(|| second(i + 1)).flatten()
    };
    match dash().or_else(e_only) {
        Some((i, end)) => Some((season, from, number(&s[i..end]).max(from), end)),
        None => Some((season, from, from, ep_end)),
    }
}

/// "2x05" at `q` (a digit): (season, episode, end).
fn nxnn(s: &[u8], q: usize) -> Option<(i64, i64, usize)> {
    let season_end = digits_between(s, q, 1, 2)?;
    if !matches!(s.get(season_end), Some(b'x' | b'X')) {
        return None;
    }
    let end = digits_between(s, season_end + 1, 2, 3)?;
    Some((number(&s[q..season_end]), number(&s[season_end + 1..end]), end))
}

/// Where a tag that needs `^|[^a-zA-Z0-9]` before it can start, searching from `from`: `q` itself at the very
/// start, else after a character that is not a letter or digit and that the search has not passed yet.
fn tag_can_start(s: &[u8], from: usize, q: usize) -> bool {
    if q == 0 {
        return from == 0;
    }
    if alnum(s.get(q - 1)) {
        return false;
    }
    // The character before q starts at or after `from` (a multi-byte character ends in bytes >= 0x80).
    let mut p = q - 1;
    while p > 0 && (0x80..0xC0).contains(&s[p]) {
        p -= 1;
    }
    p >= from
}

/// Episode tags in the text, left to right.
fn episodes_in(text: &str) -> Vec<Found> {
    let mut found = Vec::new();
    let s = text.as_bytes();
    let mut from = 0;
    let mut q = 0;
    while q < s.len() {
        if !tag_can_start(s, from, q) {
            q += 1;
            continue;
        }
        let hit = match s[q] {
            b's' | b'S' => sxxexx(s, q),
            b'0'..=b'9' => nxnn(s, q).map(|(season, e, end)| (season, e, e, end)),
            _ => None,
        };
        match hit {
            Some((season, from_ep, to, end)) => {
                found.push(Found { season, from: from_ep, to, at: q });
                // The character after a tag may be the one before the next tag.
                from = end;
                q = end;
            }
            None => q += 1,
        }
    }
    found
}

// Season packs: "S02", "S01-S05", "S01-05", "Season 2", "Seasons 1-3". The regex this replaced:
//   (?:^|[^a-zA-Z0-9])(?:s([0-9]{1,2})(?:[ ._\-]*-[ ._\-]*s?([0-9]{1,2}))?
//   |seasons?[ ._\-]*([0-9]{1,2})(?:[ ._\-]*(?:-|to|&)[ ._\-]*([0-9]{1,2}))?)(?=[^a-zA-Z0-9]|$)

/// `[0-9]{1,2}` ending the tag (no letter or digit after): its end.
fn last_number(s: &[u8], i: usize) -> Option<usize> {
    digits_between(s, i, 1, 2).filter(|end| !alnum(s.get(*end)))
}

fn sep_run(s: &[u8], i: usize) -> usize {
    i + run(s, i, |b| matches!(b, b' ' | b'.' | b'_' | b'-'))
}

/// "S01" / "S01-S03" at `q`: (from, to, end).
fn season_tag(s: &[u8], q: usize) -> Option<(i64, i64, usize)> {
    let a_end = digits_between(s, q + 1, 1, 2)?;
    let a = number(&s[q + 1..a_end]);
    let r = sep_run(s, a_end);
    if s[a_end..r].contains(&b'-') {
        let b = r + usize::from(matches!(s.get(r), Some(b's' | b'S')));
        if let Some(end) = last_number(s, b) {
            return Some((a, number(&s[b..end]).max(a), end));
        }
    }
    (!alnum(s.get(a_end))).then_some((a, a, a_end))
}

/// "Season 2" / "Seasons 1-3" / "Season 1 to 3" at `q`: (from, to, end).
fn season_words(s: &[u8], q: usize) -> Option<(i64, i64, usize)> {
    if !s.get(q..q + 6).is_some_and(|t| t.eq_ignore_ascii_case(b"season")) {
        return None;
    }
    let i = q + 6 + usize::from(matches!(s.get(q + 6), Some(b's' | b'S')));
    let c = sep_run(s, i);
    let c_end = digits_between(s, c, 1, 2)?;
    let from = number(&s[c..c_end]);
    let r = sep_run(s, c_end);
    let to = |d: usize| last_number(s, d).map(|end| (from, number(&s[d..end]).max(from), end));
    let joined = if s[c_end..r].contains(&b'-') && digit(s.get(r)) {
        to(r)
    } else if s.get(r..r + 2).is_some_and(|t| t.eq_ignore_ascii_case(b"to")) {
        to(sep_run(s, r + 2))
    } else if s.get(r) == Some(&b'&') {
        to(sep_run(s, r + 1))
    } else {
        None
    };
    joined.or_else(|| (!alnum(s.get(c_end))).then_some((from, from, c_end)))
}

fn seasons_in(text: &str) -> Vec<(i64, i64)> {
    let lower = text.to_ascii_lowercase();
    if !lower.as_bytes().windows(2).any(|w| w[0] == b's' && w[1].is_ascii_digit()) && !lower.contains("season") {
        return Vec::new();
    }
    let s = text.as_bytes();
    let mut out = Vec::new();
    let (mut from, mut q) = (0, 0);
    while q < s.len() {
        let hit = if matches!(s[q], b's' | b'S') && tag_can_start(s, from, q) {
            season_tag(s, q).or_else(|| season_words(s, q))
        } else {
            None
        };
        match hit {
            Some((a, b, end)) => {
                out.push((a, b));
                from = end;
                q = end;
            }
            None => q += 1,
        }
    }
    out
}

/// "complete", "integrale", "all seasons" anywhere.
fn says_complete(lower: &str) -> bool {
    let s = lower.as_bytes();
    lower.contains("complete")
        || lower.contains("integrale")
        || lower.match_indices("all").any(|(i, _)| is_sep(s.get(i + 3), b" ._-") && at(s, i + 4, "seasons"))
}

/// A line that ends in a video file's extension.
fn is_video_file(line: &str) -> bool {
    let l = line.as_bytes();
    [".mkv", ".mp4", ".avi", ".m4v", ".webm", ".ts"]
        .iter()
        .any(|x| l.len() >= x.len() && l[l.len() - x.len()..].eq_ignore_ascii_case(x.as_bytes()))
}

/// Anime numbering, "[SubsPlease] Psycho-Pass - 05 (1080p).mkv": the title before " - 05". The regex this replaced:
///   ^\s*(?:\[[^\]]*\]\s*)?(.+?)\s+-\s+[0-9]{1,4}(?:v[0-9])?(?=[\s.\[(]|$)
fn absolute_title(line: &str) -> Option<&str> {
    let s = line.as_bytes();
    // " - 05" at `k` (the first space).
    let numbered = |k: usize| {
        let dash = k + run(s, k, |b| space(Some(b)));
        if dash == k || s.get(dash) != Some(&b'-') {
            return false;
        }
        let n = dash + 1 + run(s, dash + 1, |b| space(Some(b)));
        if n == dash + 1 {
            return false;
        }
        let Some(mut end) = digits_between(s, n, 1, 4) else { return false };
        if s.get(end) == Some(&b'v') && digit(s.get(end + 1)) {
            end += 2;
        }
        s.get(end).map_or(true, |b| space(Some(b)) || matches!(b, b'.' | b'[' | b'('))
    };
    // The shortest title (at least one character, no line break) from `start`.
    let title = |start: usize| -> Option<&str> {
        let first = line[start..].chars().next().filter(|c| *c != '\n')?;
        let mut k = start + first.len_utf8();
        while k < s.len() && s[k] != b'\n' {
            if numbered(k) {
                return Some(&line[start..k]);
            }
            k += 1;
        }
        None
    };
    let lead = run(s, 0, |b| space(Some(b)));
    if s.get(lead) == Some(&b'[') {
        if let Some(close) = line[lead + 1..].find(']') {
            let after = lead + 1 + close + 1;
            if let Some(t) = title(after + run(s, after, |b| space(Some(b)))) {
                return Some(t);
            }
        }
    }
    title(lead)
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
        let is_file = line.contains('.') && is_video_file(line);
        if is_file || line.starts_with('[') {
            if let Some(t) = absolute_title(line) {
                let title: Vec<String> =
                    big_words(t).into_iter().filter(|w| !w.bytes().all(|b| b.is_ascii_digit())).collect();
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
    if says_complete(&text.to_ascii_lowercase()) {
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

#[cfg(test)]
mod same_as_regex {
    use crate::oracle::{episode as old, texts};

    #[test]
    fn every_text() {
        let wants = [(Some("The Office"), 2, 5), (Some("Psycho-Pass"), 1, 5), (None, 1, 1), (Some("Show"), 3, 12)];
        let mut hits = [0usize; 3];
        for t in texts(30_000) {
            hits[0] += !super::episodes_in(&t).is_empty() as usize;
            hits[1] += !super::seasons_in(&t).is_empty() as usize;
            hits[2] += t.split('\n').any(|l| super::absolute_title(l.trim()).is_some()) as usize;
            let a: Vec<_> = super::episodes_in(&t).iter().map(|f| (f.season, f.from, f.to, f.at)).collect();
            let b: Vec<_> = old::episodes_in(&t).iter().map(|f| (f.season, f.from, f.to, f.at)).collect();
            assert_eq!(a, b, "episodes {t:?}");
            assert_eq!(super::seasons_in(&t), old::seasons_in(&t), "seasons {t:?}");
            for line in t.split('\n').map(str::trim) {
                let want = old_absolute(line);
                assert_eq!(super::absolute_title(line), want.as_deref(), "absolute {line:?}");
                if line.contains('.') {
                    assert_eq!(super::is_video_file(line), old::VIDEO_FILE_TEST.get().is_match(line), "file {line:?}");
                }
            }
            assert_eq!(super::says_complete(&t.to_ascii_lowercase()), old::COMPLETE_TEST.get().is_match(&t), "complete {t:?}");
            for (name, season, episode) in wants {
                let new = super::Want { name: name.map(String::from), season: Some(season), episode: Some(episode) };
                let was = old::Want { name: name.map(String::from), season: Some(season), episode: Some(episode) };
                assert_eq!(super::source_fit(&t, Some(&new)), old::source_fit(&t, Some(&was)), "fit {t:?} {name:?}");
            }
        }
        eprintln!("texts with episode tags {}, season packs {}, anime numbering {}", hits[0], hits[1], hits[2]);
        assert!(hits[0] > 300 && hits[1] > 300 && hits[2] > 30);
    }

    fn old_absolute(line: &str) -> Option<String> {
        crate::util::captures_with_tail(old::ABSOLUTE_TEST.get(), line).into_iter().next().map(|c| c[1].to_string())
    }
}

/// The episode after this one ("Up Next", and what a finished episode goes on to), once it is out: videos in the
/// show's order as {id, season, episode, released}, now in ms (None: dates aren't looked at). A season never runs on into the specials (season 0) nor
/// the specials into a season; an episode without a date counts as out.
pub fn next_video<'a>(videos: &'a [serde_json::Value], id: &str, now: Option<f64>) -> Option<&'a serde_json::Value> {
    let special = |v: &serde_json::Value| v["season"].as_i64().unwrap_or(0) == 0;
    let at = videos.iter().position(|v| v["id"].as_str() == Some(id))?;
    let next = videos[at + 1..].iter().find(|v| special(v) == special(&videos[at]))?;
    let released = next["released"].as_str().and_then(crate::foryou::parse_iso_ms);
    match (released, now) {
        (Some(r), Some(n)) if r > n => None,
        _ => Some(next),
    }
}

/// What Play/Resume on a title plays: {type, id, videos: [{id, season, episode, released}], full (details loaded), now,
/// entry: {videoId, offset, duration, watched (that episode has its Watched mark)} | null}. Returns {"videoId": ...}, or
/// {"wait": true} for a show whose episode list hasn't loaded yet: a show's own id is never a video to play (an addon
/// answers it with some other video, and that progress would be saved over the show's place in the library).
/// A finished episode goes on to the next one once that is out: the library stays on the finished one until then.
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
        if videos.iter().any(|v| v["id"].as_str() == Some(last)) {
            let (off, dur) = (e["offset"].as_f64().unwrap_or(0.0), e["duration"].as_f64().unwrap_or(0.0));
            if (dur > 0.0 && off / dur > 0.92) || (off <= 0.0 && e["watched"].as_bool().unwrap_or(false)) {
                if let Some(next) = next_video(videos, last, a["now"].as_f64()) {
                    return json!({ "videoId": vid(next) });
                }
            }
            return json!({ "videoId": last });
        }
    }
    let first = videos.iter().find(|v| v["season"].as_i64().unwrap_or(0) > 0).unwrap_or(&videos[0]);
    json!({ "videoId": vid(first) })
}

#[cfg(test)]
mod play_target_tests {
    use super::{next_video, play_target};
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

    #[test]
    fn next_only_once_it_is_out() {
        let now = crate::foryou::parse_iso_ms("2026-12-24T00:00:00.000Z");
        let vids = json!([
            {"id": "s1", "season": 0}, {"id": "s2", "season": 0},
            {"id": "a", "season": 1, "released": "2026-12-10T00:00:00.000Z"}, {"id": "b", "season": 1, "released": "2026-12-17T00:00:00.000Z"},
            {"id": "c", "season": 2, "released": "2026-12-31T00:00:00.000Z"}, {"id": "d", "season": 2}]);
        let next = |id: &str| next_video(vids.as_array().unwrap(), id, now).and_then(|v| v["id"].as_str()).map(String::from);
        assert_eq!(next("a").as_deref(), Some("b"));
        assert_eq!(next("b"), None); // c is a week away
        assert_eq!(next("c").as_deref(), Some("d"));
        assert_eq!((next("d"), next("nope")), (None, None));
        assert_eq!((next("s1").as_deref(), next("s2")), (Some("s2"), None));
        // Windows lists the specials last.
        let last = json!([{"id": "a", "season": 1}, {"id": "s1", "season": 0}]);
        assert!(next_video(last.as_array().unwrap(), "a", now).is_none());

        let play = |last: &str, offset: f64, watched: bool, now: Option<f64>| {
            let e = json!({"videoId": last, "offset": offset, "duration": 100, "watched": watched});
            play_target(&json!({"type": "series", "id": "tt1", "videos": vids, "full": true, "now": now, "entry": e}))["videoId"].as_str().unwrap().to_string()
        };
        assert_eq!(play("b", 95.0, true, now), "b");
        assert_eq!(play("b", 0.0, true, now), "b");
        // A week later the show goes on.
        assert_eq!(play("b", 0.0, true, now.map(|n| n + 8.0 * 86_400_000.0)), "c");
        assert_eq!(play("a", 0.0, false, now), "a");
        assert_eq!(play("a", 40.0, true, now), "a");
    }
}
