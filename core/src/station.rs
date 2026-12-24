//! What plays after a song or an artist you picked (the "station"): which found songs may still play, and in what
//! order a batch goes. The apps do the network calls (ListenBrainz, MusicBrainz) and the random draws; these are the
//! rules in between, the same on every app.

use crate::dailymix::{norm, Hidden};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

fn s(v: &Value, k: &str) -> String {
    v[k].as_str().unwrap_or("").to_string()
}

fn artist_mbid(t: &Value) -> Option<String> {
    t["artistMbid"].as_str().filter(|x| !x.is_empty()).map(String::from)
}

/// The keys one song goes by: the same song can come with another id, or with a guest in the artist's name.
pub fn keys(t: &Value) -> Vec<String> {
    let mut title = norm(&s(t, "title"));
    if title.is_empty() {
        title = s(t, "title").to_lowercase();
    }
    let artist = norm(&s(t, "artist"));
    let by = artist_mbid(t).unwrap_or_else(|| artist.clone());
    let mut k = vec![format!("{}|{}", artist, title), format!("{}|{}", by, title)];
    if let Some(m) = t["mbid"].as_str() {
        k.push(m.to_string());
    }
    k
}

/// The keys of the songs in a list (what is in the queue already counts as played).
pub fn keys_of(tracks: &[Value]) -> Vec<String> {
    let mut seen = HashSet::new();
    tracks.iter().flat_map(keys).filter(|k| seen.insert(k.clone())).collect()
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct ClaimArgs {
    pub tracks: Vec<Value>,
    pub max: usize,
    /// Keys of the songs already played or queued.
    pub used: Vec<String>,
    /// Not interested (track keys, artist ids) and the names of the hidden artists.
    pub hidden: Hidden,
    pub names: Vec<String>,
    /// Artist ids by normalised name: similar songs come with the artist's name only.
    pub ids: HashMap<String, String>,
}

/// The songs that may still play, each once, at most `max`: {picked: [index], artistMbids: [id or null per pick],
/// used: [keys added]}.
pub fn claim(a: &ClaimArgs) -> Value {
    let names: HashSet<String> = a.names.iter().map(|n| norm(n)).collect();
    let mut used: HashSet<String> = a.used.iter().cloned().collect();
    let (mut picked, mut mbids, mut added) = (vec![], vec![], vec![]);
    for (i, x) in a.tracks.iter().enumerate() {
        if picked.len() >= a.max {
            break;
        }
        let name = norm(&s(x, "artist"));
        let mut t = x.clone();
        if artist_mbid(&t).is_none() {
            if let Some(id) = a.ids.get(&name) {
                t["artistMbid"] = json!(id);
            }
        }
        if s(&t, "title").is_empty() || a.hidden.hides(&t) || names.contains(&name) {
            continue;
        }
        let k = keys(&t);
        if k.iter().any(|k| used.contains(k)) {
            continue;
        }
        for key in k {
            if used.insert(key.clone()) {
                added.push(key);
            }
        }
        picked.push(i);
        mbids.push(artist_mbid(&t));
    }
    json!({ "picked": picked, "artistMbids": mbids, "used": added })
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct WeaveArgs {
    /// Similar songs, songs by similar artists, and (up to 2) more by the artist it started from.
    pub similar: Vec<Value>,
    pub others: Vec<Value>,
    pub more: Vec<Value>,
    pub batch: usize,
}

/// One batch in order: a similar song, a song by a similar artist, and so on; the same artist again halfway and at
/// the end; then the same artist spread out. Answer: [[list, index]] with list 0 similar, 1 others, 2 more.
pub fn weave(a: &WeaveArgs) -> Value {
    let batch = if a.batch == 0 { 20 } else { a.batch };
    let (mut si, mut oi, mut mi) = (0, 0, 0);
    let mut out: Vec<(usize, usize)> = vec![];
    while out.len() < batch && (si < a.similar.len() || oi < a.others.len()) {
        if si < a.similar.len() {
            out.push((0, si));
            si += 1;
        }
        if oi < a.others.len() {
            out.push((1, oi));
            oi += 1;
        }
        if out.len() >= 8 && a.more.len() - mi == 2 {
            out.push((2, mi));
            mi += 1;
        }
    }
    while mi < a.more.len() {
        out.push((2, mi));
        mi += 1;
    }
    let artist = |p: &(usize, usize)| {
        let l = match p.0 {
            0 => &a.similar,
            1 => &a.others,
            _ => &a.more,
        };
        norm(&s(&l[p.1], "artist"))
    };
    for i in 1..out.len() {
        if artist(&out[i]) != artist(&out[i - 1]) {
            continue;
        }
        let here = artist(&out[i]);
        if let Some(j) = (i + 1..out.len()).find(|&j| artist(&out[j]) != here) {
            out.swap(i, j);
        }
    }
    json!(out.iter().map(|p| json!([p.0, p.1])).collect::<Vec<_>>())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t(title: &str, artist: &str) -> Value {
        json!({"addon": "a", "id": title, "title": title, "artist": artist})
    }

    #[test]
    fn claims_each_song_once() {
        let a = ClaimArgs {
            tracks: vec![t("One", "X"), t("One (Live)", "X"), t("Two", "Hidden"), t("", "X"), t("Three", "Z"), t("Four", "Z")],
            max: 2,
            names: vec!["hidden".into()],
            ids: [("z".to_string(), "zid".to_string())].into_iter().collect(),
            ..Default::default()
        };
        let r = claim(&a);
        assert_eq!(r["picked"], json!([0, 4]));
        assert_eq!(r["artistMbids"], json!([null, "zid"]));
        assert!(r["used"].as_array().unwrap().contains(&json!("zid|three")));
        let again = ClaimArgs { used: serde_json::from_value(r["used"].clone()).unwrap(), max: 5, ..a };
        assert_eq!(claim(&again)["picked"], json!([5]));
    }

    #[test]
    fn weaves_and_spreads() {
        let a = WeaveArgs {
            similar: (0..6).map(|i| t(&format!("s{}", i), "A")).collect(),
            others: (0..6).map(|i| t(&format!("o{}", i), &format!("B{}", i))).collect(),
            more: vec![t("m0", "C"), t("m1", "C")],
            batch: 20,
        };
        let r: Vec<Vec<usize>> = serde_json::from_value(weave(&a)).unwrap();
        assert_eq!(r.len(), 14);
        assert_eq!(r[0], vec![0, 0]);
        assert_eq!(r[1], vec![1, 0]);
        assert_eq!(r[8], vec![2, 0]);
        assert_eq!(r[13], vec![2, 1]);
    }
}
