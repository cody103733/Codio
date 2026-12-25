//! Sound and subtitles in the player: what the subtitle addons offer, and what the viewer picked for a show, found
//! again in the next episode's file.
//!
//! The apps ask the subtitle addons (`requests`) only when the menu opens or a remembered choice needs them, list the
//! answers with `rows`, and hand a subtitle file to the player only once it is picked: the player opens every file it
//! is given, which slows starting and seeking.

use crate::language::preferred_code;
use serde_json::{json, Value};

/// Subtitles listed per language: the viewer's languages, and the others.
const MINE: usize = 15;
const OTHERS: usize = 4;

/// ISO 639 codes (2 letters, 3 letters, and the older 3-letter ones) and the names shown in menus.
const NAMES: &[(&str, &str)] = &[
    ("en eng", "English"), ("es spa spn", "Spanish"), ("fr fre fra", "French"), ("de ger deu", "German"), ("it ita", "Italian"),
    ("pt por", "Portuguese"), ("pb pob", "Portuguese (Brazil)"), ("nl nld dut", "Dutch"), ("pl pol", "Polish"), ("ru rus", "Russian"),
    ("tr tur", "Turkish"), ("ar ara", "Arabic"), ("hi hin", "Hindi"), ("ja jpn jap", "Japanese"), ("ko kor", "Korean"),
    ("zh zho chi", "Chinese"), ("zht", "Chinese (traditional)"), ("ze zhe", "Chinese and English"), ("sv swe", "Swedish"), ("da dan", "Danish"),
    ("no nor nb nob nn nno", "Norwegian"), ("fi fin", "Finnish"), ("cs cze ces", "Czech"), ("sk slo slk", "Slovak"), ("sl slv", "Slovenian"),
    ("hu hun", "Hungarian"), ("el gre ell", "Greek"), ("he heb iw", "Hebrew"), ("th tha", "Thai"), ("vi vie", "Vietnamese"),
    ("id ind", "Indonesian"), ("ms may msa", "Malay"), ("ro rum ron", "Romanian"), ("bg bul", "Bulgarian"), ("hr hrv scr", "Croatian"),
    ("sr srp scc", "Serbian"), ("bs bos", "Bosnian"), ("mk mac mkd", "Macedonian"), ("sq alb sqi", "Albanian"), ("uk ukr", "Ukrainian"),
    ("et est", "Estonian"), ("lv lav", "Latvian"), ("lt lit", "Lithuanian"), ("is ice isl", "Icelandic"), ("fa per fas", "Persian"),
    ("ur urd", "Urdu"), ("bn ben", "Bengali"), ("ta tam", "Tamil"), ("te tel", "Telugu"), ("ml mal", "Malayalam"), ("kn kan", "Kannada"),
    ("mr mar", "Marathi"), ("si sin", "Sinhala"), ("tl tgl fil", "Filipino"), ("ka geo kat", "Georgian"), ("hy arm hye", "Armenian"),
    ("az aze", "Azerbaijani"), ("kk kaz", "Kazakh"), ("ca cat", "Catalan"), ("eu baq eus", "Basque"), ("gl glg", "Galician"),
    ("eo epo", "Esperanto"), ("ku kur", "Kurdish"), ("af afr", "Afrikaans"), ("sw swa", "Swahili"), ("my bur mya", "Burmese"),
    ("km khm", "Khmer"), ("mn mon", "Mongolian"), ("ga gle", "Irish"), ("cy wel cym", "Welsh"),
];

/// The language's name for a menu; None when the tag doesn't say ("und") or nobody knows it.
fn name(tag: &str) -> Option<&'static str> {
    let l = tag.trim().to_lowercase();
    if matches!(l.as_str(), "pt-br" | "pt_br" | "ptbr") {
        return Some("Portuguese (Brazil)");
    }
    let code = l.split(['-', '_']).next().unwrap_or("");
    NAMES.iter().find(|(codes, n)| codes.split(' ').any(|c| c == code) || n.eq_ignore_ascii_case(&l)).map(|(_, n)| *n)
}

/// What languages are compared by: the name, else the tag as it is. "" when it doesn't say.
fn lang(t: &Value) -> String {
    let l = t["lang"].as_str().unwrap_or("").trim().to_lowercase();
    if matches!(l.as_str(), "und" | "unk" | "mul" | "zxx") {
        return String::new();
    }
    name(&l).map(str::to_string).unwrap_or(l)
}

/// Not the plain track: forced only, for the hard of hearing, commentary, audio description.
fn extra(t: &Value) -> bool {
    let title = t["title"].as_str().unwrap_or("").to_lowercase();
    ["forced", "sdh", "commentary", "descri", "sign", " cc"].iter().any(|w| title.contains(w))
}

/// Which addresses to ask for a video's subtitles: {addons, type, id, stream (the playing source, or null)} ->
/// [{addon, transportUrl, url}]. The file's name, size and hash help an addon find subtitles that fit it.
pub fn requests(a: &Value) -> Vec<Value> {
    let addons = a["addons"].as_array().cloned().unwrap_or_default();
    let hints = &a["stream"]["behaviorHints"];
    let said = |k: &str| match &hints[k] {
        Value::String(s) if !s.is_empty() => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    };
    let extra: Vec<String> = ["videoHash", "videoSize", "filename"]
        .iter()
        .filter_map(|k| said(k).map(|v| format!("{k}={}", crate::newep::enc(&v))))
        .collect();
    let mut out = crate::autoplay::requests(&addons, "subtitles", a["type"].as_str().unwrap_or(""), a["id"].as_str().unwrap_or(""));
    if !extra.is_empty() {
        for r in &mut out {
            let url = r["url"].as_str().unwrap_or("").to_string();
            if let Some(base) = url.strip_suffix(".json") {
                r["url"] = json!(format!("{base}/{}.json", extra.join("&")));
            }
        }
    }
    out
}

/// The addons' subtitles as menu rows: {answers: [{addon, answer}], languages: [the viewer's, most wanted first]} ->
/// [{url, lang, label ("English"), detail ("OpenSubtitles · 2")}]. The viewer's languages come first, the others by
/// name; within one the addons' own order (best fit first) stays, and only the first few are listed.
pub fn rows(a: &Value) -> Vec<Value> {
    let wanted: Vec<String> =
        a["languages"].as_array().map(|l| l.iter().map(|x| lang(&json!({ "lang": x }))).filter(|x| !x.is_empty()).collect()).unwrap_or_default();
    let mut groups: Vec<(String, Vec<Value>)> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for one in a["answers"].as_array().into_iter().flatten() {
        let addon = one["addon"].as_str().unwrap_or("Addon");
        for s in one["answer"]["subtitles"].as_array().into_iter().flatten() {
            let (Some(url), Some(tag)) = (s["url"].as_str(), s["lang"].as_str()) else { continue };
            if !(url.starts_with("http://") || url.starts_with("https://")) || !seen.insert(url.to_string()) {
                continue;
            }
            let label = name(tag).map(str::to_string).unwrap_or_else(|| tag.trim().to_string());
            let at = groups.iter().position(|g| g.0 == label).unwrap_or_else(|| {
                groups.push((label.clone(), vec![]));
                groups.len() - 1
            });
            let list = &mut groups[at].1;
            if list.len() < if wanted.contains(&label) { MINE } else { OTHERS } {
                let n = list.len() + 1;
                list.push(json!({"url": url, "lang": tag, "label": label, "detail": if n > 1 { format!("{addon} · {n}") } else { addon.to_string() }}));
            }
        }
    }
    let place = |label: &str| wanted.iter().position(|w| w == label).unwrap_or(wanted.len());
    groups.sort_by(|x, y| place(&x.0).cmp(&place(&y.0)).then_with(|| x.0.cmp(&y.0)));
    groups.into_iter().flat_map(|g| g.1).collect()
}

/// The viewer picked a track in the menu: {saved (what `remember` returned before for this show, or null), kind ("aid" or
/// "sid"), id (null or below 0: subtitles off), tracks (as the player lists them), addon (the row, when the subtitles
/// came from an addon)} -> what to keep for the show.
pub fn remember(a: &Value) -> Value {
    let mut saved = if a["saved"].is_object() { a["saved"].clone() } else { json!({}) };
    let kind = if a["kind"] == "aid" { "audio" } else { "sub" };
    let id = a["id"].as_f64().filter(|i| *i >= 0.0);
    let pick = if a["addon"].is_object() {
        json!({"lang": a["addon"]["lang"], "addon": true})
    } else if let Some(id) = id {
        let track = a["tracks"].as_array().into_iter().flatten().find(|t| t["type"] == kind && t["id"].as_f64() == Some(id));
        match track {
            Some(t) => json!({"lang": t["lang"], "title": t["title"]}),
            None => return saved,
        }
    } else if kind == "sub" {
        json!({"off": true})
    } else {
        return saved;
    };
    saved[kind] = pick;
    saved
}

/// The remembered choice in a new file: {saved, tracks, aid (playing now, or null), rows (the addons' subtitles, null
/// when they haven't been asked), auto (Settings > Subtitles is Automatic), settings (the profile's: which language
/// Automatic turns on)}. Without a remembered choice and without `auto`, subtitles stay as they are: off. -> {aid, sid: a track's id, "no" (subtitles off) or null (leave the player's own choice), add: an addon's row
/// to hand to the player, or null, ask: the addons have to be asked first, then call again}.
pub fn recall(a: &Value) -> Value {
    let list = |kind: &str| -> Vec<&Value> { a["tracks"].as_array().into_iter().flatten().filter(|t| t["type"] == kind).collect() };
    let same = |tracks: Vec<&Value>, was: &Value| -> Vec<Value> {
        let l = lang(was);
        tracks.into_iter().filter(|t| !l.is_empty() && lang(t) == l).cloned().collect()
    };
    let titled = |tracks: &[Value], was: &Value| tracks.iter().find(|t| !was["title"].is_null() && t["title"] == was["title"]).cloned();

    let mut aid = Value::Null;
    let was = &a["saved"]["audio"];
    if was.is_object() {
        let found = same(list("audio"), was);
        let playing = found.iter().find(|t| t["id"].as_f64().is_some() && t["id"].as_f64() == a["aid"].as_f64());
        // The player's own pick stays when it is in the language already: it knows which track suits the device.
        let fine = |t: &Value| extra(t) == extra(was);
        let pick = titled(&found, was)
            .or_else(|| playing.filter(|t| fine(t)).cloned())
            .or_else(|| found.iter().find(|t| fine(t)).cloned())
            .or_else(|| playing.cloned())
            .or_else(|| found.first().cloned());
        if let Some(t) = pick {
            if t["id"].as_f64() != a["aid"].as_f64() {
                aid = t["id"].clone();
            }
        }
    }

    let (mut sid, mut add, mut ask) = (Value::Null, Value::Null, false);
    let auto = if a["auto"] == true { json!({"lang": languages(&json!({"settings": a["settings"]}))[0]}) } else { Value::Null };
    let was = if a["saved"]["sub"].is_object() { &a["saved"]["sub"] } else { &auto };
    if was["off"] == true {
        sid = json!("no");
    } else if was.is_object() {
        let found = same(list("sub"), was);
        // The file's own subtitles fit it best; an addon's are next, then a track of another kind (forced, SDH).
        if let Some(t) = titled(&found, was).or_else(|| found.iter().find(|t| extra(t) == extra(was)).cloned()) {
            sid = t["id"].clone();
        } else if a["rows"].is_null() && !lang(was).is_empty() {
            ask = true;
        } else if let Some(r) = a["rows"].as_array().into_iter().flatten().find(|r| !lang(was).is_empty() && lang(r) == lang(was)) {
            add = r.clone();
        } else if let Some(t) = found.first() {
            sid = t["id"].clone();
        }
    }
    json!({"aid": aid, "sid": sid, "add": add, "ask": ask})
}

/// The same sound and subtitles in another file of the same video. {before, after: track lists as the players report
/// them ({id, type, lang, title}), aid, sid: what was on, null for none} -> {aid, sid}: a track's id, "no" (subtitles
/// off), or null to leave the player's own choice.
pub fn match_tracks(a: &Value) -> Value {
    let list = |v: &Value, kind: &str| -> Vec<Value> { v.as_array().map(|l| l.iter().filter(|t| t["type"] == kind).cloned().collect()).unwrap_or_default() };
    let find = |kind: &str, id: &Value| -> Value {
        let before = list(&a["before"], kind);
        let Some(was) = before.iter().find(|t| t["id"].as_f64().is_some() && t["id"].as_f64() == id.as_f64()) else { return Value::Null };
        let after = list(&a["after"], kind);
        let same: Vec<&Value> = after.iter().filter(|t| !lang(t).is_empty() && lang(t) == lang(was)).collect();
        same.iter()
            .find(|t| !was["title"].is_null() && t["title"] == was["title"])
            .or_else(|| same.iter().find(|t| extra(t) == extra(was)))
            .or_else(|| same.first())
            .map(|t| t["id"].clone())
            .unwrap_or(Value::Null)
    };
    let none = a["sid"].as_f64().is_none_or(|s| s < 0.0);
    json!({"aid": find("audio", &a["aid"]), "sid": if none { json!("no") } else { find("sub", &a["sid"]) }})
}

/// The languages a viewer's subtitles are listed by: what was picked for this show, then Settings' subtitle and audio
/// languages. {saved, settings} -> codes.
pub fn languages(a: &Value) -> Vec<Value> {
    let mut out: Vec<Value> = vec![];
    for v in [&a["saved"]["sub"]["lang"], &a["settings"]["subtitlesLanguage"], &a["settings"]["audioLanguage"]] {
        if v.as_str().is_some_and(|s| !s.is_empty()) {
            out.push(v.clone());
        }
    }
    if out.is_empty() {
        out.push(json!(preferred_code(None)));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asks_with_the_file_name() {
        let addon = json!({"transportUrl": "https://s.example/manifest.json", "manifest": {"name": "Subs", "resources": ["subtitles"], "types": ["series"], "idPrefixes": ["tt"]}});
        let r = requests(&json!({"addons": [addon], "type": "series", "id": "tt1:1:2", "stream": {"behaviorHints": {"filename": "A B.mkv", "videoSize": 12}}}));
        assert_eq!(r[0]["url"], "https://s.example/subtitles/series/tt1%3A1%3A2/videoSize=12&filename=A%20B.mkv.json");
        let r = requests(&json!({"addons": [addon], "type": "series", "id": "tt1:1:2", "stream": null}));
        assert_eq!(r[0]["url"], "https://s.example/subtitles/series/tt1%3A1%3A2.json");
    }

    #[test]
    fn lists_mine_first_and_only_a_few() {
        let many: Vec<Value> = (0..40).map(|i| json!({"id": i, "url": format!("https://x/{i}"), "lang": if i % 2 == 0 { "ara" } else { "eng" }})).collect();
        let r = rows(&json!({"answers": [{"addon": "Open", "answer": {"subtitles": many}}, {"addon": "B", "answer": {"subtitles": [
            {"url": "https://x/1", "lang": "eng"}, {"url": "file:///x", "lang": "eng"}, {"url": "https://x/z", "lang": "qqq"}, {"lang": "eng"}]}},
            {"addon": "C", "answer": null}], "languages": ["en"]}));
        assert_eq!(r.len(), MINE + OTHERS + 1);
        assert_eq!((r[0]["label"].as_str(), r[0]["detail"].as_str(), r[1]["detail"].as_str()), (Some("English"), Some("Open"), Some("Open · 2")));
        assert_eq!(r[MINE]["label"], "Arabic");
        assert_eq!(r.last().unwrap()["label"], "qqq");
        assert_eq!(name("pt-BR"), name("pob"));
    }

    fn file() -> Value {
        json!([{"id": 1, "type": "audio", "lang": "eng"}, {"id": 2, "type": "audio", "lang": "jpn", "title": "Stereo"}, {"id": 3, "type": "audio", "lang": "eng", "title": "Commentary"},
            {"id": 4, "type": "sub", "lang": "eng", "title": "Forced"}, {"id": 5, "type": "sub", "lang": "eng", "title": "Full"}, {"id": 6, "type": "sub", "lang": "spa"}])
    }

    #[test]
    fn the_next_episode_keeps_the_choice() {
        let s = remember(&json!({"saved": null, "kind": "aid", "id": 2, "tracks": file()}));
        assert_eq!(s, json!({"audio": {"lang": "jpn", "title": "Stereo"}}));
        let s = remember(&json!({"saved": s, "kind": "sid", "id": 5, "tracks": file()}));
        let next = json!([{"id": 7, "type": "audio", "lang": "en"}, {"id": 8, "type": "audio", "lang": "ja"}, {"id": 1, "type": "sub", "lang": "en", "title": "Forced"}, {"id": 2, "type": "sub", "lang": "en"}]);
        assert_eq!(recall(&json!({"saved": s, "tracks": next, "aid": 7})), json!({"aid": 8, "sid": 2, "add": null, "ask": false}));
        // Off stays off, and a choice that was never made changes nothing.
        let off = remember(&json!({"saved": s, "kind": "sid", "id": null, "tracks": file()}));
        assert_eq!(recall(&json!({"saved": off, "tracks": next, "aid": 8})), json!({"aid": null, "sid": "no", "add": null, "ask": false}));
        assert_eq!(recall(&json!({"saved": {}, "tracks": next, "aid": 7})), json!({"aid": null, "sid": null, "add": null, "ask": false}));
        // The player's better track in the same language stays.
        let en = json!({"audio": {"lang": "eng", "title": "DTS 5.1"}});
        let two = json!([{"id": 1, "type": "audio", "lang": "eng"}, {"id": 2, "type": "audio", "lang": "eng"}]);
        assert_eq!(recall(&json!({"saved": en, "tracks": two, "aid": 2}))["aid"], Value::Null);
    }

    #[test]
    fn subtitles_from_an_addon_when_the_file_has_none() {
        let s = remember(&json!({"saved": null, "kind": "sid", "id": null, "tracks": [], "addon": {"url": "https://x/1", "lang": "eng"}}));
        let forced = json!([{"id": 1, "type": "sub", "lang": "eng", "title": "Forced"}]);
        assert_eq!(recall(&json!({"saved": s, "tracks": forced, "rows": null}))["ask"], true);
        let rows = json!([{"url": "https://x/2", "lang": "en"}]);
        assert_eq!(recall(&json!({"saved": s, "tracks": forced, "rows": rows}))["add"]["url"], "https://x/2");
        assert_eq!(recall(&json!({"saved": s, "tracks": forced, "rows": []})), json!({"aid": null, "sid": 1, "add": null, "ask": false}));
        assert_eq!(recall(&json!({"saved": s, "tracks": file(), "rows": null}))["sid"], 5);
    }

    #[test]
    fn automatic_only_when_asked_for() {
        let eng = json!({"subtitlesLanguage": "eng"});
        assert_eq!(recall(&json!({"saved": null, "settings": eng, "tracks": file(), "rows": null})), json!({"aid": null, "sid": null, "add": null, "ask": false}));
        assert_eq!(recall(&json!({"saved": null, "auto": true, "settings": eng, "tracks": file(), "rows": null}))["sid"], 5);
        assert_eq!(recall(&json!({"saved": null, "auto": true, "settings": {"subtitlesLanguage": null}, "tracks": file(), "rows": null}))["sid"], 5);
        assert_eq!(recall(&json!({"saved": null, "auto": true, "settings": eng, "tracks": [], "rows": null}))["ask"], true);
        // Turned off for this show: Automatic leaves it off.
        assert_eq!(recall(&json!({"saved": {"sub": {"off": true}}, "auto": true, "settings": eng, "tracks": file(), "rows": null}))["sid"], "no");
    }

    #[test]
    fn whose_languages() {
        assert_eq!(languages(&json!({"saved": {"sub": {"lang": "spa"}}, "settings": {"subtitlesLanguage": null, "audioLanguage": "eng"}})), [json!("spa"), json!("eng")]);
        assert_eq!(languages(&json!({})), [json!("eng")]);
    }

    #[test]
    fn same_tracks() {
        let before = json!([{"id": 1, "type": "audio", "lang": "eng"}, {"id": 2, "type": "audio", "lang": "ja"}, {"id": 1, "type": "sub", "lang": "eng", "title": "SDH"}, {"id": 2, "type": "sub", "lang": "eng"}]);
        let after = json!([{"id": 1, "type": "audio", "lang": "jpn"}, {"id": 2, "type": "audio", "lang": "eng"}, {"id": 4, "type": "sub", "lang": "en", "title": "Forced"}, {"id": 5, "type": "sub", "lang": "en", "title": "English"}]);
        assert_eq!(match_tracks(&json!({"before": before, "after": after, "aid": 2, "sid": 2})), json!({"aid": 1, "sid": 5}));
        assert_eq!(match_tracks(&json!({"before": before, "after": after, "aid": 1, "sid": -1})), json!({"aid": 2, "sid": "no"}));
        assert_eq!(match_tracks(&json!({"before": before, "after": [], "aid": 1, "sid": 2})), json!({"aid": null, "sid": null}));
    }
}
