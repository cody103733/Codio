//! "Are you still watching?" (DESIGN.md, Settings > Playback, off unless turned on): after this many episodes in a row
//! that started by themselves with nobody pressing or touching anything, the next one waits for the viewer.
//! The apps keep the count (`run`) and reset it to 0 on any key, click or touch.

use serde_json::{json, Value};

/// The setting's values and labels, in order; 0 = off (the default).
pub const AFTER: [i64; 4] = [0, 2, 3, 5];

pub fn labels() -> Vec<String> {
    AFTER.iter().map(|n| if *n == 0 { "Off".to_string() } else { format!("After {n} episodes") }).collect()
}

/// The next episode is about to start by itself: `(go, run)`. go true = go ahead (it's counted); false = ask first
/// (and the count starts over).
pub fn next(run: i64, after: i64) -> (bool, i64) {
    if after > 0 && run >= after {
        (false, 0)
    } else {
        (true, run + 1)
    }
}

/// `stillWatching {run, after}` -> `{go, run}`; `stillWatching {}` -> `{values, labels}` for the setting.
pub fn call(a: &Value) -> Value {
    if a.get("after").is_none() {
        return json!({ "values": AFTER, "labels": labels() });
    }
    let (go, run) = next(a["run"].as_i64().unwrap_or(0), a["after"].as_i64().unwrap_or(0));
    json!({ "go": go, "run": run })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asks_after_n() {
        let mut run = 0;
        for _ in 0..3 {
            let (go, r) = next(run, 3);
            assert!(go);
            run = r;
        }
        assert_eq!(next(run, 3), (false, 0));
        assert_eq!(next(100, 0), (true, 101));
        assert_eq!(call(&json!({}))["labels"][1], "After 2 episodes");
        assert_eq!(call(&json!({"run": 2, "after": 2})), json!({"go": false, "run": 0}));
    }
}
