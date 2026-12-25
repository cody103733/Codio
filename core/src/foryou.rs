//! For You and "More like this": suggestions worked out on the device (DESIGN.md "For You"). The apps fetch from TMDB
//! with the user's own key; everything else is here, so all four apps suggest the same titles.
//!
//! - `seeds`: what you watched, as up to 40 titles with weights (finished counts more than started, binges and
//!   rewatches more, recent more than old, given up on early hardly at all).
//! - `next`: one step of the work. It gets every TMDB answer so far and says which paths to fetch next, or that it's
//!   done. The apps only run that loop, for both kinds of suggestions.
//! - `slim`: cuts a TMDB answer down to what is used here (a title goes from 100 KB to about 2 KB), so an app can
//!   keep the answers.
//!
//! Every title becomes a sparse vector of its genres, keywords, cast, director, language, decade and plot words,
//! weighted by rarity. A candidate is compared with every title you watched, not with an average of them, and scores
//! by how many it resembles. Your titles are also grouped by likeness, and each group gets a row of its own.

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap, HashSet};

const MAX_SEEDS: usize = 40;
/// Titles whose details are fetched for one build of For You: the strongest, then some for each group of yours and
/// each thing that keeps coming back, so a small taste isn't crowded out by a big one.
const POOL: usize = 40;
const POOL_EACH: usize = 6;
const POOL_WILD: usize = 8;
/// For one "More like this" row.
const POOL_MORE: usize = 30;

const STOP: &str = "with that this from they their them there have when what where which while into about after \
before over under again their than then these those will would could should being been were your yours more most \
some such only also just very each other into onto upon must find finds found life lives world years year young \
take takes back begin begins becomes become along new old one two three first last story film series show \
season episode family man woman men women himself herself itself make makes made way ways time times get gets \
help helps both even ever every between through during against among around because however while former";

/// FNV-1a, 32 bit, over the UTF-8 bytes.
pub fn fnv(s: &str) -> u32 {
    s.bytes().fold(0x811c9dc5u32, |h, b| (h ^ b as u32).wrapping_mul(0x01000193))
}

/// The same number in [0, 1) all day for a title, a new one tomorrow.
fn daily(day: &str, id: &str) -> f64 {
    fnv(&format!("{day}|{id}")) as f64 / 4294967296.0
}

// ---------------------------------------------------------------- 1. seeds

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Seed {
    pub imdb: String,
    /// "movie" or "tv"
    pub kind: String,
    pub name: String,
    pub weight: f64,
}

fn num(v: &Value) -> f64 {
    match v {
        Value::Number(n) => n.as_f64().unwrap_or(0.0),
        Value::String(s) => s.trim().parse().unwrap_or(0.0),
        Value::Bool(b) => *b as i32 as f64,
        _ => 0.0,
    }
}

fn text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

/// What one title says about your taste. Finished = 1, started = 0.45, given up on = 0.1, only in the Library = 0.3; up
/// to +0.6 for 10 hours or more of watching and +0.3 for a movie seen again; then faded by age (half after 120 days,
/// never under 50 %: old favorites still say who you are).
pub fn seed_weight(w: &Watched, now: f64) -> f64 {
    let days = if w.last_ms > 0.0 { ((now - w.last_ms) / 864e5).max(0.0) } else { 365.0 };
    let mut base = if w.finished {
        1.0
    } else if w.started {
        // Stopped early and not gone back to for three weeks.
        let early = if w.movie { w.part > 0.0 && w.part < 0.4 } else { w.overall_ms > 0.0 && w.overall_ms < 40.0 * 60e3 };
        if early && days > 21.0 { 0.1 } else { 0.45 }
    } else if w.in_library {
        0.3
    } else {
        return 0.0;
    };
    base += (w.overall_ms / 36e6).min(1.0) * 0.6;
    if w.movie && w.times >= 2.0 {
        base += 0.3;
    }
    base * age_fade(days)
}

fn age_fade(days: f64) -> f64 {
    0.5 + 0.5 * 0.5f64.powf(days / 120.0)
}

/// How much a star rating counts, half stars included: 3 = 0.5, 4 = 1.4, 5 = 2.2; 2.5 says nothing much; below that
/// it pushes similar titles away, down to -1.5 at one star and less.
fn star_weight(stars: f64) -> f64 {
    const AT: [(f64, f64); 6] = [(1.0, -1.5), (2.0, -0.8), (2.5, -0.2), (3.0, 0.5), (4.0, 1.4), (5.0, 2.2)];
    if stars <= AT[0].0 {
        return AT[0].1;
    }
    for p in AT.windows(2) {
        if stars <= p[1].0 {
            return p[0].1 + (p[1].1 - p[0].1) * (stars - p[0].0) / (p[1].0 - p[0].0);
        }
    }
    AT[5].1
}

/// How a title was watched, for `seed_weight`.
#[derive(Default)]
pub struct Watched {
    pub movie: bool,
    pub finished: bool,
    pub started: bool,
    pub in_library: bool,
    /// Share of the video reached, 0 to 1.
    pub part: f64,
    pub overall_ms: f64,
    pub last_ms: f64,
    pub times: f64,
}

#[derive(Serialize)]
pub struct SeedsResult {
    pub seeds: Vec<Seed>,
    /// Changes when the strongest seeds change: the picks are rebuilt then.
    pub signature: String,
    /// Titles watched or in the Library: never picked for For You.
    pub seen: Vec<String>,
    /// Only the watched ones: left out of "More like this" (a title you saved for later may show there).
    pub watched: Vec<String>,
}

/// Seeds from library items (the engine's `library` and `library_recent` items, in that order; a later copy of the
/// same id replaces the earlier one's data but keeps its place) and star ratings (rating.rs), which count most (`star_weight`,
/// faded by age like watching). A rating replaces the library seed of the same title. The 40 strongest seeds, then up to 4 negative ones. `now` in milliseconds.
pub fn seeds(items: &[Value], ratings: &Value, now: f64) -> SeedsResult {
    struct Entry {
        id: String,
        kind: String,
        name: String,
        w: Watched,
    }
    let mut order: Vec<String> = Vec::new();
    let mut by: HashMap<String, Entry> = HashMap::new();
    for it in items {
        if !it.is_object() {
            continue;
        }
        let st = &it["state"];
        let offset = num(&st["timeOffset"]);
        let duration = num(&st["duration"]);
        let overall = num(&st["overallTimeWatched"]);
        let last = st["lastWatched"].as_str().and_then(parse_iso_ms).unwrap_or(0.0);
        let id = text(&it["_id"]);
        let truthy = |v: &Value| !matches!(v, Value::Null | Value::Bool(false)) && v.as_f64() != Some(0.0) && v.as_str() != Some("");
        let e = Entry {
            id: id.clone(),
            kind: text(&it["type"]),
            name: text(&it["name"]),
            w: Watched {
            movie: text(&it["type"]) == "movie",
            last_ms: last,
            overall_ms: overall,
            times: num(&st["timesWatched"]),
            part: if duration > 0.0 { offset / duration } else { 0.0 },
            finished: num(&st["timesWatched"]) > 0.0 || st["flaggedWatched"].as_f64() == Some(1.0) || (duration > 0.0 && offset / duration > 0.9),
            started: offset > 0.0 || overall > 0.0,
            in_library: !truthy(&it["removed"]) && !truthy(&it["temp"]),
            },
        };
        if !by.contains_key(&id) {
            order.push(id.clone());
        }
        by.insert(id, e);
    }
    let entries: Vec<&Entry> = order.iter().map(|id| &by[id]).collect();
    let mut seen: Vec<String> = entries.iter().filter(|e| e.w.last_ms > 0.0 || e.w.in_library).map(|e| e.id.clone()).collect();
    let mut watched: Vec<String> = entries.iter().filter(|e| e.w.finished || e.w.started).map(|e| e.id.clone()).collect();
    let mut seeds: Vec<Seed> = entries
        .iter()
        .filter(|e| e.id.starts_with("tt") && (e.kind == "movie" || e.kind == "series"))
        .map(|e| Seed {
            imdb: e.id.clone(),
            kind: if e.kind == "movie" { "movie".into() } else { "tv".into() },
            name: e.name.clone(),
            weight: seed_weight(&e.w, now),
        })
        .filter(|s| s.weight > 0.0)
        .collect();
    for (id, r) in ratings.as_object().into_iter().flatten().filter(|(id, _)| id.starts_with("tt")) {
        let stars = r["stars"].as_f64().unwrap_or(0.0);
        if stars <= 0.0 {
            continue;
        }
        for l in [&mut seen, &mut watched] {
            if !l.contains(id) {
                l.push(id.clone());
            }
        }
        let base = star_weight(stars);
        let days = ((now - num(&r["at"])) / 864e5).max(0.0);
        let weight = if base > 0.0 { base * age_fade(days) } else { base };
        let seed = Seed { imdb: id.clone(), kind: if r["type"] == "movie" { "movie".into() } else { "tv".into() }, name: text(&r["name"]), weight };
        match seeds.iter_mut().find(|s| s.imdb == *id) {
            Some(s) => *s = seed,
            None => seeds.push(seed),
        }
    }
    let negative: Vec<Seed> = seeds.iter().filter(|s| s.weight < 0.0).take(4).cloned().collect();
    seeds.retain(|s| s.weight > 0.0);
    seeds.sort_by(|a, b| b.weight.partial_cmp(&a.weight).unwrap_or(Ordering::Equal));
    seeds.truncate(MAX_SEEDS);
    // The strongest twelve and the disliked, whatever their order (fading alone doesn't make the picks stale), and
    // every rating.
    let mut top: Vec<&str> = seeds.iter().take(12).chain(&negative).map(|s| s.imdb.as_str()).collect();
    top.sort();
    let signature = format!("{}|{}", top.join(","), crate::rating::print(ratings));
    seeds.extend(negative);
    SeedsResult { seeds, signature, seen, watched }
}

/// "2026-11-23T05:01:20.933Z" -> milliseconds since 1970 (UTC; an offset like +02:00 is applied).
pub fn parse_iso_ms(s: &str) -> Option<f64> {
    let b = s.as_bytes();
    let n = |from: usize, len: usize| -> Option<i64> { s.get(from..from + len)?.parse().ok() };
    if b.len() < 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    let (y, mo, d) = (n(0, 4)?, n(5, 2)?, n(8, 2)?);
    let (mut h, mut mi, mut sec, mut ms, mut off) = (0, 0, 0, 0.0, 0i64);
    if b.len() >= 16 && (b[10] == b'T' || b[10] == b' ') {
        h = n(11, 2)?;
        mi = n(14, 2)?;
        let mut i = 16;
        if b.len() >= 19 && b[16] == b':' {
            sec = n(17, 2)?;
            i = 19;
            if b.len() > 19 && b[19] == b'.' {
                let digits: String = s[20..].chars().take_while(|c| c.is_ascii_digit()).collect();
                ms = format!("0.{digits}").parse::<f64>().unwrap_or(0.0) * 1000.0;
                i = 20 + digits.len();
            }
        }
        let rest = &s[i..];
        if rest.len() >= 6 && (rest.starts_with('+') || rest.starts_with('-')) {
            let sign = if rest.starts_with('-') { -1 } else { 1 };
            off = sign * (rest[1..3].parse::<i64>().ok()? * 60 + rest[4..6].parse::<i64>().ok()?);
        }
    }
    // Days from civil (Howard Hinnant's algorithm).
    let y2 = if mo <= 2 { y - 1 } else { y };
    let era = if y2 >= 0 { y2 } else { y2 - 399 } / 400;
    let yoe = y2 - era * 400;
    let mp = (mo + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    let secs = days * 86400 + h * 3600 + mi * 60 + sec - off * 60;
    Some(secs as f64 * 1000.0 + ms.floor())
}

// ---------------------------------------------------------------- 2. TMDB answers

type Answers = HashMap<String, Value>;

fn find_path(imdb: &str) -> String {
    format!("/find/{imdb}?external_source=imdb_id")
}

/// A watched title, or the one whose page is open: with TMDB's own lists of titles like it.
fn full_path(kind: &str, id: i64) -> String {
    format!("/{kind}/{id}?append_to_response=keywords,credits,recommendations,similar,external_ids")
}

fn detail_path(kind: &str, id: i64) -> String {
    format!("/{kind}/{id}?append_to_response=keywords,credits,external_ids")
}

/// Without the credits, by far the biggest part: "More like this" is made while you look at a page.
fn light_path(kind: &str, id: i64) -> String {
    format!("/{kind}/{id}?append_to_response=keywords,external_ids")
}

const TRENDING: &str = "/trending/all/week";

fn list(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or(&[])
}

fn pick_fields(v: &Value, keys: &[&str]) -> Map<String, Value> {
    keys.iter().filter(|k| !v[**k].is_null()).map(|k| (k.to_string(), v[*k].clone())).collect()
}

fn named(v: &Value) -> Value {
    Value::Object(pick_fields(v, &["id", "name"]))
}

fn id_list(v: &Value) -> Value {
    Value::Array(list(&v["results"]).iter().take(20).map(|r| Value::Object(pick_fields(r, &["id", "media_type"]))).collect())
}

/// One TMDB answer cut down to the parts used here. `path` is the one `next` asked for.
pub fn slim(path: &str, v: &Value) -> Value {
    if !v.is_object() {
        return Value::Null;
    }
    if path.starts_with("/find/") {
        let first = |k: &str| list(&v[k]).first().map(|r| r["id"].clone()).unwrap_or(Value::Null);
        return json!({ "movie": first("movie_results"), "tv": first("tv_results") });
    }
    if v["results"].is_array() {
        return id_list(v);
    }
    let mut o = pick_fields(
        v,
        &["id", "title", "name", "release_date", "first_air_date", "vote_count", "vote_average", "poster_path", "backdrop_path", "original_language", "adult", "genres"],
    );
    let overview: String = v["overview"].as_str().unwrap_or("").chars().take(500).collect();
    o.insert("overview".into(), json!(overview));
    let imdb = v["external_ids"]["imdb_id"].as_str().or(v["imdb_id"].as_str()).unwrap_or("");
    o.insert("imdb_id".into(), json!(imdb));
    let kw = if v["keywords"]["keywords"].is_array() { &v["keywords"]["keywords"] } else { &v["keywords"]["results"] };
    o.insert("keywords".into(), Value::Array(list(kw).iter().take(25).map(named).collect()));
    o.insert("cast".into(), Value::Array(list(&v["credits"]["cast"]).iter().take(6).map(named).collect()));
    let directors = list(&v["credits"]["crew"]).iter().filter(|c| c["job"] == "Director").take(2);
    o.insert("makers".into(), Value::Array(directors.chain(list(&v["created_by"]).iter().take(2)).map(named).collect()));
    for k in ["recommendations", "similar"] {
        if v[k].is_object() {
            o.insert(k.into(), id_list(&v[k]));
        }
    }
    Value::Object(o)
}

/// `find`'s answer as (kind, TMDB id): a show looks for a show first, a movie for a movie.
fn found_id(a: &Value, kind: &str) -> Option<(&'static str, i64)> {
    let (movie, tv) = (a["movie"].as_i64().map(|i| ("movie", i)), a["tv"].as_i64().map(|i| ("tv", i)));
    if kind == "tv" { tv.or(movie) } else { movie.or(tv) }
}

// ---------------------------------------------------------------- 3. what a title is like

/// Keywords that say how a title was made or packaged, not what it is like.
const GENERIC: &[&str] = &[
    "based on novel or book", "based on comic", "based on true story", "based on video game", "based on young adult novel", "based on short story",
    "duringcreditsstinger", "aftercreditsstinger", "woman director", "sequel", "prequel", "remake", "reboot", "spin off", "miniseries",
    "live action remake", "live action and animation", "part of trilogy", "duology", "anthology", "3d animation", "cartoon", "adult animation",
    "male protagonist", "female protagonist", "flashback", "nonlinear timeline", "voice over narration", "friendship", "love", "family",
    "police", "murder", "death", "alcohol", "new mexico", "new york", "los angeles", "london", "paris",
    "imax", "shared universe", "cinematic universe",
];

/// A keyword that can be asked for and shown: not generic, and not a place ("new york city", "london, england").
fn telling(name: &str) -> bool {
    !name.is_empty() && !name.contains(',') && !name.ends_with(" city") && name != "small town" && !GENERIC.contains(&name)
}

/// TMDB's TV genres that are two movie genres in one, so shows and movies can be compared.
fn plain_genres(id: i64) -> Vec<i64> {
    match id {
        10759 => vec![28, 12],
        10765 => vec![878, 14],
        10768 => vec![10752],
        10762 => vec![10751],
        other => vec![other],
    }
}

type Vector = BTreeMap<String, f64>;

/// The features of one slimmed title, each with its weight.
fn features(d: &Value, kind: &str) -> Vector {
    let mut f = Vector::new();
    let mut add = |k: String, w: f64| {
        let e = f.entry(k).or_insert(0.0);
        *e = e.max(w);
    };
    for g in list(&d["genres"]) {
        for id in plain_genres(g["id"].as_i64().unwrap_or(0)) {
            add(format!("g{id}"), 1.0);
        }
    }
    for k in list(&d["keywords"]) {
        add(format!("k{}", text(&k["id"])), if telling(k["name"].as_str().unwrap_or("")) { 1.2 } else { 0.25 });
    }
    for c in list(&d["cast"]) {
        add(format!("c{}", text(&c["id"])), 0.5);
    }
    for c in list(&d["makers"]) {
        add(format!("d{}", text(&c["id"])), 0.9);
    }
    if let Some(l) = d["original_language"].as_str().filter(|l| !l.is_empty()) {
        add(format!("l{l}"), 0.4);
    }
    if let Some(year) = year_of(d).and_then(|y| y.parse::<i64>().ok()).filter(|y| *y > 1800) {
        add(format!("y{}", year / 10), 0.3);
    }
    add(format!("t{kind}"), 0.3);
    let stop: HashSet<&str> = STOP.split(' ').collect();
    let mut words = 0;
    let overview = d["overview"].as_str().unwrap_or("").to_lowercase();
    for w in overview.split(|c: char| !c.is_alphanumeric()) {
        if w.chars().count() < 4 || stop.contains(w) || words >= 40 {
            continue;
        }
        add(format!("w{w}"), 0.35);
        words += 1;
    }
    f
}

/// How many titles have each feature: the rarer it is, the more it counts.
#[derive(Default)]
struct Rarity {
    df: HashMap<String, f64>,
    n: f64,
}

impl Rarity {
    fn note(&mut self, f: &Vector) {
        self.n += 1.0;
        for k in f.keys() {
            *self.df.entry(k.clone()).or_insert(0.0) += 1.0;
        }
    }

    /// Weighted by rarity, length 1. A plot word no other title has says nothing and is left out.
    fn vector(&self, f: &Vector) -> Vector {
        let mut v = Vector::new();
        for (k, w) in f {
            let df = self.df.get(k).copied().unwrap_or(1.0);
            if df <= 1.0 && k.starts_with('w') {
                continue;
            }
            v.insert(k.clone(), w * (1.0 + self.n / df).ln());
        }
        let norm = v.values().map(|x| x * x).sum::<f64>().sqrt();
        if norm > 0.0 {
            v.values_mut().for_each(|x| *x /= norm);
        }
        v
    }
}

fn dot(a: &Vector, b: &Vector) -> f64 {
    let (a, b) = if a.len() <= b.len() { (a, b) } else { (b, a) };
    a.iter().filter_map(|(k, x)| b.get(k).map(|y| x * y)).sum()
}

fn by_desc(a: f64, b: f64) -> Ordering {
    b.partial_cmp(&a).unwrap_or(Ordering::Equal)
}

// ---------------------------------------------------------------- 4. your taste

/// A watched title found on TMDB.
struct Found<'a> {
    seed: &'a Seed,
    kind: &'static str,
    id: i64,
    d: &'a Value,
}

/// Titles you watched that are alike, and what they share.
struct Group {
    members: Vec<usize>,
    title: String,
    /// The genre and keywords they share, for finding more.
    genre: Option<String>,
    keywords: Vec<(i64, String)>,
    kind: &'static str,
}

/// A keyword that keeps coming back in what you watch.
struct Trait {
    id: i64,
    name: String,
    weight: f64,
}

struct Taste {
    groups: Vec<Group>,
    traits: Vec<Trait>,
}

/// Keywords shared by at least two of these titles, the strongest first: how much was watched, times how rare it is.
fn shared_keywords(found: &[Found], members: &[usize], rarity: &Rarity) -> Vec<Trait> {
    let mut by: BTreeMap<i64, (String, f64, usize)> = BTreeMap::new();
    for &i in members {
        for k in list(&found[i].d["keywords"]) {
            let (Some(id), Some(name)) = (k["id"].as_i64(), k["name"].as_str()) else { continue };
            if telling(name) {
                let e = by.entry(id).or_insert((name.to_string(), 0.0, 0));
                e.1 += found[i].seed.weight;
                e.2 += 1;
            }
        }
    }
    let rare = |id: i64| (1.0 + rarity.n / rarity.df.get(&format!("k{id}")).copied().unwrap_or(1.0)).ln();
    let mut out: Vec<Trait> =
        by.into_iter().filter(|(_, v)| v.2 >= 2).map(|(id, (name, w, n))| Trait { id, name, weight: w * n as f64 * rare(id) }).collect();
    out.sort_by(|a, b| by_desc(a.weight, b.weight));
    out
}

/// "artificial intelligence (a.i.)" -> "Artificial intelligence".
fn shown(keyword: &str) -> String {
    let t = keyword.split(" (").next().unwrap_or("").trim();
    let mut c = t.chars();
    c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
}

/// Your titles grouped by likeness: the two most alike groups are joined until none are clearly more alike than your
/// titles are on average.
fn taste(found: &[Found]) -> Taste {
    let liked: Vec<usize> = (0..found.len()).filter(|i| found[*i].seed.weight > 0.0).collect();
    let feats: Vec<Vector> = found.iter().map(|f| features(f.d, f.kind)).collect();
    let mut rarity = Rarity::default();
    liked.iter().for_each(|i| rarity.note(&feats[*i]));
    let vectors: Vec<Vector> = feats.iter().map(|f| rarity.vector(f)).collect();
    let sim: Vec<Vec<f64>> = vectors.iter().map(|a| vectors.iter().map(|b| dot(a, b)).collect()).collect();

    let pairs: Vec<f64> = liked.iter().enumerate().flat_map(|(n, i)| liked[n + 1..].iter().map(move |j| (*i, *j))).map(|(i, j)| sim[i][j]).collect();
    let count = pairs.len().max(1) as f64;
    let mean = pairs.iter().sum::<f64>() / count;
    let spread = (pairs.iter().map(|x| (x - mean) * (x - mean)).sum::<f64>() / count).sqrt();
    let limit = (mean + 0.5 * spread).max(0.06);

    let mut groups: Vec<Vec<usize>> = liked.iter().map(|i| vec![*i]).collect();
    loop {
        let mut best: Option<(f64, usize, usize)> = None;
        for a in 0..groups.len() {
            for b in a + 1..groups.len() {
                if groups[a].len() + groups[b].len() > 10 {
                    continue;
                }
                let total: f64 = groups[a].iter().flat_map(|i| groups[b].iter().map(move |j| (*i, *j))).map(|(i, j)| sim[i][j]).sum();
                let s = total / (groups[a].len() * groups[b].len()) as f64;
                if s >= limit && best.map_or(true, |(x, _, _)| s > x) {
                    best = Some((s, a, b));
                }
            }
        }
        let Some((_, a, b)) = best else { break };
        let moved = groups.remove(b);
        groups[a].extend(moved);
    }
    let weight = |m: &[usize]| m.iter().map(|i| found[*i].seed.weight).sum::<f64>();
    groups.retain(|g| g.len() >= 2);
    groups.sort_by(|a, b| by_desc(weight(a), weight(b)));
    groups.truncate(6);

    let mut titles: HashSet<String> = HashSet::new();
    let mut out: Vec<Group> = Vec::new();
    for members in groups {
        let shows: f64 = members.iter().filter(|i| found[**i].kind == "tv").map(|i| found[*i].seed.weight).sum();
        let kind = if shows * 2.0 > weight(&members) { "tv" } else { "movie" };
        // Genres most of them share, the group's own before the ones all your titles have.
        let mut genres: BTreeMap<String, (String, f64, usize)> = BTreeMap::new();
        for i in &members {
            for g in list(&found[*i].d["genres"]) {
                let e = genres.entry(text(&g["id"])).or_insert((text(&g["name"]), 0.0, 0));
                e.1 += found[*i].seed.weight;
                e.2 += 1;
            }
        }
        let everywhere = |name: &str| liked.iter().filter(|i| list(&found[**i].d["genres"]).iter().any(|g| text(&g["name"]) == name)).count() as f64;
        let mut genres: Vec<(String, String, f64)> = genres
            .into_iter()
            .filter(|(_, v)| v.2 * 2 >= members.len() && v.2 >= 2)
            .map(|(id, (name, w, _))| {
                let rare = (1.0 + liked.len() as f64 / everywhere(&name)).ln();
                (id, name, w * rare)
            })
            .collect();
        genres.sort_by(|a, b| by_desc(a.2, b.2));
        let keywords = shared_keywords(found, &members, &rarity);
        let mut words: Vec<String> = genres.iter().take(if keywords.is_empty() { 2 } else { 1 }).map(|g| g.1.clone()).collect();
        for k in &keywords {
            let w = shown(&k.name);
            if words.len() < 3 && !words.iter().any(|x| x.to_lowercase().contains(&w.to_lowercase()) || w.to_lowercase().contains(&x.to_lowercase())) {
                words.push(w);
            }
        }
        let title = words.join(" · ");
        if title.is_empty() || !titles.insert(title.clone()) {
            continue;
        }
        // Genre ids differ between movies and shows: ask with one the asked kind has.
        let has = |id: &str| members.iter().any(|i| found[*i].kind == kind && list(&found[*i].d["genres"]).iter().any(|g| text(&g["id"]) == id));
        let genre = genres.iter().map(|g| g.0.clone()).find(|id| has(id));
        out.push(Group { members, title, genre, keywords: keywords.into_iter().take(3).map(|k| (k.id, k.name)).collect(), kind });
    }
    let mut traits = shared_keywords(found, &liked, &rarity);
    // In three titles at least, unless there are few to go by.
    let least = if liked.len() >= 8 { 3 } else { 2 };
    traits.retain(|t| rarity.df.get(&format!("k{}", t.id)).copied().unwrap_or(0.0) >= least as f64);
    traits.truncate(4);
    Taste { groups: out, traits }
}

/// The best known or the best rated titles with these keywords (any of them), turn by turn from day to day.
fn discover_path(kind: &str, genre: Option<&str>, keywords: &[i64], day: &str) -> String {
    let words: Vec<String> = keywords.iter().map(|k| k.to_string()).collect();
    let words = words.join("%7C");
    let rated = fnv(&format!("{day}|{words}")) % 2 == 1;
    let genre = genre.map(|g| format!("&with_genres={g}")).unwrap_or_default();
    format!(
        "/discover/{kind}?include_adult=false&with_keywords={words}{genre}&vote_count.gte={}&sort_by={}",
        if rated { 300 } else { 60 },
        if rated { "vote_average.desc" } else { "vote_count.desc" }
    )
}

// ---------------------------------------------------------------- 5. candidates

#[derive(Default)]
struct Cand {
    kind: &'static str,
    id: i64,
    /// How strongly TMDB's lists for your titles point at it: every title of yours that does adds to it.
    pull: f64,
    /// The same, from each group of yours.
    group_pull: BTreeMap<usize, f64>,
    /// The trait rows it was found for.
    traits: Vec<usize>,
    trending: bool,
}

struct Cands {
    list: Vec<Cand>,
    at: HashMap<(&'static str, i64), usize>,
    skip: HashSet<(&'static str, i64)>,
}

impl Cands {
    fn get(&mut self, kind: &'static str, id: i64) -> Option<&mut Cand> {
        if self.skip.contains(&(kind, id)) {
            return None;
        }
        let list = &mut self.list;
        let i = *self.at.entry((kind, id)).or_insert_with(|| {
            list.push(Cand { kind, id, ..Default::default() });
            list.len() - 1
        });
        Some(&mut self.list[i])
    }

    fn add(&mut self, kind: &'static str, results: &Value, weight: f64, group: Option<usize>) {
        for (rank, r) in list(results).iter().take(20).enumerate() {
            let Some(id) = r["id"].as_i64() else { continue };
            if let Some(c) = self.get(kind, id) {
                let pull = weight * (1.0 - rank as f64 / 25.0);
                c.pull += pull;
                if let Some(g) = group {
                    *c.group_pull.entry(g).or_insert(0.0) += pull;
                }
            }
        }
    }
}

/// What to look at next, or the finished rows.
#[derive(Serialize, Default)]
pub struct Step {
    /// Paths still missing. Ask TMDB for them, `slim` the answers and call `next` again with those added (null for
    /// one that failed). Empty: done.
    pub fetch: Vec<Fetch>,
    pub rows: Vec<Row>,
    /// Your taste as features and weights, to keep with the rows: "More like this" leans towards it.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub taste: Vector,
}

#[derive(Serialize)]
pub struct Fetch {
    pub path: String,
    /// Worth keeping on the device for a month: your own titles, asked for every day.
    pub keep: bool,
}

fn missing(paths: Vec<(String, bool)>, answers: &Answers) -> Option<Step> {
    let mut asked: HashSet<String> = HashSet::new();
    let fetch: Vec<Fetch> = paths
        .into_iter()
        .filter(|(p, _)| !answers.contains_key(p) && asked.insert(p.clone()))
        .map(|(path, keep)| Fetch { path, keep })
        .collect();
    (!fetch.is_empty()).then(|| Step { fetch, ..Default::default() })
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct NextArgs {
    /// "forYou", or "more" for one title's "More like this".
    pub what: String,
    /// "2026-12-25", the viewer's own date.
    pub day: String,
    /// `seeds`' result, for For You.
    pub seeds: Vec<Seed>,
    /// Titles never to show: `seen` for For You, `watched` for "More like this".
    pub seen: Vec<String>,
    /// The title whose page it is, for "More like this".
    pub imdb: String,
    #[serde(rename = "type")]
    pub kind: String,
    /// The taste kept from the last For You.
    pub taste: Vector,
    /// Every answer so far, slimmed, by path.
    pub answers: Answers,
}

pub fn next(a: &NextArgs) -> Step {
    if a.what == "more" { next_more(a) } else { next_for_you(a) }
}

/// A candidate with its details, compared.
struct Scored<'a> {
    c: &'a Cand,
    d: &'a Value,
    imdb: &'a str,
    vector: Vector,
    /// How much it is like what it is compared with, 0 to 1.
    like: f64,
    score: f64,
    /// The group of yours it fits best.
    group: Option<usize>,
}

/// The candidates whose details came in and that may be shown, each once.
fn usable<'a>(chosen: &[&'a Cand], answers: &'a Answers, path: fn(&str, i64) -> String, seen: &[String]) -> Vec<(&'a Cand, &'a Value, &'a str)> {
    let mut used: HashSet<&str> = seen.iter().map(String::as_str).collect();
    let mut out: Vec<(&'a Cand, &'a Value, &'a str)> = Vec::new();
    for c in chosen {
        let Some(d) = answers.get(&path(c.kind, c.id)).filter(|d| d.is_object()) else { continue };
        let Some(imdb) = d["imdb_id"].as_str().filter(|x| x.starts_with("tt")) else { continue };
        if d["adult"] != true && d["poster_path"].is_string() && used.insert(imdb) {
            out.push((*c, d, imdb));
        }
    }
    out
}

/// 0 to 1 from TMDB's rating; the middle when hardly anyone voted.
fn quality(d: &Value) -> f64 {
    if d["vote_count"].as_f64().unwrap_or(0.0) < 50.0 {
        return 0.4;
    }
    ((d["vote_average"].as_f64().unwrap_or(0.0) - 4.5) / 4.0).clamp(0.0, 1.0)
}

fn move_some<'a>(rest: &mut Vec<&'a Cand>, to: &mut Vec<&'a Cand>, wanted: impl Fn(&Cand) -> bool) {
    let mut n = 0;
    rest.retain(|c| {
        let yes = n < POOL_EACH && wanted(c);
        if yes {
            to.push(*c);
            n += 1;
        }
        !yes
    });
}

fn next_for_you(a: &NextArgs) -> Step {
    let ans = &a.answers;
    if let Some(s) = missing(a.seeds.iter().map(|s| (find_path(&s.imdb), true)).collect(), ans) {
        return s;
    }
    let ids: Vec<(&Seed, &'static str, i64)> =
        a.seeds.iter().filter_map(|s| ans.get(&find_path(&s.imdb)).and_then(|f| found_id(f, &s.kind)).map(|(k, i)| (s, k, i))).collect();
    if ids.is_empty() {
        return Step::default();
    }
    let mut want: Vec<(String, bool)> = ids.iter().map(|(_, k, i)| (full_path(k, *i), true)).collect();
    want.push((TRENDING.into(), false));
    if let Some(s) = missing(want, ans) {
        return s;
    }
    let found: Vec<Found> = ids
        .into_iter()
        .filter_map(|(seed, kind, id)| ans.get(&full_path(kind, id)).filter(|d| d.is_object()).map(|d| Found { seed, kind, id, d }))
        .collect();
    if !found.iter().any(|f| f.seed.weight > 0.0) {
        return Step::default();
    }

    // Searches made from what your titles share.
    let taste = taste(&found);
    let group_paths: Vec<Option<String>> = taste
        .groups
        .iter()
        .map(|g| {
            let words: Vec<i64> = g.keywords.iter().map(|k| k.0).collect();
            (!words.is_empty()).then(|| discover_path(g.kind, g.genre.as_deref(), &words, &a.day))
        })
        .collect();
    let trait_paths: Vec<[(&'static str, String); 2]> =
        taste.traits.iter().map(|t| ["movie", "tv"].map(|k| (k, discover_path(k, None, &[t.id], &a.day)))).collect();
    let searches = group_paths.iter().flatten().chain(trait_paths.iter().flatten().map(|p| &p.1));
    if let Some(s) = missing(searches.map(|p| (p.clone(), false)).collect(), ans) {
        return s;
    }

    // Candidates: TMDB's lists for every title of yours, and what the searches found.
    let mut cands = Cands { list: Vec::new(), at: HashMap::new(), skip: found.iter().map(|f| (f.kind, f.id)).collect() };
    for (i, f) in found.iter().enumerate() {
        let group = taste.groups.iter().position(|g| g.members.contains(&i));
        // Titles rated low push theirs down, half as hard.
        let w = if f.seed.weight < 0.0 { f.seed.weight * 0.5 } else { f.seed.weight };
        cands.add(f.kind, &f.d["recommendations"], w, group);
        cands.add(f.kind, &f.d["similar"], w * 0.5, group);
    }
    let null = Value::Null;
    let answer = |p: &str| ans.get(p).unwrap_or(&null);
    for (i, (g, p)) in taste.groups.iter().zip(&group_paths).enumerate() {
        if let Some(p) = p {
            let w = g.members.iter().map(|i| found[*i].seed.weight).sum::<f64>() / g.members.len() as f64;
            cands.add(g.kind, answer(p), w, Some(i));
        }
    }
    for (t, paths) in trait_paths.iter().enumerate() {
        for (kind, p) in paths {
            cands.add(kind, answer(p), 0.6, None);
            for r in list(answer(p)).iter().take(20) {
                if let Some(c) = r["id"].as_i64().and_then(|id| cands.get(kind, id)) {
                    c.traits.push(t);
                }
            }
        }
    }
    for r in list(answer(TRENDING)) {
        let kind = match r["media_type"].as_str() {
            Some("tv") => "tv",
            Some("movie") => "movie",
            _ => continue,
        };
        if let Some(c) = r["id"].as_i64().and_then(|id| cands.get(kind, id)) {
            c.trending = c.pull == 0.0;
        }
    }

    // The ones to look at closely.
    let mut ranked: Vec<&Cand> = cands.list.iter().filter(|c| c.pull > 0.0).collect();
    ranked.sort_by(|x, y| by_desc(x.pull, y.pull));
    let mut rest = ranked.split_off(ranked.len().min(POOL));
    let strongest_group = |c: &Cand| c.group_pull.iter().max_by(|x, y| x.1.total_cmp(y.1)).map(|x| *x.0);
    for g in 0..taste.groups.len() {
        move_some(&mut rest, &mut ranked, |c| strongest_group(c) == Some(g));
    }
    for t in 0..taste.traits.len() {
        move_some(&mut rest, &mut ranked, |c| c.traits.contains(&t));
    }
    let mut wild: Vec<&Cand> = cands.list.iter().filter(|c| c.trending).collect();
    wild.sort_by(|x, y| daily(&a.day, &format!("{}{}", x.kind, x.id)).total_cmp(&daily(&a.day, &format!("{}{}", y.kind, y.id))));
    ranked.extend(wild.into_iter().take(POOL_WILD));
    if let Some(s) = missing(ranked.iter().map(|c| (detail_path(c.kind, c.id), false)).collect(), ans) {
        return s;
    }

    // Every candidate against every title of yours.
    let usable = usable(&ranked, ans, detail_path, &a.seen);
    let mut rarity = Rarity::default();
    let seed_feats: Vec<Vector> = found.iter().map(|f| features(f.d, f.kind)).collect();
    let cand_feats: Vec<Vector> = usable.iter().map(|(c, d, _)| features(d, c.kind)).collect();
    seed_feats.iter().chain(&cand_feats).for_each(|f| rarity.note(f));
    let seed_vectors: Vec<Vector> = seed_feats.iter().map(|f| rarity.vector(f)).collect();
    let mut profile = Vector::new();
    for (f, v) in found.iter().zip(&seed_vectors) {
        for (k, x) in v {
            *profile.entry(k.clone()).or_insert(0.0) += f.seed.weight * x;
        }
    }
    let length = profile.values().map(|x| x * x).sum::<f64>().sqrt().max(1e-9);
    profile.values_mut().for_each(|x| *x /= length);

    let mut scored: Vec<Scored> = Vec::new();
    for ((c, d, imdb), f) in usable.into_iter().zip(&cand_feats) {
        let vector = rarity.vector(f);
        let mut near: Vec<f64> = found.iter().zip(&seed_vectors).map(|(f, v)| f.seed.weight * dot(v, &vector)).collect();
        let group = taste
            .groups
            .iter()
            .enumerate()
            .map(|(i, g)| (i, g.members.iter().map(|m| dot(&seed_vectors[*m], &vector)).sum::<f64>() / g.members.len() as f64))
            .max_by(|x, y| x.1.total_cmp(&y.1))
            .filter(|(_, s)| *s > 0.05)
            .map(|(i, _)| i);
        // The six of your titles it is most like count together, so one near-copy of one title doesn't beat a
        // title that has something of many. Anything like a title you disliked counts against it.
        let against: f64 = near.iter().filter(|x| **x < 0.0).sum();
        near.sort_by(|x, y| by_desc(*x, *y));
        let like = near.iter().take(6).filter(|x| **x > 0.0).map(|x| x.sqrt()).sum::<f64>() / 6.0 + dot(&profile, &vector) + against;
        scored.push(Scored { c, d, imdb, vector, like, score: 0.0, group });
    }
    let most = |f: fn(&Scored) -> f64| scored.iter().map(f).fold(1e-6, f64::max);
    let (max_pull, max_like) = (most(|s| s.c.pull.max(0.0).sqrt()), most(|s| s.like));
    for s in scored.iter_mut() {
        s.like = (s.like / max_like).clamp(0.0, 1.0);
        // The square root keeps the famous titles every list has from taking over.
        let base = 0.3 * s.c.pull.max(0.0).sqrt() / max_pull + 0.55 * s.like + 0.15 * quality(s.d);
        s.score = base * (0.9 + 0.2 * daily(&a.day, s.imdb));
    }
    scored.sort_by(|x, y| by_desc(x.score, y.score));
    Step { fetch: Vec::new(), rows: for_you_rows(&scored, &found, &taste, &a.day), taste: strongest(profile, 200) }
}

fn strongest(v: Vector, n: usize) -> Vector {
    let mut all: Vec<(String, f64)> = v.into_iter().collect();
    all.sort_by(|a, b| by_desc(a.1.abs(), b.1.abs()));
    all.truncate(n);
    all.into_iter().map(|(k, x)| (k, (x * 1e4).round() / 1e4)).collect()
}

/// The best ones, each less wanted the more it is like one already taken, and the more its group already has compared
/// with how big a part of your watching that group is: a row covers all your tastes, in proportion.
fn varied<'s, 'a>(from: &[&'s Scored<'a>], n: usize, share: &[f64]) -> Vec<&'s Scored<'a>> {
    let mut left: Vec<(&Scored, f64)> = from.iter().map(|s| (*s, 0.0)).collect();
    let mut taken = vec![0.0; share.len()];
    let mut out: Vec<&Scored> = Vec::new();
    while out.len() < n && !left.is_empty() {
        let worth = |(s, near): &(&Scored, f64)| {
            let over = s.group.map_or(0.0, |g| ((taken[g] + 1.0) / (out.len() as f64 + 1.0) - share[g]).max(0.0));
            s.score - near - 0.6 * over
        };
        let best = (0..left.len()).max_by(|a, b| worth(&left[*a]).total_cmp(&worth(&left[*b])).then(b.cmp(a))).unwrap_or(0);
        let (s, _) = left.remove(best);
        for (o, near) in left.iter_mut() {
            *near = near.max(0.2 * dot(&o.vector, &s.vector));
        }
        if let Some(g) = s.group {
            taken[g] += 1.0;
        }
        out.push(s);
    }
    out
}

fn for_you_rows(scored: &[Scored], found: &[Found], taste: &Taste, day: &str) -> Vec<Row> {
    let recs: Vec<&Scored> = scored.iter().filter(|s| !s.c.trending).collect();

    // Wildcards: a bit outside your usual (the less alike half, past the best 20), and trending titles in genres you
    // watch most, in the day's random order.
    let mut genres: BTreeMap<i64, f64> = BTreeMap::new();
    for f in found.iter().filter(|f| f.seed.weight > 0.0) {
        for g in list(&f.d["genres"]) {
            plain_genres(g["id"].as_i64().unwrap_or(0)).into_iter().for_each(|g| *genres.entry(g).or_insert(0.0) += f.seed.weight);
        }
    }
    let mut genres: Vec<(i64, f64)> = genres.into_iter().collect();
    genres.sort_by(|a, b| by_desc(a.1, b.1));
    let top_genres: HashSet<i64> = genres.into_iter().take(6).map(|g| g.0).collect();
    let mut likes: Vec<f64> = recs.iter().map(|s| s.like).collect();
    likes.sort_by(f64::total_cmp);
    let median = likes.get(likes.len() / 2).copied().unwrap_or(0.0);
    let mut wild: Vec<&Scored> = recs.iter().skip(20).filter(|s| s.like < median).copied().collect();
    wild.extend(scored.iter().filter(|s| {
        s.c.trending && list(&s.d["genres"]).iter().any(|g| plain_genres(g["id"].as_i64().unwrap_or(0)).iter().any(|g| top_genres.contains(g)))
    }));
    wild.sort_by(|a, b| daily(day, &format!("w{}", a.imdb)).total_cmp(&daily(day, &format!("w{}", b.imdb))));

    let mut shown: HashSet<&str> = HashSet::new();
    let weights: Vec<f64> = taste.groups.iter().map(|g| g.members.iter().map(|i| found[*i].seed.weight).sum()).collect();
    let all: f64 = weights.iter().sum::<f64>().max(1e-9);
    let share: Vec<f64> = weights.iter().map(|w| w / all).collect();
    let mut top = varied(&recs, 20, &share);
    for (n, at) in [5, 12].into_iter().enumerate() {
        if let Some(w) = wild.get(n).filter(|w| top.len() > at && !top.iter().any(|t| t.imdb == w.imdb)) {
            top.insert(at, w);
        }
    }
    top.truncate(20);
    top.iter().for_each(|s| {
        shown.insert(s.imdb);
    });

    let mut rows: Vec<Row> = Vec::new();
    let row = |id: String, title: &str, items: &[&Scored]| Row { id, title: title.into(), items: items.iter().map(|s| to_pick(s.d, s.c.kind, s.imdb)).collect() };
    if top.len() >= 4 {
        rows.push(row("top".into(), "Top picks for you", &top));
    }
    // A row for each group of yours, and in between one for each thing that keeps coming back in all of them.
    let mut group_rows: Vec<Row> = Vec::new();
    let mut titles: Vec<String> = Vec::new();
    for (i, g) in taste.groups.iter().enumerate() {
        let items: Vec<&Scored> = recs.iter().filter(|s| s.group == Some(i) && !shown.contains(s.imdb)).take(15).copied().collect();
        if items.len() >= 4 && group_rows.len() < 5 {
            items.iter().for_each(|s| {
                shown.insert(s.imdb);
            });
            titles.push(g.title.to_lowercase());
            group_rows.push(row(format!("group-{i}"), &g.title, &items));
        }
    }
    let mut trait_rows: Vec<Row> = Vec::new();
    for (i, t) in taste.traits.iter().enumerate() {
        let title = self::shown(&t.name);
        if titles.iter().any(|x| x.contains(&title.to_lowercase())) {
            continue;
        }
        let items: Vec<&Scored> = recs.iter().filter(|s| s.c.traits.contains(&i) && !shown.contains(s.imdb)).take(15).copied().collect();
        if items.len() >= 4 && trait_rows.len() < 3 {
            items.iter().for_each(|s| {
                shown.insert(s.imdb);
            });
            trait_rows.push(row(format!("trait-{}", t.id), &title, &items));
        }
    }
    let (mut g, mut t) = (group_rows.into_iter(), trait_rows.into_iter());
    loop {
        let before = rows.len();
        rows.extend(g.by_ref().take(2));
        rows.extend(t.next());
        if rows.len() == before {
            break;
        }
    }
    let different: Vec<&Scored> = wild.iter().skip(2).filter(|s| !shown.contains(s.imdb)).take(12).copied().collect();
    if different.len() >= 4 {
        different.iter().for_each(|s| {
            shown.insert(s.imdb);
        });
        rows.push(row("different".into(), "Something different", &different));
    }
    let more: Vec<&Scored> = recs.iter().filter(|s| !shown.contains(s.imdb)).take(20).copied().collect();
    if more.len() >= 4 {
        rows.push(row("more".into(), "More you might like", &more));
    }
    rows
}

// ---------------------------------------------------------------- 6. More like this

fn next_more(a: &NextArgs) -> Step {
    let ans = &a.answers;
    let find = find_path(&a.imdb);
    if !a.imdb.starts_with("tt") {
        return Step::default();
    }
    if let Some(s) = missing(vec![(find.clone(), false)], ans) {
        return s;
    }
    let Some((kind, id)) = found_id(&ans[&find], if a.kind == "movie" { "movie" } else { "tv" }) else { return Step::default() };
    let path = full_path(kind, id);
    if let Some(s) = missing(vec![(path.clone(), false)], ans) {
        return s;
    }
    let d = &ans[&path];
    if !d.is_object() {
        return Step::default();
    }

    // Beside TMDB's own lists: the same kind of title with its keywords, and the other kind (shows for a movie).
    let words: Vec<i64> = list(&d["keywords"]).iter().filter(|k| telling(k["name"].as_str().unwrap_or(""))).filter_map(|k| k["id"].as_i64()).take(8).collect();
    let genre = list(&d["genres"]).first().map(|g| text(&g["id"]));
    let other = if kind == "tv" { "movie" } else { "tv" };
    let mut searches: Vec<(&'static str, String, f64)> = Vec::new();
    if !words.is_empty() {
        searches.push((kind, discover_path(kind, genre.as_deref(), &words, ""), 0.6));
        searches.push((other, discover_path(other, None, &words, ""), 0.5));
    }
    if let Some(m) = list(&d["makers"]).first().filter(|_| kind == "movie") {
        searches.push((kind, format!("/discover/movie?include_adult=false&with_crew={}&vote_count.gte=60&sort_by=vote_count.desc", text(&m["id"])), 0.4));
    }
    if let Some(s) = missing(searches.iter().map(|s| (s.1.clone(), false)).collect(), ans) {
        return s;
    }
    let mut cands = Cands { list: Vec::new(), at: HashMap::new(), skip: HashSet::from([(kind, id)]) };
    cands.add(kind, &d["recommendations"], 1.0, None);
    cands.add(kind, &d["similar"], 0.5, None);
    for (k, p, w) in &searches {
        cands.add(k, ans.get(p).unwrap_or(&Value::Null), *w, None);
    }
    let mut ranked: Vec<&Cand> = cands.list.iter().collect();
    ranked.sort_by(|x, y| by_desc(x.pull, y.pull));
    // Some of the other kind get in even when TMDB's lists are full.
    let (same, across): (Vec<&Cand>, Vec<&Cand>) = ranked.into_iter().partition(|c| c.kind == kind);
    let across: Vec<&Cand> = across.into_iter().take(8).collect();
    let ranked: Vec<&Cand> = same.into_iter().take(POOL_MORE - across.len()).chain(across).collect();
    if let Some(s) = missing(ranked.iter().map(|c| (light_path(c.kind, c.id), false)).collect(), ans) {
        return s;
    }

    let mut seen = a.seen.clone();
    seen.push(a.imdb.clone());
    let usable = usable(&ranked, ans, light_path, &seen);
    let own = features(d, kind);
    let feats: Vec<Vector> = usable.iter().map(|(c, d, _)| features(d, c.kind)).collect();
    let mut rarity = Rarity::default();
    std::iter::once(&own).chain(&feats).for_each(|f| rarity.note(f));
    let own = rarity.vector(&own);
    let mut scored: Vec<Scored> = usable
        .into_iter()
        .zip(&feats)
        .map(|((c, d, imdb), f)| {
            let vector = rarity.vector(f);
            Scored { c, d, imdb, like: dot(&own, &vector), vector, score: 0.0, group: None }
        })
        .collect();
    let max_like = scored.iter().map(|s| s.like).fold(1e-6, f64::max);
    let max_pull = scored.iter().map(|s| s.c.pull).fold(1e-6, f64::max);
    for s in scored.iter_mut() {
        s.like /= max_like;
        // Mostly this title, then a lean towards what you usually like.
        s.score = 0.5 * s.like + 0.25 * s.c.pull / max_pull + 0.15 * (3.0 * dot(&a.taste, &s.vector)).clamp(-1.0, 1.0) + 0.1 * quality(s.d);
    }
    scored.sort_by(|x, y| by_desc(x.score, y.score));
    let items: Vec<Pick> = scored.iter().take(20).map(|s| to_pick(s.d, s.c.kind, s.imdb)).collect();
    let rows = if items.len() >= 4 { vec![Row { id: "more".into(), title: "More like this".into(), items }] } else { Vec::new() };
    Step { rows, ..Default::default() }
}

// ---------------------------------------------------------------- 7. what the apps show

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pick {
    pub id: String,
    /// "movie" or "series"
    #[serde(rename = "type")]
    pub kind: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub poster: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub background: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub release_info: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub imdb_rating: Option<String>,
    pub genres: Vec<String>,
}

#[derive(Serialize)]
pub struct Row {
    pub id: String,
    pub title: String,
    pub items: Vec<Pick>,
}

fn year_of(d: &Value) -> Option<String> {
    let date = d["release_date"].as_str().or(d["first_air_date"].as_str()).unwrap_or("");
    let y: String = date.chars().take(4).collect();
    (!y.is_empty()).then_some(y)
}

fn to_pick(d: &Value, kind: &str, imdb: &str) -> Pick {
    let path = |k: &str, size: &str| d[k].as_str().filter(|p| !p.is_empty()).map(|p| format!("https://image.tmdb.org/t/p/{size}{p}"));
    let votes = d["vote_count"].as_f64().unwrap_or(0.0);
    Pick {
        id: imdb.into(),
        kind: if kind == "tv" { "series".into() } else { "movie".into() },
        name: d["title"].as_str().or(d["name"].as_str()).unwrap_or("").into(),
        poster: path("poster_path", "w342"),
        background: path("backdrop_path", "w1280"),
        description: d["overview"].as_str().filter(|o| !o.is_empty()).map(str::to_string),
        release_info: year_of(d),
        imdb_rating: d["vote_average"].as_f64().filter(|_| votes >= 20.0).map(|v| format!("{:.1}", v)),
        genres: list(&d["genres"]).iter().take(3).map(|g| text(&g["name"])).collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fnv_is_the_usual_one() {
        assert_eq!(fnv(""), 0x811c9dc5);
        assert_eq!(fnv("a"), 0xe40c292c);
    }

    #[test]
    fn iso_dates() {
        assert_eq!(parse_iso_ms("1970-01-01T00:00:00.000Z"), Some(0.0));
        assert_eq!(parse_iso_ms("2026-11-23T05:01:20.933Z"), Some(1795410080933.0));
        assert_eq!(parse_iso_ms("2026-11-23T07:01:20.933+02:00"), Some(1795410080933.0));
        assert_eq!(parse_iso_ms("nope"), None);
    }

    const NOW: f64 = 1_800_000_000_000.0;

    #[test]
    fn seed_weights() {
        let days = |n: f64| NOW - n * 864e5;
        let w = |w: Watched| seed_weight(&w, NOW);
        assert!((w(Watched { finished: true, last_ms: NOW, ..Default::default() }) - 1.0).abs() < 1e-9);
        assert!((w(Watched { finished: true, overall_ms: 36e6, last_ms: NOW, ..Default::default() }) - 1.6).abs() < 1e-9);
        assert!((w(Watched { finished: true, last_ms: days(120.0), ..Default::default() }) - 0.75).abs() < 1e-9);
        assert!((w(Watched { movie: true, finished: true, times: 2.0, last_ms: NOW, ..Default::default() }) - 1.3).abs() < 1e-9);
        assert_eq!(w(Watched::default()), 0.0);
        // Stopped a quarter in: still going this week, given up on after a month.
        let part = |ago: f64| Watched { movie: true, started: true, part: 0.25, last_ms: days(ago), ..Default::default() };
        assert!(w(part(3.0)) > 0.4 && w(part(30.0)) < 0.1);
    }

    #[test]
    fn stars() {
        for (stars, w) in [(5.0, 2.2), (4.5, 1.8), (2.5, -0.2), (0.5, -1.5)] {
            assert!((star_weight(stars) - w).abs() < 1e-9, "{stars}");
        }
        assert!((1..=9).all(|i| star_weight(i as f64 / 2.0) <= star_weight(i as f64 / 2.0 + 0.5)));
    }

    #[test]
    fn seeds_from_library() {
        let items = vec![
            json!({"_id":"tt1","type":"movie","name":"A","state":{"timesWatched":1,"lastWatched":"2027-01-15T08:00:00.000Z"}}),
            json!({"_id":"tt2","type":"series","name":"B","state":{"timeOffset":10,"duration":100}}),
            json!({"_id":"tt3","type":"movie","name":"C","removed":true,"temp":true,"state":{}}),
            json!({"_id":"tt4","type":"movie","name":"E","state":{}}),
            json!({"_id":"kitsu:1","type":"series","name":"D","state":{"timesWatched":3}}),
        ];
        let r = seeds(&items, &Value::Null, NOW);
        assert_eq!(r.seeds.iter().map(|s| s.imdb.as_str()).collect::<Vec<_>>(), ["tt1", "tt2", "tt4"]);
        assert_eq!(r.seeds[1].kind, "tv");
        assert_eq!(r.signature, "tt1,tt2,tt4|");
        assert_eq!(r.seen, ["tt1", "tt2", "tt4", "kitsu:1"]);
        assert_eq!(r.watched, ["tt1", "tt2", "kitsu:1"]);

        // Stars: a high rating beats watching, a low one becomes a negative seed at the end, a rating replaces the
        // library seed, and a rating taken back (0) counts for nothing.
        let rate = |stars: f64| json!({"type": "movie", "name": "x", "stars": stars, "at": NOW});
        let r = seeds(&items, &json!({"tt2": rate(1.0), "tt9": rate(4.5), "tt4": rate(0.0)}), NOW);
        assert_eq!(r.seeds.iter().map(|s| s.imdb.as_str()).collect::<Vec<_>>(), ["tt9", "tt1", "tt4", "tt2"]);
        assert_eq!(r.seeds[3].weight, -1.5);
        assert!(r.seen.contains(&"tt9".to_string()) && !r.watched.contains(&"tt4".to_string()));
    }

    // A small made-up TMDB: three kinds of titles, each with its own genres, keywords and lists.
    const CRIME: (&[i64], &[&str]) = (&[80, 53], &["serial killer", "detective", "murder investigation"]);
    const SPACE: (&[i64], &[&str]) = (&[878, 12], &["space travel", "time travel", "wormhole"]);
    const COMEDY: (&[i64], &[&str]) = (&[35], &["high school", "party", "stoner"]);

    fn of(id: i64) -> (&'static [i64], &'static [&'static str]) {
        [CRIME, SPACE, COMEDY][(id / 1000 - 1) as usize]
    }

    fn word_id(w: &str) -> u32 {
        fnv(w) % 100_000
    }

    /// Titles 1000+ are crime, 2000+ space, 3000+ comedy; x001 to x009 are the watched ones.
    fn tmdb(path: &str) -> Value {
        let results = |ids: Vec<i64>| Value::Array(ids.into_iter().map(|i| json!({"id": i})).collect());
        if let Some(rest) = path.strip_prefix("/find/tt") {
            let id: i64 = rest.split('?').next().unwrap().parse().unwrap();
            return json!({"movie_results": [{"id": id}], "tv_results": []});
        }
        if path == TRENDING {
            return json!({"results": [{"id": 3050, "media_type": "movie"}, {"id": 9, "media_type": "person"}]});
        }
        if path.starts_with("/discover/") {
            if path.starts_with("/discover/tv") {
                return json!({"results": []});
            }
            let base = [CRIME, SPACE, COMEDY].iter().position(|t| t.1.iter().any(|w| path.contains(&word_id(w).to_string())));
            return json!({"results": base.map(|b| results((40..50).map(|i| (b as i64 + 1) * 1000 + i).collect())).unwrap_or(json!([]))});
        }
        let id: i64 = path.split('/').nth(2).unwrap().split('?').next().unwrap().parse().unwrap();
        let (genres, words) = of(id);
        let base = id / 1000 * 1000;
        json!({
            "id": id, "title": format!("T{id}"), "release_date": "2014-05-01", "vote_count": 900, "vote_average": 7.4, "poster_path": "/p.jpg",
            "overview": "Someone goes somewhere", "original_language": "en",
            "genres": genres.iter().map(|g| json!({"id": g, "name": format!("G{g}")})).collect::<Vec<_>>(),
            "keywords": {"keywords": words.iter().map(|w| json!({"id": word_id(w), "name": w})).collect::<Vec<_>>()},
            "credits": {"cast": [{"id": id, "name": "x"}], "crew": [{"id": base, "name": "Dir", "job": "Director"}, {"id": 5, "job": "Writer"}]},
            "external_ids": {"imdb_id": format!("tt{id}")},
            "recommendations": {"results": results((10..30).map(|i| base + i).collect())}, "similar": {"results": []}
        })
    }

    fn run(mut a: NextArgs) -> (Step, Vec<usize>) {
        let mut rounds = Vec::new();
        loop {
            let s = next(&a);
            if s.fetch.is_empty() {
                return (s, rounds);
            }
            rounds.push(s.fetch.len());
            assert!(rounds.len() < 8, "never done");
            for f in s.fetch {
                let v = slim(&f.path, &tmdb(&f.path));
                a.answers.insert(f.path, v);
            }
        }
    }

    fn seed(id: i64, weight: f64) -> Seed {
        Seed { imdb: format!("tt{id}"), kind: "movie".into(), name: format!("T{id}"), weight }
    }

    fn for_you(seeds: Vec<Seed>) -> NextArgs {
        NextArgs { what: "forYou".into(), day: "2026-12-25".into(), seeds, seen: vec!["tt1012".into()], ..Default::default() }
    }

    fn crime(id: &str) -> bool {
        id.starts_with("tt1")
    }

    #[test]
    fn groups_make_rows() {
        let (s, rounds) = run(for_you(vec![seed(1001, 1.0), seed(2001, 1.0), seed(1002, 0.9), seed(2002, 0.8), seed(1003, 0.8), seed(3001, 0.3)]));
        assert_eq!(rounds.len(), 4);
        assert_eq!(rounds[0], 6);
        assert!(rounds[3] <= POOL + POOL_EACH * 10 + POOL_WILD);
        assert_eq!(s.rows[0].id, "top");
        assert_eq!(s.rows[0].items.len(), 20);
        // Both strong tastes are in the top row, not only the strongest one.
        let n = s.rows[0].items.iter().filter(|p| crime(&p.id)).count();
        assert!((5..=15).contains(&n), "{n} crime of 20");
        let titles: Vec<&str> = s.rows.iter().map(|r| r.title.as_str()).collect();
        let group = s.rows.iter().find(|r| r.title.contains("Detective")).unwrap_or_else(|| panic!("{titles:?}"));
        assert!(group.items.iter().all(|p| crime(&p.id)));
        assert!(!titles.iter().any(|t| t.contains("Because")));
        // Nothing seen, nothing twice, nothing you already watched.
        let all: Vec<&str> = s.rows.iter().flat_map(|r| r.items.iter().map(|p| p.id.as_str())).collect();
        assert!(!all.contains(&"tt1012") && !all.contains(&"tt1001"));
        assert_eq!(all.iter().collect::<HashSet<_>>().len(), all.len());
        assert_eq!(s.rows[0].items[0].poster.as_deref(), Some("https://image.tmdb.org/t/p/w342/p.jpg"));
        assert!(!s.taste.is_empty());
    }

    #[test]
    fn same_day_same_picks() {
        let once = || serde_json::to_string(&run(for_you(vec![seed(1001, 1.0), seed(1002, 0.9), seed(2001, 1.0)])).0).unwrap();
        assert_eq!(once(), once());
    }

    #[test]
    fn disliked_titles_push_theirs_down() {
        let share = |w: f64| {
            let (s, _) = run(for_you(vec![seed(1001, 1.0), seed(2001, 1.0), seed(1002, w)]));
            s.rows[0].items.iter().take(10).filter(|p| crime(&p.id)).count()
        };
        assert!(share(-1.5) < share(1.0), "{} {}", share(-1.5), share(1.0));
    }

    #[test]
    fn one_title_watched_is_enough() {
        let (s, _) = run(for_you(vec![seed(1001, 1.0)]));
        assert!(s.rows[0].items.len() >= 15);
    }

    #[test]
    fn more_like_this() {
        let a = NextArgs { what: "more".into(), imdb: "tt2005".into(), kind: "movie".into(), seen: vec!["tt2010".into()], ..Default::default() };
        let (s, rounds) = run(a);
        assert_eq!(rounds[..2], [1, 1]);
        assert_eq!(s.rows.len(), 1);
        assert_eq!((s.rows[0].title.as_str(), s.rows[0].items.len()), ("More like this", 20));
        assert!(s.rows[0].items.iter().all(|p| p.id.starts_with("tt2") && p.id != "tt2010" && p.id != "tt2005"));
    }

    #[test]
    fn offline_ends_with_nothing() {
        for what in ["forYou", "more"] {
            let mut a = for_you(vec![seed(1001, 1.0)]);
            a.what = what.into();
            a.imdb = "tt1001".into();
            for f in next(&a).fetch {
                a.answers.insert(f.path, Value::Null);
            }
            let s = next(&a);
            assert!(s.fetch.is_empty() && s.rows.is_empty(), "{what}");
        }
        assert!(next(&NextArgs { what: "more".into(), imdb: "kitsu:1".into(), ..Default::default() }).fetch.is_empty());
    }
}
