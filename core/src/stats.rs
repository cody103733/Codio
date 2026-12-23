//! Your stats (Library > Your stats): what each device puts in the account, and the totals the stats page shows
//! from every device's share. The apps count on the device (watch time per title, plays per song) and sync the
//! slots; the account format is the same on every app:
//!
//! slot = {kind, at, since?, watch: {year: {id: [ms, type, name, poster]}}, listen: {year: {s, p, songs: {key:
//! [count, track]}, artists: {key: [count, name]}}}}

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

/// How much of each year one device puts in the account.
const SYNC_TITLES: usize = 400;
const SYNC_SONGS: usize = 150;
const SYNC_ARTISTS: usize = 100;
/// Titles watched for less than a minute in total aren't listed.
const MIN_MS: f64 = 60_000.0;

fn num(v: &Value) -> f64 {
    v.as_f64().or_else(|| v.as_str().and_then(|s| s.trim().parse().ok())).unwrap_or(0.0)
}

fn obj(v: &Value) -> Option<&Map<String, Value>> {
    v.as_object()
}

/// The keys of `o`, the biggest `score` first (ties keep their order).
fn top<'a>(o: &'a Map<String, Value>, score: impl Fn(&Value) -> f64, n: usize) -> Vec<&'a String> {
    let mut keys: Vec<&String> = o.keys().collect();
    keys.sort_by(|a, b| score(&o[*b]).partial_cmp(&score(&o[*a])).unwrap_or(std::cmp::Ordering::Equal));
    keys.truncate(n);
    keys
}

/// This device's slot for the account, from its own counts: `watch` = {since?, years: {year: {id: [ms, type, name,
/// poster]}}}, `listen` = {year: {seconds, plays, songs: {key: {track, count}}, artists: {key: {name, count}}}}.
pub fn slot(watch: &Value, listen: &Value, kind: &str, at: f64) -> Value {
    let mut w = Map::new();
    if let Some(years) = obj(&watch["years"]) {
        for (y, titles) in years {
            let Some(titles) = obj(titles) else { continue };
            let keep: Map<String, Value> =
                top(titles, |e| num(&e[0]), SYNC_TITLES).into_iter().map(|id| (id.clone(), titles[id].clone())).collect();
            w.insert(y.clone(), Value::Object(keep));
        }
    }
    let mut l = Map::new();
    if let Some(years) = obj(listen) {
        for (y, v) in years {
            if !v.is_object() {
                continue;
            }
            let mut songs = Map::new();
            if let Some(s) = obj(&v["songs"]) {
                for k in top(s, |e| num(&e["count"]), SYNC_SONGS) {
                    songs.insert(k.clone(), json!([num(&s[k]["count"]) as i64, s[k]["track"]]));
                }
            }
            let mut artists = Map::new();
            if let Some(a) = obj(&v["artists"]) {
                for k in top(a, |e| num(&e["count"]), SYNC_ARTISTS) {
                    artists.insert(k.clone(), json!([num(&a[k]["count"]) as i64, a[k]["name"]]));
                }
            }
            l.insert(y.clone(), json!({"s": num(&v["seconds"]).round() as i64, "p": num(&v["plays"]) as i64, "songs": songs, "artists": artists}));
        }
    }
    let mut out = json!({"kind": kind, "at": at, "watch": w, "listen": l});
    if watch["since"].is_number() {
        out["since"] = watch["since"].clone();
    }
    out
}

/// A library title, as much as the stats page needs.
#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default)]
pub struct Title {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub name: String,
    pub poster: Option<String>,
    /// The library's own running total of watching (ms).
    #[serde(skip_serializing)]
    pub overall: f64,
    /// Watched in the chosen year, or all time (ms).
    #[serde(skip_deserializing)]
    pub ms: f64,
    /// Whether it is in the library (else name and poster come from the counts).
    #[serde(skip_deserializing)]
    pub known: bool,
}

#[derive(Serialize, Default)]
pub struct Watch {
    pub ms: f64,
    /// All time only: what the library had before Codio counted (its running totals, less Codio's own).
    pub before: f64,
    /// When Codio started counting on the first of the profile's devices (ms), 0 when nothing yet.
    pub since: f64,
    pub shows: Vec<Title>,
    pub movies: Vec<Title>,
}

fn year_fits(year: i64, key: &str) -> bool {
    year <= 0 || key == year.to_string()
}

/// Watching totals from every device's slot; year 0 = all time.
pub fn watch(slots: &[Value], library: &[Title], year: i64) -> Watch {
    let mut out = Watch::default();
    let mut ms: Vec<(String, f64, Value)> = Vec::new();
    let mut at: std::collections::HashMap<String, usize> = Default::default();
    for slot in slots {
        let since = num(&slot["since"]);
        if since > 0.0 && (out.since == 0.0 || since < out.since) {
            out.since = since;
        }
        let Some(w) = obj(&slot["watch"]) else { continue };
        for (y, titles) in w {
            if !year_fits(year, y) {
                continue;
            }
            for (id, e) in obj(titles).into_iter().flatten() {
                if !e.is_array() {
                    continue;
                }
                let i = *at.entry(id.clone()).or_insert_with(|| {
                    ms.push((id.clone(), 0.0, Value::Null));
                    ms.len() - 1
                });
                ms[i].1 += num(&e[0]);
                ms[i].2 = e.clone();
            }
        }
    }
    let by_id: std::collections::HashMap<&str, &Title> = library.iter().map(|t| (t.id.as_str(), t)).collect();
    for (id, t, e) in &ms {
        if *t < MIN_MS {
            continue;
        }
        let mut title = match by_id.get(id.as_str()) {
            Some(lib) => Title { known: true, ..(*lib).clone() },
            None => Title {
                id: id.clone(),
                kind: e[1].as_str().unwrap_or("movie").into(),
                name: e[2].as_str().unwrap_or("").into(),
                poster: e[3].as_str().map(String::from),
                ..Default::default()
            },
        };
        if title.kind.is_empty() {
            title.kind = e[1].as_str().unwrap_or("movie").into();
        }
        title.ms = *t;
        match title.kind.as_str() {
            "series" => out.shows.push(title),
            "movie" => out.movies.push(title),
            _ => continue,
        }
        out.ms += t;
    }
    if year <= 0 {
        for e in library.iter().filter(|e| (e.kind == "movie" || e.kind == "series") && e.overall > 0.0) {
            let counted = at.get(&e.id).map(|&i| ms[i].1).unwrap_or(0.0);
            out.before += (e.overall - counted).max(0.0);
        }
    }
    let by_time = |a: &Title, b: &Title| b.ms.partial_cmp(&a.ms).unwrap_or(std::cmp::Ordering::Equal);
    out.shows.sort_by(by_time);
    out.movies.sort_by(by_time);
    out
}

#[derive(Serialize, Default)]
pub struct Listen {
    pub seconds: f64,
    pub plays: i64,
    /// [{key, track, count}], the most played first.
    pub songs: Vec<Value>,
    /// [{key, name, count}], the most played first.
    pub artists: Vec<Value>,
}

/// Listening totals from every device's slot; year 0 = all years.
pub fn listen(slots: &[Value], year: i64) -> Listen {
    let mut out = Listen::default();
    let mut songs: Vec<(String, Value, i64)> = Vec::new();
    let mut artists: Vec<(String, String, i64)> = Vec::new();
    for slot in slots {
        let Some(l) = obj(&slot["listen"]) else { continue };
        for (k, y) in l {
            if !year_fits(year, k) || !y.is_object() {
                continue;
            }
            out.plays += num(&y["p"]) as i64;
            out.seconds += num(&y["s"]);
            for (sk, v) in obj(&y["songs"]).into_iter().flatten() {
                if !v.is_array() || !v[1].is_object() {
                    continue;
                }
                match songs.iter_mut().find(|s| s.0 == *sk) {
                    Some(s) => s.2 += num(&v[0]) as i64,
                    None => songs.push((sk.clone(), v[1].clone(), num(&v[0]) as i64)),
                }
            }
            for (ak, v) in obj(&y["artists"]).into_iter().flatten() {
                if !v.is_array() {
                    continue;
                }
                match artists.iter_mut().find(|a| a.0 == *ak) {
                    Some(a) => a.2 += num(&v[0]) as i64,
                    None => artists.push((ak.clone(), v[1].as_str().unwrap_or(ak).to_string(), num(&v[0]) as i64)),
                }
            }
        }
    }
    songs.sort_by(|a, b| b.2.cmp(&a.2));
    artists.sort_by(|a, b| b.2.cmp(&a.2));
    out.songs = songs.into_iter().map(|(key, track, count)| json!({"key": key, "track": track, "count": count})).collect();
    out.artists = artists.into_iter().map(|(key, name, count)| json!({"key": key, "name": name, "count": count})).collect();
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slot_keeps_the_top() {
        let watch = json!({"since": 5, "years": {"2026": {"tt1": [1000, "movie", "A", null], "tt2": [9000, "series", "B", "p.jpg"]}}});
        let listen = json!({"2026": {"seconds": 99.6, "plays": 3, "songs": {"a|x": {"track": {"title": "x"}, "count": 2}},
                                     "artists": {"a": {"name": "A", "count": 3}}}});
        let s = slot(&watch, &listen, "tv", 7.0);
        assert_eq!(s["since"], 5);
        assert_eq!(s["watch"]["2026"]["tt2"][0], 9000);
        assert_eq!(s["listen"]["2026"], json!({"s": 100, "p": 3, "songs": {"a|x": [2, {"title": "x"}]}, "artists": {"a": [3, "A"]}}));
    }

    #[test]
    fn totals_from_every_device() {
        let a = json!({"since": 200, "watch": {"2025": {"tt1": [50000, "movie", "Old", null]}, "2026": {"tt2": [3_600_000, "series", "Show", null]}},
                       "listen": {"2026": {"s": 60, "p": 2, "songs": {"k": [2, {"title": "Song"}]}, "artists": {"a": [2, "Art"]}}}});
        let b = json!({"since": 100, "watch": {"2025": {"tt1": [20000, "movie", "Old", null]}},
                       "listen": {"2025": {"s": 30, "p": 1, "songs": {"k": [1, {"title": "Song"}]}, "artists": {"a": [1, "Art"]}}}});
        let lib = vec![Title { id: "tt2".into(), kind: "series".into(), name: "Show (library)".into(), overall: 5_000_000.0, ..Default::default() }];
        let all = watch(&[a.clone(), b.clone()], &lib, 0);
        assert_eq!(all.since, 100.0);
        assert_eq!(all.shows[0].name, "Show (library)");
        assert!(all.shows[0].known);
        assert_eq!(all.movies[0].ms, 70000.0);
        assert_eq!(all.before, 1_400_000.0);
        let y = watch(&[a.clone(), b.clone()], &lib, 2025);
        assert_eq!((y.movies.len(), y.shows.len(), y.before), (1, 0, 0.0));
        let l = listen(&[a, b], 0);
        assert_eq!((l.plays, l.seconds), (3, 90.0));
        assert_eq!(l.songs[0]["count"], 3);
        assert_eq!(l.artists[0], json!({"key": "a", "name": "Art", "count": 3}));
    }
}
