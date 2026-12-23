//! Small helpers shared by the parsers.

use regex_lite::Regex;
use std::sync::OnceLock;

/// A regex compiled once, on first use.
pub struct Lazy(OnceLock<Regex>, &'static str);

impl Lazy {
    pub const fn new(pattern: &'static str) -> Self {
        Lazy(OnceLock::new(), pattern)
    }
    pub fn get(&self) -> &Regex {
        self.0.get_or_init(|| Regex::new(self.1).expect("bad built-in pattern"))
    }
}

/// Finds every match of `re`, where `re` ends in a group named `tail` that stands in for a look-ahead
/// (`(?=…)` / `(?!…)` in the JavaScript originals, which the Rust regex engines don't have). The tail is checked but
/// not consumed: the next search starts where the tail began, as a JavaScript look-ahead would.
pub fn captures_with_tail<'h>(re: &Regex, text: &'h str) -> Vec<regex_lite::Captures<'h>> {
    let mut out = Vec::new();
    let mut at = 0;
    while at <= text.len() {
        let Some(c) = re.captures_at(text, at) else { break };
        let whole = c.get(0).unwrap();
        let tail = c.name("tail").map(|t| t.start()).unwrap_or(whole.end());
        let next = if tail > whole.start() { tail } else { whole.end().max(whole.start() + 1) };
        out.push(c);
        at = next;
        while at < text.len() && !text.is_char_boundary(at) {
            at += 1;
        }
    }
    out
}

/// `text.replace(/X(?=tail)/g, with)`: replaces each match up to (not including) its `tail` group.
pub fn replace_with_tail(re: &Regex, text: &str, with: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut last = 0;
    for c in captures_with_tail(re, text) {
        let whole = c.get(0).unwrap();
        let end = c.name("tail").map(|t| t.start()).unwrap_or(whole.end());
        if whole.start() < last {
            continue;
        }
        out.push_str(&text[last..whole.start()]);
        out.push_str(with);
        last = end;
    }
    out.push_str(&text[last..]);
    out
}

/// JavaScript's `parseInt` for a string of ASCII digits.
pub fn int(s: &str) -> i64 {
    s.parse::<i64>().unwrap_or(0)
}

/// Cheap check before a regex: does the (already lower-cased) text contain any of these?
pub fn has_any(lower: &str, needles: &[&str]) -> bool {
    needles.iter().any(|n| lower.contains(n))
}
