//! For You and "More like this": suggestions worked out on the device from the movie data file, with no server and no
//! account (DESIGN.md "For You").
//!
//! - `seeds`: your taste as up to 40 titles with weights. Stars count most; what you watched without rating it counts
//!   a little, more when you finished it.
//! - `for_you`: every title in the file is compared with everything you watched and rated, all together: liked titles
//!   pull, disliked ones push. Your titles are also grouped by likeness, so a small taste gets its share and its row.
//! - `more_like_this`: the titles nearest to one title.
//!
//! What a title is like is its vector in the file, made ahead of time from its description: near vectors, alike titles.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

const MAX_SEEDS: usize = 40;

/// FNV-1a, 32 bit, over the UTF-8 bytes.
pub fn fnv(s: &str) -> u32 {
    s.bytes().fold(0x811c9dc5u32, |h, b| (h ^ b as u32).wrapping_mul(0x01000193))
}

/// The same number in [0, 1) all day for a title, a new one tomorrow.
pub(crate) fn daily(day: &str, id: &str) -> f64 {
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

/// What one title says about your taste. Finished = 0.6, started = 0.25, given up on = 0.05, only in the Library = 0.2;
/// up to +0.4 for 10 hours or more of watching and +0.3 for a movie seen again; then faded by age (half after 120 days,
/// never under 50 %: old favorites still say who you are).
pub fn seed_weight(w: &Watched, now: f64) -> f64 {
    let days = if w.last_ms > 0.0 { ((now - w.last_ms) / 864e5).max(0.0) } else { 365.0 };
    let mut base = if w.finished {
        0.6
    } else if w.started {
        // Stopped early and not gone back to for three weeks.
        let early = if w.movie { w.part > 0.0 && w.part < 0.4 } else { w.overall_ms > 0.0 && w.overall_ms < 40.0 * 60e3 };
        if early && days > 21.0 { 0.05 } else { 0.25 }
    } else if w.in_library {
        0.2
    } else {
        return 0.0;
    };
    base += (w.overall_ms / 36e6).min(1.0) * 0.4;
    if w.movie && w.times >= 2.0 {
        base += 0.3;
    }
    base * age_fade(days)
}

fn age_fade(days: f64) -> f64 {
    0.5 + 0.5 * 0.5f64.powf(days / 120.0)
}

/// How much a star rating counts, half stars included: 2.5 is neutral, 4 pulls some, 5 pulls hard, and below 2.5 it
/// pushes similar titles away, more the lower it goes.
fn star_weight(stars: f64) -> f64 {
    const AT: [(f64, f64); 6] = [(0.5, -1.6), (1.5, -0.9), (2.5, 0.0), (3.0, 0.35), (4.0, 1.0), (5.0, 2.2)];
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
/// faded by age like watching). A rating replaces the library seed of the same title. The 40 strongest seeds, then up to 10 negative ones. `now` in milliseconds.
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
    let mut negative: Vec<Seed> = seeds.iter().filter(|s| s.weight < 0.0).cloned().collect();
    negative.sort_by(|a, b| a.weight.total_cmp(&b.weight));
    negative.truncate(10);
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

// ---------------------------------------------------------------- 2. the titles there are

/// One title of the movie data file.
#[derive(Clone, Debug, Default)]
pub struct Info {
    pub imdb: String,
    pub series: bool,
    pub name: String,
    pub year: u32,
    /// Plain English names ("Crime").
    pub genres: Vec<String>,
    /// 0 to 1: how many people look it up.
    pub popularity: f32,
}

/// The movie data file, as far as suggestions need it: movies and shows with a vector each that says what they're
/// about, unit length times 127, the average title taken out.
pub trait Titles {
    fn len(&self) -> usize;
    fn find(&self, imdb: &str) -> Option<usize>;
    fn vector(&self, i: usize) -> &[i8];
    fn info(&self, i: usize) -> Info;
    /// The vector of a title of yours, to compare others with: unit length, without what only says where it's from.
    fn about(&self, i: usize) -> Vec<f32> {
        unit(self.vector(i))
    }
    /// Never suggested, unless it's the open title that is like that.
    fn explicit(&self, _i: usize) -> bool {
        false
    }
    fn popularity(&self, i: usize) -> f32 {
        self.info(i).popularity
    }
}

pub(crate) type Vector = Vec<f32>;

/// A stored vector as numbers, length 1.
pub(crate) fn unit(v: &[i8]) -> Vector {
    normal(v.iter().map(|x| *x as f32).collect())
}

fn normal(mut v: Vector) -> Vector {
    let length = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if length > 0.0 {
        v.iter_mut().for_each(|x| *x /= length);
    }
    v
}

pub(crate) fn dot(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

/// A question asked of every title in the file: whole numbers, which small processors go through several times faster.
pub(crate) struct Query(Vec<i16>);

impl Query {
    pub(crate) fn new(v: &[f32]) -> Query {
        Query(v.iter().map(|x| (x * 1024.0).round() as i16).collect())
    }

    /// The cosine with a stored vector.
    pub(crate) fn like(&self, v: &[i8]) -> f32 {
        let sum: i32 = self.0.iter().zip(v).map(|(a, b)| *a as i32 * *b as i32).sum();
        sum as f32 / (1024.0 * 127.0)
    }
}

/// Weighted sum of vectors, length 1.
fn blend<'a>(parts: impl Iterator<Item = (f64, &'a Vector)>) -> Vector {
    let mut out: Vector = Vec::new();
    for (w, v) in parts {
        out.resize(v.len(), 0.0);
        out.iter_mut().zip(v).for_each(|(o, x)| *o += w as f32 * x);
    }
    normal(out)
}

/// How far apart two titles are in who they are for, 0 to 1: a children's cartoon can be about the same things as a
/// horror movie and still be no pick for its viewers.
fn other_audience(a: &Info, b: &Info) -> f32 {
    let differ = |g: &str| (a.genres.iter().any(|x| x == g) != b.genres.iter().any(|x| x == g)) as u8 as f32;
    0.65 * differ("Family") + 0.35 * differ("Animation")
}

/// How little two titles have in common besides what they're about, 0 to 1. The vectors know where a title is from and
/// who made it, so a Korean thriller is near Korean romances: genres, and movie or show, tell them apart.
fn other_sort(a: &Info, b: &Info) -> f32 {
    let shared = a.genres.iter().filter(|g| b.genres.contains(g)).count() as f32;
    let genres = if a.genres.is_empty() || b.genres.is_empty() { 0.5 } else { 1.0 - shared / (a.genres.len().min(b.genres.len()).min(3) as f32) };
    0.4 * other_audience(a, b) + 0.35 * genres.max(0.0) + 0.15 * (a.series != b.series) as u8 as f32
}

fn by_desc(a: f32, b: f32) -> Ordering {
    b.total_cmp(&a)
}

// ---------------------------------------------------------------- 3. your taste

/// A title of yours that is in the file.
pub(crate) struct Mine {
    pub(crate) weight: f64,
    pub(crate) vector: Vector,
    pub(crate) info: Info,
}

/// Titles you liked that are alike.
pub(crate) struct Group {
    pub(crate) title: String,
    pub(crate) vector: Vector,
    /// How big a part of your watching it is, 0 to 1.
    pub(crate) share: f32,
}

pub(crate) struct Taste {
    pub(crate) mine: Vec<Mine>,
    pub(crate) groups: Vec<Group>,
    /// All of it in one: liked titles pull, disliked ones push.
    pub(crate) whole: Vector,
}

/// Your titles grouped by likeness: the two most alike groups are joined until none are clearly more alike than your
/// titles are on average.
fn grouped(mine: &[Mine]) -> Vec<Vec<usize>> {
    let liked: Vec<usize> = (0..mine.len()).filter(|i| mine[*i].weight > 0.0).collect();
    let sim: Vec<Vec<f32>> = mine.iter().map(|a| mine.iter().map(|b| dot(&a.vector, &b.vector)).collect()).collect();
    let pairs: Vec<f32> = liked.iter().enumerate().flat_map(|(n, i)| liked[n + 1..].iter().map(|j| sim[*i][*j]).collect::<Vec<_>>()).collect();
    let count = pairs.len().max(1) as f32;
    let mean = pairs.iter().sum::<f32>() / count;
    let spread = (pairs.iter().map(|x| (x - mean) * (x - mean)).sum::<f32>() / count).sqrt();
    let limit = (mean + 0.5 * spread).max(0.15);
    let mut groups: Vec<Vec<usize>> = liked.iter().map(|i| vec![*i]).collect();
    loop {
        let mut best: Option<(f32, usize, usize)> = None;
        for a in 0..groups.len() {
            for b in a + 1..groups.len() {
                if groups[a].len() + groups[b].len() > 10 {
                    continue;
                }
                let total: f32 = groups[a].iter().map(|i| groups[b].iter().map(|j| sim[*i][*j]).sum::<f32>()).sum();
                let s = total / (groups[a].len() * groups[b].len()) as f32;
                if s >= limit && best.map_or(true, |(x, _, _)| s > x) {
                    best = Some((s, a, b));
                }
            }
        }
        let Some((_, a, b)) = best else { return groups };
        let moved = groups.remove(b);
        groups[a].extend(moved);
    }
}

/// A row's name from what most of a group are: up to three genres, first the ones that set it apart from the rest of
/// what you watch. No title of yours is named: it's all of them together.
fn group_title(mine: &[Mine], members: &[usize], taken: &HashSet<String>) -> Option<String> {
    let has = |i: usize, g: &str| mine[i].info.genres.iter().any(|x| x == g);
    let mut names: Vec<&String> = members.iter().flat_map(|i| &mine[*i].info.genres).collect();
    names.sort();
    names.dedup();
    let mut genres: Vec<(&String, f64)> = names
        .into_iter()
        .map(|g| (g, members.iter().filter(|i| has(**i, g)).count()))
        .filter(|(_, n)| if members.len() > 2 { n * 3 > members.len() * 2 } else { *n == members.len() })
        .map(|(g, n)| {
            let everywhere = (0..mine.len()).filter(|i| mine[*i].weight > 0.0 && has(*i, g)).count().max(1);
            (g, n as f64 / members.len() as f64 * (1.0 + mine.len() as f64 / everywhere as f64).ln())
        })
        .collect();
    genres.sort_by(|a, b| b.1.total_cmp(&a.1));
    let shows = members.iter().filter(|i| mine[**i].info.series).count();
    let kind = if shows == members.len() { " shows" } else if shows == 0 { " movies" } else { "" };
    let names: Vec<&str> = genres.iter().take(3).map(|g| g.0.as_str()).collect();
    // Two genres say enough; the kind or a third one tells it from a row that has the same two.
    let two = names[..names.len().min(2)].join(" · ");
    if two.is_empty() {
        return None;
    }
    [two.clone(), two + kind, names.join(" · ")].into_iter().find(|t| !taken.contains(t))
}

pub(crate) fn taste(titles: &dyn Titles, seeds: &[Seed]) -> Taste {
    let mine: Vec<Mine> = seeds
        .iter()
        .filter_map(|s| titles.find(&s.imdb).map(|i| Mine { weight: s.weight, vector: titles.about(i), info: titles.info(i) }))
        .collect();
    let weight = |m: &[usize]| m.iter().map(|i| mine[*i].weight).sum::<f64>();
    let mut sets = grouped(&mine);
    sets.sort_by(|a, b| weight(b).total_cmp(&weight(a)));
    // The big ones; a title that stands alone is still a taste of its own.
    sets.truncate(10);
    let all: f64 = sets.iter().map(|m| weight(m)).sum::<f64>().max(1e-9);
    let mut taken = HashSet::new();
    let groups = sets
        .into_iter()
        .map(|members| {
            let title = if members.len() >= 2 { group_title(&mine, &members, &taken).unwrap_or_default() } else { String::new() };
            taken.insert(title.clone());
            Group { title, vector: blend(members.iter().map(|i| (mine[*i].weight, &mine[*i].vector))), share: (weight(&members) / all) as f32 }
        })
        .collect();
    let whole = blend(mine.iter().map(|m| (m.weight, &m.vector)));
    Taste { mine, groups, whole }
}

// ---------------------------------------------------------------- 4. picking

/// A title that may be suggested.
pub(crate) struct Scored {
    pub(crate) info: Info,
    pub(crate) vector: Vector,
    /// How much it is like what it is compared with, 0 to 1.
    pub(crate) like: f32,
    pub(crate) score: f32,
    /// The group of yours it is nearest to.
    pub(crate) group: usize,
}

/// The best `n` of what is offered.
pub(crate) struct Best {
    n: usize,
    list: Vec<(usize, f32)>,
    least: f32,
}

impl Best {
    pub(crate) fn new(n: usize) -> Best {
        Best { n, list: Vec::with_capacity(2 * n + 1), least: f32::MIN }
    }

    pub(crate) fn offer(&mut self, i: usize, score: f32) {
        if score <= self.least {
            return;
        }
        self.list.push((i, score));
        if self.list.len() > 2 * self.n {
            self.cut();
            self.least = self.list[self.n - 1].1;
        }
    }

    fn cut(&mut self) {
        self.list.sort_by(|a, b| by_desc(a.1, b.1));
        self.list.truncate(self.n);
    }

    /// The places in the file, best first.
    pub(crate) fn done(mut self) -> Vec<(usize, f32)> {
        self.cut();
        self.list
    }
}

fn places(titles: &dyn Titles, ids: &[String]) -> HashSet<usize> {
    ids.iter().filter_map(|id| titles.find(id)).collect()
}

/// Every title in the file against everything you watched, best first; and well-known titles a bit outside your usual,
/// in the day's random order.
pub(crate) fn scored(titles: &dyn Titles, taste: &Taste, seen: &[String], day: &str) -> (Vec<Scored>, Vec<Scored>) {
    let skip = places(titles, seen);
    let whole = Query::new(&taste.whole);
    let groups: Vec<Query> = taste.groups.iter().map(|g| Query::new(&g.vector)).collect();
    // First roughly, over the whole file: near one of your tastes, and near all of it together. A taste that is a small
    // part of your watching gets its own look too, or a big one could fill the whole list.
    let mut best = Best::new(400);
    let mut own: Vec<Best> = groups.iter().map(|_| Best::new(40)).collect();
    let mut outside = Best::new(480);
    for i in (0..titles.len()).filter(|i| !skip.contains(i)) {
        let v = titles.vector(i);
        let all = whole.like(v);
        let mut near = f32::MIN;
        for (g, own) in groups.iter().zip(&mut own) {
            let like = g.like(v);
            own.offer(i, like);
            near = near.max(like);
        }
        best.offer(i, near + 0.5 * all);
        outside.offer(i, titles.popularity(i) + 0.8 * all);
    }
    let mut found: Vec<usize> = own.into_iter().chain([best]).flat_map(|b| b.done()).map(|x| x.0).collect();
    found.sort();
    found.dedup();
    found.retain(|i| !titles.explicit(*i));
    let outside: Vec<usize> = outside.done().into_iter().map(|x| x.0).filter(|i| found.binary_search(i).is_err() && !titles.explicit(*i)).take(80).collect();
    // Then closely, against each title of yours.
    let close = |list: Vec<usize>| -> Vec<Scored> {
        list.into_iter()
            .map(|i| {
                let vector = unit(titles.vector(i));
                let info = titles.info(i);
                let mut each: Vec<(f32, &Mine)> = taste.mine.iter().map(|m| (m.weight as f32 * dot(&m.vector, &vector).max(0.0), m)).collect();
                // Anything like a title you disliked counts against it.
                let against: f32 = each.iter().map(|x| x.0).filter(|x| *x < 0.0).sum();
                each.sort_by(|a, b| by_desc(a.0, b.0));
                // Your six nearest titles count together, so a near-copy of one doesn't beat a title with something of many.
                let nearest: Vec<(f32, &Mine)> = each.iter().take(6).filter(|x| x.0 > 0.0).map(|x| (x.0.sqrt(), x.1)).collect();
                let pull = nearest.iter().map(|x| x.0).sum::<f32>();
                let stranger = nearest.iter().map(|x| x.0 * other_sort(&info, &x.1.info)).sum::<f32>() / pull.max(1e-6);
                let like = pull / 6.0 * (1.0 - stranger) + 0.5 * dot(&taste.whole, &vector) + against;
                let group = (0..taste.groups.len()).max_by(|a, b| dot(&taste.groups[*a].vector, &vector).total_cmp(&dot(&taste.groups[*b].vector, &vector))).unwrap_or(0);
                Scored { info, vector, like, score: 0.0, group }
            })
            .collect()
    };
    let mut out = close(found);
    let most = out.iter().map(|s| s.like).fold(1e-6, f32::max);
    for s in out.iter_mut() {
        s.like = (s.like / most).clamp(0.0, 1.0);
        s.score = (0.7 * s.like + 0.3 * s.info.popularity) * (0.92 + 0.16 * daily(day, &s.info.imdb) as f32);
    }
    out.sort_by(|a, b| by_desc(a.score, b.score));
    // The half of them that suits you best: well-known alone isn't enough.
    let mut wild = close(outside);
    wild.sort_by(|a, b| by_desc(a.like, b.like));
    wild.truncate(40);
    let order = |s: &Scored| daily(day, &format!("w{}", s.info.imdb));
    wild.sort_by(|a, b| order(a).total_cmp(&order(b)));
    (out, wild)
}

/// The best ones, each less wanted the more it is like one already taken, and the more its group already has compared
/// with how big a part of your watching that group is: a row covers all your tastes, in proportion.
pub(crate) fn varied<'s>(from: &[&'s Scored], n: usize, groups: &[Group]) -> Vec<&'s Scored> {
    let mut left: Vec<(&Scored, f32)> = from.iter().map(|s| (*s, 0.0)).collect();
    let mut taken = vec![0.0; groups.len()];
    let mut out: Vec<&Scored> = Vec::new();
    while out.len() < n && !left.is_empty() {
        let worth = |(s, near): &(&Scored, f32)| {
            let over = ((taken[s.group] + 1.0) / (out.len() as f32 + 1.0) - groups[s.group].share).max(0.0);
            s.score - near - 1.5 * over
        };
        let best = (0..left.len()).max_by(|a, b| worth(&left[*a]).total_cmp(&worth(&left[*b])).then(b.cmp(a))).unwrap_or(0);
        let (s, _) = left.remove(best);
        for (o, near) in left.iter_mut() {
            *near = near.max(0.2 * dot(&o.vector, &s.vector));
        }
        taken[s.group] += 1.0;
        out.push(s);
    }
    out
}

// ---------------------------------------------------------------- 5. what the apps show

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pick {
    pub id: String,
    /// "movie" or "series"
    #[serde(rename = "type")]
    pub kind: String,
    pub name: String,
    pub poster: String,
    pub background: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub release_info: Option<String>,
    pub genres: Vec<String>,
}

fn pick(i: &Info) -> Pick {
    // The pictures Stremio's own catalogs use.
    let picture = |kind: &str| format!("https://images.metahub.space/{kind}/{}/img", i.imdb);
    Pick {
        id: i.imdb.clone(),
        kind: if i.series { "series".into() } else { "movie".into() },
        name: i.name.clone(),
        poster: picture("poster/small"),
        background: picture("background/medium"),
        release_info: (i.year > 0).then(|| i.year.to_string()),
        genres: i.genres.iter().take(3).cloned().collect(),
    }
}

#[derive(Serialize)]
pub struct Row {
    pub id: String,
    pub title: String,
    pub items: Vec<Pick>,
}

fn row(id: String, title: &str, items: &[&Scored]) -> Row {
    Row { id, title: title.into(), items: items.iter().map(|s| pick(&s.info)).collect() }
}

/// What the apps know: the library's items and the star ratings, as for `seeds`.
#[derive(Deserialize, Default)]
#[serde(default)]
pub struct Args {
    pub items: Vec<Value>,
    pub ratings: Value,
    pub now: f64,
    /// "2026-12-25", the viewer's own date: the picks change a little every day. "New picks" adds a number to it.
    pub day: String,
    /// The title whose page is open, for "More like this".
    pub imdb: String,
}

#[derive(Serialize, Default)]
pub struct Rows {
    /// "ok"; "noHistory": nothing watched or rated yet; "noData": the movie data file isn't here (yet).
    pub state: &'static str,
    /// What a page with no rows says.
    pub message: &'static str,
    pub rows: Vec<Row>,
    /// Kept with the rows, to tell when they're out of date: another day, or a new `signature` from `seeds`.
    pub signature: String,
}

const NO_DATA: &str = "Your picks aren't ready yet. Codio is still getting its list of movies and shows.";

/// `forYou`: the For You page.
pub fn for_you(titles: Option<&dyn Titles>, a: &Args) -> Rows {
    let s = seeds(&a.items, &a.ratings, a.now);
    let empty = |state| Rows {
        state,
        message: if state == "noData" { NO_DATA } else { "Watch or rate a few movies or shows and your picks show up here." },
        signature: s.signature.clone(),
        rows: Vec::new(),
    };
    if !s.seeds.iter().any(|x| x.weight > 0.0) {
        return empty("noHistory");
    }
    let Some(titles) = titles else { return empty("noData") };
    let taste = taste(titles, &s.seeds);
    if taste.groups.is_empty() {
        return empty("noHistory");
    }
    let (all, wild) = scored(titles, &taste, &s.seen, &a.day);
    let recs: Vec<&Scored> = all.iter().collect();

    let mut shown: HashSet<&str> = HashSet::new();
    let mut top = varied(&recs, 20, &taste.groups);
    for (n, at) in [5, 12].into_iter().enumerate() {
        if let Some(w) = wild.get(n).filter(|w| top.len() > at && !top.iter().any(|t| t.info.imdb == w.info.imdb)) {
            top.insert(at, w);
        }
    }
    top.truncate(20);
    top.iter().for_each(|s| {
        shown.insert(&s.info.imdb);
    });
    let mut rows = vec![row("top".into(), "Top picks for you", &top)];
    let mut add = |id: String, title: &str, items: Vec<&'_ Scored>| {
        if items.len() >= 4 {
            rows.push(row(id, title, &items));
        }
        rows.len()
    };
    for (i, g) in taste.groups.iter().enumerate().filter(|(_, g)| !g.title.is_empty()).take(6) {
        let items: Vec<&Scored> = recs.iter().filter(|s| s.group == i && !shown.contains(s.info.imdb.as_str())).take(20).copied().collect();
        if items.len() >= 4 {
            items.iter().for_each(|s| {
                shown.insert(&s.info.imdb);
            });
            add(format!("group-{i}"), &g.title, items);
        }
    }
    let different: Vec<&Scored> = wild.iter().skip(2).filter(|s| !shown.contains(s.info.imdb.as_str())).take(15).collect();
    different.iter().for_each(|s| {
        shown.insert(&s.info.imdb);
    });
    add("different".into(), "Something different", different);
    add("more".into(), "More you might like", recs.iter().filter(|s| !shown.contains(s.info.imdb.as_str())).take(20).copied().collect());
    Rows { state: "ok", message: "", rows, signature: s.signature }
}

/// `moreLikeThis`: the row at the bottom of a title's page. Mostly that title, with a lean towards what you like.
pub fn more_like_this(titles: Option<&dyn Titles>, a: &Args) -> Rows {
    let Some(titles) = titles else { return Rows { state: "noData", message: NO_DATA, ..Default::default() } };
    let Some(at) = titles.find(&a.imdb) else { return Rows { state: "ok", ..Default::default() } };
    let s = seeds(&a.items, &a.ratings, a.now);
    let whole = taste(titles, &s.seeds).whole;
    let own = titles.about(at);
    let this = titles.info(at);
    let mut skip = places(titles, &s.watched);
    skip.insert(at);
    let query = Query::new(&own);
    let mut best = Best::new(400);
    let open = titles.explicit(at);
    for i in (0..titles.len()).filter(|i| !skip.contains(i)) {
        best.offer(i, query.like(titles.vector(i)));
    }
    let mut found: Vec<(f32, Info)> = best
        .done()
        .into_iter()
        .filter(|(i, _)| open || !titles.explicit(*i))
        .map(|(i, like)| {
            let info = titles.info(i);
            let lean = if whole.is_empty() { 0.0 } else { dot(&whole, &unit(titles.vector(i))) };
            (like + 0.15 * lean + 0.2 * info.popularity - 0.45 * other_sort(&this, &info), info)
        })
        .collect();
    found.sort_by(|a, b| by_desc(a.0, b.0));
    let items: Vec<Pick> = found.iter().take(20).map(|(_, i)| pick(i)).collect();
    let rows = if items.len() >= 4 { vec![Row { id: "more".into(), title: "More like this".into(), items }] } else { Vec::new() };
    Rows { state: "ok", rows, ..Default::default() }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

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
        assert!((w(Watched { finished: true, last_ms: NOW, ..Default::default() }) - 0.6).abs() < 1e-9);
        assert!((w(Watched { finished: true, overall_ms: 36e6, last_ms: NOW, ..Default::default() }) - 1.0).abs() < 1e-9);
        assert!((w(Watched { finished: true, last_ms: days(120.0), ..Default::default() }) - 0.45).abs() < 1e-9);
        assert!((w(Watched { movie: true, finished: true, times: 2.0, last_ms: NOW, ..Default::default() }) - 0.9).abs() < 1e-9);
        assert_eq!(w(Watched::default()), 0.0);
        // Stopped a quarter in: still going this week, given up on after a month.
        let part = |ago: f64| Watched { movie: true, started: true, part: 0.25, last_ms: days(ago), ..Default::default() };
        assert!(w(part(3.0)) > 0.2 && w(part(30.0)) < 0.1);
    }

    #[test]
    fn stars() {
        for (stars, w) in [(5.0, 2.2), (4.5, 1.6), (2.5, 0.0), (0.5, -1.6)] {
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
        assert_eq!(r.seeds[3].weight, star_weight(1.0));
        assert!(r.seen.contains(&"tt9".to_string()) && !r.watched.contains(&"tt4".to_string()));
    }

    // ---- A small made-up movie file: three kinds of titles, 120 of each, a little apart from each other.

    struct Made {
        vectors: Vec<Vec<i8>>,
        infos: Vec<Info>,
    }

    const KINDS: [(&str, &[&str]); 3] = [("crime", &["Crime", "Thriller"]), ("space", &["Science Fiction", "Adventure"]), ("comedy", &["Comedy"])];

    impl Made {
        fn new() -> Made {
            let (mut vectors, mut infos) = (Vec::new(), Vec::new());
            for n in 0..360u32 {
                let kind = (n % 3) as usize;
                let noise = |d: u32| (fnv(&format!("{n}|{d}")) % 1000) as f32 / 1000.0 - 0.5;
                let v: Vector = (0..32).map(|d| if d as usize / 10 == kind { 1.0 } else { 0.0 } + 1.4 * noise(d)).collect();
                vectors.push(normal(v).iter().map(|x| (x * 127.0).round() as i8).collect());
                infos.push(Info {
                    imdb: format!("tt{n}"),
                    series: n % 5 == 0,
                    name: format!("{} {n}", KINDS[kind].0),
                    year: 2000,
                    genres: KINDS[kind].1.iter().map(|g| g.to_string()).collect(),
                    popularity: 1.0 - n as f32 / 360.0,
                });
            }
            Made { vectors, infos }
        }
    }

    impl Titles for Made {
        fn len(&self) -> usize {
            self.vectors.len()
        }
        fn find(&self, imdb: &str) -> Option<usize> {
            self.infos.iter().position(|i| i.imdb == imdb)
        }
        fn vector(&self, i: usize) -> &[i8] {
            &self.vectors[i]
        }
        fn info(&self, i: usize) -> Info {
            self.infos[i].clone()
        }
    }

    fn watched(ids: &[u32]) -> Vec<Value> {
        ids.iter().map(|i| json!({"_id": format!("tt{i}"), "type": "movie", "name": "x", "state": {"timesWatched": 1, "lastWatched": "2027-01-10T08:00:00.000Z"}})).collect()
    }

    fn args(ids: &[u32], ratings: Value) -> Args {
        Args { items: watched(ids), ratings, now: NOW, day: "2026-12-25".into(), ..Default::default() }
    }

    fn count(items: &[Pick], kind: &str) -> usize {
        items.iter().filter(|p| p.name.starts_with(kind)).count()
    }

    #[test]
    fn everything_you_watched_leads_to_the_picks() {
        let t = Made::new();
        // Four crime, two space, one comedy.
        let r = for_you(Some(&t), &args(&[3, 6, 9, 12, 1, 4, 2], Value::Null));
        assert_eq!(r.state, "ok");
        let top = &r.rows[0];
        assert_eq!((top.title.as_str(), top.items.len()), ("Top picks for you", 20));
        let (crime, space, comedy) = (count(&top.items, "crime"), count(&top.items, "space"), count(&top.items, "comedy"));
        assert!(crime > space && space > comedy && comedy >= 1, "{crime} {space} {comedy}");
        let titles: Vec<&str> = r.rows.iter().map(|r| r.title.as_str()).collect();
        let row = r.rows.iter().find(|r| r.title.contains("Crime")).unwrap_or_else(|| panic!("{titles:?}"));
        assert_eq!(count(&row.items, "crime"), row.items.len());
        assert!(!titles.iter().any(|t| t.contains("Because")));
        let all: Vec<&str> = r.rows.iter().flat_map(|r| r.items.iter().map(|p| p.id.as_str())).collect();
        assert_eq!(all.iter().collect::<HashSet<_>>().len(), all.len());
        assert!(!["tt3", "tt1", "tt2"].iter().any(|i| all.contains(i)));
    }

    #[test]
    fn who_it_is_for() {
        let t = |series, genres: &[&str]| Info { series, genres: genres.iter().map(|g| g.to_string()).collect(), ..Default::default() };
        let horror = t(false, &["Horror", "Thriller"]);
        assert_eq!(other_sort(&horror, &t(false, &["Horror"])), 0.0);
        let cartoon = other_sort(&horror, &t(false, &["Horror", "Animation", "Family"]));
        assert!(cartoon > 0.5 && other_sort(&horror, &t(true, &["Romance"])) > 0.4);
    }

    #[test]
    fn the_worst_ratings_push() {
        let ratings: serde_json::Map<String, Value> =
            (0..14).map(|i| (format!("tt{i:02}"), json!({"stars": if i == 13 { 0.5 } else { 2.0 }, "type": "movie", "name": "x", "at": NOW}))).collect();
        let s = seeds(&[], &Value::Object(ratings), NOW).seeds;
        assert!(s.len() == 10 && s[0].imdb == "tt13");
    }

    #[test]
    fn stars_steer() {
        let t = Made::new();
        let ids = [3, 6, 1, 4];
        let crime = |ratings: Value| count(&for_you(Some(&t), &args(&ids, ratings)).rows[0].items, "crime");
        let rate = |a: f64| json!({"tt3": {"stars": a, "type": "movie", "at": NOW}, "tt6": {"stars": a, "type": "movie", "at": NOW}});
        let (hated, unrated, loved) = (crime(rate(0.5)), crime(Value::Null), crime(rate(5.0)));
        assert!(hated <= 2 && hated < unrated && unrated < loved, "{hated} {unrated} {loved}");
    }

    #[test]
    fn same_day_same_picks() {
        let t = Made::new();
        let on = |day: &str| serde_json::to_string(&for_you(Some(&t), &Args { day: day.into(), ..args(&[3, 6, 1], Value::Null) }).rows).unwrap();
        assert_eq!(on("2026-12-25"), on("2026-12-25"));
        assert_ne!(on("2026-12-25"), on("2026-12-26"));
    }

    #[test]
    fn more_like_this_row() {
        let t = Made::new();
        let r = more_like_this(Some(&t), &Args { imdb: "tt10".into(), ..args(&[1, 4, 3], Value::Null) });
        let items = &r.rows[0].items;
        assert_eq!((r.rows[0].title.as_str(), items.len()), ("More like this", 20));
        assert_eq!(count(items, "space"), 20);
        assert!(!items.iter().any(|p| ["tt10", "tt1", "tt4"].contains(&p.id.as_str())));
        assert_eq!(items[0].poster, format!("https://images.metahub.space/poster/small/{}/img", items[0].id));
        // Nothing watched yet still works; a title the file doesn't have gets no row.
        assert_eq!(more_like_this(Some(&t), &Args { imdb: "tt10".into(), ..Default::default() }).rows.len(), 1);
        assert!(more_like_this(Some(&t), &Args { imdb: "tt99999".into(), ..Default::default() }).rows.is_empty());
    }

    #[test]
    fn nothing_to_go_by() {
        let t = Made::new();
        assert_eq!(for_you(Some(&t), &args(&[], Value::Null)).state, "noHistory");
        assert_eq!(for_you(Some(&t), &args(&[88888], Value::Null)).state, "noHistory");
        assert_eq!(for_you(None, &args(&[3], Value::Null)).state, "noData");
        assert_eq!(more_like_this(None, &Args { imdb: "tt3".into(), ..Default::default() }).state, "noData");
        // One title is enough.
        assert_eq!(for_you(Some(&t), &args(&[3], Value::Null)).rows[0].items.len(), 20);
    }
}
