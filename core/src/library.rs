//! The viewer's library, in the Stremio account's own format, so Codio and Stremio keep reading the same items:
//! adding and removing, progress while a video plays, Watched marks (per episode too) and what Continue Watching shows.
//! The rules follow stremio-core (MIT); items are kept as JSON so fields Codio doesn't know about survive a round trip.
//!
//! Times in the items are ISO strings ("2026-12-23T20:41:17.110Z"); the apps pass `now` in milliseconds. Progress
//! (timeOffset, duration, timeWatched) is in milliseconds, as in Stremio.

use crate::calendar::civil;
use crate::foryou::parse_iso_ms;
use crate::watched::{WatchedBitField, WatchedField};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::str::FromStr;

/// An episode or movie counts as watched past 70 % watched time; past 90 % of the video the next one is up.
pub const WATCHED_THRESHOLD: f64 = 0.7;
pub const CREDITS_THRESHOLD: f64 = 0.9;

/// Milliseconds since 1970 -> "2026-12-23T20:41:17.110Z".
pub fn iso(ms: f64) -> String {
    let ms = ms.max(0.0) as i64;
    let (days, rest) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    let (y, m, d) = civil(days);
    let (h, mi, s, milli) = (rest / 3_600_000, rest / 60_000 % 60, rest / 1000 % 60, rest % 1000);
    format!("{y:04}-{m:02}-{d:02}T{h:02}:{mi:02}:{s:02}.{milli:03}Z")
}

fn num(v: &Value) -> f64 {
    v.as_f64().unwrap_or(0.0)
}

fn text(v: &Value) -> Option<&str> {
    v.as_str().filter(|s| !s.is_empty())
}

/// The state with every field Stremio expects, keeping any others.
fn state_of(item: &Value) -> Map<String, Value> {
    let mut s = item["state"].as_object().cloned().unwrap_or_default();
    for k in ["timeWatched", "timeOffset", "overallTimeWatched", "timesWatched", "flaggedWatched", "duration"] {
        if !s.get(k).map(|v| v.is_number()).unwrap_or(false) {
            s.insert(k.into(), json!(0));
        }
    }
    for k in ["lastWatched", "video_id", "watched"] {
        s.entry(k).or_insert(Value::Null);
    }
    s.entry("noNotif").or_insert(json!(false));
    s
}

fn is_live(item: &Value) -> bool {
    item["behaviorHints"]["isLive"].as_bool().unwrap_or(false) || item["type"] == "tv"
}

/// A new library item for a title (a meta preview: id, type, name, poster, posterShape, behaviorHints): not in the
/// library (removed + temp) until the viewer adds it; watching it still keeps progress.
pub fn from_meta(meta: &Value, now: f64) -> Value {
    let mut item = json!({
        "_id": meta["id"], "name": meta["name"].as_str().unwrap_or(""), "type": meta["type"],
        "poster": meta["poster"].as_str().unwrap_or(""), "posterShape": meta["posterShape"].as_str().unwrap_or("poster"),
        "removed": true, "temp": true, "_ctime": iso(now), "_mtime": iso(now),
        "behaviorHints": meta["behaviorHints"].as_object().cloned().unwrap_or_default(),
    });
    let mut s = state_of(&item);
    s.insert("lastWatched".into(), json!(iso(now)));
    item["state"] = Value::Object(s);
    item
}

/// The item refreshed with the title's newest name and poster (its library state kept), or a new one.
pub fn with_meta(item: Option<&Value>, meta: &Value, now: f64) -> Value {
    match item.filter(|i| i.is_object()) {
        None => from_meta(meta, now),
        Some(i) => {
            let mut i = i.clone();
            for k in ["name", "type", "poster", "posterShape"] {
                if let Some(v) = text(&meta[k]) {
                    i[k] = json!(v);
                }
            }
            if let Some(h) = meta["behaviorHints"].as_object() {
                i["behaviorHints"] = Value::Object(h.clone());
            }
            i["state"] = Value::Object(state_of(&i));
            i
        }
    }
}

/// The video ids of a title in Stremio's watched order: by season, episode, then release date (no season first).
fn video_ids(videos: &[Value]) -> Vec<String> {
    let key = |v: &Value| {
        let n = |k: &str| v[k].as_i64().or_else(|| v["seriesInfo"][k].as_i64());
        let has = v["season"].is_number() || v["seriesInfo"]["season"].is_number();
        (
            if has { n("season").unwrap_or(i64::MIN) } else { i64::MIN },
            if has { n("episode").unwrap_or(i64::MIN) } else { i64::MIN },
            v["released"].as_str().and_then(parse_iso_ms).map(|m| m as i64).unwrap_or(i64::MIN),
        )
    };
    let mut list: Vec<&Value> = videos.iter().filter(|v| v["id"].is_string()).collect();
    list.sort_by_key(|v| key(v));
    list.iter().map(|v| v["id"].as_str().unwrap_or("").to_string()).collect()
}

/// The item's Watched marks laid over the title's videos.
pub fn bits(item: &Value, videos: &[Value]) -> WatchedBitField {
    let ids = video_ids(videos);
    match text(&item["state"]["watched"]).and_then(|w| WatchedField::from_str(w).ok()) {
        Some(field) => WatchedBitField::construct_with_videos(field, ids.clone()).unwrap_or_else(|_| WatchedBitField::construct_from_array(vec![], ids)),
        None => WatchedBitField::construct_from_array(vec![], ids),
    }
}

/// Which of the title's videos are marked watched.
pub fn watched_ids(item: &Value, videos: &[Value]) -> Vec<String> {
    let b = bits(item, videos);
    video_ids(videos).into_iter().filter(|id| b.get_video(id)).collect()
}

/// A moment of playback: {item (or null), meta, videos (the title's, for the Watched mark), videoId, time, duration
/// (ms), paused, now} -> {item, watched: crossed the Watched line just now}.
pub fn progress(a: &Value) -> Value {
    let now = num(&a["now"]);
    let mut item = with_meta(a.get("item"), &a["meta"], now);
    let live = is_live(&item);
    let video_id = if live { item["_id"].as_str().unwrap_or("").to_string() } else { a["videoId"].as_str().unwrap_or("").to_string() };
    // A show's own id is not an episode: Play pressed before the episodes had loaded once saved some other video over
    // the show's spot. Refused when the episode list doesn't have that id, or, when there is no list (details that
    // failed to load), when the saved spot is one of the show's episodes ("tt1:2:13"). Shows that really use their
    // own id as the video (their list has it, or their spot already is it) still save.
    if !live && item["type"] == "series" && item["_id"].as_str() == Some(video_id.as_str()) {
        let refused = match a["videos"].as_array().filter(|v| !v.is_empty()) {
            Some(videos) => !videos.iter().any(|v| v["id"].as_str() == Some(video_id.as_str())),
            None => item["state"]["video_id"].as_str().is_some_and(|spot| spot.starts_with(&format!("{video_id}:"))),
        };
        if refused {
            // No item: every app saves nothing then (and nothing reaches libraryStopped).
            return json!({ "item": null, "watched": false, "refused": true });
        }
    }
    let (time, duration) = (num(&a["time"]).max(0.0).round(), num(&a["duration"]).max(0.0).round());
    let mut s = state_of(&item);
    s.insert("lastWatched".into(), json!(iso(now)));
    let n = |s: &Map<String, Value>, k: &str| num(&s[k]);
    if s["video_id"].as_str() != Some(video_id.as_str()) {
        s.insert("video_id".into(), json!(video_id));
        // The spot belonged to the other episode.
        s.insert("timeOffset".into(), json!(0));
        let overall = n(&s, "overallTimeWatched") + n(&s, "timeWatched");
        s.insert("overallTimeWatched".into(), json!(overall as u64));
        s.insert("timeWatched".into(), json!(0));
        s.insert("flaggedWatched".into(), json!(0));
    } else {
        let more = (time - n(&s, "timeOffset")).max(0.0);
        s.insert("timeWatched".into(), json!((n(&s, "timeWatched") + more) as u64));
        s.insert("overallTimeWatched".into(), json!((n(&s, "overallTimeWatched") + more) as u64));
    }
    // A jump forward is time not watched; Seek moves the spot for jumps.
    if time > n(&s, "timeOffset") {
        s.insert("timeOffset".into(), json!(time as u64));
        s.insert("duration".into(), json!(duration as u64));
    }
    let mut watched = false;
    if !live && n(&s, "flaggedWatched") == 0.0 && n(&s, "duration") > 0.0 && n(&s, "timeWatched") > n(&s, "duration") * WATCHED_THRESHOLD {
        watched = true;
        s.insert("flaggedWatched".into(), json!(1));
        s.insert("timesWatched".into(), json!(n(&s, "timesWatched") as u64 + 1));
        if let Some(videos) = a["videos"].as_array().filter(|v| !v.is_empty()) {
            let tmp = json!({ "state": { "watched": s["watched"] } });
            let mut b = bits(&tmp, videos);
            b.set_video(&video_id, true);
            s.insert("watched".into(), json!(b.to_string()));
        }
    }
    let times_watched = n(&s, "timesWatched");
    item["state"] = Value::Object(s);
    if item["temp"].as_bool().unwrap_or(false) && times_watched == 0.0 {
        item["removed"] = json!(true);
    }
    if item["removed"].as_bool().unwrap_or(false) {
        item["temp"] = json!(true);
    }
    json!({ "item": item, "watched": watched })
}

/// The viewer moved the spot: {item, time, duration, now} -> item (jumps don't count as watched time).
pub fn seek(a: &Value) -> Value {
    let mut item = a["item"].clone();
    let mut s = state_of(&item);
    s.insert("lastWatched".into(), json!(iso(num(&a["now"]))));
    s.insert("timeOffset".into(), json!(num(&a["time"]).max(0.0).round() as u64));
    s.insert("duration".into(), json!(num(&a["duration"]).max(0.0).round() as u64));
    item["state"] = Value::Object(s);
    item
}

/// Playback stopped (left the player or the video ended): {item, nextVideoId (or null), progressed, failed} -> item.
/// Past 90 % the title starts over, at the next episode when there is one.
pub fn stopped(a: &Value) -> Value {
    let mut item = a["item"].clone();
    let mut s = state_of(&item);
    if is_live(&item) {
        s.insert("timeOffset".into(), json!(0));
        s.insert("video_id".into(), item["_id"].clone());
    } else if a["progressed"].as_bool().unwrap_or(false) && !a["failed"].as_bool().unwrap_or(false) && num(&s["duration"]) > 0.0 && num(&s["timeOffset"]) > num(&s["duration"]) * CREDITS_THRESHOLD {
        s.insert("timeOffset".into(), json!(0));
        if let Some(next) = text(&a["nextVideoId"]) {
            advance(&mut s, next);
        }
    }
    item["state"] = Value::Object(s);
    item
}

fn advance(s: &mut Map<String, Value>, video_id: &str) {
    s.insert("video_id".into(), json!(video_id));
    let overall = num(&s["overallTimeWatched"]) + num(&s["timeWatched"]);
    s.insert("overallTimeWatched".into(), json!(overall as u64));
    s.insert("timeWatched".into(), json!(0));
    s.insert("flaggedWatched".into(), json!(0));
    s.insert("timeOffset".into(), json!(1));
}

/// Add to library: {item (or null), meta, now} -> item.
pub fn add(a: &Value) -> Value {
    let mut item = with_meta(a.get("item"), &a["meta"], num(&a["now"]));
    item["removed"] = json!(false);
    item["temp"] = json!(false);
    item
}

/// Remove from library: item -> item (kept, so progress and Watched marks stay).
pub fn remove(item: &Value) -> Value {
    let mut item = item.clone();
    item["removed"] = json!(true);
    item["temp"] = json!(false);
    item["state"] = Value::Object(state_of(&item));
    item
}

/// Off Continue Watching: item -> item.
pub fn rewind(item: &Value) -> Value {
    let mut item = item.clone();
    let live = is_live(&item);
    let mut s = state_of(&item);
    s.insert("timeOffset".into(), json!(0));
    if live {
        s.insert("lastWatched".into(), Value::Null);
    }
    item["state"] = Value::Object(s);
    item
}

/// Watched / not watched for a whole title: {item (or null), meta, watched, now} -> item (null when there is nothing
/// to unmark).
pub fn mark(a: &Value) -> Value {
    let now = num(&a["now"]);
    let watched = a["watched"].as_bool().unwrap_or(true);
    let mut item = match a.get("item").filter(|i| i.is_object()) {
        Some(i) => i.clone(),
        None if watched => from_meta(&a["meta"], now),
        None => return Value::Null,
    };
    let mut s = state_of(&item);
    if watched {
        s.insert("timesWatched".into(), json!(num(&s["timesWatched"]) as u64 + 1));
        s.insert("lastWatched".into(), json!(iso(now)));
        s.insert("timeOffset".into(), json!(0));
    } else {
        s.insert("timesWatched".into(), json!(0));
    }
    item["state"] = Value::Object(s);
    item
}

/// Watched / not watched for episodes: {item (or null), meta, videos (all of the title's), ids (the ones to mark),
/// watched, now} -> item. Marking the episode it would resume moves Resume on to the next unwatched one.
pub fn mark_videos(a: &Value) -> Value {
    let now = num(&a["now"]);
    let watched = a["watched"].as_bool().unwrap_or(true);
    let videos = a["videos"].as_array().cloned().unwrap_or_default();
    let ids: Vec<String> = a["ids"].as_array().map(|l| l.iter().filter_map(|v| v.as_str().map(String::from)).collect()).unwrap_or_default();
    let mut item = with_meta(a.get("item"), &a["meta"], now);
    let mut b = bits(&item, &videos);
    for id in &ids {
        b.set_video(id, watched);
    }
    let mut s = state_of(&item);
    s.insert("watched".into(), json!(b.to_string()));
    if watched {
        // The newest release date among them, if later than the last watch (Stremio does the same).
        let released = videos
            .iter()
            .filter(|v| v["id"].as_str().map(|i| ids.iter().any(|x| x == i)).unwrap_or(false))
            .filter_map(|v| v["released"].as_str().and_then(parse_iso_ms))
            .fold(None, |m: Option<f64>, r| Some(m.map_or(r, |m| m.max(r))));
        let last = text(&s["lastWatched"]).and_then(parse_iso_ms);
        match (last, released) {
            (Some(l), Some(r)) if l < r => {
                s.insert("lastWatched".into(), json!(iso(r)));
            }
            (None, Some(r)) => {
                s.insert("lastWatched".into(), json!(iso(r)));
            }
            _ => {}
        }
        // Resume skips past what is now watched.
        if let Some(current) = text(&s["video_id"]).map(String::from) {
            if ids.contains(&current) && !is_live(&item) {
                let order = video_ids(&videos);
                if let Some(pos) = order.iter().position(|v| *v == current) {
                    match order[pos + 1..].iter().find(|v| !b.get_video(v)) {
                        Some(next) => advance(&mut s, next),
                        None => {
                            s.insert("timeOffset".into(), json!(0));
                        }
                    }
                }
            }
        }
    }
    item["state"] = Value::Object(s);
    item
}

/// Save an item: its _mtime moves to now unless nothing changed. {item, before (or null), now} -> {item, changed}.
pub fn touch(a: &Value) -> Value {
    let mut item = a["item"].clone();
    let strip = |v: &Value| {
        let mut v = v.clone();
        if let Some(o) = v.as_object_mut() {
            o.remove("_mtime");
        }
        v
    };
    let changed = !a["before"].is_object() || strip(&item) != strip(&a["before"]);
    if changed {
        item["_mtime"] = json!(iso(num(&a["now"])));
    }
    json!({ "item": item, "changed": changed })
}

/// Continue Watching: items with a spot to resume (in the library, or watched without adding), newest first.
pub fn continue_watching(items: &[Value]) -> Vec<Value> {
    let mut list: Vec<&Value> = items
        .iter()
        .filter(|i| i["type"] != "other")
        .filter(|i| !i["removed"].as_bool().unwrap_or(false) || i["temp"].as_bool().unwrap_or(false))
        .filter(|i| num(&i["state"]["timeOffset"]) > 0.0)
        .collect();
    let last = |i: &Value| i["state"]["lastWatched"].as_str().and_then(parse_iso_ms).unwrap_or(0.0);
    list.sort_by(|a, b| last(b).partial_cmp(&last(a)).unwrap_or(std::cmp::Ordering::Equal));
    list.into_iter().cloned().collect()
}

/// Should the item go to the account (not "other", not removed more than a year ago)?
pub fn should_sync(item: &Value, now: f64) -> bool {
    let removed = item["removed"].as_bool().unwrap_or(false);
    let mtime = item["_mtime"].as_str().and_then(parse_iso_ms).unwrap_or(0.0);
    item["type"] != "other" && (!removed || mtime > now - 365.0 * 86_400_000.0)
}

/// Two copies of the library merged: the newer copy of each item wins (a tie goes to `incoming`).
pub fn merge(mine: &[Value], incoming: &[Value]) -> Vec<Value> {
    let mtime = |i: &Value| i["_mtime"].as_str().and_then(parse_iso_ms).unwrap_or(0.0);
    let mut out: Vec<Value> = mine.to_vec();
    for n in incoming {
        let id = &n["_id"];
        match out.iter_mut().find(|i| &i["_id"] == id) {
            Some(i) => {
                if mtime(n) >= mtime(i) {
                    *i = n.clone();
                }
            }
            None => out.push(n.clone()),
        }
    }
    out
}

/// What to pull and push, from the account's [[id, mtime]] list: {pull: [id], push: [id]} (whole seconds compared).
/// The account gives mtime in milliseconds since 1970. When the list or a time in it can't be read, nothing of ours is
/// sent over it: an old copy must never replace a newer one.
pub fn sync_plan(local: &[Value], remote: &Value, now: f64) -> Value {
    let Some(list) = remote.as_array() else { return json!({ "pull": [], "push": [] }) };
    let secs = |ms: f64| (ms / 1000.0).floor() as i64;
    let time = |v: &Value| v.as_f64().or_else(|| v.as_str().and_then(parse_iso_ms)).map(secs);
    let remote: HashMap<&str, Option<i64>> = list.iter().filter_map(|p| Some((p[0].as_str()?, time(&p[1])))).collect();
    let mine: HashMap<&str, (Option<i64>, bool)> =
        local.iter().filter_map(|i| Some((i["_id"].as_str()?, (time(&i["_mtime"]), should_sync(i, now))))).collect();
    let mut pull: Vec<&str> = remote
        .iter()
        .filter(|(id, r)| match (mine.get(*id), r) {
            (None, _) => true,
            (Some((None, _)), _) => true,
            (Some((Some(l), _)), Some(r)) => l < r,
            (Some(_), None) => false,
        })
        .map(|(id, _)| *id)
        .collect();
    let mut push: Vec<&str> = mine
        .iter()
        .filter(|(id, (l, sync))| {
            *sync
                && match (remote.get(*id), l) {
                    (None, _) => true,
                    (Some(Some(r)), Some(l)) => r < l,
                    _ => false,
                }
        })
        .map(|(id, _)| *id)
        .collect();
    pull.sort_unstable();
    push.sort_unstable();
    json!({ "pull": pull, "push": push })
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: f64 = 1_766_520_000_000.0; // 2025-12-23T20:00:00Z

    fn meta() -> Value {
        json!({"id": "tt1", "type": "series", "name": "Show", "poster": "p.jpg"})
    }

    fn eps() -> Vec<Value> {
        (1..=4).map(|e| json!({"id": format!("tt1:1:{}", e), "season": 1, "episode": e})).collect()
    }

    #[test]
    fn iso_round_trip() {
        assert_eq!(iso(NOW), "2025-12-23T20:00:00.000Z");
        assert_eq!(parse_iso_ms(&iso(NOW + 123.0)), Some(NOW + 123.0));
    }

    #[test]
    fn progress_marks_watched_and_advances() {
        let mut item = Value::Null;
        let mut watched_at = None;
        for t in (0..=95).map(|p| p as f64 * 600.0 * 10.0) {
            let r = progress(&json!({"item": item, "meta": meta(), "videos": eps(), "videoId": "tt1:1:2", "time": t, "duration": 600_000.0, "now": NOW + t}));
            if r["watched"] == json!(true) {
                watched_at = Some(t);
            }
            item = r["item"].clone();
        }
        assert_eq!(watched_at, Some(426_000.0));
        assert_eq!(item["removed"], json!(true));
        assert_eq!(item["temp"], json!(true));
        assert_eq!(item["state"]["timesWatched"], json!(1));
        assert_eq!(watched_ids(&item, &eps()), vec!["tt1:1:2"]);
        let after = stopped(&json!({"item": item, "nextVideoId": "tt1:1:3", "progressed": true}));
        assert_eq!(after["state"]["video_id"], json!("tt1:1:3"));
        assert_eq!(after["state"]["timeOffset"], json!(1));
        assert_eq!(continue_watching(&[after.clone()]).len(), 1);
        let added = add(&json!({"item": after, "meta": meta(), "now": NOW}));
        assert_eq!((added["removed"].clone(), added["temp"].clone()), (json!(false), json!(false)));
    }

    #[test]
    fn another_episode_starts_with_its_own_spot() {
        let at = |item: Value, vid: &str, t: f64| progress(&json!({"item": item, "meta": meta(), "videos": eps(), "videoId": vid, "time": t, "duration": 600_000.0, "now": NOW}))["item"].clone();
        let first = at(Value::Null, "tt1:1:1", 400_000.0);
        let second = at(first, "tt1:1:3", 20_000.0);
        assert_eq!(second["state"]["video_id"], json!("tt1:1:3"));
        assert_eq!(second["state"]["timeOffset"], json!(20_000));
    }

    #[test]
    fn the_show_id_never_takes_an_episodes_spot() {
        let at = |item: Value, vid: &str, videos: Vec<Value>| progress(&json!({"item": item, "meta": meta(), "videos": videos, "videoId": vid, "time": 5000.0, "duration": 600_000.0, "now": NOW}));
        let first = at(Value::Null, "tt1:1:3", eps())["item"].clone();
        let r = at(first.clone(), "tt1", eps());
        assert_eq!(r["refused"], json!(true));
        assert_eq!(r["item"], Value::Null);
        // A show whose only video has the show's id, and calls without the episode list, still save.
        assert_eq!(at(first.clone(), "tt1", vec![json!({"id": "tt1"})])["item"]["state"]["video_id"], json!("tt1"));
        // No episode list (details failed): the episode's spot is kept; a show with no spot yet, or whose spot is
        // its own id, still saves.
        assert_eq!(at(first, "tt1", vec![])["item"], Value::Null);
        let fresh = at(Value::Null, "tt1", vec![])["item"].clone();
        assert_eq!(fresh["state"]["video_id"], json!("tt1"));
        assert_eq!(at(fresh, "tt1", vec![])["item"]["state"]["video_id"], json!("tt1"));
    }

    #[test]
    fn marking_the_resume_episode_moves_on() {
        let item = progress(&json!({"meta": meta(), "videoId": "tt1:1:1", "time": 1000.0, "duration": 600_000.0, "now": NOW}))["item"].clone();
        let m = mark_videos(&json!({"item": item, "meta": meta(), "videos": eps(), "ids": ["tt1:1:1", "tt1:1:2"], "watched": true, "now": NOW}));
        assert_eq!(m["state"]["video_id"], json!("tt1:1:3"));
        assert_eq!(watched_ids(&m, &eps()), vec!["tt1:1:1", "tt1:1:2"]);
        let un = mark_videos(&json!({"item": m, "meta": meta(), "videos": eps(), "ids": ["tt1:1:1"], "watched": false, "now": NOW}));
        assert_eq!(watched_ids(&un, &eps()), vec!["tt1:1:2"]);
    }

    #[test]
    fn reads_stremio_watched_field() {
        // From stremio-core's own tests: 5 videos, the first and the fifth... watched.
        let item = json!({"state": {"watched": "tt2934286:1:5:5:eJyTZwAAAEAAIA=="}});
        let videos: Vec<Value> = (1..=5).map(|e| json!({"id": format!("tt2934286:1:{}", e), "season": 1, "episode": e})).collect();
        assert!(!watched_ids(&item, &videos).is_empty());
    }

    #[test]
    fn sync_plan_compares_seconds() {
        let local = vec![
            json!({"_id": "a", "type": "movie", "removed": false, "_mtime": iso(NOW)}),
            json!({"_id": "b", "type": "movie", "removed": false, "_mtime": iso(NOW - 5000.0)}),
            json!({"_id": "c", "type": "movie", "removed": true, "_mtime": iso(NOW - 400.0 * 86_400_000.0)}),
        ];
        // The account's own shape: milliseconds, not text.
        let remote = json!([["a", NOW as i64 + 400], ["b", NOW as i64], ["d", NOW as i64]]);
        let p = sync_plan(&local, &remote, NOW);
        assert_eq!(p["pull"], json!(["b", "d"]));
        assert_eq!(p["push"], json!([]));
        let p = sync_plan(&local, &json!([]), NOW);
        assert_eq!(p["push"], json!(["a", "b"]));
        // In step: nothing moves. Ours newer: only that one goes out.
        let p = sync_plan(&local, &json!([["a", NOW as i64], ["b", NOW as i64 - 5000]]), NOW);
        assert_eq!(p, json!({"pull": [], "push": []}));
        let p = sync_plan(&local, &json!([["a", NOW as i64 - 60_000], ["b", NOW as i64 - 5000]]), NOW);
        assert_eq!(p, json!({"pull": [], "push": ["a"]}));
        // Can't be read: never overwrite the account.
        let p = sync_plan(&local, &json!([["a", null], ["b", {"x": 1}]]), NOW);
        assert_eq!(p, json!({"pull": [], "push": []}));
        assert_eq!(sync_plan(&local, &Value::Null, NOW), json!({"pull": [], "push": []}));
    }

    #[test]
    fn touch_only_when_changed() {
        let i = json!({"_id": "a", "_mtime": iso(NOW - 1000.0), "name": "x"});
        assert_eq!(touch(&json!({"item": i, "before": i, "now": NOW}))["changed"], json!(false));
        let mut j = i.clone();
        j["name"] = json!("y");
        let t = touch(&json!({"item": j, "before": i, "now": NOW}));
        assert_eq!(t["item"]["_mtime"], json!(iso(NOW)));
    }
}
