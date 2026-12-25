//! For You: picks made from what you watch (DESIGN.md "For You"). The apps fetch from TMDB with the user's own key;
//! everything else is here, so all four apps pick the same titles.
//!
//! 1. `seeds`: the movies and shows you watched (finished counts more than started, long binges more, recent more
//!    than old) are the seeds.
//! 2. `plan`: candidates are TMDB's "recommendations" and "similar" lists for the seeds, scored by how many of your
//!    seeds point at them and how high; it says which titles' details to fetch.
//! 3. `rows`: every title becomes a 512-number vector from its genres, keywords, cast, director, language, decade and
//!    plot words (feature hashing, weighted by rarity). Your taste is the weighted sum of your seeds' vectors; a
//!    candidate close to it is more "you". Scores get a stable daily shake, and a few titles a bit outside your usual
//!    taste are mixed in.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

const DIM: usize = 512;
const MAX_SEEDS: usize = 12;
const POOL: usize = 60;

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
    /// Rated 4 or 5 stars: "Because you liked …" instead of "watched".
    #[serde(default, skip_serializing_if = "is_false")]
    pub liked: bool,
}

fn is_false(b: &bool) -> bool {
    !*b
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

/// Finished = 1, started = 0.45, only in the Library = 0.3; up to +0.6 for 10 hours or more of watching; then faded
/// by age (half after 60 days, never under 35 %).
pub fn seed_weight(finished: bool, started: bool, in_library: bool, overall_ms: f64, last_ms: f64, now: f64) -> f64 {
    let mut base = if finished { 1.0 } else if started { 0.45 } else if in_library { 0.3 } else { 0.0 };
    if base <= 0.0 {
        return 0.0;
    }
    base += (overall_ms / 36e6).min(1.0) * 0.6;
    let days = if last_ms > 0.0 { ((now - last_ms) / 864e5).max(0.0) } else { 365.0 };
    base * (0.35 + 0.65 * 0.5f64.powf(days / 60.0))
}

#[derive(Serialize)]
pub struct SeedsResult {
    pub seeds: Vec<Seed>,
    /// Changes when the strongest seeds change: the picks are rebuilt then.
    pub signature: String,
    /// Titles watched or in the Library: never picked.
    pub seen: Vec<String>,
}

/// A star rating (iPhone): `date` in milliseconds.
#[derive(Clone, Debug, Deserialize, Default)]
#[serde(default)]
pub struct Rating {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub name: String,
    pub stars: i64,
    pub date: f64,
}

/// Seeds from library items (the engine's `library` and `library_recent` items, in that order; a later copy of the
/// same id replaces the earlier one's data but keeps its place) and star ratings, which count most: 5 = 2.2,
/// 4 = 1.4, 3 = 0.5 (faded by age like watching), 1-2 = -1.5 (pushes similar titles down). A rating replaces the
/// library seed of the same title. The 12 strongest seeds, then up to 4 negative ones. `now` in milliseconds.
pub fn seeds(items: &[Value], ratings: &[Rating], now: f64) -> SeedsResult {
    struct Entry {
        id: String,
        kind: String,
        name: String,
        last: f64,
        overall: f64,
        finished: bool,
        started: bool,
        in_library: bool,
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
            last,
            overall,
            finished: num(&st["timesWatched"]) > 0.0 || st["flaggedWatched"].as_f64() == Some(1.0) || (duration > 0.0 && offset / duration > 0.9),
            started: offset > 0.0 || overall > 0.0,
            in_library: !truthy(&it["removed"]) && !truthy(&it["temp"]),
        };
        if !by.contains_key(&id) {
            order.push(id.clone());
        }
        by.insert(id, e);
    }
    let entries: Vec<&Entry> = order.iter().map(|id| &by[id]).collect();
    let mut seen: Vec<String> = entries.iter().filter(|e| e.last > 0.0 || e.in_library).map(|e| e.id.clone()).collect();
    let mut seeds: Vec<Seed> = entries
        .iter()
        .filter(|e| e.id.starts_with("tt") && (e.kind == "movie" || e.kind == "series"))
        .map(|e| Seed {
            imdb: e.id.clone(),
            kind: if e.kind == "movie" { "movie".into() } else { "tv".into() },
            name: e.name.clone(),
            weight: seed_weight(e.finished, e.started, e.in_library, e.overall, e.last, now),
            liked: false,
        })
        .filter(|s| s.weight > 0.0)
        .collect();
    for r in ratings.iter().filter(|r| r.id.starts_with("tt")) {
        if !seen.contains(&r.id) {
            seen.push(r.id.clone());
        }
        let base = match r.stars {
            s if s >= 5 => 2.2,
            4 => 1.4,
            3 => 0.5,
            _ => -1.5,
        };
        let days = ((now - r.date) / 864e5).max(0.0);
        let weight = if base > 0.0 { base * (0.35 + 0.65 * 0.5f64.powf(days / 60.0)) } else { base };
        let seed = Seed { imdb: r.id.clone(), kind: if r.kind == "movie" { "movie".into() } else { "tv".into() }, name: r.name.clone(), weight, liked: r.stars >= 4 };
        match seeds.iter_mut().find(|s| s.imdb == r.id) {
            Some(s) => *s = seed,
            None => seeds.push(seed),
        }
    }
    let negative: Vec<Seed> = seeds.iter().filter(|s| s.weight < 0.0).take(4).cloned().collect();
    seeds.retain(|s| s.weight > 0.0);
    seeds.sort_by(|a, b| b.weight.partial_cmp(&a.weight).unwrap_or(std::cmp::Ordering::Equal));
    seeds.truncate(MAX_SEEDS);
    let signature = seeds.iter().take(6).map(|s| s.imdb.as_str()).collect::<Vec<_>>().join(",");
    seeds.extend(negative);
    SeedsResult { seeds, signature, seen }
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

// ---------------------------------------------------------------- 2. plan

/// A seed found on TMDB: `key` is "movie:603", `d` its details with keywords, credits, recommendations and similar.
#[derive(Deserialize)]
pub struct SeedFound {
    pub seed: Seed,
    pub key: String,
    pub d: Value,
}

#[derive(Clone, Serialize)]
pub struct Fetch {
    pub kind: String,
    pub id: i64,
}

struct Cand<'a> {
    key: String,
    kind: String,
    id: i64,
    cf: f64,
    best: Option<&'a Seed>,
    best_cf: f64,
    seeds: HashSet<&'a str>,
    trending: bool,
}

fn list<'a>(v: &'a Value) -> &'a [Value] {
    v.as_array().map(Vec::as_slice).unwrap_or(&[])
}

/// Candidates, in the order they were first met (ties in later sorts keep that order).
fn candidates<'a>(found: &'a [SeedFound], trending: &[Value]) -> Vec<Cand<'a>> {
    let seed_keys: HashSet<&str> = found.iter().map(|s| s.key.as_str()).collect();
    let mut out: Vec<Cand> = Vec::new();
    let mut at: HashMap<String, usize> = HashMap::new();
    for s in found {
        for (l, factor) in [(&s.d["recommendations"]["results"], 1.0), (&s.d["similar"]["results"], 0.6)] {
            for (rank, r) in list(l).iter().take(20).enumerate() {
                let Some(id) = r["id"].as_i64().filter(|_| r["id"].is_number()) else { continue };
                let key = format!("{}:{}", s.seed.kind, id);
                if seed_keys.contains(key.as_str()) {
                    continue;
                }
                let i = *at.entry(key.clone()).or_insert_with(|| {
                    out.push(Cand { key: key.clone(), kind: s.seed.kind.clone(), id, cf: 0.0, best: None, best_cf: 0.0, seeds: HashSet::new(), trending: false });
                    out.len() - 1
                });
                let c = &mut out[i];
                // Titles rated low push theirs down, half as hard.
                let add = s.seed.weight * factor * (1.0 - rank as f64 / 25.0) * if s.seed.weight < 0.0 { 0.5 } else { 1.0 };
                c.cf += add;
                if s.seed.weight > 0.0 {
                    c.seeds.insert(&s.seed.imdb);
                }
                if add > c.best_cf {
                    c.best_cf = add;
                    c.best = Some(&s.seed);
                }
            }
        }
    }
    for r in trending.iter().take(20) {
        let kind = match r["media_type"].as_str() {
            Some("tv") => "tv",
            Some("movie") => "movie",
            _ => continue,
        };
        let Some(id) = r["id"].as_i64() else { continue };
        let key = format!("{kind}:{id}");
        if seed_keys.contains(key.as_str()) || at.contains_key(&key) {
            continue;
        }
        at.insert(key.clone(), out.len());
        out.push(Cand { key, kind: kind.into(), id, cf: 0.0, best: None, best_cf: 0.0, seeds: HashSet::new(), trending: true });
    }
    out
}

/// The best candidates by seed score, then six trending titles in the day's order.
fn to_fetch<'c, 'a>(cands: &'c [Cand<'a>], day: &str) -> Vec<&'c Cand<'a>> {
    let mut ranked: Vec<&Cand> = cands.iter().filter(|c| c.cf > 0.0).collect();
    ranked.sort_by(|a, b| b.cf.partial_cmp(&a.cf).unwrap_or(std::cmp::Ordering::Equal));
    ranked.truncate(POOL);
    let mut wild: Vec<&Cand> = cands.iter().filter(|c| c.trending).collect();
    wild.sort_by(|a, b| daily(day, &a.key).partial_cmp(&daily(day, &b.key)).unwrap());
    wild.truncate(6);
    ranked.into_iter().chain(wild).collect()
}

/// Which titles' details (with keywords, credits, external_ids) to fetch next, in this order.
pub fn plan(found: &[SeedFound], trending: &[Value], day: &str) -> Vec<Fetch> {
    let cands = candidates(found, trending);
    to_fetch(&cands, day).into_iter().map(|c| Fetch { kind: c.kind.clone(), id: c.id }).collect()
}

// ---------------------------------------------------------------- 3. rows

fn stop_words() -> HashSet<&'static str> {
    STOP.split(' ').collect()
}

/// The features of one title (TMDB details with keywords and credits), each with its weight.
pub fn features(d: &Value, kind: &str) -> Vec<(String, f64)> {
    let mut f: Vec<(String, f64)> = Vec::new();
    let add = |f: &mut Vec<(String, f64)>, k: String, w: f64| match f.iter_mut().find(|(x, _)| *x == k) {
        Some(e) => e.1 = e.1.max(w),
        None => f.push((k, w)),
    };
    for g in list(&d["genres"]) {
        add(&mut f, format!("g{}", text(&g["id"])), 1.0);
    }
    let kw = if d["keywords"]["keywords"].is_array() { &d["keywords"]["keywords"] } else { &d["keywords"]["results"] };
    for k in list(kw).iter().take(20) {
        add(&mut f, format!("k{}", text(&k["id"])), 1.2);
    }
    for c in list(&d["credits"]["cast"]).iter().take(6) {
        add(&mut f, format!("c{}", text(&c["id"])), 0.5);
    }
    for c in list(&d["credits"]["crew"]).iter().filter(|c| c["job"] == "Director").take(2) {
        add(&mut f, format!("d{}", text(&c["id"])), 0.9);
    }
    for c in list(&d["created_by"]).iter().take(2) {
        add(&mut f, format!("d{}", text(&c["id"])), 0.9);
    }
    if let Some(l) = d["original_language"].as_str().filter(|l| !l.is_empty()) {
        add(&mut f, format!("l{l}"), 0.4);
    }
    let date = d["release_date"].as_str().or(d["first_air_date"].as_str()).unwrap_or("");
    let digits: String = date.chars().take(4).take_while(|c| c.is_ascii_digit()).collect();
    if let Ok(year) = digits.parse::<i64>() {
        if year > 1800 {
            add(&mut f, format!("y{}", year / 10), 0.3);
        }
    }
    add(&mut f, format!("t{kind}"), 0.3);
    let stop = stop_words();
    let mut words = 0;
    let overview = d["overview"].as_str().unwrap_or("").to_lowercase();
    for w in overview.split(|c: char| !(c.is_ascii_lowercase() || c.is_ascii_digit())) {
        let key = format!("w{w}");
        if w.len() < 4 || stop.contains(w) || words >= 40 || f.iter().any(|(k, _)| *k == key) {
            continue;
        }
        add(&mut f, key, 0.35);
        words += 1;
    }
    f
}

/// Feature hashing into DIM numbers, each feature weighted by how rare it is among the titles looked at (IDF).
fn embed(f: &[(String, f64)], df: &HashMap<String, f64>, n: f64) -> Vec<f64> {
    let mut v = vec![0.0; DIM];
    for (k, w) in f {
        let h = fnv(k);
        let idf = (1.0 + n / df.get(k).copied().unwrap_or(1.0)).ln();
        v[h as usize % DIM] += if h & 0x8000_0000 != 0 { -1.0 } else { 1.0 } * w * idf;
    }
    let norm = v.iter().map(|x| x * x).sum::<f64>().sqrt();
    if norm > 0.0 {
        v.iter_mut().for_each(|x| *x /= norm);
    }
    v
}

fn dot(a: &[f64], b: &[f64]) -> f64 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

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
    pub reason: String,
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

pub(crate) fn to_pick(d: &Value, kind: &str, imdb: &str, reason: String) -> Pick {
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
        reason,
    }
}

fn because(s: &Seed) -> String {
    format!("Because you {} {}", if s.liked { "liked" } else { "watched" }, s.name)
}

/// The For You rows: `details` are the fetched details for `plan`'s list (null where a fetch failed), `seen` the
/// titles never to pick.
pub fn rows(found: &[SeedFound], trending: &[Value], day: &str, seen: &[String], details: &[Value]) -> Vec<Row> {
    let cands = candidates(found, trending);
    let fetch = to_fetch(&cands, day);
    let seen: HashSet<&str> = seen.iter().map(String::as_str).collect();

    // Embeddings for seeds and candidates.
    let mut df: HashMap<String, f64> = HashMap::new();
    let mut note = |f: Vec<(String, f64)>| {
        for (k, _) in &f {
            *df.entry(k.clone()).or_insert(0.0) += 1.0;
        }
        f
    };
    let seed_feats: Vec<_> = found.iter().map(|s| note(features(&s.d, &s.seed.kind))).collect();
    let cand_feats: Vec<Option<Vec<(String, f64)>>> = fetch
        .iter()
        .enumerate()
        .map(|(i, c)| details.get(i).filter(|d| d.is_object()).map(|d| note(features(d, &c.kind))))
        .collect();
    let n = (seed_feats.len() + cand_feats.iter().flatten().count()) as f64;
    let mut taste = vec![0.0; DIM];
    for (s, f) in found.iter().zip(&seed_feats) {
        let v = embed(f, &df, n);
        taste.iter_mut().zip(&v).for_each(|(t, x)| *t += s.seed.weight * x);
    }
    let tn = taste.iter().map(|x| x * x).sum::<f64>().sqrt();
    let tn = if tn > 0.0 { tn } else { 1.0 };
    taste.iter_mut().for_each(|x| *x /= tn);

    struct Scored<'c, 'a> {
        c: &'c Cand<'a>,
        d: &'c Value,
        imdb: String,
        sim: f64,
        score: f64,
    }
    let mut scored: Vec<Scored> = Vec::new();
    let mut used: HashSet<String> = HashSet::new();
    for (i, c) in fetch.iter().enumerate() {
        let Some(d) = details.get(i).filter(|d| d.is_object()) else { continue };
        let imdb = d["external_ids"]["imdb_id"].as_str().or(d["imdb_id"].as_str());
        let Some(imdb) = imdb.filter(|x| x.starts_with("tt")) else { continue };
        if seen.contains(imdb) || used.contains(imdb) || d["adult"] == true {
            continue;
        }
        used.insert(imdb.to_string());
        let sim = cand_feats[i].as_ref().map(|f| dot(&taste, &embed(f, &df, n))).unwrap_or(0.0);
        scored.push(Scored { c, d, imdb: imdb.into(), sim, score: 0.0 });
    }
    let max_cf = scored.iter().map(|s| s.c.cf).fold(1e-6, f64::max);
    let max_sim = scored.iter().map(|s| s.sim).fold(1e-6, f64::max);
    for s in scored.iter_mut() {
        let votes = s.d["vote_count"].as_f64().unwrap_or(0.0);
        let quality = if votes >= 50.0 { s.d["vote_average"].as_f64().unwrap_or(0.0) / 10.0 } else { 0.5 };
        let base = 0.45 * (s.c.cf / max_cf) + 0.45 * (s.sim.max(0.0) / max_sim) + 0.1 * quality;
        s.score = base * (0.85 + 0.3 * daily(day, &s.imdb));
    }

    let reason_of = |s: &Scored| match (s.c.best, s.c.trending) {
        (Some(b), _) => because(b),
        (None, true) => "Trending this week".to_string(),
        _ => "Something a bit different".to_string(),
    };
    let wild_reason = |s: &Scored| if s.c.trending { "Trending this week".to_string() } else { "Something a bit different".to_string() };
    let by_score = |a: &&Scored, b: &&Scored| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal);
    let mut recs: Vec<&Scored> = scored.iter().filter(|s| !s.c.trending).collect();
    recs.sort_by(by_score);

    // Wildcards: recommended by your seeds but less like your usual (lower half by closeness), plus trending titles
    // that share a genre with your top genres, in the day's random order.
    let mut sims: Vec<f64> = recs.iter().map(|s| s.sim).collect();
    sims.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let median = sims.get(sims.len() / 2).copied().unwrap_or(0.0);
    let mut gw: Vec<(String, f64)> = Vec::new();
    for s in found.iter().filter(|s| s.seed.weight > 0.0) {
        for g in list(&s.d["genres"]) {
            let id = text(&g["id"]);
            match gw.iter_mut().find(|(k, _)| *k == id) {
                Some(e) => e.1 += s.seed.weight,
                None => gw.push((id, s.seed.weight)),
            }
        }
    }
    gw.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    let top_genres: HashSet<String> = gw.into_iter().take(6).map(|(g, _)| g).collect();
    let day_order = |a: &&Scored, b: &&Scored| daily(day, &format!("w{}", a.imdb)).partial_cmp(&daily(day, &format!("w{}", b.imdb))).unwrap();
    let mut wild_rec: Vec<&Scored> = recs.iter().skip(20).filter(|s| s.sim < median).copied().collect();
    wild_rec.sort_by(day_order);
    let mut wild_tr: Vec<&Scored> = scored
        .iter()
        .filter(|s| s.c.trending && list(&s.d["genres"]).iter().any(|g| top_genres.contains(&text(&g["id"]))))
        .collect();
    wild_tr.sort_by(day_order);
    let mut wild: Vec<&Scored> = Vec::new();
    let mut i = 0;
    while wild.len() < 12 && (i < wild_rec.len() || i < wild_tr.len()) {
        if i < wild_rec.len() {
            wild.push(wild_rec[i]);
        }
        if i < wild_tr.len() {
            wild.push(wild_tr[i]);
        }
        i += 1;
    }

    let mut rows: Vec<Row> = Vec::new();
    let mut shown: HashSet<String> = HashSet::new();
    let same = |a: &Scored, b: &Scored| std::ptr::eq(a, b);
    // Top picks: the best 20 of the day, with two wildcards slipped in (6th and 13th).
    let mut top: Vec<&Scored> = recs.iter().take(20).copied().collect();
    let slip: Vec<&Scored> = wild.iter().take(2).copied().collect();
    if let Some(w) = slip.first() {
        if top.len() >= 6 {
            top.insert(5, w);
        }
    }
    if let Some(w) = slip.get(1) {
        if top.len() >= 13 {
            top.insert(12, w);
        }
    }
    let top_items: Vec<Pick> = top
        .iter()
        .take(20)
        .map(|s| {
            shown.insert(s.imdb.clone());
            let reason = if slip.iter().any(|w| same(w, s)) { wild_reason(s) } else { reason_of(s) };
            to_pick(s.d, &s.c.kind, &s.imdb, reason)
        })
        .collect();
    if top_items.len() >= 4 {
        rows.push(Row { id: "top".into(), title: "Top picks for you".into(), items: top_items });
    }

    // "Because you watched …" for your three strongest seeds.
    for f in found.iter().filter(|s| s.seed.weight > 0.0).take(3) {
        let items: Vec<&Scored> =
            recs.iter().filter(|s| !shown.contains(&s.imdb) && s.c.seeds.contains(f.seed.imdb.as_str())).take(15).copied().collect();
        if items.len() < 4 {
            continue;
        }
        let title = because(&f.seed);
        let picks = items
            .iter()
            .map(|s| {
                shown.insert(s.imdb.clone());
                to_pick(s.d, &s.c.kind, &s.imdb, title.clone())
            })
            .collect();
        rows.push(Row { id: format!("because-{}", f.seed.imdb), title, items: picks });
    }

    let different: Vec<&Scored> = wild.iter().skip(2).filter(|s| !shown.contains(&s.imdb)).take(10).copied().collect();
    if different.len() >= 4 {
        let picks = different
            .iter()
            .map(|s| {
                shown.insert(s.imdb.clone());
                to_pick(s.d, &s.c.kind, &s.imdb, wild_reason(s))
            })
            .collect();
        rows.push(Row { id: "different".into(), title: "Something different".into(), items: picks });
    }

    // The rest of the good ones.
    let more: Vec<&Scored> = recs.iter().filter(|s| !shown.contains(&s.imdb)).take(20).copied().collect();
    if more.len() >= 4 {
        let picks = more.iter().map(|s| to_pick(s.d, &s.c.kind, &s.imdb, reason_of(s))).collect();
        rows.push(Row { id: "more".into(), title: "More you might like".into(), items: picks });
    }
    rows
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn fnv_matches_the_apps() {
        // Same as Math.imul-based fnv in forYouData.ts.
        assert_eq!(fnv(""), 0x811c9dc5);
        assert_eq!(fnv("a"), 0xe40c292c);
        assert_eq!(fnv("é"), fnv("\u{e9}"));
    }

    #[test]
    fn iso_dates() {
        assert_eq!(parse_iso_ms("1970-01-01T00:00:00.000Z"), Some(0.0));
        assert_eq!(parse_iso_ms("2026-11-23T05:01:20.933Z"), Some(1795410080933.0));
        assert_eq!(parse_iso_ms("2026-11-23T07:01:20.933+02:00"), Some(1795410080933.0));
        assert_eq!(parse_iso_ms("nope"), None);
    }

    #[test]
    fn seed_weights() {
        let now = 1_800_000_000_000.0;
        assert!((seed_weight(true, true, true, 0.0, now, now) - 1.0).abs() < 1e-9);
        assert!((seed_weight(true, true, true, 36e6, now, now) - 1.6).abs() < 1e-9);
        assert!((seed_weight(false, true, false, 0.0, now - 60.0 * 864e5, now) - 0.45 * 0.675).abs() < 1e-9);
        assert_eq!(seed_weight(false, false, false, 0.0, now, now), 0.0);
    }

    #[test]
    fn seeds_from_library() {
        let now = 1_800_000_000_000.0;
        let items = vec![
            json!({"_id":"tt1","type":"movie","name":"A","state":{"timesWatched":1,"lastWatched":"2027-01-15T08:00:00.000Z"}}),
            json!({"_id":"tt2","type":"series","name":"B","state":{"timeOffset":10,"duration":100}}),
            json!({"_id":"tt3","type":"movie","name":"C","removed":true,"temp":true,"state":{}}),
            json!({"_id":"kitsu:1","type":"series","name":"D","state":{"timesWatched":3}}),
        ];
        let r = seeds(&items, &[], now);
        assert_eq!(r.seeds.iter().map(|s| s.imdb.as_str()).collect::<Vec<_>>(), ["tt1", "tt2"]);
        assert_eq!(r.seeds[1].kind, "tv");
        assert_eq!(r.signature, "tt1,tt2");
        assert_eq!(r.seen, ["tt1", "tt2", "kitsu:1"]);

        // Stars: 5 beats watching, 1 star becomes a negative seed at the end, a rating replaces the library seed.
        let rate = |id: &str, stars: i64| Rating { id: id.into(), kind: "movie".into(), name: id.into(), stars, date: now };
        let r = seeds(&items, &[rate("tt2", 1), rate("tt9", 5)], now);
        assert_eq!(r.seeds.iter().map(|s| (s.imdb.as_str(), s.liked)).collect::<Vec<_>>(), [("tt9", true), ("tt1", false), ("tt2", false)]);
        assert_eq!(r.seeds[2].weight, -1.5);
        assert_eq!(r.signature, "tt9,tt1");
        assert!(r.seen.contains(&"tt9".to_string()));
    }

    fn detail(id: i64, imdb: &str, genres: &[i64], votes: f64) -> Value {
        json!({"id": id, "title": format!("T{id}"), "genres": genres.iter().map(|g| json!({"id": g, "name": format!("G{g}")})).collect::<Vec<_>>(),
               "overview": "A detective hunts a killer across the city", "release_date": "2019-05-01", "vote_count": votes, "vote_average": 7.5,
               "external_ids": {"imdb_id": imdb}, "poster_path": "/p.jpg"})
    }

    #[test]
    fn rows_end_to_end() {
        let recs: Vec<Value> = (100..130).map(|i| json!({"id": i})).collect();
        let mut d = detail(1, "tt1", &[18, 80], 100.0);
        d["recommendations"] = json!({"results": recs});
        d["similar"] = json!({"results": [{"id": 200}]});
        let found = vec![SeedFound { seed: Seed { imdb: "tt1".into(), kind: "movie".into(), name: "Seven".into(), weight: 1.0, liked: false }, key: "movie:1".into(), d }];
        let trending = vec![json!({"id": 300, "media_type": "tv"}), json!({"id": 1, "media_type": "movie"}), json!({"id": 301, "media_type": "person"})];
        let fetch = plan(&found, &trending, "2026-12-23");
        assert_eq!(fetch.len(), 21 + 1);
        assert_eq!((fetch[0].kind.as_str(), fetch[0].id), ("movie", 100));
        assert_eq!((fetch[21].kind.as_str(), fetch[21].id), ("tv", 300));
        let details: Vec<Value> = fetch
            .iter()
            .map(|f| if f.id == 105 { Value::Null } else { detail(f.id, &format!("tt{}", f.id), if f.id % 2 == 0 { &[18] } else { &[35] }, 80.0) })
            .collect();
        let r = rows(&found, &trending, "2026-12-23", &["tt101".into()], &details);
        assert_eq!(r[0].id, "top");
        assert_eq!(r[0].items.len(), 20);
        let all: Vec<&str> = r.iter().flat_map(|row| row.items.iter().map(|p| p.id.as_str())).collect();
        assert!(!all.contains(&"tt101") && !all.contains(&"tt105"));
        let unique: HashSet<&&str> = all.iter().collect();
        assert_eq!(unique.len(), all.len());
        assert_eq!(r[0].items[0].poster.as_deref(), Some("https://image.tmdb.org/t/p/w342/p.jpg"));
        assert_eq!(r[0].items[0].imdb_rating.as_deref(), Some("7.5"));
        // Same day, same picks.
        let again = rows(&found, &trending, "2026-12-23", &["tt101".into()], &details);
        assert_eq!(serde_json::to_string(&again).unwrap(), serde_json::to_string(&r).unwrap());
    }
}
