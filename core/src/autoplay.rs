//! Playing without the web page: which addons to ask for sources and subtitles, when auto-play has waited long
//! enough, and when a source that started is not what it said (the rules the web page's auto-play had; see
//! web/src/routes/MetaDetails/StreamsList/AutoPlay/useAutoPlay.ts and web/src/routes/Player/useAutoPlayFallback.ts).

use crate::newep::enc;
use serde_json::{json, Value};

/// Smart auto-play's settings with the defaults filled in. `tv4k`: a TV that can show 4K aims for 4K.
pub fn settings(saved: &Value, tv: bool, tv4k: bool) -> Value {
    let mut s = json!({
        "enabled": false, "hideSources": true, "preferredQuality": "1080p", "fallbackMode": "closest",
        "countdownSeconds": 3, "addonWaitSeconds": 5, "skipOnError": true, "startupTimeoutSeconds": 30,
        "verifyResolution": true, "preferCached": true, "excludeKeywords": "CAM, HDCAM, TS, TELESYNC, HDTS, TC, SCR",
        "maxAttempts": 8, "maxBitrateMbps": 0,
    });
    let fresh = !saved.is_object();
    if fresh && tv {
        // First run on a TV: Smart auto-play with sources hidden (a remote can't wade through hundreds of sources).
        s["enabled"] = json!(true);
        s["hideSources"] = json!(true);
    }
    if let Some(o) = saved.as_object() {
        for (k, v) in o {
            s[k] = v.clone();
        }
    }
    if tv {
        if tv4k && !saved["preferredQuality"].is_string() {
            s["preferredQuality"] = json!("2160p");
        }
        // Home internet rarely sustains the biggest 4K remuxes: prefer sources that play without stalls.
        if !saved["maxBitrateMbps"].is_number() {
            s["maxBitrateMbps"] = json!(70);
        }
        if !saved["fasterStartV1"].as_bool().unwrap_or(false) {
            if s["startupTimeoutSeconds"] == json!(30) {
                s["startupTimeoutSeconds"] = json!(20);
            }
            s["fasterStartV1"] = json!(true);
        }
    }
    s
}

fn list(v: &Value) -> Vec<String> {
    v.as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default()
}

/// Does this addon (a descriptor: transportUrl + manifest) answer `resource` for this type and id? Stremio's rule
/// (stremio-core Manifest::is_resource_supported): the first resource of that name counts; named as text it uses the
/// manifest's types and id prefixes, as an object only its own (no types = no, no id prefixes = any id).
pub fn supports(addon: &Value, resource: &str, kind: &str, id: &str) -> bool {
    let m = &addon["manifest"];
    let Some(r) = m["resources"].as_array().and_then(|l| {
        l.iter().find(|r| r.as_str() == Some(resource) || r["name"].as_str() == Some(resource))
    }) else {
        return false;
    };
    let (types, prefixes) = if r.is_string() { (&m["types"], &m["idPrefixes"]) } else { (&r["types"], &r["idPrefixes"]) };
    list(types).iter().any(|t| t == kind) && (!prefixes.is_array() || list(prefixes).iter().any(|p| id.starts_with(p.as_str())))
}

/// The requests for one resource ("stream", "subtitles", "meta"): [{addon (name), transportUrl, url}], in the
/// addon list's order. Only http(s) addons.
pub fn requests(addons: &[Value], resource: &str, kind: &str, id: &str) -> Vec<Value> {
    addons
        .iter()
        .filter(|a| a["transportUrl"].as_str().map(|u| u.starts_with("http://") || u.starts_with("https://")).unwrap_or(false))
        .filter(|a| supports(a, resource, kind, id))
        .map(|a| {
            let url = a["transportUrl"].as_str().unwrap_or("");
            let base = url.strip_suffix("/manifest.json").unwrap_or(url);
            json!({
                "addon": a["manifest"]["name"].as_str().unwrap_or("Addon"),
                "transportUrl": url,
                "url": format!("{base}/{resource}/{}/{}.json", enc(kind), enc(id)),
            })
        })
        .collect()
}

/// An addon's stream answer as Codio's sources: playable over http(s) only (no torrents), each with the addon's
/// name and `deepLinks.player` set to its own address (what ranking returns as `link`).
pub fn streams(answer: &Value, addon: &str) -> Vec<Value> {
    answer["streams"]
        .as_array()
        .map(|l| {
            l.iter()
                .filter(|s| s["url"].as_str().map(|u| u.starts_with("http://") || u.starts_with("https://")).unwrap_or(false))
                .map(|s| {
                    let mut s = s.clone();
                    s["addonName"] = json!(addon);
                    s["deepLinks"] = json!({ "player": s["url"] });
                    s
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Has auto-play waited long enough to pick? {loading (addons still answering), waitedMs (since the first sources
/// came), topQuality (the best candidate's), settings, count (candidates)}. Waits for slow addons, but not forever,
/// and not at all once a source in the preferred quality is there. Never more than 5 s (addons get 5 s at most).
pub fn ready(a: &Value) -> bool {
    let count = a["count"].as_u64().unwrap_or(0);
    if count == 0 {
        return false;
    }
    let wait = a["settings"]["addonWaitSeconds"].as_f64().unwrap_or(5.0).max(0.0) * 1000.0;
    let wait = wait.min(crate::sources::PLAY_WAIT_MAX_MS as f64);
    !a["loading"].as_bool().unwrap_or(true)
        || a["waitedMs"].as_f64().unwrap_or(0.0) >= wait
        || (a["topQuality"].is_string() && a["topQuality"] == a["settings"]["preferredQuality"])
}

fn quality_height(q: &str) -> Option<f64> {
    match q {
        "2160p" => Some(2160.0),
        "1440p" => Some(1440.0),
        "1080p" => Some(1080.0),
        "720p" => Some(720.0),
        "480p" => Some(480.0),
        _ => None,
    }
}

/// A source that started smaller than its label (a 1920x800 "scope" encode is still 1080p): the reason to skip it,
/// or null. {quality, width, height, settings}.
pub fn too_small(a: &Value) -> Value {
    if !a["settings"]["verifyResolution"].as_bool().unwrap_or(true) {
        return Value::Null;
    }
    let Some(expected) = a["quality"].as_str().and_then(quality_height) else { return Value::Null };
    let (w, h) = (a["width"].as_f64().unwrap_or(0.0), a["height"].as_f64().unwrap_or(0.0));
    if !(w > 0.0 && h > 0.0) {
        return Value::Null;
    }
    let actual = h.max((w * 9.0 / 16.0).round());
    if actual < expected * 0.75 {
        json!(format!("This source is really {}p, not {}p.", actual as i64, expected as i64))
    } else {
        Value::Null
    }
}

/// Moving on from a source that failed: {reason, index (the one that failed, from 0), total, quality (of the next)}
/// -> {next: index or null, message}.
pub fn next(a: &Value) -> Value {
    let reason = a["reason"].as_str().unwrap_or("This source failed to play.");
    let index = a["index"].as_u64().unwrap_or(0);
    let total = a["total"].as_u64().unwrap_or(0);
    if index + 1 >= total {
        return json!({ "next": null, "message": format!("{reason} No more sources to try.") });
    }
    let q = a["quality"].as_str().map(|q| format!(" ({q})")).unwrap_or_default();
    json!({ "next": index + 1, "message": format!("{reason} Trying source {} of {total}{q}.", index + 2) })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn addon(resources: Value) -> Value {
        json!({"transportUrl": "https://a.example/cfg/manifest.json", "manifest": {"name": "A", "types": ["movie", "series"], "idPrefixes": ["tt"], "resources": resources}})
    }

    #[test]
    fn addon_requests() {
        let a = addon(json!(["stream", {"name": "subtitles", "types": ["series"], "idPrefixes": null}]));
        let r = requests(&[a.clone()], "stream", "series", "tt1:1:2");
        assert_eq!(r[0]["url"], json!("https://a.example/cfg/stream/series/tt1%3A1%3A2.json"));
        assert!(requests(&[a.clone()], "stream", "movie", "kitsu:1").is_empty());
        assert_eq!(requests(&[a.clone()], "subtitles", "series", "kitsu:1").len(), 1);
        assert!(requests(&[a], "subtitles", "movie", "tt1").is_empty());
    }

    #[test]
    fn readiness_and_checks() {
        let s = settings(&Value::Null, false, false);
        assert!(!ready(&json!({"loading": true, "waitedMs": 1000, "count": 3, "topQuality": "720p", "settings": s})));
        assert!(ready(&json!({"loading": true, "waitedMs": 9000, "count": 3, "settings": s})));
        // An old saved wait above 5 s is held to 5 s.
        assert!(ready(&json!({"loading": true, "waitedMs": 5000, "count": 3, "settings": {"addonWaitSeconds": 30}})));
        assert!(ready(&json!({"loading": true, "waitedMs": 0, "count": 1, "topQuality": "1080p", "settings": s})));
        assert!(!ready(&json!({"loading": false, "count": 0, "settings": s})));
        assert_eq!(too_small(&json!({"quality": "1080p", "width": 1920, "height": 800, "settings": s})), Value::Null);
        assert_eq!(too_small(&json!({"quality": "2160p", "width": 1280, "height": 720, "settings": s})), json!("This source is really 720p, not 2160p."));
        assert_eq!(next(&json!({"reason": "Skipped.", "index": 0, "total": 3, "quality": "720p"}))["message"], json!("Skipped. Trying source 2 of 3 (720p)."));
        let tv = settings(&Value::Null, true, true);
        assert_eq!((tv["enabled"].clone(), tv["preferredQuality"].clone(), tv["startupTimeoutSeconds"].clone()), (json!(true), json!("2160p"), json!(20)));
        let kept = settings(&json!({"preferredQuality": "1080p", "startupTimeoutSeconds": 30, "fasterStartV1": true}), true, true);
        assert_eq!((kept["preferredQuality"].clone(), kept["startupTimeoutSeconds"].clone()), (json!("1080p"), json!(30)));
    }

    #[test]
    fn stream_answers() {
        let s = streams(&json!({"streams": [{"url": "https://x/1.mkv", "name": "1080p"}, {"infoHash": "abc"}, {"url": "magnet:?x"}]}), "A");
        assert_eq!(s.len(), 1);
        assert_eq!(s[0]["deepLinks"]["player"], json!("https://x/1.mkv"));
    }
}
