//! Sleep timer (DESIGN.md "Sleep timer"): stop after 15, 30, 45, 60 or 90 minutes, or at the end of what's playing
//! now. One timer per app, shared by video and music. The apps keep the state (`{endsAt, endOf}`) and their own clock
//! and alarms; what the choices are, what the button says and when to stop are decided here.

use serde_json::{json, Value};

pub const MINUTES: [i64; 5] = [15, 30, 45, 60, 90];

#[derive(Clone, Copy, Default, Debug, PartialEq)]
pub struct State {
    /// When the minutes run out, on the app's clock (ms), 0 for none.
    pub ends_at: f64,
    /// "video" or "music": stop at the end of what's playing.
    pub end_of: Option<&'static str>,
}

fn kind(v: &Value) -> Option<&'static str> {
    match v.as_str() {
        Some("video") => Some("video"),
        Some("music") => Some("music"),
        _ => None,
    }
}

impl State {
    pub fn from(v: &Value) -> State {
        State { ends_at: v.get("endsAt").and_then(Value::as_f64).filter(|t| *t > 0.0).unwrap_or(0.0), end_of: v.get("endOf").map_or(None, kind) }
    }
    pub fn to_json(self) -> Value {
        json!({ "endsAt": self.ends_at, "endOf": self.end_of })
    }
}

/// Minutes left, rounded up (0 when no time is set).
pub fn minutes_left(s: State, now: f64) -> i64 {
    if s.ends_at <= 0.0 {
        return 0;
    }
    (((s.ends_at - now) / 60000.0).ceil() as i64).max(1)
}

/// The choices, in order: Off, the minutes, then the end of what's playing.
pub fn choices(end_word: &str) -> Vec<String> {
    let mut out = vec!["Off".to_string()];
    out.extend(MINUTES.iter().map(|m| format!("{m} minutes")));
    out.push(format!("End of this {end_word}"));
    out
}

/// The button: "Sleep timer", "Sleep · 23 min", "Sleep · end of episode".
pub fn label(s: State, end_word: &str, now: f64) -> String {
    if s.ends_at > 0.0 {
        format!("Sleep · {} min", minutes_left(s, now))
    } else if s.end_of.is_some() {
        format!("Sleep · end of {end_word}")
    } else {
        "Sleep timer".into()
    }
}

/// Which of choices() is picked now (-1 = some minutes are running).
pub fn chosen(s: State) -> i64 {
    if s.end_of.is_some() {
        MINUTES.len() as i64 + 1
    } else if s.ends_at > 0.0 {
        -1
    } else {
        0
    }
}

/// `sleepTimer {op, state, now, i?, kind?, endWord?}`: one call for every change and every look at the timer.
///
/// ops: `look` (nothing changes), `pick` (choices()[i] in the player of `kind`), `off`, `ended` (what just played of
/// `kind` reached its end and the next would start by itself: `stop` true means stop instead, and the timer is spent),
/// `videoClosed` ("end of this episode" doesn't carry over), `tick` (the alarm went off: `stop` true when the time is
/// up, within half a second).
///
/// Reply: `{state, on, stop, due, label, chosen, minutesLeft, waitsFor, choices}`. `due` is ms until the minutes run
/// out (null when none), for the app's alarm.
pub fn call(a: &Value) -> Value {
    let mut s = State::from(&a["state"]);
    let now = a["now"].as_f64().unwrap_or(0.0);
    let k = kind(&a["kind"]);
    let mut stop = false;
    match a["op"].as_str().unwrap_or("look") {
        "pick" => {
            let i = a["i"].as_i64().unwrap_or(0);
            s = if i <= 0 {
                State::default()
            } else if i as usize <= MINUTES.len() {
                State { ends_at: now + MINUTES[i as usize - 1] as f64 * 60000.0, end_of: None }
            } else {
                State { ends_at: 0.0, end_of: k.or(Some("video")) }
            };
        }
        "off" => s = State::default(),
        "ended" => {
            if k.is_some() && s.end_of == k {
                s.end_of = None;
                stop = true;
            }
        }
        "videoClosed" => {
            if s.end_of == Some("video") {
                s.end_of = None;
            }
        }
        "tick" => {
            if s.ends_at > 0.0 && s.ends_at - now <= 500.0 {
                s.ends_at = 0.0;
                stop = true;
            }
        }
        _ => {}
    }
    let end_word = a["endWord"].as_str().unwrap_or(if s.end_of == Some("music") || k == Some("music") { "song" } else { "episode" });
    json!({
        "state": s.to_json(),
        "on": s.ends_at > 0.0 || s.end_of.is_some(),
        "stop": stop,
        "due": if s.ends_at > 0.0 { json!((s.ends_at - now).max(0.0)) } else { Value::Null },
        "label": label(s, end_word, now),
        "chosen": chosen(s),
        "minutesLeft": minutes_left(s, now),
        "waitsFor": s.end_of,
        "choices": choices(end_word),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn minutes_run_out() {
        let r = call(&json!({"op": "pick", "i": 2, "now": 1000.0, "endWord": "episode"}));
        assert_eq!(r["label"], "Sleep · 30 min");
        assert_eq!(r["chosen"], -1);
        assert_eq!(r["due"], 1_800_000.0);
        let st = r["state"].clone();
        let r = call(&json!({"op": "look", "state": st, "now": 1000.0 + 29.0 * 60000.0 + 1.0}));
        assert_eq!(r["minutesLeft"], 1);
        let r = call(&json!({"op": "tick", "state": st, "now": 1000.0 + 1_800_000.0 - 400.0}));
        assert_eq!(r["stop"], true);
        assert_eq!(r["on"], false);
        assert_eq!(r["label"], "Sleep timer");
        let r = call(&json!({"op": "tick", "state": st, "now": 1000.0}));
        assert_eq!(r["stop"], false);
    }

    #[test]
    fn end_of_episode() {
        let r = call(&json!({"op": "pick", "i": 6, "kind": "video", "now": 0, "endWord": "episode"}));
        assert_eq!(r["label"], "Sleep · end of episode");
        assert_eq!(r["chosen"], 6);
        assert_eq!(r["choices"].as_array().unwrap().len(), 7);
        assert_eq!(r["choices"][6], "End of this episode");
        let st = r["state"].clone();
        // A song ending doesn't spend a video timer.
        assert_eq!(call(&json!({"op": "ended", "kind": "music", "state": st}))["stop"], false);
        let r = call(&json!({"op": "ended", "kind": "video", "state": st}));
        assert_eq!(r["stop"], true);
        assert_eq!(r["on"], false);
        assert_eq!(call(&json!({"op": "videoClosed", "state": st}))["on"], false);
        assert_eq!(call(&json!({"op": "pick", "i": 0, "state": st}))["on"], false);
    }
}
