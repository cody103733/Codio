//! Library > Calendar (DESIGN.md "Calendar"): which titles it follows, the release dates read from their addon
//! meta (episodes of the same day become one row), and the day sections with their headings. The apps fetch the
//! metas. Times are milliseconds since 1970; `tz` is the device's offset from UTC in minutes (east positive), so
//! "today" and an episode's day are the viewer's own.

use crate::foryou::parse_iso_ms;
use serde::{Deserialize, Serialize};
use serde_json::Value;

const DAY: f64 = 864e5;
/// How far back ("Out this past week") and ahead the page looks.
const BACK: f64 = 7.0 * DAY;
const AHEAD: f64 = 365.0 * DAY;
/// Shows watched within this long are followed, besides everything in the Library.
const WATCHING: f64 = 180.0 * DAY;
const MAX_TITLES: usize = 60;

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

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default)]
pub struct Title {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub poster: Option<String>,
}

/// Movies and shows in the Library, plus shows watched in the last six months; the most recently watched or added
/// first, at most 60.
pub fn titles(library: &[Entry], now: f64) -> Vec<Title> {
    let mut list: Vec<&Entry> = library
        .iter()
        .filter(|e| {
            let (movie, show) = (e.kind == "movie", e.kind == "series");
            if !movie && !show {
                return false;
            }
            let in_library = !e.removed && !e.temp;
            let watched = e.last_watched.as_deref().and_then(parse_iso_ms).unwrap_or(0.0);
            in_library || (show && (!e.removed || e.temp) && watched > now - WATCHING)
        })
        .collect();
    let key = |e: &Entry| {
        let m = e.mtime.clone().unwrap_or_default();
        match &e.last_watched {
            Some(l) if *l > m => l.clone(),
            _ => m,
        }
    };
    list.sort_by(|a, b| key(b).cmp(&key(a)));
    list.truncate(MAX_TITLES);
    list.into_iter().map(|e| Title { id: e.id.clone(), kind: e.kind.clone(), name: e.name.clone(), poster: e.poster.clone() }).collect()
}

/// One row: a movie, or a show's episodes of one day (`episode` the first, `last_episode` the last of its season).
#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Item {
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
    pub last_episode: i64,
    /// How many episodes come out that day.
    pub count: i64,
    /// "2026-12-24", the viewer's day.
    pub day: String,
    pub released: f64,
    /// "Today", "Friday" or "13 Dec" (set by `page`).
    #[serde(skip_deserializing, skip_serializing_if = "String::is_empty")]
    pub short_day: String,
}

/// Days since 1970 -> (year, month, day) (Howard Hinnant's civil_from_days).
pub(crate) fn civil(days: i64) -> (i64, i64, i64) {
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + (m <= 2) as i64, m, d)
}

/// The viewer's day for a moment: "2026-12-24".
pub fn day_key(ms: f64, tz: i64) -> String {
    let days = ((ms + tz as f64 * 60_000.0) / DAY).floor() as i64;
    let (y, m, d) = civil(days);
    format!("{y:04}-{m:02}-{d:02}")
}

/// The day of an addon date: a date with a time is moved into the viewer's time zone, a bare date stays.
pub fn local_day(s: &str, tz: i64) -> String {
    if s.len() < 10 {
        return String::new();
    }
    if s.len() >= 19 && s.as_bytes()[10] == b'T' {
        return parse_iso_ms(s).map(|ms| day_key(ms, tz)).unwrap_or_default();
    }
    s[..10].to_string()
}

fn text(v: &Value) -> Option<String> {
    v.as_str().filter(|s| !s.is_empty()).map(String::from)
}

fn int(v: &Value) -> Option<i64> {
    v.as_i64().or_else(|| v.as_f64().map(|f| f as i64))
}

/// The rows for one title from its addon meta.
pub fn items(meta: &Value, title: &Title, now: f64, tz: i64) -> Vec<Item> {
    let name = text(&meta["name"]).unwrap_or_else(|| title.name.clone());
    let poster = text(&meta["poster"]).or_else(|| title.poster.clone());
    let in_window = |r: f64| r > 0.0 && r >= now - BACK && r <= now + AHEAD;
    if title.kind == "movie" {
        let rel = meta["released"].as_str().unwrap_or("");
        let r = parse_iso_ms(rel).unwrap_or(0.0);
        if !in_window(r) {
            return vec![];
        }
        return vec![Item {
            show_id: title.id.clone(),
            kind: "movie".into(),
            name,
            poster,
            video_id: title.id.clone(),
            count: 1,
            day: local_day(rel, tz),
            released: r,
            ..Default::default()
        }];
    }
    let mut out: Vec<Item> = Vec::new();
    for v in meta["videos"].as_array().map(Vec::as_slice).unwrap_or(&[]) {
        let season = int(&v["season"]).unwrap_or(0);
        let rel = v["released"].as_str().unwrap_or("");
        let r = parse_iso_ms(rel).unwrap_or(0.0);
        if season <= 0 || !in_window(r) {
            continue;
        }
        let ep = if v.get("episode").is_some() { int(&v["episode"]).unwrap_or(0) } else { int(&v["number"]).unwrap_or(0) };
        let ep_title = text(&v["title"]).or_else(|| text(&v["name"])).unwrap_or_default();
        let day = local_day(rel, tz);
        if let Some(have) = out.iter_mut().find(|i| i.day == day) {
            have.count += 1;
            if season * 10000 + ep < have.season * 10000 + have.episode {
                have.season = season;
                have.episode = ep;
                if let Some(id) = text(&v["id"]) {
                    have.video_id = id;
                }
                have.title = ep_title;
            }
            if season == have.season {
                have.last_episode = have.last_episode.max(ep);
            }
            continue;
        }
        out.push(Item {
            show_id: title.id.clone(),
            kind: "series".into(),
            name: name.clone(),
            poster: poster.clone(),
            video_id: text(&v["id"]).unwrap_or_default(),
            title: ep_title,
            season,
            episode: ep,
            last_episode: ep,
            count: 1,
            day,
            released: r,
            ..Default::default()
        });
    }
    out
}

const WEEKDAYS: [&str; 7] = ["Thursday", "Friday", "Saturday", "Sunday", "Monday", "Tuesday", "Wednesday"];
const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

fn days_of(day: &str) -> Option<i64> {
    parse_iso_ms(day).map(|ms| (ms / DAY).round() as i64)
}

/// "Today", "Tomorrow", "Friday" (this week), else "Sat 13 Dec" ("Sat 13 Dec 2027" in another year).
pub fn heading(day: &str, today: &str) -> String {
    let (Some(d), Some(t)) = (days_of(day), days_of(today)) else { return day.to_string() };
    let diff = d - t;
    if diff == 0 {
        return "Today".into();
    }
    if diff == 1 {
        return "Tomorrow".into();
    }
    let weekday = WEEKDAYS[d.rem_euclid(7) as usize];
    if diff > 1 && diff < 7 {
        return weekday.into();
    }
    let (y, m, dd) = civil(d);
    let short = &weekday[..3];
    if day.get(..4) == today.get(..4) {
        format!("{short} {dd} {}", MONTHS[(m - 1) as usize])
    } else {
        format!("{short} {dd} {} {y}", MONTHS[(m - 1) as usize])
    }
}

/// "Today", "Tomorrow", "Friday" or "13 Dec": short, for the Library row and the past week.
pub fn short_day(day: &str, today: &str) -> String {
    let h = heading(day, today);
    let parts: Vec<&str> = h.split(' ').collect();
    if parts.len() >= 3 {
        format!("{} {}", parts[1], parts[2])
    } else {
        h
    }
}

#[derive(Serialize)]
pub struct Section {
    pub day: String,
    pub heading: String,
    pub items: Vec<Item>,
}

#[derive(Serialize)]
pub struct Page {
    /// Today and later, day by day, then "Out this past week" (newest first).
    pub sections: Vec<Section>,
    /// The Library's Calendar row: "Next: Show S2 E5 · Friday", or None when nothing is coming.
    pub next: Option<String>,
}

/// The page from every title's rows (any order).
pub fn page(mut items: Vec<Item>, now: f64, tz: i64) -> Page {
    items.sort_by(|a, b| a.released.partial_cmp(&b.released).unwrap_or(std::cmp::Ordering::Equal).then_with(|| a.name.cmp(&b.name)));
    let today = day_key(now, tz);
    for i in items.iter_mut() {
        i.short_day = short_day(&i.day, &today);
    }
    let mut sections: Vec<Section> = Vec::new();
    for i in items.iter().filter(|i| i.day >= today) {
        match sections.iter_mut().find(|s| s.day == i.day) {
            Some(s) => s.items.push(i.clone()),
            None => sections.push(Section { day: i.day.clone(), heading: heading(&i.day, &today), items: vec![i.clone()] }),
        }
    }
    let past: Vec<Item> = items.iter().rev().filter(|i| i.day < today).cloned().collect();
    let next = items.iter().find(|i| i.day >= today).map(|n| {
        let ep = if n.kind == "movie" { String::new() } else { format!(" S{} E{}", n.season, n.episode) };
        format!("Next: {}{} · {}", n.name, ep, n.short_day)
    });
    if !past.is_empty() {
        sections.push(Section { day: "past".into(), heading: "Out this past week".into(), items: past });
    }
    Page { sections, next }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    // Wednesday 2026-12-23 12:00 UTC.
    const NOW: f64 = 1_798_027_200_000.0;

    #[test]
    fn days_and_headings() {
        assert_eq!(day_key(NOW, 0), "2026-12-23");
        assert_eq!(day_key(NOW, -13 * 60), "2026-12-22");
        assert_eq!(local_day("2026-12-24T02:00:00.000Z", -5 * 60), "2026-12-23");
        assert_eq!(local_day("2026-12-24", -5 * 60), "2026-12-24");
        let t = "2026-12-23";
        assert_eq!(heading("2026-12-23", t), "Today");
        assert_eq!(heading("2026-12-24", t), "Tomorrow");
        assert_eq!(heading("2026-12-25", t), "Friday");
        assert_eq!(heading("2026-12-31", t), "Thu 31 Dec");
        assert_eq!(heading("2027-01-02", t), "Sat 2 Jan 2027");
        assert_eq!(heading("2026-12-20", t), "Sun 20 Dec");
        assert_eq!(short_day("2026-12-31", t), "31 Dec");
    }

    #[test]
    fn rows_and_page() {
        let show = Title { id: "tt1".into(), kind: "series".into(), name: "Show".into(), poster: None };
        let meta = json!({"name": "Show!", "videos": [
            {"id": "tt1:2:2", "season": 2, "episode": 2, "name": "B", "released": "2026-12-25T00:00:00.000Z"},
            {"id": "tt1:2:1", "season": 2, "episode": 1, "name": "A", "released": "2026-12-25T00:00:00.000Z"},
            {"id": "tt1:2:3", "season": 2, "episode": 3, "released": "2026-12-25T00:00:00.000Z"},
            {"id": "tt1:1:9", "season": 1, "episode": 9, "released": "2026-12-20T00:00:00.000Z"},
            {"id": "tt1:0:1", "season": 0, "episode": 1, "released": "2026-12-26T00:00:00.000Z"},
            {"id": "tt1:1:1", "season": 1, "episode": 1, "released": "2025-01-01T00:00:00.000Z"}]});
        let rows = items(&meta, &show, NOW, 0);
        assert_eq!(rows.len(), 2);
        assert_eq!((rows[0].video_id.as_str(), rows[0].episode, rows[0].last_episode, rows[0].count), ("tt1:2:1", 1, 3, 3));
        assert_eq!(rows[0].name, "Show!");
        let movie = Title { id: "tt9".into(), kind: "movie".into(), name: "Film".into(), poster: Some("p".into()) };
        let m = items(&json!({"released": "2026-12-24T00:00:00.000Z"}), &movie, NOW, 0);
        let p = page(rows.into_iter().chain(m).collect(), NOW, 0);
        assert_eq!(p.sections.iter().map(|s| s.heading.as_str()).collect::<Vec<_>>(), ["Tomorrow", "Friday", "Out this past week"]);
        assert_eq!(p.next.as_deref(), Some("Next: Film · Tomorrow"));
    }

    #[test]
    fn follows_library_and_recent_shows() {
        let lib: Vec<Entry> = serde_json::from_value(json!([
            {"id": "a", "type": "movie", "mtime": "2026-12-01"},
            {"id": "b", "type": "series", "temp": true, "lastWatched": "2026-12-20T00:00:00.000Z"},
            {"id": "c", "type": "series", "temp": true, "lastWatched": "2025-01-01T00:00:00.000Z"},
            {"id": "d", "type": "movie", "temp": true, "lastWatched": "2026-12-22T00:00:00.000Z"}
        ]))
        .unwrap();
        assert_eq!(titles(&lib, NOW).iter().map(|t| t.id.as_str()).collect::<Vec<_>>(), ["b", "a"]);
    }
}
