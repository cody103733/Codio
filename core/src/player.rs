//! The player's moment-to-moment rules (DESIGN.md "Skip Intro", "Up Next"): which skip button shows, what Skip
//! automatically does, and the Up Next card with its countdown. The apps call this a few times a second with where
//! the video is; they keep what was already skipped and when the play's start settled. Times in seconds.

use serde::{Deserialize, Serialize};

/// Up Next counts down this long from the start of timed credits.
const COUNTDOWN: f64 = 10.0;

#[derive(Deserialize, Clone, Copy, Debug)]
pub struct Segment {
    pub start: f64,
    pub end: f64,
}

impl Segment {
    fn contains(&self, t: f64) -> bool {
        t >= self.start && t < self.end - 0.5
    }
}

/// IntroDB's times for the episode.
#[derive(Deserialize, Default, Clone, Copy, Debug)]
#[serde(default)]
pub struct Skip {
    pub intro: Option<Segment>,
    pub recap: Option<Segment>,
    pub outro: Option<Segment>,
}

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Args {
    /// null when IntroDB has nothing (or skip buttons are off).
    pub skip: Option<Skip>,
    pub t: f64,
    pub duration: f64,
    /// There is a next episode.
    pub has_next: bool,
    /// Settings, Skip automatically: 0 off, 1 intros and recaps, 2 credits too (straight to the next episode).
    pub auto_skip: i64,
    /// What this play already skipped by itself: "intro", "recap", "credits".
    pub done: Vec<String>,
    /// Where the play was once its start settled (3 s in); negative while it hasn't. Nothing is skipped by itself
    /// before that, and the part a play resumed in is left alone.
    pub started_at: f64,
    /// Settings, Up Next: how long before the end the card comes when the credits aren't timed (ms; 0 = never).
    pub before_end_ms: f64,
    /// Settings, Next episode plays automatically (and the sleep timer isn't waiting for the end).
    pub plays_by_itself: bool,
    /// The Up Next card was sent away for this episode.
    pub dismissed: bool,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Card {
    /// A countdown is running: `left` seconds to go, `fraction` 0..1 of it done.
    pub counting: bool,
    pub left: f64,
    pub fraction: f64,
    /// The countdown ran out: start the next episode now.
    pub fire: bool,
    /// "Up Next in 7" or "Up Next".
    pub heading: String,
}

#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Moment {
    /// The skip button: "intro", "recap", "credits" (seek to `skip_to`) or "next" (play the next episode).
    pub button: Option<&'static str>,
    pub label: Option<&'static str>,
    pub skip_to: Option<f64>,
    /// Skip automatically wants this now: "intro"/"recap" (seek to `auto_to`) or "credits" (next episode).
    pub auto: Option<&'static str>,
    pub auto_to: Option<f64>,
    /// "Skipped intro", "Skipped recap", "Skipping the credits".
    pub toast: Option<&'static str>,
    pub up_next: Option<Card>,
}

/// The Up Next card at t, or None.
pub fn up_next(outro: Option<Segment>, t: f64, duration: f64, before_end_ms: f64, plays_by_itself: bool) -> Option<Card> {
    if before_end_ms <= 0.0 || (duration > 0.0 && t >= duration - 1.0) {
        return None;
    }
    let clamp = |x: f64| x.clamp(0.0, 1.0);
    let card = |counting: bool, left: f64, fraction: f64, fire: bool| Card {
        counting,
        left,
        fraction,
        fire,
        heading: if counting { format!("Up Next in {}", left.ceil().max(1.0) as i64) } else { "Up Next".into() },
    };
    if let Some(o) = outro {
        if t < o.start {
            return None;
        }
        let mut end = o.start + COUNTDOWN;
        if duration > 0.0 {
            end = end.min(duration - 1.0);
        }
        let left = end - t;
        let fraction = if end > o.start { clamp((t - o.start) / (end - o.start)) } else { 1.0 };
        return Some(card(plays_by_itself && left > 0.0, left, fraction, plays_by_itself && left <= 0.0));
    }
    if duration <= 0.0 {
        return None;
    }
    let left = duration - t;
    let window = before_end_ms / 1000.0;
    if left <= 0.0 || left > window {
        return None;
    }
    // The end of the video starts the next episode (the player does that itself), so nothing fires here.
    Some(card(plays_by_itself, left, clamp(1.0 - left / window), false))
}

pub fn moment(a: &Args) -> Moment {
    let mut m = Moment::default();
    let t = a.t;
    let card = if a.has_next && !a.dismissed {
        up_next(a.skip.and_then(|s| s.outro), t, a.duration, a.before_end_ms, a.plays_by_itself)
    } else {
        None
    };

    // The button.
    let mut button: Option<(&'static str, f64)> = None;
    let mut decided = false;
    if let Some(s) = a.skip {
        if let Some(i) = s.intro.filter(|i| i.contains(t)) {
            button = Some(("intro", i.end));
            decided = true;
        } else if let Some(r) = s.recap.filter(|r| r.contains(t)) {
            button = Some(("recap", r.end));
            decided = true;
        } else if let Some(o) = s.outro.filter(|o| t >= o.start && (a.duration <= 0.0 || t < a.duration - 1.0)) {
            decided = true;
            if a.has_next {
                if card.is_some() {
                    button = Some(("next", 0.0));
                }
            } else if o.contains(t) && (a.duration <= 0.0 || o.end < a.duration - 5.0) {
                button = Some(("credits", o.end));
            }
        }
    }
    if !decided && card.is_some() {
        button = Some(("next", 0.0));
    }
    if let Some((b, to)) = button {
        m.button = Some(b);
        m.label = Some(match b {
            "intro" => "Skip Intro",
            "recap" => "Skip Recap",
            "credits" => "Skip Credits",
            _ => "Next Episode",
        });
        if b != "next" {
            m.skip_to = Some(to);
        }
    }

    // Skip automatically.
    if let (Some(s), true, true) = (a.skip, a.auto_skip > 0, a.started_at >= 0.0) {
        let mut done: Vec<&str> = a.done.iter().map(String::as_str).collect();
        // The part the play resumed in counts as already skipped.
        let at = a.started_at;
        if at >= 10.0 {
            if s.intro.is_some_and(|i| i.contains(at)) {
                done.push("intro");
            }
            if s.recap.is_some_and(|r| r.contains(at)) {
                done.push("recap");
            }
            if s.outro.is_some_and(|o| at >= o.start - 2.0) {
                done.push("credits");
            }
        }
        let fresh = |seg: Option<Segment>, name: &str| seg.filter(|x| x.contains(t) && t < x.end - 1.5 && !done.contains(&name));
        if let Some(i) = fresh(s.intro, "intro") {
            m.auto = Some("intro");
            m.auto_to = Some(i.end);
            m.toast = Some("Skipped intro");
        } else if let Some(r) = fresh(s.recap, "recap") {
            m.auto = Some("recap");
            m.auto_to = Some(r.end);
            m.toast = Some("Skipped recap");
        } else if a.auto_skip >= 2 && a.has_next && s.outro.is_some_and(|o| o.contains(t)) && !done.contains(&"credits") {
            m.auto = Some("credits");
            m.toast = Some("Skipping the credits");
        }
    }
    m.up_next = card;
    m
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seg(start: f64, end: f64) -> Option<Segment> {
        Some(Segment { start, end })
    }

    fn args(t: f64) -> Args {
        Args {
            skip: Some(Skip { intro: seg(60.0, 120.0), recap: None, outro: seg(1300.0, 1400.0) }),
            t,
            duration: 1400.0,
            has_next: true,
            auto_skip: 0,
            started_at: 0.0,
            before_end_ms: 35000.0,
            plays_by_itself: true,
            ..Default::default()
        }
    }

    #[test]
    fn buttons() {
        let m = moment(&args(70.0));
        assert_eq!((m.button, m.skip_to), (Some("intro"), Some(120.0)));
        assert_eq!(moment(&args(200.0)).button, None);
        let m = moment(&args(1303.0));
        assert_eq!(m.button, Some("next"));
        let c = m.up_next.unwrap();
        assert_eq!((c.heading.as_str(), c.fire), ("Up Next in 7", false));
        assert!(moment(&args(1310.0)).up_next.unwrap().fire);
        let mut last = args(1350.0);
        last.has_next = false;
        last.duration = 2000.0;
        assert_eq!(moment(&last).button, Some("credits"));
    }

    #[test]
    fn untimed_up_next() {
        let mut a = args(1380.0);
        a.skip = None;
        let c = moment(&a).up_next.unwrap();
        assert!(c.counting && !c.fire);
        assert_eq!(moment(&a).button, Some("next"));
        a.t = 1300.0;
        assert!(moment(&a).up_next.is_none());
        a.t = 1380.0;
        a.plays_by_itself = false;
        assert_eq!(moment(&a).up_next.unwrap().heading, "Up Next");
    }

    #[test]
    fn skipping_by_itself() {
        let mut a = args(65.0);
        a.auto_skip = 1;
        assert_eq!((moment(&a).auto, moment(&a).auto_to), (Some("intro"), Some(120.0)));
        a.done = vec!["intro".into()];
        assert_eq!(moment(&a).auto, None);
        // Resumed inside the intro: left alone.
        a.done = vec![];
        a.started_at = 64.0;
        assert_eq!(moment(&a).auto, None);
        // Not settled yet.
        a.started_at = -1.0;
        assert_eq!(moment(&a).auto, None);
        let mut c = args(1305.0);
        c.auto_skip = 2;
        assert_eq!(moment(&c).auto, Some("credits"));
        c.started_at = 1299.0;
        assert_eq!(moment(&c).auto, None);
    }
}
