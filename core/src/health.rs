//! Addons that don't answer: nobody waits the full time limit (sources.rs, ADDON_MS) for the same dead addon twice.
//!
//! - An addon that leaves a request unanswered for the whole limit is out. From then on the apps don't wait for it.
//! - It is asked again in the background after 1, 5, 15 and then every 30 minutes that Codio is used, with the request
//!   it failed. An answer in time puts it back.
//! - What it is out for is kept apart (sources, titles, lists, subtitles): an addon can be quick with one and hang on
//!   another. When nothing at all came from it since, its other requests aren't waited for either.
//! - The device's own connection can be what's down. So an addon is only out when a different server did answer while it
//!   was being waited for, or shortly after (`GRACE_MS`).
//! - When every addon that could help is out, they are asked anyway: waiting beats having nothing.
//! - A quick error costs no time, so it never puts an addon out.
//!
//! The apps keep `state` (an opaque object), write it to disk when told to, and send it with every call.

use serde_json::{json, Map, Value};

use crate::sources::ADDON_MS;

const MINUTE: i64 = 60_000;
/// Minutes until the next background check, by how many times in a row it didn't answer.
const RETRY: [i64; 4] = [1, 5, 15, 30];
/// An answer from another server this long after the limit still shows that the connection works.
const GRACE_MS: i64 = 10_000;
/// Out again within this time of coming back: the checks go on as far apart as they were.
const RELAPSE_MS: i64 = 6 * 60 * MINUTE;
/// The viewer is told about an addon once in this time.
const TELL_MS: i64 = 12 * 60 * MINUTE;
/// Opening the Addons page checks everything that is out, but not again right after a check.
const AGAIN_MS: i64 = 10_000;
/// Faster than this comes from the device's own cache and says nothing about the connection.
const CACHE_MS: i64 = 20;

const RESOURCES: [&str; 4] = ["stream", "meta", "catalog", "subtitles"];

struct Ask {
    base: String,
    resource: &'static str,
    host: String,
}

impl Ask {
    fn key(&self) -> String {
        format!("{}|{}", self.resource, self.base)
    }
}

/// `https://host/config/stream/movie/tt1.json` -> the addon (`https://host/config`) and what it was asked for.
/// None for anything that isn't an addon request.
fn ask(url: &str) -> Option<Ask> {
    let (at, resource) = RESOURCES.iter().filter_map(|r| url.rfind(&format!("/{r}/")).map(|i| (i, *r))).max_by_key(|(i, _)| *i)?;
    let base = &url[..at];
    let host = base.split_once("://")?.1.split('/').next()?;
    let host = host.rsplit('@').next()?.to_ascii_lowercase();
    Some(Ask { base: base.to_string(), resource, host })
}

/// On this device or the home network: it answers without an internet connection.
fn local(host: &str) -> bool {
    if host.starts_with('[') {
        return true;
    }
    let name = host.split(':').next().unwrap_or("");
    let n: Vec<u8> = name.split('.').filter_map(|p| p.parse().ok()).collect();
    if n.len() == 4 {
        return matches!((n[0], n[1]), (127, _) | (10, _) | (192, 168) | (169, 254)) || (n[0] == 172 && (16..32).contains(&n[1]));
    }
    name == "localhost" || name.ends_with(".local") || !name.contains('.')
}

struct State(Map<String, Value>);

impl State {
    fn read(v: &Value) -> State {
        let mut s = State(v.as_object().cloned().unwrap_or_default());
        for part in ["down", "back", "told", "hosts", "bases"] {
            if !s.0.get(part).is_some_and(Value::is_object) {
                s.0.insert(part.into(), json!({}));
            }
        }
        if !s.0.get("doubts").is_some_and(Value::is_array) {
            s.0.insert("doubts".into(), json!([]));
        }
        s
    }

    fn part(&mut self, name: &str) -> &mut Map<String, Value> {
        self.0.get_mut(name).and_then(Value::as_object_mut).expect("made in read()")
    }

    fn time(&self, part: &str, key: &str) -> Option<i64> {
        self.0[part].get(key)?.as_i64()
    }

    fn down(&self) -> &Map<String, Value> {
        self.0["down"].as_object().expect("made in read()")
    }

    fn is_out(&self, x: &Ask) -> bool {
        self.down().contains_key(&x.key()) || self.silent(&x.base)
    }

    /// Nothing of any kind came from this addon since something of it went out.
    fn silent(&self, base: &str) -> bool {
        let heard = self.time("bases", base).unwrap_or(i64::MIN);
        self.down().values().any(|d| d["base"] == base && int(d, "at") >= heard)
    }

    /// It is being asked again now: when the check after this one is.
    fn checking(&mut self, key: &str, now: i64) {
        if let Some(d) = self.part("down").get_mut(key) {
            if due(d, now) {
                d["n"] = json!(int(d, "n") + 1);
            }
            d["next"] = json!(now + wait(int(d, "n")));
            d["asked"] = json!(now);
        }
    }

    /// Out from now on. Returns what to tell the viewer, when there is something new to tell.
    fn out(&mut self, key: &str, base: &str, url: &str, name: &str, now: i64) -> Option<String> {
        let before = self.0["back"].get(key).filter(|b| now - int(b, "at") < RELAPSE_MS).map_or(0, |b| int(b, "n"));
        let n = before + 1;
        self.part("back").remove(key);
        self.part("down").insert(key.into(), json!({ "base": base, "url": url, "n": n, "at": now, "asked": now, "next": now + wait(n) }));
        if self.time("told", base).is_some_and(|t| now - t < TELL_MS) {
            return None;
        }
        self.part("told").insert(base.into(), json!(now));
        let name = if name.is_empty() { "An addon" } else { name };
        Some(format!("{name} isn't answering. Codio won't wait for it until it's back."))
    }

    fn tidy(&mut self, now: i64) {
        self.part("back").retain(|_, b| now - int(b, "at") < RELAPSE_MS);
        self.part("told").retain(|_, t| now - t.as_i64().unwrap_or(0) < TELL_MS);
        self.part("hosts").retain(|_, t| now - t.as_i64().unwrap_or(0) < MINUTE);
        let bases: Vec<Value> = self.down().values().map(|d| d["base"].clone()).collect();
        self.part("bases").retain(|b, _| bases.iter().any(|x| x == b));
    }

    fn value(self) -> Value {
        Value::Object(self.0)
    }
}

fn int(v: &Value, k: &str) -> i64 {
    v[k].as_i64().unwrap_or(0)
}

fn whole(v: &Value, k: &str) -> i64 {
    v[k].as_f64().unwrap_or(0.0) as i64
}

fn wait(n: i64) -> i64 {
    RETRY[(n.max(1) as usize - 1).min(RETRY.len() - 1)] * MINUTE
}

/// Time for the next check (also when the device's clock was set back).
fn due(d: &Value, now: i64) -> bool {
    now >= int(d, "next") || now < int(d, "at")
}

/// `addonPlan {state, urls, must, peers, now}` -> `{state, plan, save}`: for each request "ask" (and wait for it), "check"
/// (send it, but don't wait: it was out and this is its next try) or "skip". `must`: the viewer is after exactly this,
/// so when nothing is left to wait for, everything is asked after all. `peers`: the manifest addresses of the addons
/// that offer the same kind of thing (Home's rows are asked for one by one): when all of those are out, it is asked too.
pub fn plan(a: &Value) -> Value {
    let now = whole(a, "now");
    let mut s = State::read(&a["state"]);
    let asks: Vec<Option<Ask>> = a["urls"].as_array().map(|l| l.iter().map(|u| ask(u.as_str().unwrap_or(""))).collect()).unwrap_or_default();
    let mut plan: Vec<&str> = asks
        .iter()
        .map(|x| match x {
            Some(x) => match s.down().get(&x.key()) {
                Some(d) if due(d, now) => "check",
                Some(_) => "skip",
                None if s.silent(&x.base) => "check",
                None => "ask",
            },
            None => "ask",
        })
        .collect();
    let alone = match (a["peers"].as_array(), asks.iter().flatten().next()) {
        (Some(peers), Some(x)) => peers.iter().filter_map(Value::as_str).all(|p| {
            let base = p.strip_suffix("/manifest.json").unwrap_or(p).to_string();
            s.is_out(&Ask { base, resource: x.resource, host: String::new() })
        }),
        _ => false,
    };
    if (alone || a["must"].as_bool().unwrap_or(false)) && !plan.contains(&"ask") {
        plan.iter_mut().for_each(|p| *p = "ask");
    }
    let mut save = false;
    for (x, p) in asks.iter().zip(&plan) {
        if let (Some(x), true) = (x, *p != "skip") {
            let key = x.key();
            if s.down().contains_key(&key) {
                s.checking(&key, now);
                save = true;
            }
        }
    }
    json!({ "state": s.value(), "plan": plan, "save": save })
}

/// `addonHeard {state, url, name, ok, ms, now}` -> `{state, save, notice}`: how a request ended. `ok`: the server
/// answered, even if only to say it has nothing. `ms`: how long it took. `notice`: words to show the viewer, or null.
pub fn heard(a: &Value) -> Value {
    let (now, ms) = (whole(a, "now"), whole(a, "ms"));
    let (url, name) = (a["url"].as_str().unwrap_or(""), a["name"].as_str().unwrap_or(""));
    let mut s = State::read(&a["state"]);
    let mut notice = None;
    let mut save = false;
    let limit = ADDON_MS as i64;
    if let Some(x) = ask(url) {
        let key = x.key();
        if a["ok"].as_bool().unwrap_or(false) {
            if let Some(d) = s.part("down").remove(&key) {
                s.part("back").insert(key, json!({ "n": int(&d, "n"), "at": now }));
                save = true;
            }
            s.part("bases").insert(x.base.clone(), json!(now));
            if ms >= CACHE_MS && !local(&x.host) {
                s.part("hosts").insert(x.host.clone(), json!(now));
                // The connection works, so whoever was silent just now has itself to blame.
                let doubts = s.0["doubts"].as_array().cloned().unwrap_or_default();
                let (sure, rest): (Vec<Value>, Vec<Value>) = doubts
                    .into_iter()
                    .filter(|d| now <= int(d, "at") + GRACE_MS)
                    .partition(|d| d["host"] != x.host.as_str() && now >= int(d, "from"));
                s.0.insert("doubts".into(), json!(rest));
                for d in sure {
                    let text = |k: &str| d[k].as_str().unwrap_or("").to_string();
                    let answered_since = s.time("bases", &text("base")).is_some_and(|t| t > int(&d, "at"));
                    if answered_since || s.down().contains_key(&text("key")) {
                        continue;
                    }
                    let told = s.out(&text("key"), &text("base"), &text("url"), &text("name"), now);
                    notice = notice.or(told);
                    save = true;
                }
            }
        } else if ms * 10 >= limit * 9 && ms <= limit * 3 && !s.down().contains_key(&key) {
            // (Much longer than the limit: the device was asleep meanwhile.)
            let from = now - ms;
            let works = s.0["hosts"].as_object().is_some_and(|h| h.iter().any(|(host, t)| *host != x.host && t.as_i64().unwrap_or(0) >= from));
            if works {
                notice = s.out(&key, &x.base, url, name, now);
                save = true;
            } else if let Some(l) = s.0.get_mut("doubts").and_then(Value::as_array_mut) {
                l.retain(|d| now <= int(d, "at") + GRACE_MS && d["key"] != key.as_str());
                l.push(json!({ "key": key, "base": x.base, "host": x.host, "url": url, "name": name, "from": from, "at": now }));
            }
        }
        s.tidy(now);
    }
    json!({ "state": s.value(), "save": save, "notice": notice })
}

/// `addonChecks {state, addons, all, now}` -> `{state, urls, save}`: what to ask in the background now. `addons`: the
/// installed ones' manifest addresses; the others are forgotten. `all`: also those not due yet (the Addons page).
pub fn checks(a: &Value) -> Value {
    let now = whole(a, "now");
    let all = a["all"].as_bool().unwrap_or(false);
    let mut s = State::read(&a["state"]);
    let mut save = false;
    if let Some(addons) = a["addons"].as_array() {
        let bases: Vec<&str> = addons.iter().filter_map(Value::as_str).map(|u| u.strip_suffix("/manifest.json").unwrap_or(u)).collect();
        let before = s.down().len();
        s.part("down").retain(|_, d| bases.contains(&d["base"].as_str().unwrap_or("")));
        save = s.down().len() != before;
    }
    let keys: Vec<String> = s.down().iter().filter(|(_, d)| due(d, now) || (all && now - int(d, "asked") >= AGAIN_MS)).map(|(k, _)| k.clone()).collect();
    let mut urls = Vec::new();
    for k in keys {
        urls.push(s.down()[&k]["url"].clone());
        s.checking(&k, now);
        save = true;
    }
    json!({ "state": s.value(), "urls": urls, "save": save })
}

/// `addonsDown {state, now}` -> `{base: text}`: the line under an addon's name on the Addons page.
pub fn down(a: &Value) -> Value {
    let now = whole(a, "now");
    let s = State::read(&a["state"]);
    let mut out = Map::new();
    for d in s.down().values() {
        let Some(base) = d["base"].as_str() else { continue };
        if out.contains_key(base) {
            continue;
        }
        let mine: Vec<(&String, &Value)> = s.down().iter().filter(|(_, x)| x["base"] == base).collect();
        let what = if s.silent(base) {
            "Not answering".to_string()
        } else {
            let words: Vec<&str> = [("stream", "sources"), ("meta", "title details"), ("catalog", "lists"), ("subtitles", "subtitles")]
                .iter()
                .filter(|(r, _)| mine.iter().any(|(k, _)| k.starts_with(&format!("{r}|"))))
                .map(|(_, w)| *w)
                .collect();
            format!("Not answering for {}", words.join(" and "))
        };
        let next = mine.iter().map(|(_, x)| int(x, "next")).min().unwrap_or(now) - now;
        let when = match (next + MINUTE - 1) / MINUTE {
            i64::MIN..=0 => "soon".to_string(),
            1 => "in a minute".to_string(),
            m => format!("in {m} minutes"),
        };
        out.insert(base.into(), json!(format!("{what}, so Codio isn't waiting for it. Next check {when}.")));
    }
    Value::Object(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const DEAD: &str = "https://dead.example/key=1/stream/movie/tt1.json";
    const GOOD: &str = "https://good.example/stream/movie/tt1.json";
    const T: i64 = 1_800_000_000_000;

    struct App(Value);

    impl App {
        fn new() -> App {
            App(Value::Null)
        }
        fn heard(&mut self, url: &str, ok: bool, ms: i64, now: i64) -> Option<String> {
            let r = heard(&json!({"state": self.0, "url": url, "name": "Dead", "ok": ok, "ms": ms, "now": now}));
            self.0 = r["state"].clone();
            r["notice"].as_str().map(String::from)
        }
        fn plan(&mut self, urls: &[&str], must: bool, now: i64) -> Vec<String> {
            let r = plan(&json!({"state": self.0, "urls": urls, "must": must, "now": now}));
            self.0 = r["state"].clone();
            serde_json::from_value(r["plan"].clone()).unwrap()
        }
        fn checks(&mut self, all: bool, now: i64) -> usize {
            let r = checks(&json!({"state": self.0, "all": all, "now": now, "addons": ["https://dead.example/key=1/manifest.json"]}));
            self.0 = r["state"].clone();
            r["urls"].as_array().unwrap().len()
        }
        /// The good addon answers, the dead one runs into the limit.
        fn dead() -> App {
            let mut a = App::new();
            a.heard(GOOD, true, 300, T - 4700);
            assert!(a.heard(DEAD, false, 5003, T).unwrap().starts_with("Dead isn't answering"));
            a
        }
    }

    #[test]
    fn one_timeout_and_nobody_waits_again() {
        let mut a = App::dead();
        assert_eq!(a.plan(&[GOOD, DEAD], true, T + 1000), ["ask", "skip"]);
        // A minute later it gets its next try, without anyone waiting; then not again for five.
        assert_eq!(a.plan(&[GOOD, DEAD], true, T + 61_000), ["ask", "check"]);
        assert_eq!(a.plan(&[GOOD, DEAD], true, T + 62_000), ["ask", "skip"]);
        assert_eq!(a.heard(DEAD, false, 5000, T + 66_000), None);
        assert_eq!(a.plan(&[GOOD, DEAD], true, T + 300_000), ["ask", "skip"]);
        assert_eq!(a.plan(&[GOOD, DEAD], true, T + 362_000), ["ask", "check"]);
        // It answers: back, right away.
        a.heard(DEAD, true, 400, T + 363_000);
        assert_eq!(a.plan(&[GOOD, DEAD], true, T + 363_000), ["ask", "ask"]);
        // Out again soon after: no second notice, and the checks stay as far apart.
        a.heard(GOOD, true, 300, T + 400_000);
        assert_eq!(a.heard(DEAD, false, 5000, T + 404_000), None);
        assert_eq!(a.plan(&[GOOD, DEAD], true, T + 900_000), ["ask", "skip"]);
    }

    #[test]
    fn the_devices_own_connection() {
        let mut a = App::new();
        // Everything hangs: nobody is to blame, even with an addon on this device or a cached answer.
        a.heard("http://127.0.0.1:7000/stream/movie/tt1.json", true, 40, T - 1000);
        a.heard("https://other.example/catalog/movie/top.json", true, 2, T - 1000);
        assert_eq!(a.heard(DEAD, false, 5000, T), None);
        assert_eq!(a.heard(GOOD, false, 5000, T), None);
        assert_eq!(a.plan(&[GOOD, DEAD], true, T + 1), ["ask", "ask"]);
        // The connection comes back much later: still nobody.
        a.heard(GOOD, true, 300, T + 60_000);
        assert_eq!(a.plan(&[DEAD], false, T + 60_001), ["ask"]);
        // The dead addon held up the others, which answer right after it gave up: that does count.
        a.heard(DEAD, false, 5000, T + 100_000);
        assert!(a.heard(GOOD, true, 300, T + 100_400).is_some());
        assert_eq!(a.plan(&[DEAD], false, T + 100_500), ["skip"]);
    }

    #[test]
    fn not_a_timeout() {
        let mut a = App::new();
        a.heard(GOOD, true, 300, T);
        a.heard(DEAD, false, 40, T + 1); // a quick error, or the viewer went on
        a.heard(DEAD, false, 60_000, T + 2); // the phone slept
        a.heard("https://dead.example/x.json", false, 5000, T + 3); // not an addon request
        assert_eq!(a.plan(&[DEAD], false, T + 4), ["ask"]);
    }

    #[test]
    fn only_choice_is_asked() {
        let mut a = App::dead();
        assert_eq!(a.plan(&[DEAD], true, T + 1000), ["ask"]);
        assert_eq!(a.plan(&[DEAD], false, T + 1000), ["skip"]);
        // Home's rows, one by one: skipped while another addon has rows, asked when no other does.
        let mut row = |peers: Value| {
            let list = "https://dead.example/key=1/catalog/movie/top.json";
            plan(&json!({"state": a.0, "urls": [list], "peers": peers, "now": T + 1000}))["plan"][0].clone()
        };
        assert_eq!(row(json!(["https://dead.example/key=1/manifest.json", "https://good.example/manifest.json"])), "check");
        assert_eq!(row(json!(["https://dead.example/key=1/manifest.json"])), "ask");
    }

    #[test]
    fn other_requests_of_a_silent_addon() {
        let list = "https://dead.example/key=1/catalog/movie/top.json";
        let mut a = App::dead();
        assert_eq!(a.plan(&[list], false, T + 1000), ["check"]);
        // Its lists do work: only its sources are out.
        a.heard(list, true, 200, T + 1200);
        assert_eq!(a.plan(&[list, DEAD], false, T + 1300), ["ask", "skip"]);
        let d = down(&json!({"state": a.0, "now": T + 1300}));
        assert_eq!(d["https://dead.example/key=1"], "Not answering for sources, so Codio isn't waiting for it. Next check in a minute.");
        // Another account on the same server is another addon.
        assert_eq!(a.plan(&["https://dead.example/key=2/stream/movie/tt1.json"], false, T + 1300), ["ask"]);
    }

    #[test]
    fn checks_and_the_addons_page() {
        let mut a = App::dead();
        assert_eq!(a.checks(false, T + 30_000), 0);
        assert_eq!(a.checks(true, T + 30_000), 1);
        assert_eq!(a.checks(true, T + 31_000), 0);
        assert_eq!(a.checks(false, T + 91_000), 1);
        assert!(down(&json!({"state": a.0, "now": T + 91_000}))["https://dead.example/key=1"].as_str().unwrap().ends_with("Next check in 5 minutes."));
        // Removed addons are forgotten.
        let r = checks(&json!({"state": a.0, "all": true, "now": T + 200_000, "addons": []}));
        assert_eq!(r["urls"], json!([]));
        assert_eq!(down(&json!({"state": r["state"], "now": T + 200_000})), json!({}));
    }

    #[test]
    fn damaged_state_is_no_state() {
        assert_eq!(plan(&json!({"state": {"down": 3, "doubts": "x"}, "urls": [DEAD], "now": T}))["plan"], json!(["ask"]));
        assert!(ask("https://[::1]:80/stream/movie/tt1.json").is_some_and(|x| local(&x.host)));
        assert!(!local("172.40.1.1") && local("172.16.0.9:7000") && local("nas") && !local("good.example"));
    }
}
