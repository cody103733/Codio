//! What is in Codio's menus, decided once for all four apps: the Settings sections and rows (labels, help, values,
//! where each value is kept, which ones wait behind "More options"), the tabs, the Home pills, the Search and Library
//! filters, the buttons on a title page and the Music sections. Each app draws them in its own style.
//!
//! The lists are data (`core/menus/*.json`), so wording and order are changed there. A field can be set for some apps
//! only with `name@platform` (for example `"help@windows"`), and a row, section or item can be limited with
//! `"only": [...]`. Platforms are `tv`, `phone` (Android), `iphone` and `windows`; the groups `phones` (phone, iphone),
//! `android` (tv, phone) and `big` (tv, windows) can be used too. A more exact match wins: platform, then
//! `phones`/`big`, then `android`.
//!
//! What comes out has no `@` fields and no `only`: just the rows for that app. Generated lists (`{"gen": ...}`) are
//! expanded, and `"@name"` strings are replaced by the shared text `name` from the `texts` table.

use serde_json::{json, Map, Value};

const SETTINGS: &str = include_str!("../menus/settings.json");
const PAGES: &str = include_str!("../menus/pages.json");

pub const PLATFORMS: [&str; 4] = ["tv", "phone", "iphone", "windows"];

pub const LANG_CODES: [&str; 17] =
    ["eng", "spa", "fre", "ger", "ita", "por", "pob", "nld", "swe", "pol", "rus", "tur", "ara", "hin", "jpn", "kor", "zho"];
pub const LANG_NAMES: [&str; 17] = [
    "English", "Spanish", "French", "German", "Italian", "Portuguese", "Portuguese (Brazil)", "Dutch", "Swedish",
    "Polish", "Russian", "Turkish", "Arabic", "Hindi", "Japanese", "Korean", "Chinese",
];

/// The names that select this platform, most exact first.
fn matches(platform: &str) -> Vec<&'static str> {
    let mut m: Vec<&'static str> = Vec::new();
    if let Some(p) = PLATFORMS.iter().find(|p| **p == platform) {
        m.push(p);
    }
    match platform {
        "phone" | "iphone" => m.push("phones"),
        "tv" | "windows" => m.push("big"),
        _ => {}
    }
    if platform == "tv" || platform == "phone" {
        m.push("android");
    }
    m
}

fn platform_name(platform: &str) -> &'static str {
    match platform {
        "tv" => "Android TV",
        "phone" => "Android",
        "iphone" => "iPhone",
        _ => "Windows",
    }
}

/// True when an `only` list (or its absence) lets this platform in.
fn allowed(obj: &Map<String, Value>, names: &[&str]) -> bool {
    match obj.get("only") {
        Some(Value::Array(list)) => list.iter().any(|v| v.as_str().is_some_and(|s| names.contains(&s))),
        _ => true,
    }
}

/// Resolves `name@platform` fields and `only` lists, all the way down.
fn resolve(v: &Value, names: &[&str]) -> Value {
    match v {
        Value::Array(items) => Value::Array(
            items
                .iter()
                .filter(|i| !matches!(i, Value::Object(o) if !allowed(o, names)))
                .map(|i| resolve(i, names))
                .collect(),
        ),
        Value::Object(obj) => {
            let mut out = Map::new();
            for (k, val) in obj {
                if k == "only" || k.contains('@') {
                    continue;
                }
                // The most exact override for this platform, else the plain field.
                let chosen = names.iter().find_map(|n| obj.get(&format!("{k}@{n}"))).unwrap_or(val);
                out.insert(k.clone(), resolve(chosen, names));
            }
            // A field that only exists as an override (e.g. "platformName@tv").
            for k in obj.keys() {
                let Some((base, _)) = k.split_once('@') else { continue };
                if base == "only" || out.contains_key(base) {
                    continue;
                }
                if let Some(chosen) = names.iter().find_map(|n| obj.get(&format!("{base}@{n}"))) {
                    out.insert(base.to_string(), resolve(chosen, names));
                }
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

/// Expands `{"gen": ...}` value and label lists.
fn generate(spec: &Map<String, Value>, values: Option<&Value>) -> Value {
    let gen = spec.get("gen").and_then(Value::as_str).unwrap_or("");
    let mut list: Vec<Value> = match gen {
        "languageCodes" => LANG_CODES.iter().map(|c| json!(c)).collect(),
        "languageNames" => LANG_NAMES.iter().map(|c| json!(c)).collect(),
        "audioDelay" if values.is_none() => (0..41).map(|i| json!((i - 20) * 50)).collect(),
        "audioDelay" | "mbit" | "beforeEnd" => values
            .and_then(Value::as_array)
            .map(|vals| {
                vals.iter()
                    .map(|v| {
                        let n = v.as_i64().unwrap_or(0);
                        json!(match gen {
                            "audioDelay" if n == 0 => "In sync (0 ms)".to_string(),
                            "audioDelay" if n > 0 => format!("Sound {n} ms later"),
                            "audioDelay" => format!("Sound {} ms earlier", -n),
                            "mbit" if n == 0 => "No limit".to_string(),
                            "mbit" => format!("{n} Mbit/s"),
                            _ if n == 0 => "Don't show".to_string(),
                            _ => format!("{} seconds before the end", n / 1000),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default(),
        _ => Vec::new(),
    };
    if let Some(first) = spec.get("first") {
        list.insert(0, first.clone());
    }
    Value::Array(list)
}

/// Fills generated lists and shared texts in a settings row.
fn finish_row(row: &mut Map<String, Value>, texts: &Map<String, Value>) {
    if let Some(Value::Object(spec)) = row.get("values").cloned() {
        row.insert("values".into(), generate(&spec, None));
    }
    if let Some(Value::Object(spec)) = row.get("labels").cloned() {
        let values = row.get("values").cloned();
        row.insert("labels".into(), generate(&spec, values.as_ref()));
    }
    if let Some(Value::String(h)) = row.get("help") {
        if let Some(name) = h.strip_prefix('@') {
            let text = texts.get(name).cloned().unwrap_or(json!(""));
            row.insert("help".into(), text);
        }
    }
    row.entry("extra").or_insert(json!(false));
    if row.get("kind").and_then(Value::as_str) == Some("choice") {
        row.entry("slider").or_insert(json!(false));
        row.entry("under").or_insert(Value::Null);
    }
}

fn platform_ok(platform: &str) -> Result<(), String> {
    if PLATFORMS.contains(&platform) {
        Ok(())
    } else {
        Err(format!("unknown platform {platform:?} (tv, phone, iphone or windows)"))
    }
}

/// The Settings page for one app: `{sections: [{id, title, rows: [...]}], more, fewer, moreHelp, fewerHelp, loading,
/// version, platformName}`. A choice row: `{kind: "choice", id, label, help, store, key, default, values, labels,
/// extra, under, slider}`; `store` is `autoplay`, `profile`, `device` or `deviceProfile`. An action row (opens a page
/// or does something the app knows by its `id`): `{kind: "action", id, label, help, extra}`.
pub fn settings(platform: &str) -> Result<Value, String> {
    platform_ok(platform)?;
    let raw: Value = serde_json::from_str(SETTINGS).map_err(|e| e.to_string())?;
    let names = matches(platform);
    let Value::Object(mut out) = resolve(&raw, &names) else { return Err("settings.json is not an object".into()) };
    let texts = match out.remove("texts") {
        Some(Value::Object(t)) => t,
        _ => Map::new(),
    };
    if let Some(Value::Array(sections)) = out.get_mut("sections") {
        for s in sections.iter_mut() {
            if let Some(Value::Array(rows)) = s.get_mut("rows") {
                for r in rows.iter_mut() {
                    if let Value::Object(row) = r {
                        finish_row(row, &texts);
                    }
                }
            }
        }
        // A section with nothing left in it is not shown.
        sections.retain(|s| s.get("rows").and_then(Value::as_array).is_some_and(|r| !r.is_empty()));
    }
    out.insert("platformName".into(), json!(platform_name(platform)));
    if let Some(Value::String(v)) = out.get("version") {
        let v = v.replace("{platform}", platform_name(platform));
        out.insert("version".into(), json!(v));
    }
    Ok(Value::Object(out))
}

/// The other menus for one app: `{tabs, homePills, searchKinds, searchHint, libraryFilters, titleButtons,
/// musicSections}`, each a list of `{id, label, ...}` in the order shown.
pub fn pages(platform: &str) -> Result<Value, String> {
    platform_ok(platform)?;
    let raw: Value = serde_json::from_str(PAGES).map_err(|e| e.to_string())?;
    let mut out = resolve(&raw, &matches(platform));
    if let Value::Object(lists) = &mut out {
        for list in lists.values_mut() {
            if let Value::Array(items) = list {
                for i in items.iter_mut() {
                    if let Value::Object(o) = i {
                        o.entry("icon").or_insert(json!(false));
                    }
                }
            }
        }
    }
    Ok(out)
}

/// Everything at once: `{settings, ...pages}`. The apps ask for this once at start.
pub fn menus(platform: &str) -> Result<Value, String> {
    let mut out = match pages(platform)? {
        Value::Object(o) => o,
        _ => Map::new(),
    };
    out.insert("settings".into(), settings(platform)?);
    Ok(Value::Object(out))
}

/// A label from a list by id (`""` when it isn't there).
pub fn label<'a>(list: &'a Value, id: &str) -> &'a str {
    list.as_array()
        .and_then(|l| l.iter().find(|i| i.get("id").and_then(Value::as_str) == Some(id)))
        .and_then(|i| i.get("label"))
        .and_then(Value::as_str)
        .unwrap_or("")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rows(platform: &str) -> Vec<Value> {
        let s = settings(platform).unwrap();
        s["sections"].as_array().unwrap().iter().flat_map(|sec| sec["rows"].as_array().unwrap().clone()).collect()
    }

    fn row(platform: &str, id: &str) -> Option<Value> {
        rows(platform).into_iter().find(|r| r["id"] == id)
    }

    fn section_titles(platform: &str) -> Vec<String> {
        settings(platform).unwrap()["sections"].as_array().unwrap().iter().map(|s| s["title"].as_str().unwrap().to_string()).collect()
    }

    #[test]
    fn data_files_parse() {
        serde_json::from_str::<Value>(SETTINGS).unwrap();
        serde_json::from_str::<Value>(PAGES).unwrap();
        for p in PLATFORMS {
            menus(p).unwrap();
        }
        assert!(settings("mac").is_err());
    }

    #[test]
    fn sections_in_order() {
        assert_eq!(section_titles("tv"), ["You", "Playback", "Picture & sound", "Languages & subtitles", "Account", "About"]);
        assert_eq!(section_titles("windows"), ["You", "Playback", "Picture & sound", "Languages & subtitles", "Account", "About"]);
        assert_eq!(section_titles("phone"), ["You", "Playback", "Downloads", "Languages & subtitles", "About"]);
        assert_eq!(section_titles("iphone"), ["You", "Playback", "Downloads", "Languages & subtitles", "About"]);
    }

    #[test]
    fn every_choice_is_complete() {
        for p in PLATFORMS {
            let all = rows(p);
            let ids: Vec<&str> = all.iter().map(|r| r["id"].as_str().unwrap()).collect();
            for r in &all {
                assert!(r.get("label").and_then(Value::as_str).is_some_and(|l| !l.is_empty()), "{p} {r}");
                assert!(r["help"].is_string(), "{p} {r}");
                assert!(!r["help"].as_str().unwrap().starts_with('@'), "{p} {r}");
                if r["kind"] == "choice" {
                    let v = r["values"].as_array().unwrap();
                    let l = r["labels"].as_array().unwrap();
                    assert!(!v.is_empty(), "{p} {}", r["id"]);
                    assert_eq!(v.len(), l.len(), "{p} {}", r["id"]);
                    assert!(v.contains(&r["default"]), "{p} {} default", r["id"]);
                    assert!(["autoplay", "profile", "device", "deviceProfile"].contains(&r["store"].as_str().unwrap()), "{p} {}", r["id"]);
                    if p == "windows" {
                        assert!(r["id"] == "engine" || ["autoplay", "profile"].contains(&r["store"].as_str().unwrap()), "windows {}", r["id"]);
                    }
                    if let Some(u) = r["under"].as_str() {
                        assert!(ids.contains(&u), "{p} {} under {u}", r["id"]);
                    }
                }
            }
        }
    }

    #[test]
    fn platform_differences() {
        // Android keeps on/off device settings as text, the iPhone as true/false, Windows with Smart auto-play.
        assert_eq!(row("tv", "skipButtons").unwrap()["values"], json!(["on", "off"]));
        assert_eq!(row("phone", "skipButtons").unwrap()["key"], "skip_buttons");
        assert_eq!(row("iphone", "skipButtons").unwrap()["values"], json!([true, false]));
        let w = row("windows", "skipButtons").unwrap();
        assert_eq!((w["store"].as_str(), w["key"].as_str()), (Some("autoplay"), Some("skipButtons")));
        assert_eq!(row("phone", "maxBitrateMbps").unwrap()["values"].as_array().unwrap().len(), 10);
        assert_eq!(row("tv", "maxBitrateMbps").unwrap()["labels"][0], "No limit");
        assert_eq!(row("tv", "maxBitrateMbps").unwrap()["labels"][1], "25 Mbit/s");
        assert!(row("phone", "hideSources").is_none());
        assert!(row("iphone", "engine").is_none());
        assert!(row("phone", "engine").is_some());
        assert!(row("windows", "addonWaitSeconds").is_some());
        assert!(row("tv", "addonWaitSeconds").is_none());
        assert_eq!(row("windows", "subtitlesLanguage").unwrap()["label"], "Subtitles");
        assert_eq!(row("windows", "subtitlesLanguage").unwrap()["labels"][0], "Off");
        assert_eq!(row("tv", "subtitlesLanguage").unwrap()["labels"][0], "None");
        assert_eq!(row("tv", "subtitlesLanguage").unwrap()["values"][0], Value::Null);
        assert_eq!(row("tv", "subtitlesLanguage").unwrap()["values"].as_array().unwrap().len(), 18);
        assert!(row("windows", "subsAuto").is_none());
        assert_eq!(row("windows", "ambientDelay").unwrap()["values"][0], 1);
        assert_eq!(row("tv", "ambientDelay").unwrap()["values"][0], 60000);
        assert_eq!(row("tv", "ambientDelay").unwrap()["under"], "ambient");
        let sync = row("tv", "audioSync").unwrap();
        assert_eq!(sync["values"].as_array().unwrap().len(), 41);
        assert_eq!(sync["labels"][20], "In sync (0 ms)");
        assert_eq!(sync["labels"][0], "Sound 1000 ms earlier");
        assert_eq!(sync["slider"], true);
        assert_eq!(row("iphone", "upNext").unwrap()["labels"][0], "Don't show");
        assert_eq!(row("iphone", "upNext").unwrap()["labels"][5], "35 seconds before the end");
        assert!(row("phone", "stillWatching").unwrap()["help"].as_str().unwrap().contains("touching the phone"));
        assert!(row("tv", "stillWatching").unwrap()["help"].as_str().unwrap().contains("pressing a button"));
        assert_eq!(row("windows", "send").unwrap()["label"], "Send to this PC");
        assert!(row("tv", "sync").unwrap()["help"].as_str().unwrap().starts_with("One passcode"));
        assert_eq!(row("phone", "updates").unwrap()["label"], "Check for updates");
    }

    #[test]
    fn top_level_texts() {
        let s = settings("tv").unwrap();
        assert_eq!(s["fewerHelp"], "Press OK to hide the options you rarely need.");
        assert_eq!(s["version"], "Codio {version} for Android TV");
        assert_eq!(settings("iphone").unwrap()["version"], "Codio {version} for iPhone");
        assert_eq!(settings("windows").unwrap()["fewerHelp"], "Hides the options you rarely need.");
        assert!(s.get("texts").is_none());
    }

    #[test]
    fn page_menus() {
        let tv = pages("tv").unwrap();
        let ids = |v: &Value| v.as_array().unwrap().iter().map(|i| i["id"].as_str().unwrap().to_string()).collect::<Vec<_>>();
        assert_eq!(ids(&tv["tabs"]), ["home", "forYou", "movies", "shows", "music", "library", "search", "settings"]);
        assert_eq!(tv["tabs"][6]["icon"], true);
        assert_eq!(tv["tabs"][7]["icon"], true);
        let ph = pages("iphone").unwrap();
        assert_eq!(ids(&ph["tabs"]), ["home", "search", "music", "library", "settings"]);
        assert_eq!(ph["tabs"][4]["icon"], false);
        assert_eq!(ids(&ph["libraryFilters"]), ["all", "movie", "series", "downloads"]);
        assert_eq!(ids(&tv["libraryFilters"]), ["all", "movie", "series", "calendar"]);
        assert_eq!(ids(&pages("windows").unwrap()["libraryFilters"]), ["all", "movie", "series", "downloads", "calendar"]);
        assert_eq!(label(&tv["titleButtons"], "library"), "+ Library");
        assert_eq!(label(&ph["titleButtons"], "library"), "Library");
        assert_eq!(ids(&ph["titleButtons"]), ["play", "download", "library", "rate", "trailer", "sendToTv", "sources"]);
        assert_eq!(label(&tv["musicSections"], "yours"), "Your music");
        assert_eq!(label(&tv["searchKinds"], "series"), "Shows");
    }
}
