//! The rules every app's source list and addon calls follow, so they're the same on TV, phones, iPhone and Windows:
//! how long an addon gets, how long Play waits for slow addons, and what each row of the Sources list shows.

use crate::quality::{is_cached, parse_quality};
use serde_json::{json, Map, Value};
use std::collections::HashMap;

/// An addon request (catalog, search, details, sources) gives up after this long, whole answer included.
pub const ADDON_MS: u64 = 5_000;
/// Account sync can move a whole library: it gets longer.
pub const ACCOUNT_MS: u64 = 90_000;
/// Play never waits longer than this for addons still answering before it picks from what it has.
pub const PLAY_WAIT_MAX_MS: u64 = 5_000;
/// The Sources list makes this many rows at a time as it scrolls (a popular film can have thousands).
pub const LIST_PAGE: u64 = 100;

/// {addonMs, accountMs, playWaitMaxMs, listPage}: the apps read these once instead of keeping their own numbers.
pub fn limits() -> Value {
    json!({ "addonMs": ADDON_MS, "accountMs": ACCOUNT_MS, "playWaitMaxMs": PLAY_WAIT_MAX_MS, "listPage": LIST_PAGE })
}

/// The qualities, best first, with the words every app shows for them: `short` on badges ("4K"), `choice` in the
/// download-quality lists ("4K (2160p)", "480p (smallest)"), `hint` under a choice.
pub fn qualities() -> Value {
    let row = |q: &str, short: &str, choice: &str, hint: &str| json!({ "quality": q, "short": short, "choice": choice, "hint": hint });
    json!([
        row("2160p", "4K", "4K (2160p)", "Best picture, biggest files"),
        row("1440p", "1440p", "1440p", "Good picture"),
        row("1080p", "1080p", "1080p", "Good picture"),
        row("720p", "720p", "720p", "Small files"),
        row("480p", "480p", "480p (smallest)", "Smallest files"),
    ])
}

fn text(v: &Value, k: &str) -> String {
    v[k].as_str().unwrap_or("").to_string()
}

/// The Sources list in the order it is shown. {streams: [{href, url, name, description}], ranked: rank()'s list}.
/// Returns [{href, rank, quality, cached, mbps}]: what auto-play would pick first (rank 0, 1, ...), then every other
/// http source (rank -1). Torrents are left out (Codio plays only debrid and direct links). Sources auto-play skips
/// (4K, too big for the connection) aren't ranked but still get their quality and cache badge from their text.
pub fn rows(a: &Value) -> Value {
    let empty = vec![];
    let streams = a["streams"].as_array().unwrap_or(&empty);
    let mut playable: Vec<&Value> = Vec::new();
    let mut by_href: HashMap<String, usize> = HashMap::new();
    for s in streams {
        let (href, url) = (text(s, "href"), text(s, "url"));
        if href.is_empty() || !(url.starts_with("http://") || url.starts_with("https://")) || by_href.contains_key(&href) {
            continue;
        }
        by_href.insert(href, playable.len());
        playable.push(s);
    }
    let mut used = vec![false; playable.len()];
    let mut out: Vec<Value> = Vec::new();
    for c in a["ranked"].as_array().unwrap_or(&empty) {
        let Some(&i) = by_href.get(c["link"].as_str().unwrap_or("")) else { continue };
        if used[i] {
            continue;
        }
        used[i] = true;
        let mut row = Map::new();
        row.insert("href".into(), json!(text(playable[i], "href")));
        row.insert("rank".into(), json!(out.len()));
        row.insert("quality".into(), c["quality"].clone());
        row.insert("cached".into(), json!(c["cached"].as_bool().unwrap_or(false)));
        row.insert("mbps".into(), if c["mbps"].is_number() { c["mbps"].clone() } else { Value::Null });
        out.push(Value::Object(row));
    }
    for (i, s) in playable.iter().enumerate() {
        if used[i] {
            continue;
        }
        let t = format!("{}\n{}", text(s, "name"), text(s, "description"));
        out.push(json!({
            "href": text(s, "href"), "rank": -1,
            "quality": parse_quality(&t).map(|q| q.name()),
            "cached": is_cached(&t), "mbps": Value::Null,
        }));
    }
    Value::Array(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranked_first_then_the_rest_with_badges() {
        let r = rows(&json!({
            "streams": [
                {"href": "a", "url": "https://x/a", "name": "RD+ 4K", "description": "Movie 2160p HDR"},
                {"href": "b", "url": "https://x/b", "name": "RD+", "description": "Movie 1080p"},
                {"href": "t", "url": "magnet:?xt", "name": "1080p"},
            ],
            "ranked": [{"link": "b", "quality": "1080p", "cached": true, "mbps": 12.5}],
        }));
        let r = r.as_array().unwrap();
        assert_eq!(r.len(), 2);
        assert_eq!(r[0]["href"], "b");
        assert_eq!(r[0]["rank"], 0);
        assert_eq!(r[0]["mbps"], 12.5);
        assert_eq!(r[1]["href"], "a");
        assert_eq!(r[1]["rank"], -1);
        assert_eq!(r[1]["quality"], "2160p");
    }
}
