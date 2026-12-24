//! Podcasts (in Music, DESIGN.md "Podcasts"): the rules every app shares.
//!
//! Shows come from Apple's free podcast directory (iTunes Search, no key), episodes from each show's public RSS (or
//! Atom) feed. The apps do the fetching and keep what they found; this module builds the directory links, reads the
//! directory's answers and the feeds, picks the new episodes of the shows you follow, and keeps track of where you are
//! in each episode.
//!
//! An episode is a music track whose id is `podcast:` + FNV-1a 64 (hex) of its guid (or its audio link), the same id
//! on every app, so progress and downloads line up.

use serde_json::{json, Map, Value};

pub const PREFIX: &str = "podcast:";
/// The newest this many episodes of a show are read from its feed.
pub const MAX_EPISODES: usize = 300;
const DAY_MS: f64 = 86_400_000.0;
const ITUNES: &str = "https://itunes.apple.com";
const CHARTS: &str = "https://rss.applemarketingtools.com";

/// The `podcast*` functions of `ffi::call`. None when `name` isn't one of them.
pub fn call(name: &str, a: &Value) -> Option<Result<Value, String>> {
    let r = match name {
        "podcastUrls" => urls(a),
        "podcastShows" => Ok(shows(&a["answer"], a.get("ids"))),
        "podcastChartIds" => Ok(json!(chart_ids(&a["answer"]))),
        "podcastFeed" => feed(a),
        "podcastNewEpisodes" => Ok(new_episodes(&a["feeds"], num(&a["now"]))),
        "podcastHeard" => Ok(heard(&a["entry"], num(&a["position"]), num(&a["duration"]), num(&a["now"]))),
        "podcastSetPlayed" => Ok(json!({ "p": 0, "d": num(&a["durationMs"]) / 1000.0, "done": a["played"].as_bool().unwrap_or(false), "at": num(&a["now"]) })),
        "podcastProgress" => Ok(progress(&a["entry"], num(&a["durationMs"]), a["album"].as_str())),
        "podcastProgressList" => Ok(progress_list(&a["progress"])),
        "podcastLabel" => Ok(json!(label(num(&a["date"]), num(&a["durationMs"]), num(&a["now"]), num(&a["tzOffsetMinutes"])))),
        "podcastId" => Ok(json!(episode_id(a["key"].as_str().unwrap_or("")))),
        _ => return None,
    };
    Some(r)
}

fn num(v: &Value) -> f64 {
    v.as_f64().filter(|x| x.is_finite()).unwrap_or(0.0)
}

fn s(v: &Value) -> Option<&str> {
    v.as_str().map(str::trim).filter(|x| !x.is_empty())
}

// ---- the directory

/// A two-letter country code, lower case ("us" when it isn't one).
pub fn country(cc: Option<&str>) -> String {
    let c = cc.unwrap_or("").trim().to_ascii_lowercase();
    if c.len() == 2 && c.bytes().all(|b| b.is_ascii_lowercase()) {
        c
    } else {
        "us".into()
    }
}

fn enc(text: &str) -> String {
    let mut out = String::new();
    for b in text.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// Directory links. kind "search" (q) and "lookup" (ids) give one link; "top" gives the charts to try in order
/// (this country's new chart, its older iTunes chart, then the same for the US): [{url, old}].
fn urls(a: &Value) -> Result<Value, String> {
    let cc = country(a["country"].as_str());
    let itunes = s(&a["itunes"]).unwrap_or(ITUNES).trim_end_matches('/');
    let charts = s(&a["charts"]).unwrap_or(CHARTS).trim_end_matches('/');
    match a["kind"].as_str().unwrap_or("") {
        "search" => Ok(json!(format!(
            "{itunes}/search?media=podcast&entity=podcast&limit=40&country={cc}&term={}",
            enc(a["q"].as_str().unwrap_or("").trim())
        ))),
        "lookup" => {
            let ids: Vec<String> = a["ids"].as_array().map(|l| l.iter().filter_map(id_of).collect()).unwrap_or_default();
            Ok(json!(format!("{itunes}/lookup?entity=podcast&country={cc}&id={}", ids.join(","))))
        }
        "top" => {
            let mut out = vec![];
            let mut list = vec![cc.clone()];
            if cc != "us" {
                list.push("us".into());
            }
            for c in list {
                out.push(json!({ "url": format!("{charts}/api/v2/{c}/podcasts/top/50/podcasts.json"), "old": false, "country": c }));
                out.push(json!({ "url": format!("{itunes}/{c}/rss/toppodcasts/limit=50/json"), "old": true, "country": c }));
            }
            Ok(json!(out))
        }
        other => Err(format!("podcastUrls: unknown kind {other}")),
    }
}

/// An Apple id: digits only (numbers and strings both accepted).
fn id_of(v: &Value) -> Option<String> {
    let t = match v {
        Value::String(x) => x.trim().to_string(),
        Value::Number(n) => n.as_u64().map(|x| x.to_string()).unwrap_or_default(),
        _ => return None,
    };
    (!t.is_empty() && t.bytes().all(|b| b.is_ascii_digit())).then_some(t)
}

/// A show from one of Apple's search/lookup results, or None when it has no feed.
fn apple_show(r: &Value) -> Option<Value> {
    let feed = s(&r["feedUrl"])?;
    let id = id_of(&r["collectionId"]).filter(|x| x != "0")?;
    let title = s(&r["collectionName"]).or_else(|| s(&r["trackName"])).unwrap_or("");
    let art = s(&r["artworkUrl600"]).or_else(|| s(&r["artworkUrl100"]));
    Some(json!({
        "id": id, "title": clean(title), "author": clean(s(&r["artistName"]).unwrap_or("")),
        "artworkURL": art, "feedURL": feed,
    }))
}

/// The shows in an iTunes search or lookup answer; with `ids`, in that order (ids Apple didn't know are left out).
pub fn shows(answer: &Value, ids: Option<&Value>) -> Value {
    let found: Vec<Value> = answer["results"].as_array().map(|l| l.iter().filter_map(apple_show).collect()).unwrap_or_default();
    match ids.and_then(Value::as_array) {
        Some(order) => {
            let mut out = vec![];
            for id in order.iter().filter_map(id_of) {
                if let Some(x) = found.iter().find(|x| x["id"] == id.as_str()) {
                    if !out.iter().any(|o: &Value| o["id"] == x["id"]) {
                        out.push(x.clone());
                    }
                }
            }
            json!(out)
        }
        None => json!(found),
    }
}

/// The show ids in a chart: the newer Apple chart ({feed:{results:[{id}]}}) or the older iTunes one
/// ({feed:{entry:[{id:{attributes:{"im:id"}}}]}}).
pub fn chart_ids(answer: &Value) -> Vec<String> {
    let feed = &answer["feed"];
    let mut out: Vec<String> = feed["results"].as_array().map(|l| l.iter().filter_map(|r| id_of(&r["id"])).collect()).unwrap_or_default();
    if out.is_empty() {
        out = feed["entry"].as_array().map(|l| l.iter().filter_map(|e| id_of(&e["id"]["attributes"]["im:id"])).collect()).unwrap_or_default();
    }
    let mut seen = std::collections::HashSet::new();
    out.retain(|x| seen.insert(x.clone()));
    out
}

// ---- feeds

/// FNV-1a 64-bit of the text, as hex: the same on every app.
pub fn fnv64(text: &str) -> String {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in text.bytes() {
        h = (h ^ b as u64).wrapping_mul(0x100000001b3);
    }
    format!("{h:x}")
}

pub fn episode_id(key: &str) -> String {
    format!("{PREFIX}{}", fnv64(key))
}

/// A feed's bytes as text: a byte order mark or the XML declaration's encoding decides (UTF-8 when neither says).
pub fn decode(bytes: &[u8]) -> String {
    if let Some(rest) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8_lossy(rest).into_owned();
    }
    let utf16 = |rest: &[u8], le: bool| {
        let units: Vec<u16> = rest.chunks_exact(2).map(|c| if le { u16::from_le_bytes([c[0], c[1]]) } else { u16::from_be_bytes([c[0], c[1]]) }).collect();
        String::from_utf16_lossy(&units)
    };
    if let Some(rest) = bytes.strip_prefix(&[0xFF, 0xFE]) {
        return utf16(rest, true);
    }
    if let Some(rest) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        return utf16(rest, false);
    }
    let head = String::from_utf8_lossy(&bytes[..bytes.len().min(200)]).to_ascii_lowercase();
    let declared = head.strip_prefix("<?xml").and_then(|h| h.split("?>").next()).and_then(|d| {
        let at = d.find("encoding")?;
        let v = d[at + 8..].trim_start().strip_prefix('=')?.trim_start();
        let q = v.chars().next()?;
        v[1..].split(q).next().map(str::to_string)
    });
    match declared.as_deref() {
        Some("iso-8859-1" | "latin1" | "latin-1" | "iso8859-1" | "windows-1252" | "cp1252" | "us-ascii" | "ascii") if std::str::from_utf8(bytes).is_err() => {
            bytes.iter().map(|&b| cp1252(b)).collect()
        }
        _ => String::from_utf8_lossy(bytes).into_owned(),
    }
}

fn cp1252(b: u8) -> char {
    const HIGH: [char; 32] = [
        '€', '\u{81}', '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', '\u{8D}', 'Ž', '\u{8F}', '\u{90}', '‘', '’', '“', '”', '•', '–', '—',
        '˜', '™', 'š', '›', 'œ', '\u{9D}', 'ž', 'Ÿ',
    ];
    if (0x80..0xA0).contains(&b) {
        HIGH[(b - 0x80) as usize]
    } else {
        b as char
    }
}

/// One piece of an XML document, as a forgiving reader sees it (podcast feeds are often not quite valid XML).
enum Piece<'a> {
    Start { name: String, attrs: Vec<(String, String)>, empty: bool },
    End(String),
    Text(std::borrow::Cow<'a, str>),
}

struct Reader<'a> {
    x: &'a str,
    at: usize,
}

impl<'a> Reader<'a> {
    fn find(&self, what: &str, from: usize) -> usize {
        self.x[from..].find(what).map(|i| from + i).unwrap_or(self.x.len())
    }

    fn next(&mut self) -> Option<Piece<'a>> {
        loop {
            let x = self.x;
            if self.at >= x.len() {
                return None;
            }
            let rest = &x[self.at..];
            if !rest.starts_with('<') {
                // text, up to the next tag-looking '<'
                let mut end = self.at + 1;
                loop {
                    end = self.find("<", end);
                    if end >= x.len() || x[end + 1..].starts_with(|c: char| c.is_alphabetic() || c == '/' || c == '!' || c == '?' || c == '_') {
                        break;
                    }
                    end += 1;
                }
                let t = &x[self.at..end];
                self.at = end;
                return Some(Piece::Text(entities(t)));
            }
            if rest.starts_with("<!--") {
                self.at = self.find("-->", self.at + 4).saturating_add(3).min(x.len());
                continue;
            }
            if rest.starts_with("<![CDATA[") {
                let end = self.find("]]>", self.at + 9);
                let t = &x[self.at + 9..end];
                self.at = (end + 3).min(x.len());
                return Some(Piece::Text(std::borrow::Cow::Borrowed(t)));
            }
            if rest.starts_with("<?") {
                self.at = self.find("?>", self.at + 2).saturating_add(2).min(x.len());
                continue;
            }
            if rest.starts_with("<!") {
                self.at = self.find(">", self.at + 2).saturating_add(1).min(x.len());
                continue;
            }
            if let Some(r) = rest.strip_prefix("</") {
                let end = self.find(">", self.at + 2);
                let name = r[..end - self.at - 2].trim().to_ascii_lowercase();
                self.at = (end + 1).min(x.len());
                return Some(Piece::End(name));
            }
            return Some(self.start());
        }
    }

    fn start(&mut self) -> Piece<'a> {
        let x = self.x;
        let b = x.as_bytes();
        let mut i = self.at + 1;
        let name_start = i;
        while i < b.len() && !b[i].is_ascii_whitespace() && b[i] != b'>' && b[i] != b'/' {
            i += 1;
        }
        let name = x[name_start..i].to_ascii_lowercase();
        let mut attrs = vec![];
        let mut empty = false;
        loop {
            while i < b.len() && b[i].is_ascii_whitespace() {
                i += 1;
            }
            if i >= b.len() {
                break;
            }
            if b[i] == b'>' {
                i += 1;
                break;
            }
            if b[i] == b'/' {
                empty = true;
                i += 1;
                continue;
            }
            let a = i;
            while i < b.len() && !b[i].is_ascii_whitespace() && b[i] != b'=' && b[i] != b'>' && b[i] != b'/' {
                i += 1;
            }
            let key = x[a..i].to_ascii_lowercase();
            while i < b.len() && b[i].is_ascii_whitespace() {
                i += 1;
            }
            let mut value = String::new();
            if i < b.len() && b[i] == b'=' {
                i += 1;
                while i < b.len() && b[i].is_ascii_whitespace() {
                    i += 1;
                }
                if i < b.len() && (b[i] == b'"' || b[i] == b'\'') {
                    let q = b[i];
                    let v = i + 1;
                    i = v;
                    while i < b.len() && b[i] != q {
                        i += 1;
                    }
                    value = entities(&x[v..i]).into_owned();
                    i = (i + 1).min(b.len());
                } else {
                    let v = i;
                    while i < b.len() && !b[i].is_ascii_whitespace() && b[i] != b'>' {
                        i += 1;
                    }
                    value = entities(&x[v..i]).into_owned();
                }
            }
            if !key.is_empty() {
                empty = false;
                attrs.push((key, value));
            } else if a == i {
                i += 1; // a stray character: step over it
            }
        }
        self.at = i;
        Piece::Start { name, attrs, empty }
    }
}

/// Replaces XML/HTML character references (&amp; &#39; &#x2019; and the common named ones).
pub fn entities(t: &str) -> std::borrow::Cow<'_, str> {
    if !t.contains('&') {
        return std::borrow::Cow::Borrowed(t);
    }
    let mut out = String::with_capacity(t.len());
    let mut rest = t;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        let tail = &rest[i..];
        let end = tail[1..].find(|c: char| c == ';' || c == '&' || c.is_whitespace() || c == '<').map(|e| e + 1);
        let decoded = match end {
            Some(e) if tail[e..].starts_with(';') && e <= 10 => {
                let name = &tail[1..e];
                let c = if let Some(n) = name.strip_prefix('#') {
                    let v = if let Some(h) = n.strip_prefix(['x', 'X']) { u32::from_str_radix(h, 16).ok() } else { n.parse::<u32>().ok() };
                    v.and_then(char::from_u32).map(|c| c.to_string())
                } else {
                    named(name).map(str::to_string)
                };
                c.map(|c| (c, e + 1))
            }
            _ => None,
        };
        match decoded {
            Some((c, len)) => {
                out.push_str(&c);
                rest = &tail[len..];
            }
            None => {
                out.push('&');
                rest = &tail[1..];
            }
        }
    }
    out.push_str(rest);
    std::borrow::Cow::Owned(out)
}

fn named(n: &str) -> Option<&'static str> {
    Some(match n {
        "amp" | "AMP" => "&",
        "lt" | "LT" => "<",
        "gt" | "GT" => ">",
        "quot" | "QUOT" => "\"",
        "apos" => "'",
        "nbsp" => " ",
        "rsquo" => "’",
        "lsquo" => "‘",
        "rdquo" => "”",
        "ldquo" => "“",
        "ndash" => "–",
        "mdash" => "—",
        "hellip" => "…",
        "copy" => "©",
        "reg" => "®",
        "trade" => "™",
        "eacute" => "é",
        "egrave" => "è",
        "aacute" => "á",
        "oacute" => "ó",
        "uacute" => "ú",
        "iacute" => "í",
        "ntilde" => "ñ",
        "uuml" => "ü",
        "ouml" => "ö",
        "auml" => "ä",
        "szlig" => "ß",
        "ccedil" => "ç",
        "bull" => "•",
        "middot" => "·",
        _ => return None,
    })
}

/// Whitespace runs as one space, trimmed.
pub fn clean(t: &str) -> String {
    t.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Show notes as plain text (no HTML), at most 1500 characters. None when empty.
pub fn plain(html: Option<&str>) -> Option<String> {
    let html = html?;
    // line breaks where the HTML had them, then no tags
    let mut t = String::with_capacity(html.len());
    let mut rest = html;
    while let Some(i) = rest.find('<') {
        t.push_str(&rest[..i]);
        let tag = &rest[i..];
        let end = tag.find('>');
        match end {
            Some(e) => {
                let inner = tag[1..e].trim().to_ascii_lowercase();
                let name = inner.trim_end_matches('/').split_whitespace().next().unwrap_or("");
                if name == "br" || name == "/p" || name == "/li" {
                    t.push('\n');
                }
                rest = &tag[e + 1..];
            }
            None => {
                t.push_str(tag);
                rest = "";
            }
        }
    }
    t.push_str(rest);
    let t = entities(&t).replace('\u{a0}', " ");
    // spaces collapsed within lines, blank-line runs collapsed to one blank line
    let mut out = String::with_capacity(t.len());
    let mut blank = 0;
    for line in t.split('\n') {
        let l = line.split([' ', '\t', '\r', '\x0b', '\x0c']).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ");
        if l.is_empty() {
            blank += 1;
            continue;
        }
        if !out.is_empty() {
            out.push_str(if blank > 0 { "\n\n" } else { "\n" });
        }
        blank = 0;
        out.push_str(&l);
    }
    if out.is_empty() {
        return None;
    }
    if out.chars().count() > 1500 {
        let cut: String = out.chars().take(1500).collect();
        return Some(format!("{}…", cut.trim_end()));
    }
    Some(out)
}

/// "1:02:03", "62:03", "3723" or "3723.5" as whole seconds (0 when unreadable).
pub fn seconds(t: Option<&str>) -> i64 {
    let t = t.unwrap_or("").trim();
    if t.is_empty() {
        return 0;
    }
    let mut total = 0.0;
    for part in t.split(':') {
        match part.trim().parse::<f64>() {
            Ok(v) if v.is_finite() && v >= 0.0 => total = total * 60.0 + v.floor(),
            _ => return 0,
        }
    }
    total as i64
}

// ---- dates

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}

const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

fn month(t: &str) -> Option<i64> {
    let t = t.get(..3)?.to_ascii_lowercase();
    MONTHS.iter().position(|m| m.to_ascii_lowercase() == t).map(|i| i as i64 + 1)
}

/// A zone as minutes east of UTC: "+0100", "-05:00", "GMT", "EST"... None when unknown.
fn zone(t: &str) -> Option<i64> {
    let t = t.trim();
    if let Some(sign) = t.strip_prefix('+').map(|r| (1, r)).or_else(|| t.strip_prefix('-').map(|r| (-1, r))) {
        let digits: String = sign.1.chars().filter(|c| c.is_ascii_digit()).collect();
        let (h, m) = match digits.len() {
            4 => (digits[..2].parse::<i64>().ok()?, digits[2..].parse::<i64>().ok()?),
            1 | 2 => (digits.parse::<i64>().ok()?, 0),
            _ => return None,
        };
        return Some(sign.0 * (h * 60 + m));
    }
    let h = match t.to_ascii_uppercase().as_str() {
        "Z" | "GMT" | "UT" | "UTC" | "WET" => 0,
        "BST" | "CET" | "WEST" => 1,
        "CEST" | "EET" => 2,
        "EEST" | "MSK" => 3,
        "IST" => return Some(330),
        "JST" | "KST" => 9,
        "AEST" => 10,
        "AEDT" => 11,
        "NZST" => 12,
        "NZDT" => 13,
        "EST" | "CDT" => -5,
        "EDT" => -4,
        "CST" | "MDT" => -6,
        "MST" | "PDT" => -7,
        "PST" | "AKDT" => -8,
        "AKST" => -9,
        "HST" => -10,
        _ => return None,
    };
    Some(h * 60)
}

/// "HH:MM[:SS[.fff]]" as seconds of the day.
fn clock(t: &str) -> Option<i64> {
    let mut p = t.split(':');
    let h: i64 = p.next()?.trim().parse().ok()?;
    let m: i64 = p.next()?.trim().parse().ok()?;
    let s: f64 = p.next().map(|x| x.trim().parse().unwrap_or(0.0)).unwrap_or(0.0);
    (h < 25 && m < 60).then_some(h * 3600 + m * 60 + s as i64)
}

/// When an episode came out, in ms since 1970 (0 when the date can't be read). RFC 822 dates ("Tue, 05 Mar 2024
/// 10:00:00 +0000", with or without the weekday, seconds or zone) and ISO 8601 ones ("2024-03-05T10:00:00Z"). A date
/// without a zone counts as the device's local time (`tz` minutes east of UTC).
pub fn when(text: &str, tz: f64) -> f64 {
    let t = clean(text);
    if t.is_empty() {
        return 0.0;
    }
    let local = tz as i64;
    let ms = |days: i64, secs: i64, zone_min: i64| ((days * 86400 + secs - zone_min * 60) * 1000) as f64;
    // ISO 8601
    let b = t.as_bytes();
    if b.len() >= 10 && b[..4].iter().all(u8::is_ascii_digit) && b[4] == b'-' {
        let y: i64 = t[..4].parse().unwrap_or(0);
        let mo: i64 = t[5..7].parse().unwrap_or(0);
        let d: i64 = t.get(8..10).and_then(|x| x.parse().ok()).unwrap_or(0);
        if !(1..=12).contains(&mo) || !(1..=31).contains(&d) {
            return 0.0;
        }
        let days = days_from_civil(y, mo, d);
        let rest = t[10..].trim_start_matches(['T', 't', ' ']);
        if rest.is_empty() {
            return ms(days, 0, local);
        }
        let zone_at = rest.find(['Z', 'z', '+', '-']).unwrap_or(rest.len());
        let secs = clock(&rest[..zone_at]).unwrap_or(0);
        let z = if zone_at < rest.len() { zone(&rest[zone_at..].replace(['z'], "Z")).unwrap_or(0) } else { local };
        return ms(days, secs, z);
    }
    // RFC 822: [Day,] d Mon yyyy [hh:mm[:ss]] [zone]
    let body = match t.find(',') {
        Some(i) if i < 12 => t[i + 1..].trim(),
        _ => t.as_str(),
    };
    let words: Vec<&str> = body.split([' ', '-']).filter(|w| !w.is_empty()).collect();
    let mut i = 0;
    // a weekday without a comma ("Tue 05 Mar 2024")
    if words.first().map(|w| w.chars().all(char::is_alphabetic) && month(w).is_none()).unwrap_or(false) {
        i = 1;
    }
    let (Some(dw), Some(mw), Some(yw)) = (words.get(i), words.get(i + 1), words.get(i + 2)) else { return 0.0 };
    // "05 Mar 2024", also "Mar 05 2024"
    let (d, mo) = match (dw.parse::<i64>().ok(), month(mw), month(dw), mw.trim_end_matches(',').parse::<i64>().ok()) {
        (Some(d), Some(m), _, _) => (d, m),
        (_, _, Some(m), Some(d)) => (d, m),
        _ => return 0.0,
    };
    let Ok(mut y) = yw.trim_end_matches(',').parse::<i64>() else { return 0.0 };
    if y < 100 {
        y += if y < 50 { 2000 } else { 1900 };
    }
    if !(1..=31).contains(&d) {
        return 0.0;
    }
    let days = days_from_civil(y, mo, d);
    let secs = words.get(i + 3).and_then(|w| clock(w));
    let z = words.get(i + if secs.is_some() { 4 } else { 3 }).and_then(|w| zone(w));
    match (secs, z) {
        (Some(s), Some(z)) => ms(days, s, z),
        (Some(s), None) => ms(days, s, if words.len() > i + 4 { 0 } else { local }),
        (None, _) => ms(days, 0, local),
    }
}

/// "Nov 28 · 42 min" (the year too when it isn't this year), in the device's time zone (`tz` minutes east of UTC).
pub fn label(date: f64, duration_ms: f64, now: f64, tz: f64) -> String {
    let mut parts = vec![];
    if date > 0.0 {
        let local_day = |t: f64| ((t / 1000.0 + tz * 60.0) / 86400.0).floor() as i64;
        let (y, m, d) = civil_from_days(local_day(date));
        let this_year = civil_from_days(local_day(now)).0;
        parts.push(if y == this_year || now <= 0.0 { format!("{} {d}", MONTHS[(m - 1) as usize]) } else { format!("{} {d}, {y}", MONTHS[(m - 1) as usize]) });
    }
    let min = (duration_ms / 60000.0).round() as i64;
    if min > 0 {
        parts.push(if min >= 60 {
            if min % 60 > 0 {
                format!("{} hr {} min", min / 60, min % 60)
            } else {
                format!("{} hr", min / 60)
            }
        } else {
            format!("{min} min")
        });
    }
    parts.join(" · ")
}

#[derive(Default)]
struct Item {
    title: Option<String>,
    guid: Option<String>,
    date: Option<String>,
    audio: Option<String>,
    duration: Option<String>,
    image: Option<String>,
    desc: Option<String>,
    summary: Option<String>,
}

/// Reads a show's feed. Args: `xml` (text) or `base64` (the bytes as fetched, any encoding), `show` (what is known
/// about it: id, title, author, artworkURL, feedURL), `now` and `tzOffsetMinutes` (for the episode labels).
/// Reply: {show: {id, title, author, artworkURL, feedURL, about}, episodes: [{id, title, artist, album, durationMs,
/// artworkURL, streamURL, date, notes}]}, newest first, at most MAX_EPISODES.
fn feed(a: &Value) -> Result<Value, String> {
    let text = match (a["xml"].as_str(), a["base64"].as_str()) {
        (Some(x), _) => x.to_string(),
        (None, Some(b)) => decode(&base64::decode(b.trim()).map_err(|e| format!("podcastFeed: {e}"))?),
        _ => return Err("podcastFeed: no feed".into()),
    };
    parse_feed(&text, &a["show"], num(&a["now"]), num(&a["tzOffsetMinutes"])).ok_or_else(|| "The show's feed couldn't be read".to_string())
}

pub fn parse_feed(xml: &str, given: &Value, now: f64, tz: f64) -> Option<Value> {
    let mut r = Reader { x: xml, at: 0 };
    let mut stack: Vec<String> = vec![];
    let mut is_feed = false;
    let (mut ch_title, mut ch_author, mut ch_image, mut ch_url, mut ch_desc, mut ch_summary) = (None, None, None, None, None, None);
    let mut item: Option<Item> = None;
    let mut items: Vec<Item> = vec![];
    // the element whose text is being read: (its depth, the text so far)
    let mut capture: Option<(usize, String)> = None;
    let mut in_image = 0usize; // depth of an open <image> in the channel, 0 when none
    while let Some(p) = r.next() {
        match p {
            Piece::Text(t) => {
                if let Some((_, buf)) = capture.as_mut() {
                    buf.push_str(&t);
                }
            }
            Piece::Start { name, attrs, empty } => {
                let attr = |k: &str| attrs.iter().find(|(n, _)| n == k).map(|(_, v)| v.trim().to_string()).filter(|v| !v.is_empty());
                if matches!(name.as_str(), "rss" | "feed" | "channel" | "rdf:rdf") {
                    is_feed = true;
                }
                let depth = stack.len() + 1;
                let mut wants_text = false;
                if name == "item" || name == "entry" {
                    if item.is_none() {
                        item = Some(Item::default());
                    }
                } else if let Some(it) = item.as_mut() {
                    match name.as_str() {
                        "enclosure" if it.audio.is_none() => {
                            let ty = attr("type").unwrap_or_default().to_ascii_lowercase();
                            if ty.is_empty() || ty.starts_with("audio") || ty.starts_with("video") {
                                it.audio = attr("url");
                            }
                        }
                        "link" if it.audio.is_none() && attr("rel").as_deref() == Some("enclosure") => it.audio = attr("href"),
                        "itunes:image" => {
                            if let Some(h) = attr("href") {
                                it.image = Some(h);
                            }
                        }
                        "title" | "guid" | "id" | "pubdate" | "published" | "itunes:duration" | "description" | "content:encoded" | "itunes:summary" => {
                            wants_text = true
                        }
                        _ => {}
                    }
                } else {
                    match name.as_str() {
                        "image" if in_image == 0 => in_image = depth,
                        "itunes:image" => {
                            if let Some(h) = attr("href") {
                                ch_image = Some(h);
                            }
                        }
                        "title" | "itunes:author" | "description" | "itunes:summary" if in_image == 0 => wants_text = true,
                        "url" if in_image > 0 => wants_text = true,
                        _ => {}
                    }
                }
                if !empty {
                    stack.push(name);
                    if wants_text && capture.is_none() {
                        capture = Some((depth, String::new()));
                    }
                }
            }
            Piece::End(name) => {
                // close up to the matching open element (sloppy feeds leave some open)
                let Some(pos) = stack.iter().rposition(|n| *n == name) else { continue };
                while stack.len() > pos {
                    let depth = stack.len();
                    let n = stack.pop().unwrap();
                    let text = match &capture {
                        Some((d, _)) if *d == depth => capture.take().map(|c| c.1),
                        _ => None,
                    };
                    if n == "image" && in_image == depth {
                        in_image = 0;
                    }
                    if n == "item" || n == "entry" {
                        if let Some(it) = item.take() {
                            items.push(it);
                        }
                        continue;
                    }
                    let Some(text) = text else { continue };
                    if let Some(it) = item.as_mut() {
                        match n.as_str() {
                            "title" => {
                                it.title.get_or_insert(text);
                            }
                            "guid" | "id" => {
                                it.guid.get_or_insert(text);
                            }
                            "pubdate" | "published" => {
                                it.date.get_or_insert(text);
                            }
                            "itunes:duration" => it.duration = Some(text),
                            "description" | "content:encoded" => {
                                if it.desc.as_ref().map(|d| text.len() > d.len()).unwrap_or(true) {
                                    it.desc = Some(text);
                                }
                            }
                            "itunes:summary" => it.summary = Some(text),
                            _ => {}
                        }
                    } else {
                        let slot = match n.as_str() {
                            "title" => &mut ch_title,
                            "itunes:author" => &mut ch_author,
                            "description" => &mut ch_desc,
                            "itunes:summary" => &mut ch_summary,
                            "url" => &mut ch_url,
                            _ => continue,
                        };
                        if slot.is_none() {
                            *slot = Some(text);
                        }
                    }
                }
            }
        }
        if items.len() >= MAX_EPISODES {
            break;
        }
    }
    // a feed cut short (the app reads at most so much) still gives the episodes read so far
    if let Some(it) = item.take() {
        if items.len() < MAX_EPISODES && it.audio.is_some() && it.title.is_some() {
            items.push(it);
        }
    }
    if !is_feed {
        return None;
    }

    let given_str = |k: &str| s(&given[k]).map(str::to_string);
    let nonempty = |v: Option<String>| v.map(|t| clean(&entities(&t))).filter(|t| !t.is_empty());
    let title = nonempty(ch_title).or_else(|| given_str("title")).unwrap_or_default();
    let author = nonempty(ch_author).or_else(|| given_str("author")).unwrap_or_default();
    let artwork = given_str("artworkURL").or(ch_image).or_else(|| ch_url.map(|u| u.trim().to_string()).filter(|u| !u.is_empty()));
    let about = plain(ch_desc.as_deref().or(ch_summary.as_deref()));
    let show = json!({
        "id": given_str("id").unwrap_or_else(|| format!("feed:{}", fnv64(&given_str("feedURL").unwrap_or_default()))),
        "title": title, "author": author, "artworkURL": artwork, "feedURL": given_str("feedURL"), "about": about,
    });

    let mut episodes: Vec<(f64, Value)> = vec![];
    for it in items {
        let Some(audio) = it.audio.map(|a| a.trim().to_string()) else { continue };
        let lower = audio.to_ascii_lowercase();
        if !(lower.starts_with("http://") || lower.starts_with("https://")) {
            continue;
        }
        let guid = it.guid.map(|g| g.trim().to_string()).filter(|g| !g.is_empty());
        let date = when(it.date.as_deref().unwrap_or(""), tz);
        let duration_ms = seconds(it.duration.as_deref()) as f64 * 1000.0;
        episodes.push((
            date,
            json!({
                "id": episode_id(guid.as_deref().unwrap_or(&audio)),
                "title": nonempty(it.title).unwrap_or_else(|| "Episode".into()),
                "artist": title,
                "album": label(date, duration_ms, now, tz),
                "durationMs": if duration_ms > 0.0 { json!(duration_ms) } else { Value::Null },
                "artworkURL": it.image.or_else(|| artwork.clone()),
                "streamURL": audio,
                "date": date,
                "notes": plain(it.desc.as_deref().or(it.summary.as_deref())),
            }),
        ));
    }
    // newest first, whatever order the feed uses (same date: feed order)
    episodes.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    Some(json!({ "show": show, "episodes": episodes.into_iter().map(|e| e.1).collect::<Vec<_>>() }))
}

// ---- following: what's new

/// The newest episodes of the shows you follow: from the last 60 days, up to 3 a show, newest first, at most 40.
/// `feeds` is one list of episodes (as podcastFeed gives them, newest first) per show.
pub fn new_episodes(feeds: &Value, now: f64) -> Value {
    let since = now - 60.0 * DAY_MS;
    let mut out: Vec<&Value> = vec![];
    for list in feeds.as_array().into_iter().flatten() {
        let mut eps: Vec<&Value> = list.as_array().into_iter().flatten().collect();
        eps.sort_by(|a, b| num(&b["date"]).partial_cmp(&num(&a["date"])).unwrap_or(std::cmp::Ordering::Equal));
        out.extend(eps.into_iter().take(3).filter(|e| num(&e["date"]) >= since && num(&e["date"]) > 0.0));
    }
    out.sort_by(|a, b| num(&b["date"]).partial_cmp(&num(&a["date"])).unwrap_or(std::cmp::Ordering::Equal));
    let mut seen = std::collections::HashSet::new();
    out.retain(|e| seen.insert(e["id"].as_str().unwrap_or("").to_string()));
    out.truncate(40);
    json!(out)
}

// ---- progress: where you are in each episode, and which you finished
//
// An entry is {p: seconds heard, d: the episode's length in seconds, done, at: when (ms)}; the apps keep one per
// episode id (and may keep the track with it). "position"/"duration" are read too.

fn entry_pos(e: &Value) -> f64 {
    num(e.get("p").unwrap_or(&e["position"]))
}
fn entry_len(e: &Value) -> f64 {
    num(e.get("d").unwrap_or(&e["duration"]))
}
fn entry_done(e: &Value) -> bool {
    e["done"].as_bool().unwrap_or(false)
}

/// The entry to keep after hearing up to `position` of `duration` seconds, or null when there is nothing to keep yet.
/// Near the end counts as finished; a finished episode stays finished unless it is played again past the start.
pub fn heard(old: &Value, position: f64, duration: f64, now: f64) -> Value {
    if !(position >= 1.0) {
        return Value::Null;
    }
    let was_done = old.is_object() && entry_done(old);
    let done = duration > 60.0 && position >= duration - (45f64).min(duration * 0.05);
    json!({ "p": position, "d": duration, "done": done || (was_done && position < 15.0), "at": now })
}

/// What an entry means for an episode of `duration_ms`: {fraction (0..1, null when never started), played, resumeAt
/// (seconds, 0 = from the start), started (counts as "in progress"), line ("Nov 28 · 42 min · 12 min left")}.
pub fn progress(e: &Value, duration_ms: f64, album: Option<&str>) -> Value {
    let started = e.is_object();
    let played = started && entry_done(e);
    let p = if started { entry_pos(e) } else { 0.0 };
    let track_len = duration_ms / 1000.0;
    let fraction = if !started {
        Value::Null
    } else if played {
        json!(1.0)
    } else {
        let d = if entry_len(e) > 0.0 { entry_len(e) } else { track_len };
        json!(if d > 0.0 { (p / d).min(1.0) } else { 0.0 })
    };
    let len = if track_len > 0.0 { track_len } else { entry_len(e) };
    let resume = if started && !played && p > 15.0 && (len <= 0.0 || p < len - 20.0) { (p - 3.0).max(0.0) } else { 0.0 };
    let mut line = album.unwrap_or("").to_string();
    let f = fraction.as_f64().unwrap_or(0.0);
    let extra = if played {
        Some("Played".to_string())
    } else if f > 0.0 && duration_ms > 0.0 {
        Some(format!("{} min left", ((duration_ms / 1000.0 * (1.0 - f) / 60.0).round() as i64).max(1)))
    } else {
        None
    };
    if let Some(x) = extra {
        if !line.is_empty() {
            line.push_str(" · ");
        }
        line.push_str(&x);
    }
    json!({ "fraction": fraction, "played": played, "resumeAt": resume, "started": started && !played && p > 15.0, "line": line })
}

/// From all saved entries ({id: entry}): `inProgress`, the ids of episodes started and not finished (latest first, at
/// most 20), and `drop`, the ids to forget so that 500 are kept (the oldest go).
pub fn progress_list(all: &Value) -> Value {
    let empty = Map::new();
    let map = all.as_object().unwrap_or(&empty);
    let mut by_time: Vec<(&String, &Value)> = map.iter().collect();
    by_time.sort_by(|a, b| num(&b.1["at"]).partial_cmp(&num(&a.1["at"])).unwrap_or(std::cmp::Ordering::Equal));
    let in_progress: Vec<&String> = by_time.iter().filter(|(_, e)| !entry_done(e) && entry_pos(e) > 15.0).take(20).map(|(k, _)| *k).collect();
    let drop: Vec<&String> = by_time.iter().skip(500).map(|(k, _)| *k).collect();
    json!({ "inProgress": in_progress, "drop": drop })
}

#[cfg(test)]
mod tests {
    use super::*;

    const FEED: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:content="http://purl.org/rss/1.0/modules/content/">
<channel>
  <title>The  Test   Show</title>
  <itunes:author>Codio &amp; Friends</itunes:author>
  <description><![CDATA[<p>A show about <b>tests</b>.</p><p>Second line</p>]]></description>
  <image><url>https://example.com/rss.jpg</url><title>Ignored image title</title></image>
  <itunes:image href="https://example.com/show.jpg"/>
  <!-- a comment with <item> inside -->
  <item>
    <title>Older episode</title>
    <guid isPermaLink="false">abc-123</guid>
    <pubDate>Tue, 05 Mar 2024 10:00:00 +0000</pubDate>
    <enclosure url="https://example.com/old.mp3" length="1" type="audio/mpeg"/>
    <itunes:duration>1:02:03</itunes:duration>
    <description>Short</description>
    <content:encoded><![CDATA[<p>Longer notes&nbsp;here<br/>and more</p>]]></content:encoded>
  </item>
  <item>
    <title>Newest &amp;amp; best</title>
    <pubDate>Sat, 28 Nov 2026 08:30:00 GMT</pubDate>
    <enclosure url="https://example.com/new.mp3?a=1&amp;b=2" type="audio/mpeg" />
    <itunes:duration>2520</itunes:duration>
    <itunes:image href="https://example.com/ep.jpg"/>
  </item>
  <item>
    <title>No audio</title>
    <enclosure url="https://example.com/x.pdf" type="application/pdf"/>
  </item>
</channel>
</rss>"#;

    fn parsed() -> Value {
        let now = when("2026-12-24T00:00:00Z", 0.0);
        parse_feed(FEED, &json!({ "id": "42", "feedURL": "https://example.com/feed" }), now, 0.0).unwrap()
    }

    #[test]
    fn reads_a_feed() {
        let f = parsed();
        assert_eq!(f["show"]["title"], "The Test Show");
        assert_eq!(f["show"]["author"], "Codio & Friends");
        assert_eq!(f["show"]["artworkURL"], "https://example.com/show.jpg");
        assert_eq!(f["show"]["about"], "A show about tests.\nSecond line");
        let e = f["episodes"].as_array().unwrap();
        assert_eq!(e.len(), 2);
        assert_eq!(e[0]["title"], "Newest & best");
        assert_eq!(e[0]["streamURL"], "https://example.com/new.mp3?a=1&b=2");
        assert_eq!(e[0]["album"], "Nov 28 · 42 min");
        assert_eq!(e[0]["artworkURL"], "https://example.com/ep.jpg");
        assert_eq!(e[0]["id"], episode_id("https://example.com/new.mp3?a=1&b=2"));
        assert_eq!(e[1]["id"], episode_id("abc-123"));
        assert_eq!(e[1]["album"], "Mar 5, 2024 · 1 hr 2 min");
        assert_eq!(e[1]["durationMs"], 3723000.0);
        assert_eq!(e[1]["notes"], "Longer notes here\nand more");
        assert_eq!(e[1]["artworkURL"], "https://example.com/show.jpg");
        assert_eq!(e[1]["artist"], "The Test Show");
    }

    #[test]
    fn same_ids_as_before() {
        // the ids the apps gave before the core (Java/Swift/node FNV-1a), so saved progress still matches
        assert_eq!(fnv64(""), "cbf29ce484222325");
        assert_eq!(fnv64("a"), "af63dc4c8601ec8c");
        assert_eq!(fnv64("foobar"), "85944171f73967e8");
    }

    #[test]
    fn not_a_feed() {
        assert!(parse_feed("<html><title>Not found</title></html>", &json!({}), 0.0, 0.0).is_none());
        // cut short: the episodes read so far still count
        let cut = &FEED[..FEED.find("<title>No audio").unwrap()];
        assert_eq!(parse_feed(cut, &json!({"id": "1"}), 0.0, 0.0).unwrap()["episodes"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn atom_and_latin1() {
        let atom = r#"<feed xmlns="http://www.w3.org/2005/Atom"><title>A</title><entry><title>E</title><id>urn:1</id>
            <published>2024-01-02T03:04:05+02:00</published><link rel="enclosure" href="https://x/y.m4a"/></entry></feed>"#;
        let f = parse_feed(atom, &json!({"id": "1"}), 0.0, 0.0).unwrap();
        assert_eq!(f["episodes"][0]["date"], when("2024-01-02T01:04:05Z", 0.0));
        let bytes = b"<?xml version=\"1.0\" encoding=\"ISO-8859-1\"?><rss><channel><title>Caf\xe9</title></channel></rss>";
        assert_eq!(parse_feed(&decode(bytes), &json!({}), 0.0, 0.0).unwrap()["show"]["title"], "Café");
    }

    #[test]
    fn dates() {
        let base = 1709632800000.0; // 2024-03-05T10:00:00Z
        assert_eq!(when("Tue, 05 Mar 2024 10:00:00 +0000", 0.0), base);
        assert_eq!(when("Tue, 5 Mar 2024 05:00:00 EST", 0.0), base);
        assert_eq!(when("Tue,  05 Mar 2024 11:00:00 +01:00", 0.0), base);
        assert_eq!(when("05 Mar 2024 10:00 GMT", 0.0), base);
        assert_eq!(when("2024-03-05T10:00:00Z", 0.0), base);
        assert_eq!(when("2024-03-05T10:00:00.000-00:00", 0.0), base);
        assert_eq!(when("Tue, 05 Mar 2024", 60.0), base - 11.0 * 3600_000.0);
        assert_eq!(when("nonsense", 0.0), 0.0);
        assert_eq!(seconds(Some("62:03")), 3723);
        assert_eq!(seconds(Some("3723.5")), 3723);
        assert_eq!(seconds(Some("abc")), 0);
        assert_eq!(label(0.0, 3600_000.0, 0.0, 0.0), "1 hr");
    }

    #[test]
    fn directory() {
        let a = json!({"results": [
            {"collectionId": 5, "collectionName": "Five", "artistName": "X", "feedUrl": "https://f/5", "artworkUrl100": "a"},
            {"collectionId": 6, "collectionName": "No feed"},
            {"collectionId": 7, "trackName": "Seven", "feedUrl": "https://f/7"}]});
        assert_eq!(shows(&a, None).as_array().unwrap().len(), 2);
        let ordered = shows(&a, Some(&json!(["7", "9", "5"])));
        assert_eq!(ordered[0]["title"], "Seven");
        assert_eq!(ordered[1]["id"], "5");
        assert_eq!(chart_ids(&json!({"feed": {"results": [{"id": "1"}, {"id": "x"}, {"id": "2"}]}})), vec!["1", "2"]);
        assert_eq!(chart_ids(&json!({"feed": {"entry": [{"id": {"attributes": {"im:id": "3"}}}]}})), vec!["3"]);
        let u = urls(&json!({"kind": "search", "q": " a b&c ", "country": "GB"})).unwrap();
        assert_eq!(u, "https://itunes.apple.com/search?media=podcast&entity=podcast&limit=40&country=gb&term=a%20b%26c");
        let top = urls(&json!({"kind": "top", "country": "xyz"})).unwrap();
        assert_eq!(top.as_array().unwrap().len(), 2);
    }

    #[test]
    fn whats_new() {
        let now = 100.0 * DAY_MS;
        let ep = |id: &str, day: f64| json!({"id": id, "date": day * DAY_MS});
        let feeds = json!([[ep("a1", 99.0), ep("a2", 98.0), ep("a3", 97.0), ep("a4", 96.0)], [ep("b1", 99.5), ep("b2", 10.0)], []]);
        let ids: Vec<String> = new_episodes(&feeds, now).as_array().unwrap().iter().map(|e| e["id"].as_str().unwrap().to_string()).collect();
        assert_eq!(ids, vec!["b1", "a1", "a2", "a3"]);
    }

    #[test]
    fn listening() {
        let e = heard(&Value::Null, 100.0, 1000.0, 5.0);
        assert_eq!(e["done"], false);
        let p = progress(&e, 1000_000.0, Some("Nov 28 · 17 min"));
        assert_eq!(p["resumeAt"], 97.0);
        assert_eq!(p["line"], "Nov 28 · 17 min · 15 min left");
        assert_eq!(p["started"], true);
        let done = heard(&e, 960.0, 1000.0, 6.0);
        assert_eq!(done["done"], true);
        assert_eq!(progress(&done, 1000_000.0, None)["line"], "Played");
        assert_eq!(progress(&done, 1000_000.0, None)["resumeAt"], 0.0);
        // played again from the start: still finished for the first seconds
        assert_eq!(heard(&done, 5.0, 1000.0, 7.0)["done"], true);
        assert_eq!(heard(&done, 20.0, 1000.0, 7.0)["done"], false);
        assert!(heard(&Value::Null, 0.5, 1000.0, 1.0).is_null());
        assert_eq!(progress(&Value::Null, 0.0, None)["fraction"], Value::Null);
        let mut all = Map::new();
        for i in 0..502 {
            all.insert(format!("e{i}"), json!({"p": if i % 2 == 0 { 30 } else { 5 }, "d": 100, "done": false, "at": i}));
        }
        let l = progress_list(&Value::Object(all));
        assert_eq!(l["inProgress"][0], "e500");
        assert_eq!(l["inProgress"].as_array().unwrap().len(), 20);
        assert_eq!(l["drop"], json!(["e1", "e0"]));
    }
}
