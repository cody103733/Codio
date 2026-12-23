//! New episode alerts (DESIGN.md "New episode alerts"): which shows to follow, which addon catalogs to ask
//! ("lastVideosIds", Cinemeta answers it), what to keep from their answers, and which shows get a "New episode"
//! mark. The apps do the fetching and keep the state; every time and date here is in milliseconds since 1970.

use crate::foryou::parse_iso_ms;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::HashSet;

const DAY: f64 = 864e5;
/// An episode counts as new for this long after it came out.
pub const FRESH: f64 = 30.0 * DAY;
/// Shows watched within this long are followed (Library shows always are).
const WATCHING: f64 = 180.0 * DAY;
const MAX_SHOWS: usize = 50;

/// A library entry, as much of it as this needs.
#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Entry {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub name: String,
    pub poster: Option<String>,
    pub last_watched: Option<String>,
    pub mtime: Option<String>,
    pub removed: bool,
    pub temp: bool,
}

/// A followed show: `since` = new means out after this (last watched, or added to the Library).
#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default)]
pub struct Watch {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub poster: Option<String>,
    pub since: f64,
}

/// A catalog that answers lastVideosIds, with how many ids one request may carry.
#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default)]
pub struct Source {
    pub base: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub id: String,
    pub limit: usize,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub prefixes: Vec<String>,
}

/// An installed addon: its base URL (without /manifest.json) and manifest.
#[derive(Deserialize, Default)]
#[serde(default)]
pub struct Addon {
    pub base: String,
    pub manifest: Value,
}

#[derive(Serialize)]
pub struct Follow {
    pub watch: Vec<Watch>,
    pub sources: Vec<Source>,
    /// Changes when the followed shows or the catalogs change: ask again then.
    pub sig: String,
}

fn ms(s: &Option<String>) -> f64 {
    s.as_deref().and_then(parse_iso_ms).unwrap_or(0.0)
}

/// How many ids one request may carry, when the catalog answers lastVideosIds; 0 when it doesn't.
fn last_videos_limit(cat: &Value) -> usize {
    if let Some(extra) = cat["extra"].as_array() {
        if let Some(e) = extra.iter().find(|e| e["name"] == "lastVideosIds") {
            return e["optionsLimit"].as_i64().unwrap_or(1).clamp(1, 100) as usize;
        }
    }
    let supported = cat["extraSupported"].as_array().map(|a| a.iter().any(|x| x == "lastVideosIds")).unwrap_or(false);
    supported as usize
}

/// The shows to follow (series watched in the last six months, or in the Library; the most recent first, at most
/// 50) and the catalogs to ask.
pub fn follow(library: &[Entry], addons: &[Addon], now: f64) -> Follow {
    let mut shows: Vec<&Entry> = library
        .iter()
        .filter(|e| e.kind == "series" && (!e.removed || e.temp))
        .filter(|e| {
            let watched = ms(&e.last_watched);
            if watched > 0.0 {
                watched >= now - WATCHING
            } else {
                !e.temp
            }
        })
        .collect();
    let recent = |e: &Entry| e.last_watched.clone().or_else(|| e.mtime.clone()).unwrap_or_default();
    shows.sort_by(|a, b| recent(b).cmp(&recent(a)));
    shows.truncate(MAX_SHOWS);
    let watch: Vec<Watch> = shows
        .iter()
        .map(|e| {
            let watched = ms(&e.last_watched);
            Watch {
                id: e.id.clone(),
                kind: e.kind.clone(),
                name: e.name.clone(),
                poster: e.poster.clone().filter(|p| !p.is_empty()),
                since: if watched > 0.0 { watched } else if e.temp { 0.0 } else { ms(&e.mtime) },
            }
        })
        .collect();
    let mut sources = Vec::new();
    for a in addons {
        let prefixes: Vec<String> =
            a.manifest["idPrefixes"].as_array().map(|p| p.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
        for cat in a.manifest["catalogs"].as_array().map(Vec::as_slice).unwrap_or(&[]) {
            let limit = last_videos_limit(cat);
            let (Some(kind), Some(id)) = (cat["type"].as_str(), cat["id"].as_str()) else { continue };
            if limit == 0 {
                continue;
            }
            sources.push(Source { base: a.base.clone(), kind: kind.into(), id: id.into(), limit, prefixes: prefixes.clone() });
        }
    }
    let ids: Vec<&str> = watch.iter().map(|w| w.id.as_str()).collect();
    let cats: Vec<String> = sources.iter().map(|s| format!("{}{}", s.base, s.id)).collect();
    let sig = format!("{}|{}", ids.join(","), cats.join(","));
    Follow { watch, sources, sig }
}

/// encodeURIComponent-style: letters, digits and -._~ stay, the rest is %XX of the UTF-8 bytes.
pub fn enc(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// The requests for one catalog, leaving out shows already `found` by an earlier one.
pub fn requests(watch: &[Watch], source: &Source, found: &[String]) -> Vec<String> {
    let found: HashSet<&str> = found.iter().map(String::as_str).collect();
    let mut ids: Vec<&str> = watch
        .iter()
        .filter(|w| !found.contains(w.id.as_str()) && w.kind == source.kind)
        .filter(|w| source.prefixes.is_empty() || source.prefixes.iter().any(|p| w.id.starts_with(p.as_str())))
        .map(|w| w.id.as_str())
        .collect();
    let limit = source.limit.max(1);
    // An addon that takes one id at a time is only asked about the ten most recent shows.
    if limit < 5 {
        ids.truncate(10);
    }
    ids.chunks(limit)
        .map(|chunk| format!("{}/catalog/{}/{}/lastVideosIds={}.json", source.base, enc(&source.kind), enc(&source.id), enc(&chunk.join(","))))
        .collect()
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default)]
pub struct Episode {
    pub id: String,
    pub season: i64,
    pub episode: i64,
    pub title: String,
    pub released: f64,
}

fn int(v: &Value) -> Option<i64> {
    v.as_i64().or_else(|| v.as_f64().map(|f| f as i64)).or_else(|| v.as_str().and_then(|s| s.trim().parse().ok()))
}

fn s(v: &Value) -> Option<&str> {
    v.as_str().filter(|x| !x.is_empty())
}

/// What to keep from one catalog answer: per show id, the episodes that could still be news (no specials, nothing
/// older than a month, nothing unaired).
pub fn keep(answer: &Value, now: f64) -> Map<String, Value> {
    let mut out = Map::new();
    let metas = answer["metasDetailed"].as_array().or(answer["metas"].as_array());
    for m in metas.map(Vec::as_slice).unwrap_or(&[]) {
        let Some(id) = s(&m["id"]).or(s(&m["_id"])) else { continue };
        let mut eps = Vec::new();
        for v in m["videos"].as_array().map(Vec::as_slice).unwrap_or(&[]) {
            let released = v["released"].as_str().and_then(parse_iso_ms).unwrap_or(0.0);
            let season = int(&v["season"]).unwrap_or(0);
            if season <= 0 || released <= 0.0 || released > now || released < now - FRESH {
                continue;
            }
            eps.push(Episode {
                id: s(&v["id"]).unwrap_or("").into(),
                season,
                episode: int(&v["episode"]).or(int(&v["number"])).unwrap_or(0),
                title: s(&v["title"]).or(s(&v["name"])).unwrap_or("").into(),
                released,
            });
        }
        out.insert(id.into(), serde_json::to_value(eps).unwrap_or_default());
    }
    out
}

/// The newest new episode of one show.
#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Alert {
    pub show_id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub poster: Option<String>,
    pub video_id: String,
    pub title: String,
    pub season: i64,
    pub episode: i64,
    /// How many new episodes the show has.
    pub count: usize,
    pub released: f64,
}

/// The shows with an episode out after `since` (or after their page was last opened, `seen`), newest first.
pub fn alerts(watch: &[Watch], found: &Map<String, Value>, seen: &Map<String, Value>, now: f64) -> Vec<Alert> {
    let mut out = Vec::new();
    for w in watch {
        let Some(videos) = found.get(&w.id).and_then(|v| v.as_array()) else { continue };
        let since = w.since.max(seen.get(&w.id).and_then(Value::as_f64).unwrap_or(0.0));
        if since <= 0.0 {
            continue;
        }
        let mut best: Option<Episode> = None;
        let mut count = 0;
        for v in videos {
            let e: Episode = serde_json::from_value(v.clone()).unwrap_or_default();
            if e.released <= since || e.released < now - FRESH || e.released > now {
                continue;
            }
            count += 1;
            if best.as_ref().map(|b| e.released >= b.released).unwrap_or(true) {
                best = Some(e);
            }
        }
        let Some(b) = best else { continue };
        out.push(Alert {
            show_id: w.id.clone(),
            kind: if w.kind.is_empty() { "series".into() } else { w.kind.clone() },
            name: w.name.clone(),
            poster: w.poster.clone(),
            video_id: b.id,
            title: b.title,
            season: b.season,
            episode: b.episode,
            count,
            released: b.released,
        });
    }
    out.sort_by(|a, b| b.released.partial_cmp(&a.released).unwrap_or(std::cmp::Ordering::Equal));
    out
}

#[derive(Serialize)]
pub struct Told {
    /// Episode id -> when it was told (old ones dropped).
    pub told: Map<String, Value>,
    /// The alerts nobody was told about yet: notify these.
    pub fresh: Vec<Alert>,
}

/// Which alerts are news (not told before), and the updated told list.
pub fn tell(alerts: &[Alert], told: &Map<String, Value>, now: f64) -> Told {
    let mut told: Map<String, Value> =
        told.iter().filter(|(_, v)| now - v.as_f64().unwrap_or(0.0) <= 3.0 * FRESH).map(|(k, v)| (k.clone(), v.clone())).collect();
    let mut fresh = Vec::new();
    for a in alerts {
        if told.contains_key(&a.video_id) {
            continue;
        }
        told.insert(a.video_id.clone(), now.into());
        fresh.push(a.clone());
    }
    Told { told, fresh }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const NOW: f64 = 1_798_761_600_000.0; // 2027-01-01

    #[test]
    fn follows_recent_and_library_shows() {
        let lib: Vec<Entry> = serde_json::from_value(json!([
            {"id":"tt1","type":"series","name":"A","lastWatched":"2026-12-20T10:00:00.000Z","temp":true},
            {"id":"tt2","type":"series","name":"B","lastWatched":"2026-01-01T10:00:00.000Z"},
            {"id":"tt3","type":"series","name":"C","mtime":"2026-12-01T00:00:00.000Z"},
            {"id":"tt4","type":"series","name":"D","temp":true,"mtime":"2026-12-25T00:00:00.000Z"},
            {"id":"tt5","type":"movie","name":"E","lastWatched":"2026-12-29T10:00:00.000Z"},
            {"id":"tt6","type":"series","name":"F","removed":true,"lastWatched":"2026-12-29T10:00:00.000Z"}
        ]))
        .unwrap();
        let addons: Vec<Addon> = serde_json::from_value(json!([
            {"base":"https://cinemeta","manifest":{"idPrefixes":["tt"],"catalogs":[
                {"type":"series","id":"last-videos","extra":[{"name":"lastVideosIds","optionsLimit":100}]},
                {"type":"movie","id":"top"}]}},
            {"base":"https://old","manifest":{"catalogs":[{"type":"series","id":"x","extraSupported":["lastVideosIds"]}]}}
        ]))
        .unwrap();
        let f = follow(&lib, &addons, NOW);
        assert_eq!(f.watch.iter().map(|w| w.id.as_str()).collect::<Vec<_>>(), ["tt1", "tt3"]);
        assert_eq!(f.watch[1].since, parse_iso_ms("2026-12-01T00:00:00.000Z").unwrap());
        assert_eq!(f.sources.len(), 2);
        assert_eq!(f.sources[0].limit, 100);
        assert_eq!(f.sources[1].limit, 1);
        assert_eq!(f.sig, "tt1,tt3|https://cinemetalast-videos,https://oldx");

        let r = requests(&f.watch, &f.sources[0], &[]);
        assert_eq!(r, ["https://cinemeta/catalog/series/last-videos/lastVideosIds=tt1%2Ctt3.json"]);
        assert_eq!(requests(&f.watch, &f.sources[1], &["tt1".into()]), ["https://old/catalog/series/x/lastVideosIds=tt3.json"]);
    }

    #[test]
    fn alerts_and_telling() {
        let answer = json!({"metasDetailed":[{"id":"tt1","videos":[
            {"id":"tt1:2:1","season":2,"episode":1,"name":"One","released":"2026-12-24T00:00:00.000Z"},
            {"id":"tt1:2:2","season":2,"episode":2,"title":"Two","released":"2026-12-31T00:00:00.000Z"},
            {"id":"tt1:2:3","season":2,"episode":3,"released":"2027-01-07T00:00:00.000Z"},
            {"id":"tt1:0:1","season":0,"episode":1,"released":"2026-12-30T00:00:00.000Z"},
            {"id":"tt1:1:1","season":1,"episode":1,"released":"2025-12-30T00:00:00.000Z"}]}]});
        let found = keep(&answer, NOW);
        assert_eq!(found["tt1"].as_array().unwrap().len(), 2);
        let watch = vec![Watch { id: "tt1".into(), kind: "series".into(), name: "A".into(), poster: None, since: parse_iso_ms("2026-12-20").unwrap() }];
        let a = alerts(&watch, &found, &Map::new(), NOW);
        assert_eq!(a.len(), 1);
        assert_eq!((a[0].video_id.as_str(), a[0].count, a[0].title.as_str()), ("tt1:2:2", 2, "Two"));
        // Opened the page after the newest one: no mark.
        let mut seen = Map::new();
        seen.insert("tt1".into(), json!(NOW - DAY / 2.0));
        assert!(alerts(&watch, &found, &seen, NOW).is_empty());

        let t = tell(&a, &Map::new(), NOW);
        assert_eq!(t.fresh.len(), 1);
        let again = tell(&a, &t.told, NOW + 1000.0);
        assert!(again.fresh.is_empty());
        assert!(tell(&a, &t.told, NOW + 100.0 * DAY).fresh.len() == 1);
    }
}
