//! Byte scanners for the source-text checks that run on every source (quality, size, cache state, Dolby Vision,
//! episode tags). They replace regexes that were too slow for lists of thousands of sources (regex-lite runs every
//! pattern through its slowest engine). Every pattern they replace is ASCII-only, so working on bytes is exact: a
//! byte of a multi-byte character is never an ASCII letter, digit or space. `oracle` (tests) keeps the regexes and
//! checks that each scanner answers the same.

/// ASCII letter or digit (`[a-zA-Z0-9]`).
pub fn alnum(b: Option<&u8>) -> bool {
    b.is_some_and(|b| b.is_ascii_alphanumeric())
}

/// ASCII letter (`[a-zA-Z]`).
pub fn alpha(b: Option<&u8>) -> bool {
    b.is_some_and(|b| b.is_ascii_alphabetic())
}

/// Regex `\s` in regex-lite: `[\t\n\v\f\r ]`.
pub fn space(b: Option<&u8>) -> bool {
    matches!(b, Some(b'\t' | b'\n' | 0x0B | 0x0C | b'\r' | b' '))
}

pub fn digit(b: Option<&u8>) -> bool {
    b.is_some_and(|b| b.is_ascii_digit())
}

/// Length of the run of bytes from `at` that `f` accepts.
pub fn run(s: &[u8], at: usize, f: impl Fn(&u8) -> bool) -> usize {
    s.get(at..).map(|t| t.iter().take_while(|b| f(b)).count()).unwrap_or(0)
}

pub fn digits(s: &[u8], at: usize) -> usize {
    run(s, at, u8::is_ascii_digit)
}

/// `s[at..]` starts with `word` (`word` lower case, `s` already lower-cased).
pub fn at(s: &[u8], i: usize, word: &str) -> bool {
    s.get(i..).is_some_and(|t| t.starts_with(word.as_bytes()))
}

/// `word` appears in `lower` with no `inner` byte right before or right after it: `(?:^|[^…])word(?:[^…]|$)`.
pub fn has_word(lower: &str, word: &str, inner: fn(Option<&u8>) -> bool) -> bool {
    let s = lower.as_bytes();
    lower.match_indices(word).any(|(i, _)| !inner(i.checked_sub(1).and_then(|j| s.get(j))) && !inner(s.get(i + word.len())))
}

/// Digits as a number (the digits of a capture, like JavaScript's parseInt).
pub fn number(s: &[u8]) -> i64 {
    crate::util::int(std::str::from_utf8(s).unwrap_or(""))
}
