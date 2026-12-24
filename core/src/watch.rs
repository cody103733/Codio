//! While a video plays: is the source still working, is the internet fast enough for it, and is there a better one?
//!
//! Each app calls `watch` every couple of seconds with what its player reports and does what comes back:
//!   "lost"  the picture has stood still for a long time: move to the next source, at the same spot
//!   "slow"  the video keeps stopping to load: move to a lighter file (`switch` with mode "lighter")
//!   "have"  look for a better match among the sources found when the video started (slow addons answer late)
//!   "ask"   ask the addons again, then look for a better match
//! `switch` picks the source, `probe` says whether it really answers with a video before the player is moved to it,
//! and `match_tracks` finds the sound and subtitles that were on in the new file.
//!
//! A source the viewer picked by hand is never swapped.

use crate::episode::source_fit;
use crate::language::{language_rank, preferred_code};
use crate::quality::{is_cached, is_uncached, parse_quality, parse_runtime_minutes, parse_size_gb, Quality};
use crate::rank::{rank_streams, stream_text, Options, Settings, Stream};
use serde_json::{json, Value};

/// The picture stands still this long: the source is gone (or the internet is; the app checks the next one answers).
const LOST_MS: f64 = 30_000.0;
/// Waits shorter than this are not counted, nor are those in the first moments after a start or a jump.
const WAIT_MS: f64 = 1_500.0;
const SETTLE_MS: f64 = 15_000.0;
/// Waits are remembered this long: three of them, or two that add up to 12 s, mean the internet is too slow.
const WAITS_KEPT_MS: f64 = 5.0 * 60_000.0;
/// No better source this close to the end (seconds).
const WORTH_IT_S: f64 = 300.0;
const FIRST_LOOK_MS: f64 = 20_000.0;
const ASK_EVERY_MS: f64 = 5.0 * 60_000.0;

fn num(v: &Value) -> f64 {
    v.as_f64().unwrap_or(0.0)
}

fn on(v: &Value) -> bool {
    v.as_bool().unwrap_or(true)
}

/// {state (what the last call returned; null after every start), dtMs (since the last call), time, duration (seconds),
/// paused, picked (by the viewer), ideal (from `switch`), settings} -> {state, do, message}.
pub fn watch(a: &Value) -> Value {
    let old = &a["state"];
    // A phone that slept in between must not count as a minute of waiting.
    let dt = num(&a["dtMs"]).clamp(0.0, 5000.0);
    let (time, duration) = (num(&a["time"]), num(&a["duration"]));
    let clock = num(&old["clock"]) + dt;
    let mut played = num(&old["played"]);
    let mut stalled = num(&old["stalled"]);
    let mut settled = num(&old["settled"]);
    let mut waits: Vec<(f64, f64)> = old["waits"]
        .as_array()
        .map(|l| l.iter().map(|w| (num(&w[0]), num(&w[1]))).filter(|w| clock - w.0 < WAITS_KEPT_MS).collect())
        .unwrap_or_default();
    let mut checks = num(&old["checks"]);
    let mut checked = num(&old["checked"]);
    let mut told = old["told"].as_bool().unwrap_or(false);
    let mut act: Option<&str> = None;
    let mut message = Value::Null;

    let settings = &a["settings"];
    let auto = !a["picked"].as_bool().unwrap_or(false) && settings["enabled"].as_bool().unwrap_or(false);
    let moves = on(&settings["switchBetter"]);
    let step = if old.is_null() { 0.0 } else { time - num(&old["time"]) };

    if a["paused"].as_bool().unwrap_or(false) {
        stalled = 0.0;
        settled = 0.0;
    } else if step < -0.5 || step > dt / 1000.0 * 4.0 + 3.0 {
        // A jump. Loading after it is normal.
        stalled = 0.0;
        settled = 0.0;
    } else if step * 1000.0 < dt * 0.25 {
        stalled += dt;
    } else {
        if stalled >= WAIT_MS && settled >= SETTLE_MS {
            waits.push((clock, stalled));
        }
        stalled = 0.0;
        settled += dt;
        played += dt;
    }

    let left = if duration > 0.0 { duration - time } else { 0.0 };
    let ending = duration > 0.0 && left < 15.0;
    let too_slow = waits.len() >= 3 || (waits.len() == 2 && waits.iter().map(|w| w.1).sum::<f64>() >= 12_000.0);
    if ending || old.is_null() {
    } else if stalled >= LOST_MS {
        // Asked again after as long a wait if nothing else answered (the internet is out).
        stalled = 0.0;
        if auto && on(&settings["skipOnError"]) {
            act = Some("lost");
            message = json!("This source stopped sending.");
        }
    } else if too_slow {
        waits.clear();
        if auto && moves {
            act = Some("slow");
            message = json!("Your internet is too slow for this source. Moving to a lighter one.");
        } else if !told {
            told = true;
            message = json!("Your internet looks too slow for this source. A smaller one in Sources may play better.");
        }
    } else if auto && moves && !a["ideal"].as_bool().unwrap_or(false) && stalled == 0.0 && settled >= SETTLE_MS && left >= WORTH_IT_S {
        // Every 5 minutes at first, then every 10, then every 15: addons don't like being asked all the time.
        if checks == 0.0 && played >= FIRST_LOOK_MS {
            act = Some("have");
        } else if checks > 0.0 && clock - checked >= ASK_EVERY_MS * checks.min(3.0) {
            act = Some("ask");
        }
        if act.is_some() {
            checks += 1.0;
            checked = clock;
        }
    }
    json!({
        "state": {"clock": clock, "time": time, "played": played, "stalled": stalled, "settled": settled, "checks": checks,
            "checked": checked, "told": told, "waits": waits.iter().map(|w| json!([w.0, w.1])).collect::<Vec<_>>()},
        "do": act, "message": message,
    })
}

/// What a file of this quality usually needs, for sources that don't say their size.
fn usual_mbps(q: Option<Quality>) -> f64 {
    match q.map(Quality::height) {
        Some(2160) => 25.0,
        Some(1440) => 12.0,
        Some(1080) | None => 8.0,
        Some(720) => 4.0,
        _ => 2.0,
    }
}

/// The quality of a playing picture, by its size (a 1920x800 "scope" encode is still 1080p).
fn quality_of_size(w: f64, h: f64) -> Option<Quality> {
    if !(w > 0.0 && h > 0.0) {
        return None;
    }
    let lines = h.max(w * 9.0 / 16.0);
    Quality::parse_name(match lines as i64 {
        1800.. => "2160p",
        1200..=1799 => "1440p",
        900..=1199 => "1080p",
        600..=899 => "720p",
        _ => "480p",
    })
}

struct Seen {
    quality: Option<Quality>,
    mbps: f64,
    waiting: bool,
    /// Another show's file, or sound only in another language.
    wrong: bool,
}

fn look(s: &Stream, options: &Options) -> Seen {
    let text = stream_text(s);
    let quality = parse_quality(&text);
    let minutes = options.runtime.as_deref().and_then(parse_runtime_minutes);
    let known = match (parse_size_gb(&text), minutes) {
        (Some(size), Some(m)) if m >= 20 => Some(size * 8000.0 / (m as f64 * 60.0)),
        _ => None,
    };
    Seen {
        quality,
        mbps: known.unwrap_or_else(|| usual_mbps(quality)),
        waiting: is_uncached(&text) && !is_cached(&text),
        wrong: source_fit(&text, options.want.as_ref()) > 0 || language_rank(&text, options.audio_language.as_deref()) > 0,
    }
}

/// Which source to move to. {mode: "better" (a closer match than the one playing), "lighter" (the internet is too slow
/// for it) or "next" (it died), streams, playing (that source, as an addon gave it, or null), width, height (its
/// picture), failed (addresses that didn't play), capMbps (what the internet managed, from an earlier "lighter"),
/// settings, options}
/// -> {ideal (the playing one is what the settings ask for), pick (a candidate as in `rank`, or null), rest (more
/// candidates, for when that one fails), capMbps}.
pub fn switch(mode: &str, streams: &[Stream], playing: Option<&Stream>, size: (f64, f64), failed: &[String], cap: f64, settings: &Settings, options: &Options) -> Value {
    let now = playing.map(|p| look(p, options));
    let quality = now.as_ref().and_then(|n| n.quality).or_else(|| quality_of_size(size.0, size.1));
    let wrong = now.as_ref().is_some_and(|n| n.wrong);
    let preferred = Quality::parse_name(&settings.preferred_quality).unwrap_or(Quality::Q1080);
    let mut cap = if cap > 0.0 { cap } else { f64::INFINITY };
    if mode == "lighter" {
        let current = now.as_ref().map(|n| n.mbps).filter(|_| quality.is_some()).unwrap_or_else(|| usual_mbps(quality));
        cap = cap.min(current * 0.7);
    }
    let link = |s: &Stream| s.deep_links.as_ref().and_then(|d| d.player.clone()).unwrap_or_default();
    let current = playing.and_then(|p| p.url.clone());
    let others: Vec<Stream> = streams
        .iter()
        .filter(|s| s.url.is_none() || s.url != current)
        .filter(|s| !failed.iter().any(|f| Some(f) == s.url.as_ref() || *f == link(s)))
        .cloned()
        .collect();
    let rank = |list: &[Stream], keep: f64| rank_streams(list, &Settings { max_attempts: keep, ..settings.clone() }, options);

    // Moving on purpose only goes to a source that starts right away, is the right show and language, and says its quality.
    let fits: Vec<Stream> = others
        .iter()
        .filter(|s| {
            let x = look(s, options);
            let Some(q) = x.quality else { return false };
            if x.waiting || x.wrong || x.mbps > cap {
                return false;
            }
            if settings.max_bitrate_mbps > 0.0 && x.mbps > settings.max_bitrate_mbps {
                return false;
            }
            let closer = match quality {
                Some(p) if p.height() < preferred.height() => q.height() > p.height() && q.height() <= preferred.height(),
                Some(p) => p != preferred && q == preferred,
                None => q == preferred,
            };
            match mode {
                "better" => closer || (wrong && Some(q) == quality),
                "lighter" => true,
                _ => false,
            }
        })
        .cloned()
        .collect();
    let pick = rank(&fits, 1.0).into_iter().next();
    let rest: Vec<_> = rank(&others, settings.max_attempts)
        .into_iter()
        .filter(|c| pick.as_ref().is_none_or(|p| p.link != c.link))
        .collect();
    // On a slow line the sources it can carry go first.
    let (mut light, heavy): (Vec<_>, Vec<_>) = rest.into_iter().partition(|c| c.mbps.unwrap_or_else(|| usual_mbps(c.quality)) <= cap);
    light.extend(heavy);
    json!({
        "ideal": quality == Some(preferred) && !wrong,
        "pick": pick, "rest": light,
        "capMbps": if cap.is_finite() { json!(cap) } else { Value::Null },
    })
}

/// Does this answer (to a request for the file's first bytes) look like the video? {status, type, total (bytes of the
/// whole file, 0 when it doesn't say)}. Debrid services answer with a web page, or a short "not ready" clip.
pub fn probe(a: &Value) -> bool {
    let status = a["status"].as_i64().unwrap_or(0);
    let kind = a["type"].as_str().unwrap_or("").to_lowercase();
    let total = num(&a["total"]);
    let page = kind.starts_with("text/") || kind.contains("json") || kind.contains("html") || kind.starts_with("image/");
    let playlist = kind.contains("mpegurl");
    (status == 200 || status == 206) && (playlist || !page) && (playlist || total <= 0.0 || total >= 20.0 * 1024.0 * 1024.0)
}

fn extra(t: &Value) -> bool {
    let title = t["title"].as_str().unwrap_or("").to_lowercase();
    ["forced", "sdh", "commentary", "descri", "sign", " cc"].iter().any(|w| title.contains(w))
}

/// The same sound and subtitles in the new file. {before, after: track lists as the players report them ({id, type,
/// lang, title}), aid, sid: what was on, null for none} -> {aid, sid}: a track's id, "no" (subtitles off), or null to
/// leave the player's own choice.
pub fn match_tracks(a: &Value) -> Value {
    let list = |v: &Value, kind: &str| -> Vec<Value> { v.as_array().map(|l| l.iter().filter(|t| t["type"] == kind).cloned().collect()).unwrap_or_default() };
    // preferred_code answers English for what it doesn't know, so a code it can't place is compared as it is.
    let lang = |t: &Value| {
        let l = t["lang"].as_str().unwrap_or("").to_lowercase();
        let l = l.split('-').next().unwrap_or("").to_string();
        let code = preferred_code(Some(&l));
        if l.is_empty() || (code == "eng" && l != "en" && l != "eng") { l } else { code.to_string() }
    };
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

#[cfg(test)]
mod tests {
    use super::*;

    struct Play {
        state: Value,
        time: f64,
        settings: Value,
        picked: bool,
        ideal: bool,
    }

    impl Play {
        fn new() -> Play {
            Play { state: Value::Null, time: 100.0, settings: crate::autoplay::settings(&json!({"enabled": true}), false, false), picked: false, ideal: false }
        }
        /// Runs for `s` seconds, moving or standing still; what was asked for along the way.
        fn run(&mut self, s: f64, moving: bool) -> Vec<String> {
            let mut out = vec![];
            for _ in 0..(s / 2.0) as usize {
                self.time += if moving { 2.0 } else { 0.0 };
                let r = watch(&json!({"state": self.state, "dtMs": 2000, "time": self.time, "duration": 7200, "paused": false,
                    "picked": self.picked, "ideal": self.ideal, "settings": self.settings}));
                self.state = r["state"].clone();
                if let Some(d) = r["do"].as_str() {
                    out.push(d.to_string());
                }
            }
            out
        }
    }

    #[test]
    fn looks_for_better_less_and_less_often() {
        let mut p = Play::new();
        assert_eq!(p.run(18.0, true), Vec::<String>::new());
        assert_eq!(p.run(10.0, true), ["have"]);
        assert_eq!(p.run(290.0, true), Vec::<String>::new());
        assert_eq!(p.run(20.0, true), ["ask"]);
        assert_eq!(p.run(570.0, true), Vec::<String>::new());
        assert_eq!(p.run(60.0, true), ["ask"]);
        p.ideal = true;
        assert_eq!(p.run(3000.0, true), Vec::<String>::new());
        let mut p = Play::new();
        p.picked = true;
        assert_eq!(p.run(3000.0, true), Vec::<String>::new());
        let mut p = Play::new();
        p.settings["switchBetter"] = json!(false);
        assert_eq!(p.run(3000.0, true), Vec::<String>::new());
        // Not in the last minutes.
        let mut p = Play::new();
        p.time = 6950.0;
        assert_eq!(p.run(200.0, true), Vec::<String>::new());
    }

    #[test]
    fn a_dead_source() {
        let mut p = Play::new();
        p.ideal = true;
        p.run(60.0, true);
        assert_eq!(p.run(28.0, false), Vec::<String>::new());
        assert_eq!(p.run(4.0, false), ["lost"]);
        assert_eq!(p.run(28.0, false), ["lost"]); // nothing answered: asked again
        p.picked = true;
        assert_eq!(p.run(120.0, false), Vec::<String>::new());
        // Paused is not dead.
        let mut p = Play::new();
        p.run(60.0, true);
        for _ in 0..60 {
            let r = watch(&json!({"state": p.state, "dtMs": 2000, "time": p.time, "duration": 7200, "paused": true, "settings": p.settings}));
            assert_eq!(r["do"], Value::Null);
            p.state = r["state"].clone();
        }
    }

    #[test]
    fn slow_internet() {
        let mut p = Play::new();
        p.ideal = true;
        p.run(60.0, true);
        let mut all = vec![];
        for _ in 0..3 {
            all.extend(p.run(4.0, false));
            all.extend(p.run(30.0, true));
        }
        assert_eq!(all, ["slow"]);
        // Loading after a jump is normal.
        let mut p = Play::new();
        p.ideal = true;
        p.run(60.0, true);
        for _ in 0..5 {
            p.time += 300.0;
            assert_eq!(p.run(8.0, false), Vec::<String>::new());
            assert_eq!(p.run(8.0, true), Vec::<String>::new());
        }
        // Waits far apart are not a slow line.
        for _ in 0..5 {
            assert_eq!(p.run(4.0, false), Vec::<String>::new());
            assert_eq!(p.run(200.0, true), Vec::<String>::new());
        }
    }

    fn s(name: &str, url: &str) -> Stream {
        serde_json::from_value(json!({"name": name, "url": url, "deepLinks": {"player": url}})).unwrap()
    }

    fn go(mode: &str, streams: &[Stream], playing: &Stream, failed: &[&str], cap: f64) -> Value {
        let options = Options { runtime: Some("2h".into()), http_only: true, ..Default::default() };
        let settings = Settings { max_bitrate_mbps: 70.0, ..Default::default() };
        let failed: Vec<String> = failed.iter().map(|f| f.to_string()).collect();
        switch(mode, streams, Some(playing), (0.0, 0.0), &failed, cap, &settings, &options)
    }

    #[test]
    fn better_source() {
        let list = [s("720p", "https://x/7"), s("[TB download] 1080p", "https://x/wait"), s("1080p", "https://x/10"), s("4K", "https://x/4k"), s("480p", "https://x/4")];
        let r = go("better", &list, &list[0], &[], 0.0);
        assert_eq!((r["ideal"].clone(), r["pick"]["link"].clone()), (json!(false), json!("https://x/10")));
        assert!(r["rest"].as_array().unwrap().iter().all(|c| c["link"] != "https://x/10" && c["link"] != "https://x/7"));
        assert_eq!(go("better", &list, &list[0], &["https://x/10"], 0.0)["pick"], Value::Null);
        assert_eq!(go("better", &list, &list[2], &[], 0.0)["ideal"], json!(true));
        assert_eq!(go("better", &list, &list[2], &[], 0.0)["pick"], Value::Null);
        // From above the preferred quality only to the preferred one, and never to something lower.
        assert_eq!(go("better", &list, &list[3], &[], 0.0)["pick"]["link"], json!("https://x/10"));
        assert_eq!(go("better", &list, &list[3], &["https://x/10"], 0.0)["pick"], Value::Null);
        // A step closer counts too.
        assert_eq!(go("better", &list, &list[4], &["https://x/10"], 0.0)["pick"]["link"], json!("https://x/7"));
        // After a slow spell it doesn't climb back up.
        assert_eq!(go("better", &list, &list[0], &[], 5.0)["pick"], Value::Null);
    }

    #[test]
    fn lighter_source() {
        let list = [s("1080p 💾 30 GB", "https://x/a"), s("1080p 💾 25 GB", "https://x/b"), s("1080p 💾 8 GB", "https://x/c"), s("720p 💾 3 GB", "https://x/d")];
        let r = go("lighter", &list, &list[0], &[], 0.0);
        assert_eq!(r["pick"]["link"], json!("https://x/c"));
        assert!((r["capMbps"].as_f64().unwrap() - 23.33).abs() < 0.1);
        assert_eq!(r["rest"][0]["link"], json!("https://x/d"));
        let r = go("lighter", &list, &list[2], &[], r["capMbps"].as_f64().unwrap());
        assert_eq!(r["pick"]["link"], json!("https://x/d"));
        assert_eq!(go("lighter", &list, &list[3], &[], 0.0)["pick"], Value::Null);
    }

    #[test]
    fn the_answer_is_a_video() {
        assert!(probe(&json!({"status": 206, "type": "video/x-matroska", "total": 4e9})));
        assert!(probe(&json!({"status": 200, "type": "application/octet-stream", "total": 0})));
        assert!(probe(&json!({"status": 200, "type": "application/vnd.apple.mpegurl", "total": 900})));
        assert!(!probe(&json!({"status": 206, "type": "video/mp4", "total": 2e6})));
        assert!(!probe(&json!({"status": 200, "type": "text/html; charset=utf-8", "total": 0})));
        assert!(!probe(&json!({"status": 404, "type": "video/mp4", "total": 4e9})));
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
