//! Picking a title's trailer (DESIGN.md "Trailers"): TMDB's videos first (needs the TMDB key), else the trailer the
//! addon gave. The apps make the TMDB requests and play the video; the choices are made here.

use serde_json::Value;

fn s<'a>(v: &'a Value, k: &str) -> Option<&'a str> {
    v.get(k).and_then(Value::as_str)
}

/// TMDB's `/videos` results: YouTube only; a Trailer before a Teaser, official before fan-made, otherwise TMDB's
/// order. The YouTube id, or None.
pub fn pick(videos: &Value) -> Option<String> {
    let mut best: Option<(i32, &str)> = None;
    for v in videos.as_array().into_iter().flatten() {
        let Some(id) = s(v, "key").filter(|k| !k.is_empty()) else { continue };
        if s(v, "site") != Some("YouTube") {
            continue;
        }
        let ty = s(v, "type").unwrap_or("");
        if ty != "Trailer" && ty != "Teaser" {
            continue;
        }
        let score = if ty == "Trailer" { 2 } else { 0 } + if v.get("official").and_then(Value::as_bool) == Some(true) { 1 } else { 0 };
        if best.map_or(true, |(b, _)| score > b) {
            best = Some((score, id));
        }
    }
    best.map(|(_, id)| id.to_string())
}

/// The trailer in the addon's details: `trailerStreams[].ytId`, else a `trailers[]` entry of type Trailer.
pub fn from_addon(meta: &Value) -> Option<String> {
    for t in meta.get("trailerStreams").and_then(Value::as_array).into_iter().flatten() {
        if let Some(y) = s(t, "ytId").filter(|y| !y.is_empty()) {
            return Some(y.to_string());
        }
    }
    for t in meta.get("trailers").and_then(Value::as_array).into_iter().flatten() {
        let y = s(t, "source").unwrap_or("");
        if !y.is_empty() && s(t, "type").unwrap_or("Trailer") == "Trailer" {
            return Some(y.to_string());
        }
    }
    None
}

/// The TMDB path whose `/videos` to ask for (`movie/603`, `tv/1399`), from TMDB's `/find` answer for the IMDb id
/// (null when there was no IMDb id or no key) and the addon's `moviedb_id`. A series looks for a show first, a movie
/// for a movie; the other kind is the fallback.
pub fn tmdb_path(find: &Value, series: bool, tmdb_id: &Value) -> Option<String> {
    let first_id = |k: &str| find.get(k).and_then(Value::as_array).and_then(|a| a.first()).and_then(|o| o.get("id")).and_then(Value::as_i64);
    let (show, movie) = (first_id("tv_results"), first_id("movie_results"));
    let found = if series { show.map(|i| ("tv", i)).or(movie.map(|i| ("movie", i))) } else { movie.map(|i| ("movie", i)).or(show.map(|i| ("tv", i))) };
    if let Some((kind, id)) = found {
        return Some(format!("{kind}/{id}"));
    }
    let t = match tmdb_id {
        Value::Number(n) => n.as_u64().map(|n| n.to_string()),
        Value::String(t) if !t.is_empty() && t.bytes().all(|b| b.is_ascii_digit()) => Some(t.clone()),
        _ => None,
    }?;
    Some(format!("{}/{t}", if series { "tv" } else { "movie" }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn picks_official_trailer() {
        let v = json!([
            {"site": "Vimeo", "key": "v", "type": "Trailer", "official": true},
            {"site": "YouTube", "key": "teaser", "type": "Teaser", "official": true},
            {"site": "YouTube", "key": "fan", "type": "Trailer", "official": false},
            {"site": "YouTube", "key": "clip", "type": "Clip", "official": true},
            {"site": "YouTube", "key": "real", "type": "Trailer", "official": true},
            {"site": "YouTube", "key": "real2", "type": "Trailer", "official": true},
        ]);
        assert_eq!(pick(&v).as_deref(), Some("real"));
        assert_eq!(pick(&json!([{"site": "YouTube", "key": "t", "type": "Teaser"}])).as_deref(), Some("t"));
        assert_eq!(pick(&json!(null)), None);
    }

    #[test]
    fn addon_trailers() {
        assert_eq!(from_addon(&json!({"trailerStreams": [{"ytId": ""}, {"ytId": "a"}]})).as_deref(), Some("a"));
        assert_eq!(from_addon(&json!({"trailers": [{"source": "c", "type": "Clip"}, {"source": "b"}]})).as_deref(), Some("b"));
        assert_eq!(from_addon(&json!({})), None);
    }

    #[test]
    fn paths() {
        let f = json!({"tv_results": [{"id": 2}], "movie_results": [{"id": 1}]});
        assert_eq!(tmdb_path(&f, true, &json!(null)).as_deref(), Some("tv/2"));
        assert_eq!(tmdb_path(&f, false, &json!(null)).as_deref(), Some("movie/1"));
        assert_eq!(tmdb_path(&json!({"tv_results": [{"id": 2}]}), false, &json!(null)).as_deref(), Some("tv/2"));
        assert_eq!(tmdb_path(&json!(null), false, &json!("603")).as_deref(), Some("movie/603"));
        assert_eq!(tmdb_path(&json!(null), true, &json!(1399)).as_deref(), Some("tv/1399"));
        assert_eq!(tmdb_path(&json!(null), true, &json!("tt1")), None);
    }
}
