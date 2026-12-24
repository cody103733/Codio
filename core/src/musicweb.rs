//! Music lookups: what to ask the music services and what their answers mean, the same on every app (DESIGN.md
//! "Music"). The apps send the requests (they keep their own caches, spacing and timers) and hand the answers back;
//! everything in between lives here: charts (Apple, iTunes genre charts, Last.fm), MusicBrainz searches, artist and
//! album pages, artist photos and top songs (Deezer), ListenBrainz similar artists / similar songs / name lookups, and
//! the music addon protocol (Eclipse Music's, https://eclipsemusic.app/docs).
//!
//! Two calls:
//! - `request(args)`: {what, ...} -> {url, cacheKey, ttlMs, host, gapMs, background, take?}. `cacheKey` is the url
//!   without secrets (a Last.fm key), `gapMs` the space the host asks for between calls, `background` true for batch
//!   matching that may wait behind page requests. Batched lookups (`mbArtistsByName`, `mbAlbumsByName`) cover the first
//!   `take` names: ask again with the rest.
//! - `parse(args)`: {what, status, json, ...the request's args} -> the result. A result {"retry": {...args}} means
//!   "ask `request` with these args and parse that instead" (another country's chart, a second step, a shorter name).
//!
//! Songs, albums and artists come in the apps' own shapes (MusicTrack / MusicAlbum / MusicArtist): fields that are
//! unknown are left out. Pictures are the services' own https links; Windows sends them through its picture cache.

use crate::music::fold;
use serde_json::{json, Map, Value};

pub const MUSICBRAINZ: &str = "https://musicbrainz.org";
pub const LISTENBRAINZ: &str = "https://api.listenbrainz.org";
pub const LABS: &str = "https://labs.api.listenbrainz.org";
pub const DEEZER: &str = "https://api.deezer.com";
pub const APPLE_CHARTS: &str = "https://rss.applemarketingtools.com";
pub const ITUNES: &str = "https://itunes.apple.com";
pub const LASTFM: &str = "https://ws.audioscrobbler.com";
pub const COVER_ART: &str = "https://coverartarchive.org";

const HOUR: f64 = 3600.0 * 1000.0;
const DAY: f64 = 24.0 * HOUR;

/// ListenBrainz Labs' similarity data set (songs played in the same sittings).
pub const SIMILAR: &str = "session_based_days_9000_session_300_contribution_5_threshold_15_limit_50_skip_30";

/// How long Codio keeps asking an addon that says a song is still being prepared (TorBox caching it).
pub const PREPARE_LIMIT_MS: f64 = 3.0 * 60.0 * 1000.0;

/// The genre charts there are (Apple genre ids), in the order the picker lists them, and the ones on by default.
pub const GENRES: &[(&str, &str)] = &[
    ("14", "Pop"), ("18", "Hip-Hop/Rap"), ("6", "Country"), ("21", "Rock"), ("15", "R&B/Soul"), ("20", "Alternative"),
    ("17", "Dance"), ("7", "Electronic"), ("12", "Latin"), ("1153", "Metal"), ("22", "Christian"), ("10", "Singer/Songwriter"),
    ("11", "Jazz"), ("2", "Blues"), ("5", "Classical"), ("24", "Reggae"), ("16", "Soundtrack"), ("51", "K-Pop"),
    ("4", "Children's Music"),
];
pub const DEFAULT_GENRES: &[&str] = &["14", "18", "6", "21", "15"];

// ---------------------------------------------------------------------------------------------------------------
// Small helpers

/// `encodeURIComponent`.
pub fn enc(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn text(v: &Value, k: &str) -> String {
    match &v[k] {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    }
}

/// A non-empty string, or nothing.
fn opt(v: &Value) -> Option<String> {
    v.as_str().filter(|s| !s.is_empty()).map(String::from)
}

/// An id: a string or a number.
fn id_of(v: &Value) -> Option<String> {
    match v {
        Value::String(s) if !s.is_empty() => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn list(v: &Value) -> &[Value] {
    v.as_array().map(|a| a.as_slice()).unwrap_or(&[])
}

fn first_str(v: &Value) -> Option<String> {
    list(v).first().and_then(opt)
}

/// An object without its null fields (the apps' models treat a missing field as unknown).
fn clean(v: Value) -> Value {
    match v {
        Value::Object(m) => Value::Object(m.into_iter().filter(|(_, x)| !x.is_null()).collect::<Map<_, _>>()),
        other => other,
    }
}

pub fn is_mbid(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 36
        && b.iter().enumerate().all(|(i, c)| match i {
            8 | 13 | 18 | 23 => *c == b'-',
            _ => c.is_ascii_digit() || (b'a'..=b'f').contains(c),
        })
}

/// Names compared loosely: lower case, no accents, "&" = "and", letters and digits only.
pub fn plain(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .filter(|c| !('\u{300}'..='\u{36f}').contains(c))
        .map(fold)
        .collect::<String>()
        .replace('&', "and")
        .chars()
        .filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        .collect()
}

/// Two names are the same artist: plainly equal, or (names with no letters, like "Ø") equal ignoring case.
fn same_name(a: &str, b: &str) -> bool {
    let (x, y) = (plain(a), plain(b));
    if x.is_empty() && y.is_empty() {
        a.trim().to_lowercase() == b.trim().to_lowercase()
    } else {
        x == y
    }
}

/// "Artist A & Artist B", "A, B & C", "A feat. B": the first name is who the song is by.
pub fn lead_artist(name: &str) -> String {
    let lower = name.to_lowercase();
    let mut cut = name.len();
    for sep in [" & ", " feat. ", " feat ", " ft. ", " ft ", " featuring ", " with ", " x "] {
        if let Some(i) = lower.find(sep) {
            cut = cut.min(i);
        }
    }
    // "A, B" but not "Tyler, The Creator"
    let mut from = 0;
    while let Some(i) = lower[from..].find(", ") {
        let at = from + i;
        if !lower[at + 2..].starts_with("the ") {
            cut = cut.min(at);
            break;
        }
        from = at + 2;
    }
    name[..cut].trim().to_string()
}

/// Lucene's special characters escaped, for a MusicBrainz search typed by a person.
fn lucene(s: &str) -> String {
    let mut out = String::new();
    for c in s.trim().chars() {
        if "+-&|!(){}[]^\"~*?:\\/".contains(c) {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

fn quoted(s: &str) -> String {
    format!("\"{}\"", s.replace(['"', '\\'], ""))
}

fn year(v: &Value) -> Option<String> {
    v.as_str().filter(|d| d.len() >= 4 && d[..4].bytes().all(|b| b.is_ascii_digit())).map(|d| d[..4].to_string())
}

pub fn cover_url(group: &str, size: u32) -> String {
    format!("{COVER_ART}/release-group/{group}/front-{size}")
}

pub fn release_cover_url(release: &str, size: u32) -> String {
    format!("{COVER_ART}/release/{release}/front-{size}")
}

/// Apple's 100px (or 170px) artwork, as a 400px picture. Only Apple's own picture host counts.
fn apple_art(url: &str) -> Option<String> {
    let rest = url.strip_prefix("https://is")?;
    let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
    if digits == 0 || !rest[digits..].starts_with("-ssl.mzstatic.com/") {
        return None;
    }
    // ".../100x100bb.jpg" -> ".../400x400bb.jpg"
    let slash = url.rfind('/')?;
    let name = &url[slash + 1..];
    let x = name.find('x')?;
    let bb = name.find("bb.")?;
    if x == 0 || bb <= x + 1 || !name[..x].bytes().all(|b| b.is_ascii_digit()) || !name[x + 1..bb].bytes().all(|b| b.is_ascii_digit()) {
        return Some(url.to_string());
    }
    Some(format!("{}400x400{}", &url[..slash + 1], &name[bb..]))
}

fn apple_page(v: &Value) -> Option<String> {
    opt(v).filter(|u| u.starts_with("https://music.apple.com/"))
}

/// A Deezer picture, unless it is Deezer's stand-in for "no picture" (an empty picture id).
fn deezer_picture(v: &Value, kind: &str) -> Option<String> {
    opt(v).filter(|u| u.starts_with("https://") && !u.contains(&format!("/{kind}//")))
}

// ---------------------------------------------------------------------------------------------------------------
// Music addons (Eclipse Music's protocol)

/// What was typed or pasted, as the addon's base link (no manifest.json, no trailing slash).
pub fn base_link(typed: &str) -> String {
    let mut u = typed.trim().to_string();
    for scheme in ["stremio://", "eclipse://"] {
        if u.to_lowercase().starts_with(scheme) {
            u = format!("https://{}", &u[scheme.len()..]);
        }
    }
    let lower = u.to_lowercase();
    if !lower.starts_with("http://") && !lower.starts_with("https://") {
        u = format!("https://{u}");
    }
    if u.to_lowercase().ends_with("/manifest.json") {
        u.truncate(u.len() - "/manifest.json".len());
    }
    u.trim_end_matches('/').to_string()
}

fn addon_url(addon: &Value) -> String {
    text(addon, "url")
}

fn addon_name(addon: &Value) -> String {
    opt(&addon["manifest"]["name"]).unwrap_or_else(|| "the addon".into())
}

/// The addon's own settings at their defaults: Eclipse sends them with every call.
fn addon_settings(addon: &Value) -> Vec<(String, String)> {
    list(&addon["manifest"]["settings"])
        .iter()
        .filter_map(|s| {
            let k = opt(&s["key"])?;
            let d = match &s["default"] {
                Value::String(x) => x.clone(),
                Value::Number(n) => n.to_string(),
                Value::Bool(b) => b.to_string(),
                _ => return None,
            };
            Some((k, d))
        })
        .collect()
}

pub fn addon_has(addon: &Value, resource: &str) -> bool {
    list(&addon["manifest"]["resources"]).iter().any(|r| r.as_str() == Some(resource))
}

fn addon_call(addon: &Value, path: &str, query: &[(&str, String)]) -> String {
    let mut params: Vec<(String, String)> = query.iter().filter(|(_, v)| !v.is_empty()).map(|(k, v)| (k.to_string(), v.clone())).collect();
    params.extend(addon_settings(addon));
    let q = params.iter().map(|(k, v)| format!("{}={}", enc(k), enc(v))).collect::<Vec<_>>().join("&");
    let base = addon_url(addon);
    if q.is_empty() {
        format!("{base}{path}")
    } else {
        format!("{base}{path}{}{q}", if path.contains('?') { '&' } else { '?' })
    }
}

/// A notice an addon sent along ("Your TorBox plan ran out"), as one short line, or nothing.
pub fn addon_notice(addon: &Value, j: &Value) -> Value {
    let n = &j["notice"];
    let Some(message) = opt(&n["message"]) else { return Value::Null };
    let title = opt(&n["title"]).map(|t| format!("{t}. ")).unwrap_or_default();
    let name = opt(&addon["manifest"]["name"]).unwrap_or_else(|| "Addon".into());
    let line: String = format!("{name}: {title}{message}").chars().take(200).collect();
    json!({ "text": line, "level": opt(&n["level"]).unwrap_or_else(|| "info".into()) })
}

fn seconds_to_ms(v: &Value) -> Option<i64> {
    v.as_f64().filter(|x| x.is_finite() && *x > 0.0).map(|x| (x * 1000.0).round() as i64)
}

pub fn addon_track(addon: &Value, t: &Value) -> Option<Value> {
    let id = id_of(&t["id"])?;
    let title = id_of(&t["title"])?;
    let duration = t["durationMs"].as_f64().map(|x| x as i64).or_else(|| seconds_to_ms(&t["duration"]));
    Some(clean(json!({
        "id": id, "title": title, "artist": text(t, "artist"), "album": opt(&t["album"]), "artworkURL": opt(&t["artworkURL"]),
        "durationMs": duration, "isrc": opt(&t["isrc"]), "addon": addon_url(addon), "streamURL": opt(&t["streamURL"]),
    })))
}

fn addon_album(addon: &Value, a: &Value) -> Option<Value> {
    let id = id_of(&a["id"])?;
    let title = id_of(&a["title"])?;
    Some(clean(json!({
        "id": id, "title": title, "artist": text(a, "artist"), "year": id_of(&a["year"]), "artworkURL": opt(&a["artworkURL"]),
        "addon": addon_url(addon),
    })))
}

fn addon_artist(addon: &Value, a: &Value) -> Option<Value> {
    let id = id_of(&a["id"])?;
    let name = id_of(&a["name"]).or_else(|| id_of(&a["title"]))?;
    let genres: Vec<&str> = list(&a["genres"]).iter().filter_map(Value::as_str).take(3).collect();
    Some(clean(json!({
        "id": id, "name": name, "detail": if genres.is_empty() { Value::Null } else { json!(genres.join(", ")) },
        "artworkURL": opt(&a["artworkURL"]), "addon": addon_url(addon),
    })))
}

/// `{...extra, ...item}`: an album's or artist's own details fill in what its songs leave out.
fn with_defaults(extra: Value, item: &Value) -> Value {
    let mut out = extra;
    if let (Some(o), Some(i)) = (out.as_object_mut(), item.as_object()) {
        for (k, v) in i {
            o.insert(k.clone(), v.clone());
        }
    }
    out
}

const WAIT_WORDS: &[&str] = &[
    "preparing", "pending", "queued", "queue", "downloading", "caching", "cache_pending", "cached_pending", "processing",
    "in_progress", "inprogress", "waiting", "not_ready", "notready",
];

/// Does this answer say "not ready yet, ask again"? Only an explicit sign counts (503/202/425, or a status word like
/// "downloading"); a 404, an error notice or an answer with no link is a real "no source".
pub fn is_preparing(status: i64, j: &Value) -> bool {
    if j["notice"]["level"].as_str() == Some("error") {
        return false;
    }
    if status == 503 || status == 202 || status == 425 {
        return true;
    }
    if status == 200 && j.is_object() && !j["url"].is_string() {
        let word = j["status"].as_str().or(j["state"].as_str());
        if let Some(w) = word {
            let w: String = w.trim().to_lowercase().split(|c: char| c.is_whitespace() || c == '-').filter(|x| !x.is_empty()).collect::<Vec<_>>().join("_");
            return WAIT_WORDS.contains(&w.as_str());
        }
    }
    false
}

/// One answer to a stream request: {url, quality, format} (play it), {wait, text} (ask again after `wait` ms, showing
/// `text`), or null (no source). `elapsedMs` is how long this song has been asked for, `misses` how many earlier answers
/// never came (status 0) or timed out.
fn stream_answer(a: &Value) -> Value {
    let addon = &a["addon"];
    let status = a["status"].as_i64().unwrap_or(0);
    let j = &a["json"];
    let elapsed = a["elapsedMs"].as_f64().unwrap_or(0.0);
    let misses = a["misses"].as_i64().unwrap_or(0);
    let lost = status == 0 || status == 502 || status == 504;
    if lost && misses >= 2 {
        return Value::Null;
    }
    if lost || is_preparing(status, j) {
        let after = a["retryAfter"].as_f64().unwrap_or(5.0);
        let wait = after.clamp(2.0, 30.0) * 1000.0;
        if elapsed + wait > PREPARE_LIMIT_MS {
            return Value::Null;
        }
        let n = &j["notice"];
        let progress = n["progress"].as_f64().filter(|p| *p > 0.0 && *p < 1.0).map(|p| format!(" {}%", (p * 100.0).round())).unwrap_or_default();
        let line = match opt(&n["message"]) {
            Some(m) => {
                let t = opt(&n["title"]).map(|t| format!("{t}: ")).unwrap_or_default();
                format!("{t}{m}{progress}").chars().take(120).collect()
            }
            None => format!("Preparing song on {}…", addon_name(addon)),
        };
        return json!({ "wait": wait, "text": line, "lost": lost });
    }
    match (status, opt(&j["url"])) {
        (200, Some(url)) => clean(json!({ "url": url, "quality": opt(&j["quality"]), "format": opt(&j["format"]) })),
        _ => Value::Null,
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Requests

fn base(a: &Value, default: &str) -> String {
    opt(&a["base"]).map(|b| b.trim_end_matches('/').to_string()).unwrap_or_else(|| default.to_string())
}

struct Req {
    url: String,
    cache_key: Option<String>,
    ttl: f64,
    host: &'static str,
    gap: f64,
    background: bool,
    take: Option<usize>,
}

impl Req {
    fn new(url: String, host: &'static str, ttl: f64) -> Self {
        let gap = match host {
            "musicbrainz" => 1000.0,
            "deezer" => 120.0,
            "listenbrainz" | "labs" => 150.0,
            _ => 0.0,
        };
        Req { url, cache_key: None, ttl, host, gap, background: false, take: None }
    }
    fn value(self) -> Value {
        let key = self.cache_key.unwrap_or_else(|| self.url.clone());
        clean(json!({
            "url": self.url, "cacheKey": key, "ttlMs": self.ttl, "host": self.host, "gapMs": self.gap,
            "background": self.background, "take": self.take,
        }))
    }
}

fn need(a: &Value, k: &str) -> Result<String, String> {
    id_of(&a[k]).ok_or_else(|| format!("music request needs {k}"))
}

/// The request for a lookup. See the module notes for the answer's fields.
pub fn request(a: &Value) -> Result<Value, String> {
    let what = a["what"].as_str().unwrap_or("");
    let cc = opt(&a["cc"]).map(|c| c.to_lowercase()).unwrap_or_else(|| "us".into());
    let mb = base(a, MUSICBRAINZ);
    let r = match what {
        // Charts
        "appleSongs" => Req::new(format!("{}/api/v2/{cc}/music/most-played/100/songs.json", base(a, APPLE_CHARTS)), "apple", 6.0 * HOUR),
        "appleAlbums" => Req::new(format!("{}/api/v2/{cc}/music/most-played/100/albums.json", base(a, APPLE_CHARTS)), "apple", 6.0 * HOUR),
        "genreSongs" => {
            let g = need(a, "genre")?;
            if !g.bytes().all(|b| b.is_ascii_digit()) {
                return Err("bad genre".into());
            }
            Req::new(format!("{}/{cc}/rss/topsongs/limit=100/genre={g}/json", base(a, ITUNES)), "apple", 6.0 * HOUR)
        }
        "lastfmSongs" => {
            let country = need(a, "country")?;
            let key = need(a, "key")?;
            let p = format!("{}/2.0/?method=geo.gettoptracks&country={}&limit=100&format=json", base(a, LASTFM), enc(&country));
            let mut r = Req::new(format!("{p}&api_key={}", enc(&key)), "lastfm", 6.0 * HOUR);
            r.cache_key = Some(p);
            r
        }
        "lastfmCheck" => {
            let key = need(a, "key")?;
            let p = format!("{}/2.0/?method=geo.gettoptracks&country=United%20States&limit=1&format=json", base(a, LASTFM));
            let mut r = Req::new(format!("{p}&api_key={}", enc(&key)), "lastfm", 0.0);
            r.cache_key = Some(p);
            r
        }
        // Deezer: artist photos, top songs, covers for songs MusicBrainz doesn't know
        "deezerArtist" => Req::new(format!("{}/search/artist?q={}&limit=10", base(a, DEEZER), enc(&need(a, "name")?)), "deezer", 30.0 * DAY),
        "deezerTop" => Req::new(format!("{}/artist/{}/top?limit=100", base(a, DEEZER), enc(&need(a, "id")?)), "deezer", 7.0 * DAY),
        "deezerCover" => {
            // Deezer's advanced search (artist:"x" track:"y") answers nothing any more (seen 2026-12-24): plain words.
            let q = format!("{} {}", lead_artist(&text(a, "artist")), text(a, "title"));
            Req::new(format!("{}/search/track?q={}&limit=5", base(a, DEEZER), enc(&q)), "deezer", 30.0 * DAY)
        }
        // MusicBrainz
        "mbSearchArtists" => Req::new(format!("{mb}/ws/2/artist?query={}&limit=8&fmt=json", enc(&lucene(&need(a, "q")?))), "musicbrainz", DAY),
        "mbSearchAlbums" => Req::new(format!("{mb}/ws/2/release-group?query={}&limit=12&fmt=json", enc(&lucene(&need(a, "q")?))), "musicbrainz", DAY),
        "mbSearchSongs" => Req::new(format!("{mb}/ws/2/recording?query={}&limit=20&fmt=json", enc(&lucene(&need(a, "q")?))), "musicbrainz", DAY),
        "mbArtist" => Req::new(format!("{mb}/ws/2/artist/{}?fmt=json", mbid_arg(a, "id")?), "musicbrainz", 7.0 * DAY),
        "mbArtistAlbums" => Req::new(format!("{mb}/ws/2/release-group?artist={}&type=album|ep|single&limit=100&fmt=json", mbid_arg(a, "id")?), "musicbrainz", DAY),
        "mbAlbum" => Req::new(
            format!("{mb}/ws/2/release?release-group={}&inc=recordings+isrcs+artist-credits+release-groups&limit=25&fmt=json", mbid_arg(a, "id")?),
            "musicbrainz",
            7.0 * DAY,
        ),
        "mbAlbumReleases" => Req::new(format!("{mb}/ws/2/release?release-group={}&limit=100&fmt=json", mbid_arg(a, "id")?), "musicbrainz", 7.0 * DAY),
        "mbRelease" => Req::new(
            format!("{mb}/ws/2/release/{}?inc=recordings+isrcs+artist-credits+release-groups&fmt=json", mbid_arg(a, "release")?),
            "musicbrainz",
            7.0 * DAY,
        ),
        "mbIsrc" => Req::new(format!("{mb}/ws/2/recording/{}?inc=isrcs&fmt=json", mbid_arg(a, "mbid")?), "musicbrainz", 30.0 * DAY),
        "mbArtistByName" => {
            let name = need(a, "name")?;
            Req::new(format!("{mb}/ws/2/artist?query={}&limit=5&fmt=json", enc(&format!("artist:{}", quoted(&name)))), "musicbrainz", DAY)
        }
        "mbArtistsByName" => {
            let names: Vec<String> = list(&a["names"]).iter().map(|n| n.as_str().unwrap_or("").to_string()).collect();
            if names.is_empty() {
                return Err("music request needs names".into());
            }
            let take = names.len().min(25);
            let q = names[..take].iter().map(|n| format!("artist:{}", quoted(n))).collect::<Vec<_>>().join(" OR ");
            let mut r = Req::new(format!("{mb}/ws/2/artist?query={}&limit=100&fmt=json", enc(&q)), "musicbrainz", DAY);
            r.take = Some(take);
            r.background = true;
            r
        }
        "mbAlbumsByName" => {
            let wanted = list(&a["wanted"]);
            if wanted.is_empty() {
                return Err("music request needs wanted".into());
            }
            let take = wanted.len().min(50);
            let q = wanted[..take]
                .iter()
                .map(|w| format!("(releasegroup:{} AND artist:{})", quoted(&album_title(&text(w, "title"))), quoted(&lead_artist(&text(w, "artist")))))
                .collect::<Vec<_>>()
                .join(" OR ");
            let mut r = Req::new(format!("{mb}/ws/2/release-group?query={}&limit=100&fmt=json", enc(&q)), "musicbrainz", DAY);
            r.take = Some(take);
            r.background = true;
            r
        }
        // ListenBrainz (open calls only) and its Labs
        "lbTopSongs" => Req::new(format!("{}/1/popularity/top-recordings-for-artist/{}", base(a, LISTENBRAINZ), mbid_arg(a, "id")?), "listenbrainz", 7.0 * DAY),
        "lbTopAlbums" => Req::new(format!("{}/1/popularity/top-release-groups-for-artist/{}", base(a, LISTENBRAINZ), mbid_arg(a, "id")?), "listenbrainz", 7.0 * DAY),
        "lbFreshReleases" => Req::new(
            format!("{}/1/explore/fresh-releases/?days=14&past=true&future=false&sort=release_date", base(a, LISTENBRAINZ)),
            "listenbrainz",
            12.0 * HOUR,
        ),
        "similarArtists" => Req::new(format!("{}/similar-artists/json?artist_mbids={}&algorithm={SIMILAR}", base(a, LABS), mbid_arg(a, "id")?), "labs", 7.0 * DAY),
        "similarSongs" => Req::new(format!("{}/similar-recordings/json?recording_mbids={}&algorithm={SIMILAR}", base(a, LABS), mbid_arg(a, "mbid")?), "labs", 7.0 * DAY),
        "songLookup" => Req::new(
            format!("{}/acr-lookup/json?artist_credit_name={}&recording_name={}", base(a, LABS), enc(&text(a, "artist")), enc(&text(a, "title"))),
            "labs",
            30.0 * DAY,
        ),
        // Music addons
        "addonManifest" => Req::new(format!("{}/manifest.json", base_link(&need(a, "link")?)), "addon", 0.0),
        "addonSearch" => Req::new(addon_call(&a["addon"], "/search", &[("q", text(a, "q"))]), "addon", 0.0),
        "addonStream" => Req::new(addon_call(&a["addon"], &format!("/stream/{}", enc(&need(a, "id")?)), &[]), "addon", 0.0),
        "addonResolveIsrc" => Req::new(addon_call(&a["addon"], "/resolve-isrc", &[("isrc", need(a, "isrc")?)]), "addon", 0.0),
        "addonResolve" => {
            let t = &a["track"];
            let ms = t["durationMs"].as_f64().filter(|x| *x > 0.0).map(|x| (x as i64).to_string()).unwrap_or_default();
            Req::new(
                addon_call(&a["addon"], "/resolve", &[("isrc", text(t, "isrc")), ("title", text(t, "title")), ("artist", text(t, "artist")), ("durationMs", ms)]),
                "addon",
                0.0,
            )
        }
        "addonCatalog" => Req::new(
            addon_call(&a["addon"], &format!("/catalog/{}", enc(&need(a, "catalog")?)), &[("skip", a["skip"].as_i64().unwrap_or(0).to_string())]),
            "addon",
            0.0,
        ),
        "addonAlbum" => Req::new(addon_call(&a["addon"], &format!("/album/{}", enc(&need(a, "id")?)), &[]), "addon", 0.0),
        "addonArtist" => Req::new(addon_call(&a["addon"], &format!("/artist/{}", enc(&need(a, "id")?)), &[]), "addon", 0.0),
        _ => return Err(format!("unknown music lookup {what}")),
    };
    Ok(r.value())
}

fn mbid_arg(a: &Value, k: &str) -> Result<String, String> {
    let v = need(a, k)?;
    if is_mbid(&v) {
        Ok(v)
    } else {
        Err(format!("{k} is not a MusicBrainz id"))
    }
}

/// Apple adds " - Single" / " - EP" to titles.
fn album_title(t: &str) -> String {
    let lower = t.to_lowercase();
    for tail in [" - single", " - ep"] {
        if lower.ends_with(tail) {
            return t[..t.len() - tail.len()].trim_end().to_string();
        }
    }
    t.to_string()
}

// ---------------------------------------------------------------------------------------------------------------
// Answers

/// What an answer means. See the module notes.
pub fn parse(a: &Value) -> Result<Value, String> {
    let what = a["what"].as_str().unwrap_or("");
    let status = a["status"].as_i64().unwrap_or(200);
    let j = &a["json"];
    let ok = status == 200;
    Ok(match what {
        "appleSongs" | "genreSongs" | "appleAlbums" if !ok => {
            let cc = opt(&a["cc"]).map(|c| c.to_lowercase()).unwrap_or_else(|| "us".into());
            if cc != "us" {
                let mut again = a.clone();
                again["cc"] = json!("us");
                for k in ["status", "json"] {
                    again.as_object_mut().map(|o| o.remove(k));
                }
                json!({ "retry": again })
            } else {
                return Err(format!("chart {status}"));
            }
        }
        "appleSongs" => json!(list(&j["feed"]["results"]).iter().filter_map(apple_song).take(100).collect::<Vec<_>>()),
        "genreSongs" => {
            let entries = match &j["feed"]["entry"] {
                Value::Array(x) => x.clone(),
                Value::Object(_) => vec![j["feed"]["entry"].clone()],
                _ => vec![],
            };
            json!(entries.iter().filter_map(genre_song).take(100).collect::<Vec<_>>())
        }
        "lastfmSongs" => {
            if !ok || !j["tracks"].is_object() {
                return Err(format!("lastfm {status}"));
            }
            json!(list(&j["tracks"]["track"])
                .iter()
                .filter_map(|t| chart_song(&text(&t["artist"], "name"), &text(t, "name"), None, None, None))
                .take(100)
                .collect::<Vec<_>>())
        }
        // true (the key works), false (Last.fm said no), or an error (couldn't ask)
        "lastfmCheck" => {
            if ok && j["tracks"].is_object() {
                json!(true)
            } else if matches!(j["error"].as_i64(), Some(4) | Some(10) | Some(26)) {
                json!(false)
            } else {
                return Err("Couldn't reach Last.fm".into());
            }
        }
        "appleAlbums" => chart_albums_plan(j, a["now"].as_f64().unwrap_or(0.0)),
        "deezerArtist" => {
            if !ok {
                return Ok(Value::Null);
            }
            let name = text(a, "name");
            let mut hits: Vec<&Value> = list(&j["data"]).iter().filter(|x| same_name(&text(x, "name"), &name)).collect();
            hits.sort_by(|x, y| y["nb_fan"].as_f64().unwrap_or(0.0).total_cmp(&x["nb_fan"].as_f64().unwrap_or(0.0)));
            match hits.first() {
                Some(h) => clean(json!({
                    "id": id_of(&h["id"]), "name": text(h, "name"),
                    "picture": deezer_picture(&h["picture_big"], "artist").or_else(|| deezer_picture(&h["picture_medium"], "artist")),
                })),
                None => Value::Null,
            }
        }
        "deezerTop" => {
            if !ok || !j["error"].is_null() {
                return Ok(json!([]));
            }
            let name = text(a, "name");
            let artist_mbid = opt(&a["artistMbid"]);
            json!(list(&j["data"])
                .iter()
                .filter_map(|t| {
                    let id = id_of(&t["id"])?;
                    let title = opt(&t["title"])?;
                    let art = deezer_picture(&t["album"]["cover_big"], "cover").or_else(|| deezer_picture(&t["album"]["cover_medium"], "cover"));
                    Some(clean(json!({
                        "id": format!("deezer:{id}"), "title": title, "artist": if name.is_empty() { text(&t["artist"], "name") } else { name.clone() },
                        "album": opt(&t["album"]["title"]), "artworkURL": art, "artistMbid": artist_mbid,
                        "durationMs": t["duration"].as_f64().filter(|d| *d > 0.0).map(|d| (d * 1000.0) as i64),
                    })))
                })
                .collect::<Vec<_>>())
        }
        "deezerCover" => {
            if !ok {
                return Ok(Value::Null);
            }
            let data = list(&j["data"]);
            let lead = plain(&lead_artist(&text(a, "artist")));
            let title = plain(&text(a, "title"));
            let hit = data.iter().find(|t| plain(&text(&t["artist"], "name")) == lead).or_else(|| data.iter().find(|t| plain(&text(t, "title")) == title));
            json!(hit.and_then(|h| deezer_picture(&h["album"]["cover_big"], "cover").or_else(|| deezer_picture(&h["album"]["cover_medium"], "cover"))))
        }
        "mbSearchArtists" => json!(list(&j["artists"])
            .iter()
            .filter_map(|x| {
                let id = opt(&x["id"])?;
                let detail = [opt(&x["disambiguation"]), opt(&x["type"])].into_iter().flatten().collect::<Vec<_>>().join(" · ");
                Some(clean(json!({ "id": id, "name": text(x, "name"), "detail": opt(&json!(detail)) })))
            })
            .collect::<Vec<_>>()),
        "mbSearchAlbums" => json!(list(&j["release-groups"]).iter().filter_map(mb_album).collect::<Vec<_>>()),
        "mbSearchSongs" => json!(list(&j["recordings"])
            .iter()
            .filter_map(|r| {
                let release = list(&r["releases"]).first();
                let album = release.map(|rel| (text(rel, "title"), opt(&rel["release-group"]["id"]).map(|g| cover_url(&g, 250))));
                mb_track(r, album, "")
            })
            .collect::<Vec<_>>()),
        "mbArtist" => {
            let detail = [opt(&j["disambiguation"]), opt(&j["type"]), opt(&j["country"])].into_iter().flatten().collect::<Vec<_>>().join(" · ");
            clean(json!({ "id": opt(&j["id"]).or_else(|| opt(&a["id"])), "name": text(j, "name"), "detail": opt(&json!(detail)) }))
        }
        "mbArtistAlbums" => {
            let (mut albums, mut singles, mut other) = (vec![], vec![], vec![]);
            for g in list(&j["release-groups"]) {
                let Some(al) = mb_album(g) else { continue };
                if !list(&g["secondary-types"]).is_empty() {
                    other.push(al);
                } else if g["primary-type"].as_str() == Some("Album") {
                    albums.push(al);
                } else {
                    singles.push(al);
                }
            }
            for l in [&mut albums, &mut singles, &mut other] {
                l.sort_by(|x, y| text(y, "year").cmp(&text(x, "year")));
            }
            json!({ "albums": albums, "singles": singles, "other": other })
        }
        "mbAlbum" => {
            let id = text(a, "id");
            let mut with_tracks: Vec<&Value> =
                list(&j["releases"]).iter().filter(|r| list(&r["media"]).iter().any(|m| !list(&m["tracks"]).is_empty())).collect();
            with_tracks.sort_by(|x, y| release_order(x, y));
            match with_tracks.first() {
                Some(r) if ok => album_page(&id, r),
                _ => json!({ "retry": { "what": "mbAlbumReleases", "id": id, "base": a["base"] } }),
            }
        }
        "mbAlbumReleases" => {
            if !ok {
                return Err(format!("MusicBrainz {status}"));
            }
            let mut rs: Vec<&Value> = list(&j["releases"]).iter().collect();
            rs.sort_by(|x, y| release_order(x, y));
            match rs.first().and_then(|r| opt(&r["id"])) {
                Some(rel) => json!({ "retry": { "what": "mbRelease", "release": rel, "id": text(a, "id"), "base": a["base"] } }),
                None => return Err("No release found for this album".into()),
            }
        }
        "mbRelease" => {
            if !ok {
                return Err(format!("MusicBrainz {status}"));
            }
            let id = opt(&a["id"]).or_else(|| opt(&j["release-group"]["id"])).unwrap_or_default();
            album_page(&id, j)
        }
        "mbIsrc" => json!(first_str(&j["isrcs"])),
        "mbArtistByName" => {
            let name = text(a, "name");
            let wanted = name.trim().to_lowercase();
            let hit = list(&j["artists"]).iter().find(|x| {
                is_mbid(&text(x, "id"))
                    && std::iter::once(text(x, "name")).chain(list(&x["aliases"]).iter().map(|al| text(al, "name"))).any(|n| n.to_lowercase() == wanted)
            });
            match hit {
                Some(h) => json!(text(h, "id")),
                None => {
                    let lead = lead_artist(&name);
                    if !lead.is_empty() && lead != name {
                        json!({ "retry": { "what": "mbArtistByName", "name": lead, "base": a["base"] } })
                    } else {
                        Value::Null
                    }
                }
            }
        }
        "mbArtistsByName" => {
            let names = list(&a["names"]);
            let take = names.len().min(25);
            let found = list(&j["artists"]);
            json!(names[..take]
                .iter()
                .map(|n| {
                    let wanted = plain(n.as_str().unwrap_or(""));
                    let mut hits: Vec<&Value> = found
                        .iter()
                        .filter(|x| {
                            is_mbid(&text(x, "id"))
                                && (plain(&text(x, "name")) == wanted || list(&x["aliases"]).iter().any(|al| plain(&text(al, "name")) == wanted))
                        })
                        .collect();
                    hits.sort_by(|x, y| y["score"].as_f64().unwrap_or(0.0).total_cmp(&x["score"].as_f64().unwrap_or(0.0)));
                    hits.first().map(|h| json!(text(h, "id"))).unwrap_or(Value::Null)
                })
                .collect::<Vec<_>>())
        }
        "mbAlbumsByName" => {
            let wanted = list(&a["wanted"]);
            let take = wanted.len().min(50);
            let found = list(&j["release-groups"]);
            json!(wanted[..take].iter().map(|w| album_match(w, found)).collect::<Vec<_>>())
        }
        "lbTopSongs" => {
            if !ok {
                return Ok(json!([]));
            }
            let id = text(a, "id");
            let name = text(a, "name");
            json!(list(j)
                .iter()
                .filter_map(|r| {
                    let mbid = opt(&r["recording_mbid"])?;
                    Some(clean(json!({
                        "id": format!("mbid:{mbid}"), "mbid": mbid, "title": text(r, "recording_name"),
                        "artist": opt(&r["artist_name"]).unwrap_or_else(|| name.clone()), "album": opt(&r["release_name"]),
                        "artworkURL": opt(&r["release_mbid"]).map(|x| release_cover_url(&x, 250)),
                        "artistMbid": first_str(&r["artist_mbids"]).or_else(|| opt(&json!(id))),
                        "durationMs": r["length"].as_f64().map(|x| x as i64),
                    })))
                })
                .collect::<Vec<_>>())
        }
        "lbTopAlbums" => {
            if !ok {
                return Ok(json!({ "albums": [], "picture": null }));
            }
            let albums: Vec<Value> = list(j)
                .iter()
                .filter_map(|g| {
                    let id = opt(&g["release_group_mbid"])?;
                    let rg = &g["release_group"];
                    let art = match (rg["caa_id"].is_null(), opt(&rg["caa_release_mbid"])) {
                        (false, Some(rel)) => release_cover_url(&rel, 250),
                        _ => cover_url(&id, 250),
                    };
                    Some(clean(json!({
                        "id": id, "title": text(rg, "name"), "artist": text(&g["artist"], "name"), "year": year(&rg["date"]), "artworkURL": art,
                    })))
                })
                .take(20)
                .collect();
            let picture = list(j).iter().find_map(|g| opt(&g["release_group"]["caa_release_mbid"])).map(|r| release_cover_url(&r, 500));
            json!({ "albums": albums, "picture": picture })
        }
        "lbFreshReleases" => {
            if !ok {
                return Ok(json!([]));
            }
            let items = if j.is_array() {
                list(j)
            } else if j["payload"]["releases"].is_array() {
                list(&j["payload"]["releases"])
            } else {
                list(&j["releases"])
            };
            let mut rs: Vec<&Value> = items
                .iter()
                .filter(|r| opt(&r["release_group_mbid"]).is_some() && matches!(r["release_group_primary_type"].as_str(), Some("Album") | Some("EP") | None))
                .collect();
            rs.sort_by(|x, y| text(y, "release_date").cmp(&text(x, "release_date")));
            let mut seen = std::collections::HashSet::new();
            json!(rs
                .into_iter()
                .filter(|r| seen.insert(text(r, "release_group_mbid")))
                .take(300)
                .map(|r| {
                    let id = text(r, "release_group_mbid");
                    clean(json!({
                        "id": id, "title": text(r, "release_name"), "artist": text(r, "artist_credit_name"), "year": year(&r["release_date"]),
                        "kind": opt(&r["release_group_primary_type"]), "artworkURL": cover_url(&id, 250), "artistMbid": first_str(&r["artist_mbids"]),
                    }))
                })
                .collect::<Vec<_>>())
        }
        "similarArtists" => {
            if !ok {
                return Ok(json!([]));
            }
            let me = text(a, "id");
            let mut flat = vec![];
            walk_artists(j, &mut flat);
            let mut seen = std::collections::HashSet::new();
            json!(flat
                .into_iter()
                .filter(|x| text(x, "artist_mbid") != me && seen.insert(text(x, "artist_mbid")))
                .take(20)
                .map(|x| {
                    let detail = [opt(&x["type"]), opt(&x["comment"])].into_iter().flatten().collect::<Vec<_>>().join(" · ");
                    clean(json!({ "id": text(&x, "artist_mbid"), "name": text(&x, "name"), "detail": opt(&json!(detail)) }))
                })
                .collect::<Vec<_>>())
        }
        "similarSongs" => {
            if !ok {
                return Ok(json!([]));
            }
            let me = text(a, "mbid");
            let mut rs: Vec<&Value> =
                list(j).iter().filter(|r| opt(&r["recording_mbid"]).is_some_and(|m| m != me) && opt(&r["recording_name"]).is_some()).collect();
            rs.sort_by(|x, y| y["score"].as_f64().unwrap_or(0.0).total_cmp(&x["score"].as_f64().unwrap_or(0.0)));
            json!(rs
                .into_iter()
                .map(|r| {
                    let mbid = text(r, "recording_mbid");
                    let release = opt(&r["caa_release_mbid"]).or_else(|| opt(&r["release_mbid"]));
                    clean(json!({
                        "id": format!("mbid:{mbid}"), "mbid": mbid, "title": text(r, "recording_name"), "artist": text(r, "artist_credit_name"),
                        "album": opt(&r["release_name"]), "artworkURL": release.map(|x| release_cover_url(&x, 250)),
                        "artistMbid": first_str(&r["artist_credit_mbids"]),
                    }))
                })
                .collect::<Vec<_>>())
        }
        "songLookup" => {
            if !ok {
                return Ok(Value::Null);
            }
            let hit = if j.is_array() { list(j).first().cloned().unwrap_or(Value::Null) } else { j.clone() };
            match opt(&hit["recording_mbid"]) {
                Some(m) => clean(json!({ "mbid": m, "artistMbid": first_str(&hit["artist_mbids"]), "title": opt(&hit["recording_name"]), "artist": opt(&hit["artist_credit_name"]) })),
                None => Value::Null,
            }
        }
        "addonManifest" => {
            let url = base_link(&text(a, "link"));
            let m = j;
            if !ok || opt(&m["id"]).is_none() || opt(&m["name"]).is_none() || !m["resources"].is_array() {
                return Err("That link isn't a music addon (no manifest found)".into());
            }
            let addon = json!({ "url": url, "manifest": m });
            if !addon_has(&addon, "search") && !addon_has(&addon, "stream") && !addon_has(&addon, "catalog") {
                return Err("That addon doesn't search, stream or list anything".into());
            }
            addon
        }
        "addonSearch" => {
            let addon = &a["addon"];
            if !ok {
                return Ok(json!({ "artists": [], "albums": [], "tracks": [] }));
            }
            json!({
                "tracks": list(&j["tracks"]).iter().filter_map(|t| addon_track(addon, t)).collect::<Vec<_>>(),
                "albums": list(&j["albums"]).iter().filter_map(|x| addon_album(addon, x)).collect::<Vec<_>>(),
                "artists": list(&j["artists"]).iter().filter_map(|x| addon_artist(addon, x)).collect::<Vec<_>>(),
            })
        }
        "addonStream" => stream_answer(a),
        "addonResolveIsrc" => {
            if !ok {
                return Ok(Value::Null);
            }
            json!(id_of(&j["trackId"]).or_else(|| id_of(&j["id"])))
        }
        "addonResolve" => {
            if !ok {
                return Ok(Value::Null);
            }
            json!(addon_track(&a["addon"], &j["item"]))
        }
        "addonCatalog" => {
            let addon = &a["addon"];
            let kind = opt(&a["type"]).unwrap_or_else(|| "track".into());
            if !ok {
                return Ok(json!([]));
            }
            json!(list(&j["items"])
                .iter()
                .filter_map(|i| match kind.as_str() {
                    "album" => addon_album(addon, i),
                    "artist" => addon_artist(addon, i),
                    _ => addon_track(addon, i),
                })
                .collect::<Vec<_>>())
        }
        "addonAlbum" => {
            let addon = &a["addon"];
            if !ok || !j.is_object() {
                return Ok(Value::Null);
            }
            let extra = json!({ "artist": j["artist"], "album": j["title"], "artworkURL": j["artworkURL"] });
            clean(json!({
                "title": text(j, "title"), "artist": text(j, "artist"), "artworkURL": opt(&j["artworkURL"]), "year": id_of(&j["year"]),
                "tracks": list(&j["tracks"]).iter().filter_map(|t| addon_track(addon, &with_defaults(extra.clone(), t))).collect::<Vec<_>>(),
            }))
        }
        "addonArtist" => {
            let addon = &a["addon"];
            if !ok || !j.is_object() {
                return Ok(Value::Null);
            }
            let extra = json!({ "artist": j["name"] });
            clean(json!({
                "name": text(j, "name"), "artworkURL": opt(&j["artworkURL"]), "bio": opt(&j["bio"]),
                "topTracks": list(&j["topTracks"]).iter().filter_map(|t| addon_track(addon, &with_defaults(extra.clone(), t))).collect::<Vec<_>>(),
                "albums": list(&j["albums"]).iter().filter_map(|x| addon_album(addon, &with_defaults(extra.clone(), x))).collect::<Vec<_>>(),
            }))
        }
        _ => return Err(format!("unknown music lookup {what}")),
    })
}

fn walk_artists(v: &Value, out: &mut Vec<Value>) {
    match v {
        Value::Array(xs) => xs.iter().for_each(|x| walk_artists(x, out)),
        Value::Object(m) => {
            if opt(&v["artist_mbid"]).is_some() && opt(&v["name"]).is_some() {
                out.push(v.clone());
            } else {
                m.values().filter(|x| x.is_array()).for_each(|x| walk_artists(x, out));
            }
        }
        _ => {}
    }
}

fn credit(list_v: &Value) -> (String, Option<String>) {
    let l = list(list_v);
    if l.is_empty() {
        return (String::new(), None);
    }
    let name: String = l
        .iter()
        .map(|c| format!("{}{}", opt(&c["name"]).unwrap_or_else(|| text(&c["artist"], "name")), text(c, "joinphrase")))
        .collect::<String>()
        .trim()
        .to_string();
    (name, opt(&l[0]["artist"]["id"]))
}

fn mb_album(g: &Value) -> Option<Value> {
    let id = opt(&g["id"])?;
    let (artist, artist_id) = credit(&g["artist-credit"]);
    let kind: Vec<String> = std::iter::once(&g["primary-type"]).chain(list(&g["secondary-types"])).filter_map(opt).collect();
    Some(clean(json!({
        "id": id, "title": text(g, "title"), "artist": artist, "year": year(&g["first-release-date"]),
        "kind": if kind.is_empty() { Value::Null } else { json!(kind.join(" · ")) }, "artworkURL": cover_url(&id, 250), "artistMbid": artist_id,
    })))
}

fn mb_track(r: &Value, album: Option<(String, Option<String>)>, artist_fallback: &str) -> Option<Value> {
    let id = opt(&r["id"])?;
    let (artist, artist_id) = credit(&r["artist-credit"]);
    let (album, art) = album.map(|(t, a)| (Some(t), a)).unwrap_or((None, None));
    Some(clean(json!({
        "id": format!("mbid:{id}"), "mbid": id, "title": text(r, "title"),
        "artist": if artist.is_empty() { artist_fallback.to_string() } else { artist }, "artistMbid": artist_id,
        "album": album, "artworkURL": art, "durationMs": r["length"].as_f64().map(|x| x as i64), "isrc": first_str(&r["isrcs"]),
    })))
}

fn release_order(x: &Value, y: &Value) -> std::cmp::Ordering {
    let official = |r: &Value| if r["status"].as_str() == Some("Official") { 0 } else { 1 };
    let date = |r: &Value| opt(&r["date"]).unwrap_or_else(|| "9999".into());
    official(x).cmp(&official(y)).then_with(|| date(x).cmp(&date(y)))
}

/// An album page from one release with its tracks: {id, title, artist, artistId, year, artworkURL, tracks}.
fn album_page(group_id: &str, release: &Value) -> Value {
    let group = &release["release-group"];
    let art = cover_url(group_id, 250);
    let (artist, artist_id) = credit(&release["artist-credit"]);
    let title = opt(&group["title"]).unwrap_or_else(|| text(release, "title"));
    let mut tracks = vec![];
    for medium in list(&release["media"]) {
        for t in list(&medium["tracks"]) {
            let mut rec = if t["recording"].is_object() { t["recording"].clone() } else { json!({}) };
            if rec["title"].is_null() {
                rec["title"] = t["title"].clone();
            }
            if rec["length"].is_null() {
                rec["length"] = t["length"].clone();
            }
            if let Some(track) = mb_track(&rec, Some((title.clone(), Some(art.clone()))), &artist) {
                tracks.push(track);
            }
        }
    }
    clean(json!({
        "id": group_id, "title": title, "artist": artist, "artistId": artist_id,
        "year": year(&group["first-release-date"]).or_else(|| year(&release["date"])), "artworkURL": art, "tracks": tracks,
    }))
}

fn album_match(w: &Value, found: &[Value]) -> Value {
    let title = plain(&album_title(&text(w, "title")));
    let who = plain(&lead_artist(&text(w, "artist")));
    let credit_of = |g: &Value| plain(&list(&g["artist-credit"]).iter().map(|c| text(c, "name")).collect::<Vec<_>>().join(" "));
    let mut hits: Vec<&Value> = found
        .iter()
        .filter(|g| {
            if !is_mbid(&text(g, "id")) || plain(&text(g, "title")) != title {
                return false;
            }
            let c = credit_of(g);
            c.contains(&who) || who.contains(&c)
        })
        .collect();
    hits.sort_by(|x, y| y["score"].as_f64().unwrap_or(0.0).total_cmp(&x["score"].as_f64().unwrap_or(0.0)));
    let Some(hit) = hits.first() else { return Value::Null };
    let credits = list(&hit["artist-credit"]);
    let artist: String = credits.iter().map(|c| format!("{}{}", text(c, "name"), text(c, "joinphrase"))).collect();
    clean(json!({
        "id": text(hit, "id"), "title": text(hit, "title"), "kind": opt(&hit["primary-type"]),
        "artist": if artist.is_empty() { text(w, "artist") } else { artist },
        "artistMbid": credits.first().and_then(|c| opt(&c["artist"]["id"])).filter(|x| is_mbid(x)),
    }))
}

/// A chart song as a track: {id: "chart:<artist>|<title>", title, artist, album?, artworkURL?, appleUrl?}.
fn chart_song(artist: &str, title: &str, album: Option<String>, art: Option<String>, apple: Option<String>) -> Option<Value> {
    if artist.is_empty() || title.is_empty() {
        return None;
    }
    Some(clean(json!({
        "id": format!("chart:{}|{}", artist.to_lowercase(), title.to_lowercase()), "title": title, "artist": artist,
        "album": album, "artworkURL": art, "appleUrl": apple,
    })))
}

fn apple_song(r: &Value) -> Option<Value> {
    chart_song(&text(r, "artistName"), &text(r, "name"), None, r["artworkUrl100"].as_str().and_then(apple_art), apple_page(&r["url"]))
}

fn label(v: &Value) -> String {
    text(v, "label")
}

fn genre_song(e: &Value) -> Option<Value> {
    let images = list(&e["im:image"]);
    let art = images.last().map(label).and_then(|u| apple_art(&u));
    let links: Vec<Value> = match &e["link"] {
        Value::Array(x) => x.clone(),
        Value::Object(_) => vec![e["link"].clone()],
        _ => vec![],
    };
    let page = links.iter().find_map(|l| apple_page(&l["attributes"]["href"])).or_else(|| apple_page(&json!(label(&e["id"]))));
    let album = opt(&json!(label(&e["im:collection"]["im:name"])));
    chart_song(&label(&e["im:artist"]), &label(&e["im:name"]), album, art, page)
}

/// Apple's album chart: {items: [{title, artist, artworkURL, releaseDate, year}], popular: [index] (the top 30),
/// recent: [index] (out in the last 8 weeks, newest first), wanted: [index] (what to match to MusicBrainz)}.
fn chart_albums_plan(j: &Value, now: f64) -> Value {
    let results = list(&j["feed"]["results"]);
    let items: Vec<Value> = results
        .iter()
        .map(|r| {
            clean(json!({
                "title": text(r, "name"), "artist": text(r, "artistName"), "artworkURL": r["artworkUrl100"].as_str().and_then(apple_art),
                "releaseDate": opt(&r["releaseDate"]), "year": year(&r["releaseDate"]),
            }))
        })
        .collect();
    let cutoff = now - 56.0 * DAY;
    let mut recent: Vec<usize> = (0..items.len()).filter(|&i| iso_ms(&text(&items[i], "releaseDate")).is_some_and(|t| t >= cutoff)).collect();
    let popular: Vec<usize> = (0..items.len().min(30)).collect();
    let mut wanted = popular.clone();
    wanted.extend(recent.iter().filter(|&&i| i >= 30));
    recent.sort_by(|&x, &y| text(&items[y], "releaseDate").cmp(&text(&items[x], "releaseDate")));
    json!({ "items": items, "popular": popular, "recent": recent, "wanted": wanted })
}

/// The chart's albums once matched: {plan (appleAlbums' answer), matches: [match or null per wanted]} ->
/// {popular: [album], recent: [album]}. Albums MusicBrainz doesn't know are left out (their pages need its ids).
pub fn chart_albums(a: &Value) -> Value {
    let plan = &a["plan"];
    let items = list(&plan["items"]);
    let mut by_index = std::collections::HashMap::new();
    for (k, i) in list(&plan["wanted"]).iter().enumerate() {
        let Some(i) = i.as_u64().map(|x| x as usize) else { continue };
        let m = &list(&a["matches"]).get(k).cloned().unwrap_or(Value::Null);
        if m.is_object() && i < items.len() {
            let it = &items[i];
            let mut album = m.clone();
            album["year"] = it["year"].clone();
            album["artworkURL"] = if it["artworkURL"].is_string() { it["artworkURL"].clone() } else { json!(cover_url(&text(m, "id"), 250)) };
            by_index.insert(i, clean(album));
        }
    }
    let pick = |idx: &Value| -> Vec<Value> { list(idx).iter().filter_map(|i| i.as_u64().and_then(|i| by_index.get(&(i as usize)).cloned())).collect() };
    json!({ "popular": pick(&plan["popular"]), "recent": pick(&plan["recent"]) })
}

/// The chart's artists, in chart order, by the name of who each song is by: [{name, song, full}], at most 20.
pub fn chart_people(songs: &[Value]) -> Value {
    let mut out: Vec<Value> = vec![];
    for s in songs.iter().take(60) {
        let full = text(s, "artist");
        let name = lead_artist(&full);
        if !name.is_empty() && !out.iter().any(|x| plain(&text(x, "name")) == plain(&name)) {
            out.push(json!({ "name": name, "song": text(s, "title"), "full": full }));
        }
        if out.len() >= 20 {
            break;
        }
    }
    json!(out)
}

/// "2026-12-01" or "2026-12-01T00:00:00Z" as ms since 1970 (UTC), or nothing.
fn iso_ms(s: &str) -> Option<f64> {
    let b = s.as_bytes();
    if b.len() < 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    let y: i64 = s[..4].parse().ok()?;
    let m: i64 = s[5..7].parse().ok()?;
    let d: i64 = s[8..10].parse().ok()?;
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    // days from civil (Howard Hinnant)
    let y2 = if m <= 2 { y - 1 } else { y };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    Some(days as f64 * DAY)
}

/// The genre list for the picker: [{id, name}].
pub fn genres() -> Value {
    json!({
        "all": GENRES.iter().map(|(id, name)| json!({ "id": id, "name": name })).collect::<Vec<_>>(),
        "default": DEFAULT_GENRES,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req(a: Value) -> Value {
        request(&a).unwrap()
    }

    #[test]
    fn encodes_like_javascript() {
        assert_eq!(enc("a b&c/é"), "a%20b%26c%2F%C3%A9");
        assert_eq!(enc("it's (ok)!"), "it's%20(ok)!");
    }

    #[test]
    fn lead_artist_rules() {
        assert_eq!(lead_artist("Artist A & Artist B"), "Artist A");
        assert_eq!(lead_artist("Drake feat. Rihanna"), "Drake");
        assert_eq!(lead_artist("A, B & C"), "A");
        assert_eq!(lead_artist("Tyler, The Creator"), "Tyler, The Creator");
        assert_eq!(lead_artist("Tyler, The Creator, Kali Uchis"), "Tyler, The Creator");
        assert_eq!(lead_artist("Sabrina Carpenter"), "Sabrina Carpenter");
    }

    #[test]
    fn plain_names() {
        assert_eq!(plain("Beyoncé & JAY-Z"), "beyonceandjayz");
        assert!(same_name("Ø", "ø"));
        assert!(!same_name("Adele", "Adele Live"));
    }

    #[test]
    fn mbids() {
        assert!(is_mbid("5b11f4ce-a62d-471e-81fc-a69a8278c7da"));
        assert!(!is_mbid("5B11F4CE-a62d-471e-81fc-a69a8278c7da"));
        assert!(!is_mbid("x"));
    }

    #[test]
    fn requests() {
        let r = req(json!({"what": "appleSongs", "cc": "GB"}));
        assert_eq!(r["url"], "https://rss.applemarketingtools.com/api/v2/gb/music/most-played/100/songs.json");
        assert_eq!(r["ttlMs"], 6.0 * HOUR);
        let r = req(json!({"what": "lastfmSongs", "country": "United States", "key": "SECRET"}));
        assert!(r["url"].as_str().unwrap().contains("api_key=SECRET"));
        assert!(!r["cacheKey"].as_str().unwrap().contains("SECRET"));
        let r = req(json!({"what": "mbArtistsByName", "names": (0..30).map(|i| format!("N{i}")).collect::<Vec<_>>()}));
        assert_eq!(r["take"], 25);
        assert_eq!(r["background"], true);
        assert_eq!(r["gapMs"], 1000.0);
        let r = req(json!({"what": "mbSearchSongs", "q": "AC/DC"}));
        assert!(r["url"].as_str().unwrap().contains("query=AC%5C%2FDC"));
        let r = req(json!({"what": "mbAlbum", "id": "5b11f4ce-a62d-471e-81fc-a69a8278c7da", "base": "https://mirror.example/"}));
        assert!(r["url"].as_str().unwrap().starts_with("https://mirror.example/ws/2/release?release-group=5b11f4ce"));
        assert!(request(&json!({"what": "mbAlbum", "id": "../../x"})).is_err());
        assert!(request(&json!({"what": "genreSongs", "genre": "14/../x"})).is_err());
    }

    #[test]
    fn addon_requests_carry_settings() {
        let addon = json!({"url": "https://addon.example/tok", "manifest": {"name": "Tunes", "settings": [{"key": "quality", "default": "lossless"}, {"key": "x"}]}});
        let r = req(json!({"what": "addonSearch", "addon": addon, "q": "a b"}));
        assert_eq!(r["url"], "https://addon.example/tok/search?q=a%20b&quality=lossless");
        let r = req(json!({"what": "addonStream", "addon": addon, "id": "t/1"}));
        assert_eq!(r["url"], "https://addon.example/tok/stream/t%2F1?quality=lossless");
        let r = req(json!({"what": "addonManifest", "link": "eclipse://addon.example/tok/manifest.json"}));
        assert_eq!(r["url"], "https://addon.example/tok/manifest.json");
        assert_eq!(base_link("addon.example/x/"), "https://addon.example/x");
    }

    #[test]
    fn apple_chart() {
        let j = json!({"feed": {"results": [
            {"artistName": "A & B", "name": "Song", "artworkUrl100": "https://is1-ssl.mzstatic.com/image/thumb/x/100x100bb.jpg", "url": "https://music.apple.com/us/album/1"},
            {"artistName": "", "name": "No artist"},
            {"artistName": "C", "name": "Two", "artworkUrl100": "https://evil.example/100x100bb.jpg"}
        ]}});
        let out = parse(&json!({"what": "appleSongs", "cc": "us", "status": 200, "json": j})).unwrap();
        let songs = out.as_array().unwrap();
        assert_eq!(songs.len(), 2);
        assert_eq!(songs[0]["id"], "chart:a & b|song");
        assert_eq!(songs[0]["artworkURL"], "https://is1-ssl.mzstatic.com/image/thumb/x/400x400bb.jpg");
        assert_eq!(songs[0]["appleUrl"], "https://music.apple.com/us/album/1");
        assert!(songs[1].get("artworkURL").is_none());
        // another country falls back to the US chart
        let out = parse(&json!({"what": "appleSongs", "cc": "zz", "status": 404, "json": null})).unwrap();
        assert_eq!(out["retry"]["cc"], "us");
        assert_eq!(out["retry"]["what"], "appleSongs");
        assert!(parse(&json!({"what": "appleSongs", "cc": "us", "status": 500})).is_err());
    }

    #[test]
    fn genre_chart() {
        let j = json!({"feed": {"entry": {"im:name": {"label": "Song"}, "im:artist": {"label": "Art"}, "im:collection": {"im:name": {"label": "LP"}},
            "im:image": [{"label": "https://is3-ssl.mzstatic.com/a/55x55bb.png"}, {"label": "https://is3-ssl.mzstatic.com/a/170x170bb.png"}],
            "link": [{"attributes": {"href": "https://music.apple.com/us/song/2"}}], "id": {"label": "https://music.apple.com/x"}}}});
        let out = parse(&json!({"what": "genreSongs", "status": 200, "json": j})).unwrap();
        assert_eq!(out[0]["album"], "LP");
        assert_eq!(out[0]["artworkURL"], "https://is3-ssl.mzstatic.com/a/400x400bb.png");
        assert_eq!(out[0]["appleUrl"], "https://music.apple.com/us/song/2");
    }

    #[test]
    fn album_chart_and_matching() {
        let now = iso_ms("2026-12-20").unwrap();
        let mut results: Vec<Value> = (0..35).map(|i| json!({"name": format!("Album {i}"), "artistName": "X", "releaseDate": "2020-01-01"})).collect();
        results[33]["releaseDate"] = json!("2026-12-01");
        results[2]["releaseDate"] = json!("2026-11-30");
        let plan = parse(&json!({"what": "appleAlbums", "status": 200, "now": now, "json": {"feed": {"results": results}}})).unwrap();
        assert_eq!(plan["popular"].as_array().unwrap().len(), 30);
        assert_eq!(plan["recent"], json!([33, 2]));
        assert_eq!(plan["wanted"].as_array().unwrap().len(), 31);
        let wanted: Vec<Value> = list(&plan["wanted"]).iter().map(|i| plan["items"][i.as_u64().unwrap() as usize].clone()).collect();
        let r = req(json!({"what": "mbAlbumsByName", "wanted": wanted}));
        assert_eq!(r["take"], 31);
        let id = "5b11f4ce-a62d-471e-81fc-a69a8278c7da";
        let found = json!({"release-groups": [{"id": id, "title": "Album 33", "score": 90, "primary-type": "Album", "artist-credit": [{"name": "X", "artist": {"id": id}}]}]});
        let matches = parse(&json!({"what": "mbAlbumsByName", "wanted": wanted, "status": 200, "json": found})).unwrap();
        assert_eq!(matches[30]["id"], id);
        assert!(matches[0].is_null());
        let out = chart_albums(&json!({"plan": plan, "matches": matches}));
        assert_eq!(out["recent"].as_array().unwrap().len(), 1);
        assert_eq!(out["recent"][0]["year"], "2026");
        assert_eq!(out["recent"][0]["artworkURL"], cover_url(id, 250));
        assert!(out["popular"].as_array().unwrap().is_empty());
    }

    #[test]
    fn artists_by_name() {
        let found = json!({"artists": [
            {"id": "11111111-1111-1111-1111-111111111111", "name": "Beyonce", "score": 80},
            {"id": "22222222-2222-2222-2222-222222222222", "name": "Beyoncé", "score": 100},
            {"id": "33333333-3333-3333-3333-333333333333", "name": "Other", "aliases": [{"name": "Alias Name"}]}
        ]});
        let ids = parse(&json!({"what": "mbArtistsByName", "names": ["Beyoncé", "alias name", "Nobody"], "status": 200, "json": found})).unwrap();
        assert_eq!(ids, json!(["22222222-2222-2222-2222-222222222222", "33333333-3333-3333-3333-333333333333", null]));
        let one = parse(&json!({"what": "mbArtistByName", "name": "Drake feat. Future", "status": 200, "json": {"artists": []}})).unwrap();
        assert_eq!(one["retry"]["name"], "Drake");
    }

    #[test]
    fn album_pages() {
        let g = "5b11f4ce-a62d-471e-81fc-a69a8278c7da";
        let rec = |id: &str| json!({"id": id, "title": "T", "length": 1000, "isrcs": ["ISRC1"]});
        let j = json!({"releases": [
            {"id": "r2", "status": "Bootleg", "date": "1990", "media": [{"tracks": [{"recording": rec("x")}]}]},
            {"id": "r1", "status": "Official", "date": "2001-02-03", "release-group": {"title": "LP", "first-release-date": "2001"},
             "artist-credit": [{"name": "Band", "artist": {"id": "aid"}}],
             "media": [{"tracks": [{"recording": rec("a"), "title": "ignored"}, {"title": "Only title", "length": 5, "recording": {"id": "b"}}]}]}
        ]});
        let page = parse(&json!({"what": "mbAlbum", "id": g, "status": 200, "json": j})).unwrap();
        assert_eq!(page["title"], "LP");
        assert_eq!(page["artistId"], "aid");
        assert_eq!(page["year"], "2001");
        assert_eq!(page["tracks"][0]["isrc"], "ISRC1");
        assert_eq!(page["tracks"][0]["album"], "LP");
        assert_eq!(page["tracks"][1]["title"], "Only title");
        assert_eq!(page["tracks"][1]["artist"], "Band");
        // nothing with tracks: two steps
        let again = parse(&json!({"what": "mbAlbum", "id": g, "status": 200, "json": {"releases": []}})).unwrap();
        assert_eq!(again["retry"]["what"], "mbAlbumReleases");
        let again = parse(&json!({"what": "mbAlbumReleases", "id": g, "status": 200, "json": {"releases": [{"id": "r9", "status": "Promotion"}, {"id": "r8", "status": "Official"}]}})).unwrap();
        assert_eq!(again["retry"], json!({"what": "mbRelease", "release": "r8", "id": g, "base": null}));
    }

    #[test]
    fn artist_albums_sorted() {
        let j = json!({"release-groups": [
            {"id": "a", "title": "Old", "primary-type": "Album", "first-release-date": "1999"},
            {"id": "b", "title": "New", "primary-type": "Album", "first-release-date": "2020-01-01"},
            {"id": "c", "title": "Single", "primary-type": "Single"},
            {"id": "d", "title": "Live", "primary-type": "Album", "secondary-types": ["Live"]}
        ]});
        let out = parse(&json!({"what": "mbArtistAlbums", "status": 200, "json": j})).unwrap();
        assert_eq!(out["albums"][0]["title"], "New");
        assert_eq!(out["singles"][0]["id"], "c");
        assert_eq!(out["other"][0]["kind"], "Album · Live");
    }

    #[test]
    fn deezer() {
        let j = json!({"data": [
            {"id": 1, "name": "Adele", "nb_fan": 10, "picture_big": "https://e-cdns-images.dzcdn.net/images/artist//500x500.jpg"},
            {"id": 2, "name": "ADELE", "nb_fan": 99, "picture_big": "https://e-cdns-images.dzcdn.net/images/artist/abc/500x500.jpg"},
            {"id": 3, "name": "Adele Tribute", "nb_fan": 1000}
        ]});
        let a = parse(&json!({"what": "deezerArtist", "name": "Adele", "status": 200, "json": j})).unwrap();
        assert_eq!(a["id"], "2");
        assert!(a["picture"].as_str().unwrap().contains("/abc/"));
        let top = parse(&json!({"what": "deezerTop", "name": "Adele", "status": 200, "json": {"data": [{"id": 7, "title": "Hello", "duration": 295, "album": {"title": "25"}}]}})).unwrap();
        assert_eq!(top[0], json!({"id": "deezer:7", "title": "Hello", "artist": "Adele", "album": "25", "durationMs": 295000}));
        let none = parse(&json!({"what": "deezerTop", "status": 200, "json": {"error": {"code": 4}}})).unwrap();
        assert_eq!(none, json!([]));
    }

    #[test]
    fn similar() {
        let me = "11111111-1111-1111-1111-111111111111";
        let j = json!([{"data": [{"artist_mbid": me, "name": "Me"}, {"artist_mbid": "o", "name": "Other", "type": "Group"}, {"artist_mbid": "o", "name": "Other"}]}]);
        let out = parse(&json!({"what": "similarArtists", "id": me, "status": 200, "json": j})).unwrap();
        assert_eq!(out, json!([{"id": "o", "name": "Other", "detail": "Group"}]));
        let songs = parse(&json!({"what": "similarSongs", "mbid": "m", "status": 200, "json": [
            {"recording_mbid": "a", "recording_name": "A", "score": 1, "artist_credit_mbids": ["x"]},
            {"recording_mbid": "b", "recording_name": "B", "score": 5, "caa_release_mbid": "rel"},
            {"recording_mbid": "m", "recording_name": "Me", "score": 9}
        ]})).unwrap();
        assert_eq!(songs[0]["mbid"], "b");
        assert_eq!(songs[0]["artworkURL"], release_cover_url("rel", 250));
        assert_eq!(songs[1]["artistMbid"], "x");
        assert_eq!(songs.as_array().unwrap().len(), 2);
        let none = parse(&json!({"what": "songLookup", "status": 204, "json": null})).unwrap();
        assert!(none.is_null());
    }

    #[test]
    fn addon_answers() {
        let addon = json!({"url": "https://a.example", "manifest": {"name": "Tunes"}});
        let out = parse(&json!({"what": "addonSearch", "addon": addon, "status": 200, "json": {
            "tracks": [{"id": 5, "title": "S", "duration": 200.4}, {"title": "no id"}],
            "artists": [{"id": "x", "name": "N", "genres": ["a", "b", "c", "d"]}]}})).unwrap();
        assert_eq!(out["tracks"][0], json!({"id": "5", "title": "S", "artist": "", "durationMs": 200400, "addon": "https://a.example"}));
        assert_eq!(out["artists"][0]["detail"], "a, b, c");
        assert_eq!(out["albums"], json!([]));
        let album = parse(&json!({"what": "addonAlbum", "addon": addon, "status": 200, "json": {"title": "LP", "artist": "B", "tracks": [{"id": "1", "title": "x"}]}})).unwrap();
        assert_eq!(album["tracks"][0]["album"], "LP");
        assert_eq!(album["tracks"][0]["artist"], "B");
        let n = addon_notice(&addon, &json!({"notice": {"title": "Plan", "message": "ran out", "level": "error"}}));
        assert_eq!(n, json!({"text": "Tunes: Plan. ran out", "level": "error"}));
        assert!(parse(&json!({"what": "addonManifest", "link": "x", "status": 200, "json": {"id": "a", "name": "b", "resources": ["lyrics"]}})).is_err());
        let ok = parse(&json!({"what": "addonManifest", "link": "a.example/manifest.json", "status": 200, "json": {"id": "a", "name": "b", "resources": ["search"]}})).unwrap();
        assert_eq!(ok["url"], "https://a.example");
    }

    #[test]
    fn stream_waits() {
        let addon = json!({"url": "https://a.example", "manifest": {"name": "Tunes"}});
        let s = |status: i64, j: Value, elapsed: f64, misses: i64, after: Value| {
            parse(&json!({"what": "addonStream", "addon": addon, "status": status, "json": j, "elapsedMs": elapsed, "misses": misses, "retryAfter": after})).unwrap()
        };
        assert_eq!(s(200, json!({"url": "https://x/a.flac", "quality": "lossless"}), 0.0, 0, Value::Null), json!({"url": "https://x/a.flac", "quality": "lossless"}));
        let w = s(503, json!({}), 0.0, 0, json!(60));
        assert_eq!(w["wait"], 30000.0);
        assert_eq!(w["text"], "Preparing song on Tunes…");
        let w = s(200, json!({"status": "Downloading", "notice": {"message": "Caching", "progress": 0.42}}), 0.0, 0, Value::Null);
        assert_eq!(w["wait"], 5000.0);
        assert_eq!(w["text"], "Caching 42%");
        assert!(s(404, json!({}), 0.0, 0, Value::Null).is_null());
        assert!(s(200, json!({"status": "downloading", "notice": {"level": "error", "message": "no"}}), 0.0, 0, Value::Null).is_null());
        assert!(s(503, json!({}), PREPARE_LIMIT_MS - 1000.0, 0, Value::Null).is_null());
        assert_eq!(s(0, Value::Null, 0.0, 1, Value::Null)["lost"], true);
        assert!(s(0, Value::Null, 0.0, 2, Value::Null).is_null());
    }

    #[test]
    fn chart_people_dedupes() {
        let songs = vec![json!({"artist": "A & B", "title": "1"}), json!({"artist": "a", "title": "2"}), json!({"artist": "C", "title": "3"})];
        let p = chart_people(&songs);
        assert_eq!(p.as_array().unwrap().len(), 2);
        assert_eq!(p[0]["full"], "A & B");
    }

    #[test]
    fn dates() {
        assert_eq!(iso_ms("1970-01-02"), Some(DAY));
        assert_eq!(iso_ms("2000-03-01T00:00:00Z"), Some(951868800000.0));
        assert_eq!(iso_ms("nope"), None);
    }
}
