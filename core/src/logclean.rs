//! Cleaning error-log lines before they are written (LOGGING.md "Cleaning"): links keep only scheme and host,
//! e-mail addresses, key/token/password values, long letter+digit codes and internet (non-home) IPv4 addresses go.
//!
//! Written as plain scanners, not regular expressions: the originals used look-behind and look-ahead, which the
//! core's regex engine doesn't have, and this runs on every log line. Each pass does what the regular expression of
//! the same name in the old ErrorLog.java / errorLog.ts / ErrorLog.swift did (tests below are those versions' output).

const ELLIPSIS: char = '…';

fn word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// `\b` before a word character at `i`.
fn starts_word(t: &[char], i: usize) -> bool {
    i == 0 || !word(t[i - 1])
}

fn space(c: char) -> bool {
    c.is_whitespace() || c == '\u{feff}'
}

fn run(t: &[char], from: usize, ok: impl Fn(char) -> bool) -> usize {
    t[from..].iter().take_while(|c| ok(**c)).count()
}

/// Runs `at` at every position, left to right: `Some((end, text))` replaces t[i..end] and goes on from `end`.
fn each(t: &[char], mut at: impl FnMut(&[char], usize) -> Option<(usize, String)>) -> String {
    let mut out = String::with_capacity(t.len() + 8);
    let mut i = 0;
    while i < t.len() {
        match at(t, i) {
            Some((end, text)) if end > i => {
                out.push_str(&text);
                i = end;
            }
            _ => {
                out.push(t[i]);
                i += 1;
            }
        }
    }
    out
}

fn chars(s: &str) -> Vec<char> {
    s.chars().collect()
}

fn text(t: &[char]) -> String {
    t.iter().collect()
}

// 1. `\b([a-zA-Z][a-zA-Z0-9+.-]{1,15}):(//)?([^\s"'<>()[\]{},]+)`
fn links(s: &str) -> String {
    if !s.contains(':') {
        return s.to_string();
    }
    let scheme_char = |c: char| c.is_ascii_alphanumeric() || c == '+' || c == '.' || c == '-';
    let rest_char = |c: char| !space(c) && !"\"'<>()[]{},".contains(c);
    each(&chars(s), |t, i| {
        if !t[i].is_ascii_alphabetic() || !starts_word(t, i) {
            return None;
        }
        let n = run(t, i + 1, scheme_char);
        let colon = i + 1 + n;
        if !(1..=15).contains(&n) || t.get(colon) != Some(&':') {
            return None;
        }
        let scheme = text(&t[i..colon]).to_ascii_lowercase();
        let slashes = t.get(colon + 1) == Some(&'/') && t.get(colon + 2) == Some(&'/') && run(t, colon + 3, rest_char) > 0;
        if !slashes {
            let n = run(t, colon + 1, rest_char);
            if n == 0 {
                return None;
            }
            let end = colon + 1 + n;
            let keep = if ["magnet", "mailto", "data"].contains(&scheme.as_str()) { format!("{scheme}:{ELLIPSIS}") } else { text(&t[i..end]) };
            return Some((end, keep));
        }
        let start = colon + 3;
        let end = start + run(t, start, rest_char);
        let mut rest = &t[start..end];
        let cut = rest.iter().position(|c| "/?#".contains(*c)).unwrap_or(rest.len());
        if let Some(at) = rest[..cut].iter().rposition(|c| *c == '@') {
            rest = &rest[at + 1..];
        }
        let keep = match rest.iter().position(|c| "/?#".contains(*c)) {
            Some(e) => format!("{scheme}://{}/{ELLIPSIS}", text(&rest[..e])),
            None => format!("{scheme}://{}", text(rest)),
        };
        Some((end, keep))
    })
}

// 2. `[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`
fn emails(s: &str) -> String {
    if !s.contains('@') {
        return s.to_string();
    }
    let local = |c: char| c.is_ascii_alphanumeric() || "._%+-".contains(c);
    let domain = |c: char| c.is_ascii_alphanumeric() || c == '.' || c == '-';
    let t = chars(s);
    let mut out = String::new();
    let mut i = 0;
    while i < t.len() {
        let n = run(&t, i, local);
        if n == 0 {
            out.push(t[i]);
            i += 1;
            continue;
        }
        let at = i + n;
        let mut matched = None;
        if t.get(at) == Some(&'@') {
            let d = &t[at + 1..at + 1 + run(&t, at + 1, domain)];
            // The last dot with something before it and two letters after it; then all the letters after it.
            for k in (1..d.len()).rev() {
                let letters = run(d, k + 1, |c| c.is_ascii_alphabetic());
                if d[k] == '.' && letters >= 2 {
                    matched = Some(at + 1 + k + 1 + letters);
                    break;
                }
            }
        }
        match matched {
            Some(end) => {
                out.push_str("…@…");
                i = end;
            }
            None => {
                // No start inside this run can match either: every one meets the same end.
                out.extend(&t[i..at]);
                i = at;
            }
        }
    }
    out
}

// 3. `\b(api[_-]?key|apikey|auth[_-]?key|authkey|token|access[_-]?token|password|passcode|secret|key)("?\s*[=:]\s*"?)[^\s&",;}]+`, any case
const SECRET_WORDS: [&str; 10] = ["api?key", "apikey", "auth?key", "authkey", "token", "access?token", "password", "passcode", "secret", "key"];

/// Length of `word` at t[i..] (any case; `?` = an optional `_` or `-`), trying the separator first as the pattern does.
fn word_at(t: &[char], i: usize, w: &str) -> Vec<usize> {
    fn go(t: &[char], i: usize, w: &[char], out: &mut Vec<usize>, start: usize) {
        match w.first() {
            None => out.push(i - start),
            Some('?') => {
                if matches!(t.get(i), Some('_') | Some('-')) {
                    go(t, i + 1, &w[1..], out, start);
                }
                go(t, i, &w[1..], out, start);
            }
            Some(c) => {
                if t.get(i).map_or(false, |x| x.to_ascii_lowercase() == *c) {
                    go(t, i + 1, &w[1..], out, start);
                }
            }
        }
    }
    let mut out = Vec::new();
    go(t, i, &chars(w), &mut out, i);
    out
}

fn secrets(s: &str) -> String {
    let lower = s.to_ascii_lowercase();
    if !["key", "token", "pass", "secret"].iter().any(|w| lower.contains(w)) {
        return s.to_string();
    }
    let value_char = |c: char| !space(c) && !"&\",;}".contains(c);
    each(&chars(s), |t, i| {
        if !t[i].is_ascii_alphabetic() || !starts_word(t, i) {
            return None;
        }
        for w in SECRET_WORDS {
            for n in word_at(t, i, w) {
                let mut j = i + n;
                if t.get(j) == Some(&'"') {
                    j += 1;
                }
                j += run(t, j, space);
                if !matches!(t.get(j), Some('=') | Some(':')) {
                    continue;
                }
                j += 1;
                j += run(t, j, space);
                if t.get(j) == Some(&'"') {
                    j += 1;
                }
                let v = run(t, j, value_char);
                if v == 0 {
                    continue;
                }
                return Some((j + v, format!("{}{ELLIPSIS}", text(&t[i..j]))));
            }
        }
        None
    })
}

// 4. A run of 16+ of `[A-Za-z0-9_\-+=%]` with a digit and a letter in it.
fn long_codes(s: &str) -> String {
    let code = |c: char| c.is_ascii_alphanumeric() || "_-+=%".contains(c);
    let t = chars(s);
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    while i < t.len() {
        let n = run(&t, i, code);
        if n == 0 {
            out.push(t[i]);
            i += 1;
            continue;
        }
        let r = &t[i..i + n];
        if n >= 16 && r.iter().any(|c| c.is_ascii_digit()) && r.iter().any(|c| c.is_ascii_alphabetic()) {
            out.push(ELLIPSIS);
        } else {
            out.extend(r);
        }
        i += n;
    }
    out
}

// 5. `\b(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}\b` outside 10.x, 127.x, 0.x, 192.168.x, 172.16-31.x
fn addresses(s: &str) -> String {
    if !s.contains('.') {
        return s.to_string();
    }
    each(&chars(s), |t, i| {
        if !t[i].is_ascii_digit() || !starts_word(t, i) {
            return None;
        }
        let mut parts = [0u32; 4];
        let mut j = i;
        for (k, p) in parts.iter_mut().enumerate() {
            let n = run(t, j, |c| c.is_ascii_digit());
            if !(1..=3).contains(&n) {
                return None;
            }
            *p = text(&t[j..j + n]).parse().unwrap_or(0);
            j += n;
            if k < 3 {
                if t.get(j) != Some(&'.') {
                    return None;
                }
                j += 1;
            }
        }
        if t.get(j).map_or(false, |c| word(*c)) {
            return None;
        }
        let (a, b) = (parts[0], parts[1]);
        let home = a == 10 || a == 127 || a == 0 || (a == 192 && b == 168) || (a == 172 && (16..=31).contains(&b));
        Some((j, if home { text(&t[i..j]) } else { "x.x.x.x".to_string() }))
    })
}

/// Takes out anything private: link paths and queries, e-mail addresses, keys, codes of 16+ letters and digits, and
/// internet addresses.
pub fn clean(s: &str) -> String {
    addresses(&long_codes(&secrets(&emails(&links(s)))))
}

#[cfg(test)]
mod tests {
    use super::clean;

    // Expected text: what the old Windows errorLog.ts scrub() (JavaScript regular expressions) gave for each line.
    pub const CASES: &[(&str, &str)] = &[
        ("GET https://torrentio.strem.fun/realdebrid=ABCDEF1234567890/stream/movie/tt1.json failed", "GET https://torrentio.strem.fun/… failed"),
        ("http://user:pw@host.example:8080/x?y=1", "http://host.example:8080/…"),
        ("https://a.b", "https://a.b"),
        ("magnet:?xt=urn:btih:abc and mailto:me@x.com", "magnet:… and mailto:…"),
        ("at com.codio.tv.Engine.run(Engine.java:120) 12:30", "at com.codio.tv.Engine.run(Engine.java:120) 12:30"),
        ("http:// nothing", "http:// nothing"),
        ("write to cody.t@example.co.uk now", "write to …@… now"),
        ("a@b@c.de", "a@…@…"),
        ("x@1.2", "x@1.2"),
        ("api_key=abc123&x=1 TOKEN: \"zz\" authKey=\"q\"", "api_key=…&x=1 TOKEN: \"…\" authKey=\"…\""),
        ("{\"password\": \"hunter2\", \"keyboard\": 1, \"key\":\"v\"}", "{\"password\": \"…\", \"keyboard\": 1, \"key\":\"…\"}"),
        ("passcode = 123456 secret:x", "passcode = … secret:…"),
        ("hash 0123456789abcdef0123 and abcdefghijklmnopqrstu and 12345678901234567890", "hash … and abcdefghijklmnopqrstu and 12345678901234567890"),
        ("uuid 3f2b8c1e-4a5d-4e6f-8a9b-0c1d2e3f4a5b end", "uuid … end"),
        ("from 8.8.8.8 and 192.168.1.20 and 172.20.0.1 and 172.40.0.1 and 10.0.0.1", "from x.x.x.x and 192.168.1.20 and 172.20.0.1 and x.x.x.x and 10.0.0.1"),
        ("version 1.2.3.4a and 1.2.3.4.5 and 1234.1.1.1", "version 1.2.3.4a and x.x.x.x.5 and 1234.1.1.1"),
        ("http://8.8.8.8:11470/abc", "http://x.x.x.x:11470/…"),
        ("plain line, nothing private: 3 sources, 1080p", "plain line, nothing private: 3 sources, 1080p"),
        ("ünïcödé key=wert ✓ https://ex.am/ple", "ünïcödé key=… ✓ https://ex.am/…"),
    ];

    #[test]
    fn same_as_before() {
        for (input, want) in CASES {
            assert_eq!(&clean(input), want, "input: {input}");
        }
    }
}
