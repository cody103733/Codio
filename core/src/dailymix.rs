//! Music's Daily mix (DESIGN.md "Daily mix"): 50 to 100 songs made for you, new every day and steady within the day.
//!
//! It blends your ListenBrainz Daily Jams, a different few songs each day from the artists you play and heart, songs
//! you hearted, two or three songs each from artists like yours, and a handful from your Weekly Exploration. No song
//! twice (the same title by the same artist counts as the same song), at most two per artist (three when the mix would
//! be short otherwise), nothing you marked Not interested, no artist twice in a row. Songs found later in the day go at
//! the end, so the mix you're in the middle of doesn't reshuffle. The apps fetch; tracks are the apps' own JSON
//! (id, title, artist, mbid, artistMbid, addon, ...), passed through as they are.

use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

const MAX: usize = 100;
const ENOUGH: usize = 50;
/// Daily Jams, artists like yours, your artists, Daily Jams, artists like yours, hearted songs, Weekly Exploration.
const ORDER: [usize; 7] = [0, 3, 1, 0, 3, 2, 4];
const TRACK_EXT: &str = "https://musicbrainz.org/doc/jspf#track";
const PLAYLIST_EXT: &str = "https://musicbrainz.org/doc/jspf#playlist";

/// The same order all day for the same salt, a new one tomorrow. `day` is the viewer's "2026-12-23".
pub fn shuffle<T: Clone>(list: &[T], day: &str, salt: &str) -> Vec<T> {
    // The day text the apps used before the core ("2026-11-23" for 23 December: the month counted from 0), so today's
    // order stays the same.
    let mut parts = day.split('-').map(|p| p.parse::<i64>().unwrap_or(0));
    let (y, m, d) = (parts.next().unwrap_or(0), parts.next().unwrap_or(1), parts.next().unwrap_or(0));
    let text = format!("{y}-{}-{d}{salt}", m - 1);
    let mut seed: u32 = 0;
    for c in text.encode_utf16() {
        seed = seed.wrapping_mul(31).wrapping_add(c as u32);
    }
    let mut copy = list.to_vec();
    for i in (1..copy.len()).rev() {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        let j = ((seed as f64 / 4294967296.0) * (i as f64 + 1.0)).floor() as usize;
        copy.swap(i, j.min(i));
    }
    copy
}

fn mbid_in(v: &Value) -> Option<String> {
    let s = match v {
        Value::String(s) => s.clone(),
        Value::Null => return None,
        other => other.to_string(),
    };
    let b = s.as_bytes();
    let hex = |c: u8| c.is_ascii_digit() || (b'a'..=b'f').contains(&c);
    let shape = [8, 4, 4, 4, 12];
    'start: for start in 0..b.len() {
        let mut at = start;
        for (k, len) in shape.iter().enumerate() {
            if at + len > b.len() || !b[at..at + len].iter().all(|&c| hex(c)) {
                continue 'start;
            }
            at += len;
            if k < 4 {
                if at >= b.len() || b[at] != b'-' {
                    continue 'start;
                }
                at += 1;
            }
        }
        return Some(s[start..at].to_string());
    }
    None
}

fn text(v: &Value) -> Option<String> {
    v.as_str().filter(|s| !s.is_empty()).map(String::from)
}

/// The newest Daily Jams and Weekly Exploration playlist ids in a ListenBrainz "createdfor" answer.
pub fn made_for_you(answer: &Value) -> Value {
    let lists: Vec<&Value> = answer["playlists"].as_array().map(|a| a.iter().map(|p| &p["playlist"]).filter(|p| p.is_object()).collect()).unwrap_or_default();
    let newest = |patch: &str| {
        lists
            .iter()
            .filter(|p| p["extension"][PLAYLIST_EXT]["additional_metadata"]["algorithm_metadata"]["source_patch"] == patch)
            .max_by(|a, b| a["date"].as_str().unwrap_or("").cmp(b["date"].as_str().unwrap_or("")))
            .and_then(|p| mbid_in(&p["identifier"]))
    };
    json!({"jams": newest("daily-jams"), "explore": newest("weekly-exploration")})
}

/// The songs of a ListenBrainz playlist answer, as tracks.
pub fn playlist_tracks(answer: &Value) -> Vec<Value> {
    let mut out = Vec::new();
    for t in answer["playlist"]["track"].as_array().map(Vec::as_slice).unwrap_or(&[]) {
        let ids: Vec<&Value> = match &t["identifier"] {
            Value::Array(a) => a.iter().collect(),
            v => vec![v],
        };
        let Some(mbid) = ids.into_iter().find_map(mbid_in) else { continue };
        let Some(title) = text(&t["title"]) else { continue };
        let meta = &t["extension"][TRACK_EXT]["additional_metadata"];
        let artist = &meta["artists"][0];
        let mut o = json!({
            "id": format!("mbid:{mbid}"),
            "mbid": mbid,
            "title": title,
            "artist": text(&t["creator"]).or_else(|| text(&artist["artist_credit_name"])).unwrap_or_default(),
        });
        if let Some(a) = text(&t["album"]) {
            o["album"] = a.into();
        }
        if let Some(d) = t["duration"].as_f64().filter(|d| *d > 0.0) {
            o["durationMs"] = json!(d as i64);
        }
        if let Some(c) = text(&meta["caa_release_mbid"]) {
            o["artworkURL"] = format!("https://coverartarchive.org/release/{c}/front-250").into();
        }
        if let Some(a) = text(&artist["artist_mbid"]) {
            o["artistMbid"] = a.into();
        }
        out.push(o);
    }
    out
}

/// Lower case, no "(Live)" or "- Remastered" tails, letters and digits only: what makes two songs the same song.
pub fn norm(s: &str) -> String {
    let lower = s.to_lowercase();
    // Brackets and what is in them.
    let mut x = String::with_capacity(lower.len());
    let mut depth = 0;
    let mut pending = String::new();
    for c in lower.chars() {
        match c {
            '(' | '[' => {
                if depth == 0 {
                    // Mirrors /\s*[([].*?[)\]]\s*/: only drop the bracket if it closes.
                    pending.clear();
                }
                depth += 1;
                pending.push(c);
            }
            ')' | ']' if depth > 0 => {
                depth = 0;
                pending.clear();
                x.push(' ');
            }
            _ if depth > 0 => pending.push(c),
            _ => x.push(c),
        }
    }
    x.push_str(&pending);
    // " - anything" at the end.
    if let Some(i) = dash_tail(&x) {
        x.truncate(i);
    }
    let mut out = String::new();
    let mut space = false;
    for c in x.chars() {
        if c.is_alphanumeric() {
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

/// Where /\s+-\s+.*$/ starts.
fn dash_tail(s: &str) -> Option<usize> {
    let b = s.as_bytes();
    for i in 0..b.len() {
        if b[i] != b'-' || i == 0 || !(b[i - 1] as char).is_whitespace() || i + 1 >= b.len() || !(b[i + 1] as char).is_whitespace() {
            continue;
        }
        let mut start = i;
        while start > 0 && (b[start - 1] as char).is_whitespace() {
            start -= 1;
        }
        return Some(start);
    }
    None
}

fn s(v: &Value, k: &str) -> String {
    v[k].as_str().unwrap_or("").to_string()
}

fn song_key(t: &Value) -> String {
    format!("{}|{}", norm(&s(t, "artist")), norm(&s(t, "title")))
}

fn artist_key(t: &Value) -> String {
    text(&t["artistMbid"]).unwrap_or_else(|| norm(&s(t, "artist")))
}

/// Not interested: track keys ("addon|id") and artist MusicBrainz ids.
#[derive(Deserialize, Default)]
#[serde(default)]
pub struct Hidden {
    pub tracks: Vec<String>,
    pub artists: Vec<String>,
}

impl Hidden {
    pub(crate) fn hides(&self, t: &Value) -> bool {
        let key = format!("{}|{}", s(t, "addon"), s(t, "id"));
        self.tracks.contains(&key) || text(&t["artistMbid"]).map(|a| self.artists.contains(&a)).unwrap_or(false)
    }
}

/// A different few of an artist's best-known songs each day (each song once, live and remastered versions folded in).
pub fn pick_top(top: &[Value], count: usize, day: &str, salt: &str) -> Vec<Value> {
    let mut seen = HashSet::new();
    let unique: Vec<Value> = top.iter().filter(|t| seen.insert(norm(&s(t, "title")))).take(8).cloned().collect();
    let mut out = shuffle(&unique, day, salt);
    out.truncate(count);
    out
}

/// A song from each group in turn, no repeats, a cap per artist, nothing hidden, no artist twice in a row.
pub fn blend(groups: &[Vec<Value>], order: &[usize], hidden: &Hidden) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    let mut songs: HashSet<String> = HashSet::new();
    let mut per_artist: HashMap<String, usize> = HashMap::new();
    for cap in 2..=3 {
        if cap == 3 && out.len() >= ENOUGH {
            break;
        }
        let mut at = vec![0; groups.len()];
        let mut left = true;
        while left && out.len() < MAX {
            left = false;
            for &i in order {
                let Some(g) = groups.get(i) else { continue };
                while at[i] < g.len() {
                    let t = &g[at[i]];
                    at[i] += 1;
                    let a = artist_key(t);
                    let mbid = text(&t["mbid"]);
                    let n = per_artist.get(&a).copied().unwrap_or(0);
                    if songs.contains(&song_key(t)) || mbid.as_ref().is_some_and(|m| songs.contains(m)) || hidden.hides(t) || n >= cap {
                        continue;
                    }
                    songs.insert(song_key(t));
                    if let Some(m) = mbid {
                        songs.insert(m);
                    }
                    per_artist.insert(a, n + 1);
                    out.push(t.clone());
                    break;
                }
                if at[i] < g.len() {
                    left = true;
                }
                if out.len() >= MAX {
                    break;
                }
            }
        }
    }
    // Spread out the same artist.
    for i in 1..out.len() {
        if artist_key(&out[i]) != artist_key(&out[i - 1]) {
            continue;
        }
        let me = artist_key(&out[i]);
        if let Some(j) = (i + 1..out.len()).find(|&j| artist_key(&out[j]) != me) {
            out.swap(i, j);
        }
    }
    out
}

/// Today's mix keeps the order it had (`saved`, today's or empty); songs new since then go at the end.
pub fn keep_today(saved: &[Value], fresh: &[Value], hidden: &Hidden) -> Vec<Value> {
    let have: HashSet<String> = saved.iter().map(song_key).collect();
    saved.iter().chain(fresh.iter().filter(|t| !have.contains(&song_key(t)))).filter(|t| !hidden.hides(t)).take(MAX).cloned().collect()
}

/// The artists like yours to take songs from: the 8 closest always, then a different 8 each day.
pub fn like_artists(similar: &[Value], day: &str) -> Vec<Value> {
    let mut out: Vec<Value> = similar.iter().take(8).cloned().collect();
    if similar.len() > 8 {
        out.extend(shuffle(&similar[8..], day, &format!("like{day}")));
    }
    out.truncate(16);
    out
}

/// An artist with its best-known songs (from MusicBrainz/ListenBrainz).
#[derive(Deserialize, Default)]
#[serde(default)]
pub struct ArtistTop {
    pub id: String,
    pub tracks: Vec<Value>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct MixArgs {
    pub day: String,
    /// Your artists (up to 8), each with its top songs.
    pub own: Vec<ArtistTop>,
    /// `like_artists`, each with its top songs.
    pub like: Vec<ArtistTop>,
    /// Your hearted songs.
    pub liked: Vec<Value>,
    pub jams: Vec<Value>,
    pub explore: Vec<Value>,
    /// Today's mix as last built (empty on a new day).
    pub saved: Vec<Value>,
    pub hidden: Hidden,
}

/// Today's mix.
pub fn mix(a: &MixArgs) -> Vec<Value> {
    let rounds = |lists: Vec<Vec<Value>>, n: usize| {
        let mut out = Vec::new();
        for r in 0..n {
            for l in &lists {
                if let Some(t) = l.get(r) {
                    out.push(t.clone());
                }
            }
        }
        out
    };
    let own = rounds(a.own.iter().take(8).map(|x| pick_top(&x.tracks, 4, &a.day, &format!("own{}", x.id))).collect(), 4);
    let like = rounds(a.like.iter().map(|x| pick_top(&x.tracks, 3, &a.day, &format!("like{}", x.id))).collect(), 3);
    let mut hearted = shuffle(&a.liked, &a.day, "liked");
    hearted.truncate(12);
    let mut explore = shuffle(&a.explore, &a.day, "explore");
    explore.truncate(15);
    let fresh = blend(&[a.jams.clone(), own, hearted, like, explore], &ORDER, &a.hidden);
    keep_today(&a.saved, &fresh, &a.hidden)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn song(artist: &str, title: &str) -> Value {
        json!({"id": format!("{artist}-{title}"), "artist": artist, "title": title})
    }

    #[test]
    fn shuffle_matches_the_old_apps() {
        // JavaScript: dayShuffle([0..9], 'x') on 23 Dec 2026 (text "2026-11-23x").
        let list: Vec<i32> = (0..10).collect();
        let a = shuffle(&list, "2026-12-23", "x");
        let mut seed: u32 = 0;
        for c in "2026-11-23x".bytes() {
            seed = seed.wrapping_mul(31).wrapping_add(c as u32);
        }
        let mut b = list.clone();
        for i in (1..b.len()).rev() {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            let j = ((seed as f64 / 4294967296.0) * (i as f64 + 1.0)).floor() as usize;
            b.swap(i, j);
        }
        assert_eq!(a, b);
        assert_ne!(a, list);
        assert_eq!(shuffle(&list, "2026-12-23", "x"), a);
        assert_ne!(shuffle(&list, "2026-12-24", "x"), a);
    }

    #[test]
    fn norm_folds_versions() {
        assert_eq!(norm("Hey Jude (Live) - Remastered 2015"), "hey jude");
        assert_eq!(norm("Café [Demo]"), "café");
        assert_eq!(norm("AC/DC"), "ac dc");
    }

    #[test]
    fn blend_rules() {
        let a = vec![song("A", "1"), song("A", "2"), song("A", "3"), song("A", "1 (Live)")];
        let b = vec![song("B", "1"), song("B", "2")];
        let hidden = Hidden { tracks: vec!["|B-2".into()], artists: vec![] };
        let out = blend(&[a, b], &[0, 1], &hidden);
        let names: Vec<String> = out.iter().map(|t| format!("{}{}", s(t, "artist"), s(t, "title"))).collect();
        // Short mix: the cap goes up to 3 per artist; no duplicates, B-2 hidden, no artist twice in a row where avoidable.
        assert_eq!(names, ["A1", "B1", "A2", "A3"]);
        let kept = keep_today(&[song("C", "x")], &out, &hidden);
        assert_eq!(kept.len(), 5);
        assert_eq!(s(&kept[0], "artist"), "C");
    }

    #[test]
    fn listenbrainz_answers() {
        let created = json!({"playlists": [
            {"playlist": {"identifier": "https://listenbrainz.org/playlist/11111111-1111-1111-1111-111111111111", "date": "2026-12-20",
                "extension": {PLAYLIST_EXT: {"additional_metadata": {"algorithm_metadata": {"source_patch": "daily-jams"}}}}}},
            {"playlist": {"identifier": "https://listenbrainz.org/playlist/22222222-2222-2222-2222-222222222222", "date": "2026-12-23",
                "extension": {PLAYLIST_EXT: {"additional_metadata": {"algorithm_metadata": {"source_patch": "daily-jams"}}}}}}]});
        assert_eq!(made_for_you(&created), json!({"jams": "22222222-2222-2222-2222-222222222222", "explore": null}));
        let pl = json!({"playlist": {"track": [{"identifier": ["https://musicbrainz.org/recording/33333333-3333-3333-3333-333333333333"],
            "title": "Song", "creator": "Band", "duration": 200000,
            "extension": {TRACK_EXT: {"additional_metadata": {"caa_release_mbid": "r1", "artists": [{"artist_mbid": "a1"}]}}}}]}});
        let t = playlist_tracks(&pl);
        assert_eq!(t[0]["id"], "mbid:33333333-3333-3333-3333-333333333333");
        assert_eq!(t[0]["artistMbid"], "a1");
        assert_eq!(t[0]["artworkURL"], "https://coverartarchive.org/release/r1/front-250");
    }
}
