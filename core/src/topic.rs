//! Searching by topic: "christmas movies", "80s horror", "movies about sharks" find titles by what they are about, not
//! by their name (DESIGN.md "Searching by topic"). The apps make the TMDB requests with the user's own key; reading the
//! words, choosing the requests and ordering the titles is here.
//!
//! `step` is called again and again with the answers so far: it says what to ask TMDB next (`need`) and gives the
//! titles found so far (`items`). Nothing left to ask: done. It answers None when the words are no topic, so a title
//! search stays exactly as it was.

use crate::foryou::to_pick;
use crate::search::distance;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::HashSet;

/// A subject Codio knows. For movies and for shows: TMDB's genres, else its keywords (any of `keys`).
struct Topic {
    /// What people type, without dashes or apostrophes.
    words: &'static [&'static str],
    movie: &'static [i64],
    tv: &'static [i64],
    keys: &'static [&'static str],
    /// Words in a title or its plot that show it is really about this (the topic's own words count too).
    signs: &'static [&'static str],
    /// Often a title of its own ("Alien", "Space Jam"): typed alone, titles with that name come first.
    weak: bool,
}

const fn genre(words: &'static [&'static str], movie: &'static [i64], tv: &'static [i64], keys: &'static [&'static str]) -> Topic {
    Topic { words, movie, tv, keys, signs: &[], weak: false }
}
const fn subject(words: &'static [&'static str], keys: &'static [&'static str], signs: &'static [&'static str]) -> Topic {
    Topic { words, movie: &[], tv: &[], keys, signs, weak: false }
}
const fn weak(words: &'static [&'static str], keys: &'static [&'static str], signs: &'static [&'static str]) -> Topic {
    Topic { words, movie: &[], tv: &[], keys, signs, weak: true }
}

#[rustfmt::skip]
static TOPICS: &[Topic] = &[
    // Genres
    genre(&["action"], &[28], &[10759], &[]),
    genre(&["adventure", "adventures"], &[12], &[10759], &[]),
    genre(&["animation", "animated", "cartoon", "cartoons"], &[16], &[16], &[]),
    genre(&["comedy", "comedies", "funny"], &[35], &[35], &[]),
    genre(&["crime"], &[80], &[80], &[]),
    genre(&["documentary", "documentaries"], &[99], &[99], &[]),
    genre(&["drama", "dramas"], &[18], &[18], &[]),
    genre(&["family"], &[10751], &[10751], &[]),
    genre(&["kids", "childrens", "children"], &[10751], &[10762], &[]),
    genre(&["fantasy"], &[14], &[10765], &[]),
    genre(&["history", "historical"], &[36], &[], &["history", "historical drama"]),
    genre(&["horror", "scary", "spooky"], &[27], &[], &["horror", "supernatural horror"]),
    genre(&["mystery", "mysteries"], &[9648], &[9648], &[]),
    genre(&["romance", "romantic", "love story", "love stories"], &[10749], &[], &["romance", "love"]),
    genre(&["romantic comedy", "romantic comedies", "romcom", "romcoms", "rom com", "rom coms"], &[10749, 35], &[], &["romantic comedy"]),
    genre(&["scifi", "sci fi", "science fiction"], &[878], &[10765], &[]),
    genre(&["thriller", "thrillers", "suspense"], &[53], &[], &["thriller", "psychological thriller", "suspense"]),
    genre(&["war"], &[10752], &[10768], &[]),
    genre(&["western", "westerns", "cowboy", "cowboys"], &[37], &[37], &[]),
    genre(&["reality tv", "reality"], &[], &[10764], &["reality"]),
    // Holidays and seasons
    subject(&["christmas", "xmas", "christmassy"], &["christmas"], &["santa", "holiday", "holidays", "scrooge", "grinch", "north pole", "elf", "elves", "reindeer", "snowman", "krampus"]),
    subject(&["halloween"], &["halloween"], &["pumpkin", "trick or treat", "witch", "witches"]),
    subject(&["thanksgiving"], &["thanksgiving"], &["turkey"]),
    subject(&["easter"], &["easter", "easter bunny"], &["bunny"]),
    subject(&["new year", "new years", "new years eve"], &["new year's eve", "new year"], &["midnight"]),
    subject(&["valentines", "valentines day", "valentine"], &["valentine's day"], &["love"]),
    // Subjects
    weak(&["alien", "aliens", "extraterrestrial"], &["alien", "alien invasion"], &["extraterrestrial"]),
    subject(&["anime"], &["anime"], &["*"]),
    subject(&["apocalypse", "apocalyptic", "post apocalyptic", "end of the world"], &["post-apocalyptic future", "apocalypse"], &["survivors", "survive", "end of the world"]),
    subject(&["biopic", "biopics", "biography", "biographical"], &["biography", "biopic"], &["*"]),
    subject(&["christian", "faith"], &["christian", "christianity", "faith"], &["god", "church", "pastor", "jesus"]),
    subject(&["coming of age"], &["coming of age"], &["teenage", "teenager", "growing up"]),
    weak(&["disaster", "disasters"], &["disaster", "natural disaster", "disaster movie"], &["earthquake", "tsunami", "volcano", "tornado", "storm"]),
    weak(&["dinosaur", "dinosaurs"], &["dinosaur"], &["jurassic"]),
    subject(&["dystopia", "dystopian"], &["dystopia"], &["future", "regime"]),
    subject(&["found footage"], &["found footage"], &["camera", "footage"]),
    weak(&["ghost", "ghosts", "haunted house", "haunted"], &["ghost", "haunted house", "haunting"], &["haunted", "spirit", "spirits"]),
    subject(&["heist", "heists", "robbery"], &["heist", "bank robbery"], &["thief", "thieves", "steal", "rob", "robbers"]),
    subject(&["martial arts", "kung fu", "karate"], &["martial arts", "kung fu"], &["fighter", "tournament"]),
    subject(&["mafia", "gangster", "gangsters", "mob"], &["mafia", "gangster"], &["mob", "mobster", "crime family"]),
    weak(&["medieval", "knights"], &["middle ages (476-1453)", "medieval", "knight"], &["king", "kingdom", "knight"]),
    subject(&["musical", "musicals"], &["musical"], &["*"]),
    subject(&["pirate", "pirates"], &["pirate"], &["treasure", "captain"]),
    weak(&["road trip", "road trips"], &["road trip"], &["cross country"]),
    weak(&["robot", "robots"], &["robot"], &["android", "machine"]),
    subject(&["serial killer", "serial killers"], &["serial killer"], &["killer", "murders"]),
    subject(&["slasher", "slashers"], &["slasher"], &["killer", "masked"]),
    weak(&["space", "outer space"], &["space", "outer space", "space travel"], &["astronaut", "astronauts", "planet", "galaxy", "spaceship"]),
    subject(&["sports", "sport"], &["sports", "sport"], &["team", "coach", "champion", "championship"]),
    subject(&["spy", "spies", "espionage"], &["spy", "espionage"], &["agent", "cia", "mi6"]),
    subject(&["superhero", "superheroes", "super hero", "super heroes"], &["superhero"], &["powers", "hero", "heroes"]),
    subject(&["time travel", "time travelling", "time traveling"], &["time travel"], &["past", "future", "time"]),
    subject(&["time loop", "time loops"], &["time loop"], &["same day", "again and again", "loop"]),
    subject(&["true story", "true stories", "based on a true story", "based on true story", "based on true stories", "real life"], &["based on true story"], &["*"]),
    subject(&["vampire", "vampires"], &["vampire"], &["dracula", "blood"]),
    subject(&["werewolf", "werewolves"], &["werewolf"], &["wolf"]),
    subject(&["witch", "witches"], &["witch", "witchcraft"], &["magic", "spell", "coven"]),
    subject(&["world war ii", "world war 2", "world war two", "ww2", "wwii", "second world war"], &["world war ii"], &["nazi", "nazis", "german", "war", "1944", "1940"]),
    subject(&["world war i", "world war 1", "world war one", "ww1", "wwi", "first world war"], &["world war i"], &["trenches", "war", "1917"]),
    subject(&["zombie", "zombies"], &["zombie"], &["undead", "infected", "virus", "dead"]),
];

/// Studios, by TMDB's company number.
static STUDIOS: &[(&[&str], &str)] =
    &[(&["disney"], "2"), (&["pixar"], "3"), (&["marvel", "mcu"], "420"), (&["ghibli", "studio ghibli"], "10342")];

static LANGUAGES: &[(&str, &str)] = &[
    ("korean", "ko"), ("japanese", "ja"), ("french", "fr"), ("spanish", "es"), ("italian", "it"), ("german", "de"),
    ("bollywood", "hi"), ("hindi", "hi"), ("chinese", "zh"), ("swedish", "sv"), ("danish", "da"), ("norwegian", "no"),
    ("turkish", "tr"), ("thai", "th"), ("polish", "pl"), ("portuguese", "pt"), ("russian", "ru"),
];

const MOVIE_WORDS: &[&str] = &["movie", "movies", "film", "films", "flick", "flicks"];
const SHOW_WORDS: &[&str] = &["show", "shows", "series", "tv"];
const FILLER: &[&str] = &[
    "a", "an", "the", "best", "good", "great", "top", "some", "any", "of", "with", "about", "for", "from", "in", "on", "to",
    "watch", "set", "popular", "famous", "and", "that", "are", "is",
];
/// Fillers that say "a list, please" even without the word "movies": "best horror", "new comedies".
const LIST: &[&str] = &["best", "top", "good", "great"];
const NEW: &[&str] = &["new", "newest", "latest", "recent"];

/// How many titles to look up, and how many at a time.
const SHOWN: usize = 40;
const BATCH: usize = 20;

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Args {
    pub query: String,
    /// The Search filter: "both", "movie" or "series".
    pub kind: String,
    /// "2026-12-25"
    pub day: String,
    /// The user has a TMDB key.
    pub has_key: bool,
    /// TMDB's answers so far by the path asked for; null for one that failed.
    pub answers: Map<String, Value>,
}

/// What the words ask for.
#[derive(Default)]
struct Plan {
    topics: Vec<&'static Topic>,
    /// Subjects Codio doesn't know: TMDB may have a keyword for them.
    lookups: Vec<String>,
    language: Option<&'static str>,
    studio: Option<&'static str>,
    /// First and last year.
    years: Option<(i64, i64)>,
    new: bool,
    movies: bool,
    shows: bool,
    /// Where the titles go among those found by name (see `search::merged`).
    place: u8,
}

fn words_of(query: &str) -> Vec<String> {
    let plain: String = query
        .chars()
        .filter(|c| !matches!(c, '\'' | '\u{2019}' | '\u{2018}'))
        .map(|c| if c.is_alphanumeric() || c == '&' { c } else { ' ' })
        .collect();
    crate::music::normalise(&plain).split(' ').filter(|w| !w.is_empty()).map(str::to_string).collect()
}

/// "80s", "1980s", "eighties" -> 1980-1989.
fn decade(w: &str) -> Option<(i64, i64)> {
    let named = ["twenties", "thirties", "forties", "fifties", "sixties", "seventies", "eighties", "nineties"];
    let from = if let Some(i) = named.iter().position(|n| *n == w) {
        1920 + 10 * i as i64
    } else {
        let n = w.strip_suffix('s')?;
        if !n.ends_with('0') || !n.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        match (n.len(), n.parse::<i64>().ok()?) {
            (2, d) if d >= 30 => 1900 + d,
            (2, d) => 2000 + d,
            (4, y) if (1900..=2090).contains(&y) => y,
            _ => return None,
        }
    };
    Some((from, from + 9))
}

fn topic(text: &str) -> Option<&'static Topic> {
    TOPICS.iter().find(|t| t.words.contains(&text))
}

/// "chrismas" -> Christmas: one letter off in a word of 6 or more, two in 9 or more.
fn nearly(w: &str) -> Option<&'static Topic> {
    let n = w.chars().count();
    if n < 6 {
        return None;
    }
    let allowed = if n >= 9 { 2 } else { 1 };
    TOPICS.iter().find(|t| t.words.iter().any(|x| x.len() >= 6 && distance(w, x) <= allowed))
}

fn single(p: &str) -> String {
    if let Some(s) = p.strip_suffix("ies").filter(|s| s.len() > 2) {
        return format!("{s}y");
    }
    match p.strip_suffix('s') {
        Some(s) if s.len() > 2 && !s.ends_with(['s', 'u', 'i']) => s.to_string(),
        _ => p.to_string(),
    }
}

fn parse(query: &str, day: &str) -> Option<Plan> {
    let words = words_of(query);
    let is = |list: &[&str], w: &str| list.contains(&w);
    let movies = words.iter().any(|w| is(MOVIE_WORDS, w));
    let shows = words.iter().any(|w| is(SHOW_WORDS, w));
    let marked = movies || shows;
    let this_year: i64 = day.get(..4).and_then(|y| y.parse().ok()).unwrap_or(0);
    let mut p = Plan { movies: movies || !shows, shows: shows || !movies, ..Plan::default() };
    let mut unknown: Vec<Vec<String>> = vec![vec![]];
    let (mut fuzzy, mut is_weak, mut all_genres) = (false, false, true);
    let mut i = 0;
    'words: while i < words.len() {
        // The longest known subject first: "romantic comedy" before "romantic".
        for n in (1..=5.min(words.len() - i)).rev() {
            let text = words[i..i + n].join(" ");
            if let Some(t) = topic(&text) {
                if !p.topics.iter().any(|x| std::ptr::eq(*x, t)) {
                    p.topics.push(t);
                }
                is_weak |= t.weak;
                all_genres &= !t.movie.is_empty() || !t.tv.is_empty();
            } else if let Some((_, id)) = STUDIOS.iter().find(|s| s.0.contains(&text.as_str())) {
                p.studio = Some(id);
                all_genres = false;
            } else {
                continue;
            }
            unknown.push(vec![]);
            i += n;
            continue 'words;
        }
        let w = words[i].as_str();
        i += 1;
        if let Some((_, l)) = LANGUAGES.iter().find(|l| l.0 == w) {
            p.language = Some(l);
            is_weak = true;
        } else if let Some(d) = decade(w) {
            p.years = Some(d);
        } else if is(NEW, w) {
            p.new = true;
        } else if marked && w.len() == 4 && w.parse::<i64>().is_ok_and(|y| y >= 1900 && y <= this_year + 1) {
            let y = w.parse().unwrap_or(0);
            p.years = Some((y, y));
        } else if is(MOVIE_WORDS, w) || is(SHOW_WORDS, w) || is(LIST, w) || (marked && is(FILLER, w)) {
            // Says nothing about the subject.
        } else if let Some(t) = nearly(w) {
            p.topics.push(t);
            fuzzy = true;
        } else if marked {
            unknown.last_mut()?.push(w.to_string());
            continue;
        } else {
            return None; // A title, or something Codio can't place.
        }
        unknown.push(vec![]);
    }
    // "movies about the french revolution" is one subject, not French movies.
    if let Some(at) = words.iter().position(|w| w == "about").filter(|at| words[..*at].iter().any(|w| is(MOVIE_WORDS, w) || is(SHOW_WORDS, w))) {
        let tail: Vec<String> = words[at + 1..].iter().skip_while(|w| is(FILLER, w)).cloned().collect();
        if !tail.is_empty() && unknown.iter().any(|u| !u.is_empty()) {
            let mut before = parse(&words[..at].join(" "), day).unwrap_or(Plan { movies: p.movies, shows: p.shows, ..Plan::default() });
            before.lookups.push(tail.join(" "));
            before.place = 2;
            return Some(before);
        }
    }
    p.lookups = unknown.into_iter().filter(|u| !u.is_empty()).map(|u| u.join(" ")).collect();
    if p.lookups.len() > 2 || (p.topics.is_empty() && p.lookups.is_empty() && p.language.is_none() && p.studio.is_none() && p.years.is_none() && !(p.new && marked)) {
        return None;
    }
    p.place = if !p.lookups.is_empty() || (is_weak && !marked) {
        2
    } else if marked || fuzzy || !all_genres || p.topics.is_empty() {
        1
    } else {
        0
    };
    Some(p)
}

fn encode(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

fn keyword_path(name: &str) -> String {
    format!("/search/keyword?query={}", encode(name))
}

fn plain(s: &str) -> String {
    words_of(s).join(" ")
}

/// The keyword numbers of `names` in the answers.
fn keyword_ids(names: &[String], asked: &[String], answers: &Map<String, Value>) -> Vec<i64> {
    let mut out = Vec::new();
    for name in names {
        for q in asked {
            let results = answers.get(&keyword_path(q)).and_then(|a| a["results"].as_array());
            let found = results.into_iter().flatten().find(|k| k["name"].as_str().is_some_and(|n| plain(n) == plain(name)));
            if let Some(id) = found.and_then(|k| k["id"].as_i64()) {
                if !out.contains(&id) {
                    out.push(id);
                }
            }
        }
    }
    out
}

/// One keyword subject: the names that count, what to ask TMDB for, and the words that show it in a plot.
struct Keys {
    names: Vec<String>,
    asked: Vec<String>,
}

fn keys_of(t: &Topic) -> Keys {
    let names: Vec<String> = t.keys.iter().map(|k| k.to_string()).collect();
    // A name that contains an earlier one ("space travel") is among that one's answers often enough.
    let mut asked: Vec<String> = Vec::new();
    for n in &names {
        if !asked.iter().any(|a| n.contains(a.as_str())) {
            asked.push(n.clone());
        }
    }
    Keys { names, asked }
}

fn lookup_keys(phrase: &str) -> Keys {
    let one = single(phrase);
    let mut names = vec![one.clone()];
    if one != phrase {
        names.push(phrase.to_string());
    }
    Keys { asked: names.clone(), names }
}

/// The discover requests for one kind ("movie" or "tv"), most voted twice over and most popular; None when the subject
/// can't be asked for there.
fn discover(p: &Plan, kind: &str, day: &str, answers: &Map<String, Value>) -> Option<Vec<String>> {
    let mut genres: Vec<i64> = Vec::new();
    let mut groups: Vec<Vec<i64>> = Vec::new();
    for t in &p.topics {
        let g = if kind == "movie" { t.movie } else { t.tv };
        if !g.is_empty() {
            g.iter().for_each(|x| if !genres.contains(x) { genres.push(*x) });
            continue;
        }
        let k = keys_of(t);
        let ids = keyword_ids(&k.names, &k.asked, answers);
        if ids.is_empty() {
            return None;
        }
        groups.push(ids);
    }
    for l in &p.lookups {
        let k = lookup_keys(l);
        let ids = keyword_ids(&k.names, &k.asked, answers);
        if !ids.is_empty() {
            groups.push(ids);
        }
    }
    let mut q = String::new();
    let join = |v: &[i64], sep: &str| v.iter().map(i64::to_string).collect::<Vec<_>>().join(sep);
    if !genres.is_empty() {
        q += &format!("&with_genres={}", join(&genres, "%2C"));
    }
    match groups.len() {
        0 => {}
        1 => q += &format!("&with_keywords={}", join(&groups[0], "%7C")),
        // TMDB takes "any of" or "all of", not both: the main keyword of each.
        _ => q += &format!("&with_keywords={}", join(&groups.iter().map(|g| g[0]).collect::<Vec<_>>(), "%2C")),
    }
    if let Some(l) = p.language {
        q += &format!("&with_original_language={l}");
    }
    if let Some(s) = p.studio {
        q += &format!("&with_companies={s}");
    }
    let date = if kind == "movie" { "primary_release_date" } else { "first_air_date" };
    if let Some((from, to)) = p.years {
        q += &format!("&{date}.gte={from}-01-01&{date}.lte={to}-12-31");
    } else if p.new {
        let year: i64 = day.get(..4).and_then(|y| y.parse().ok())?;
        q += &format!("&{date}.gte={}-01-01&{date}.lte={day}", year - 1);
    }
    if q.is_empty() {
        return None;
    }
    let votes = if p.new { 5 } else if kind == "movie" { 30 } else { 15 };
    let ask = |sort: &str, page: i32| format!("/discover/{kind}?include_adult=false&vote_count.gte={votes}&sort_by={sort}.desc&page={page}{q}");
    Some(vec![ask("vote_count", 1), ask("vote_count", 2), ask("popularity", 1)])
}

/// The words that show a title is really about the subject; empty when there is nothing to check.
fn signs(p: &Plan) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for t in p.topics.iter().filter(|t| t.movie.is_empty() && t.tv.is_empty()) {
        if t.signs.contains(&"*") {
            continue; // Its plot wouldn't say so.
        }
        out.extend(t.words.iter().chain(t.signs).map(|s| s.to_string()));
    }
    for l in &p.lookups {
        out.push(l.clone());
        out.push(single(l));
    }
    out
}

struct Found<'a> {
    kind: &'static str,
    id: i64,
    d: &'a Value,
    score: f64,
}

/// Every title of the discover answers once, best first: well known, popular now, liked, and (when the subject is a
/// keyword) with the subject in the title or the plot, so a film with one Christmas scene comes after the real ones.
fn ranked<'a>(p: &Plan, asked: &[(&'static str, Vec<String>)], answers: &'a Map<String, Value>) -> Vec<Found<'a>> {
    let signs = signs(p);
    let mut out: Vec<Found> = Vec::new();
    for (kind, paths) in asked {
        for (n, path) in paths.iter().enumerate() {
            let results = answers.get(path).and_then(|a| a["results"].as_array());
            for (pos, d) in results.into_iter().flatten().enumerate() {
                let Some(id) = d["id"].as_i64() else { continue };
                if d["adult"] == true {
                    continue;
                }
                let (first, rows) = if n < 2 { (n * 20, 40.0) } else { (0, 20.0) };
                let add = 0.5 * (1.0 - (first + pos) as f64 / rows).max(0.0);
                if let Some(f) = out.iter_mut().find(|f| f.kind == *kind && f.id == id) {
                    f.score += add;
                    continue;
                }
                let votes = d["vote_count"].as_f64().unwrap_or(0.0);
                // (The number of votes also settles movies against shows, whose places come from different lists.)
                let known = 0.15 * (votes.max(1.0).log10() / 4.0).min(1.0);
                let mut score = add + known + 0.2 * if votes >= 50.0 { d["vote_average"].as_f64().unwrap_or(0.0) / 10.0 } else { 0.5 };
                if !signs.is_empty() {
                    let text = |k: &str| d[k].as_str().unwrap_or("").to_string();
                    let about = format!(" {} ", plain(&[text("title"), text("name"), text("overview")].join(" ")));
                    if signs.iter().any(|s| about.contains(&format!(" {s} "))) {
                        score += 0.6;
                    }
                }
                out.push(Found { kind, id, d, score });
            }
        }
    }
    out.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
    out.truncate(SHOWN);
    out
}

/// None: not a topic. Otherwise {place, needsKey, need: [paths], items: [titles]}.
pub fn step(a: &Args) -> Option<Value> {
    let mut p = parse(&a.query, &a.day)?;
    match a.kind.as_str() {
        "movie" => p.shows = false,
        "series" => p.movies = false,
        _ => {}
    }
    if !p.movies && !p.shows {
        return None;
    }
    let reply = |need: Vec<String>, items: Vec<Value>| Some(json!({ "place": p.place, "needsKey": false, "need": need, "items": items }));
    if !a.has_key {
        // Only when it is surely a topic: "bee movie" is no reason to ask for a key.
        return p.lookups.is_empty().then(|| json!({ "place": p.place, "needsKey": true, "need": [], "items": [] }));
    }
    let kinds: Vec<&'static str> = [("movie", p.movies), ("tv", p.shows)].iter().filter(|k| k.1).map(|k| k.0).collect();
    let missing = |paths: Vec<String>| -> Vec<String> {
        let mut seen = HashSet::new();
        paths.into_iter().filter(|x| !a.answers.contains_key(x) && seen.insert(x.clone())).collect()
    };

    // 1. The numbers of the keywords.
    let mut paths: Vec<String> = Vec::new();
    for t in &p.topics {
        if kinds.iter().any(|k| if *k == "movie" { t.movie.is_empty() } else { t.tv.is_empty() }) {
            paths.extend(keys_of(t).asked.iter().map(|q| keyword_path(q)));
        }
    }
    for l in &p.lookups {
        paths.extend(lookup_keys(l).asked.iter().map(|q| keyword_path(q)));
    }
    let need = missing(paths);
    if !need.is_empty() {
        return reply(need, vec![]);
    }

    // 2. The titles.
    let asked: Vec<(&'static str, Vec<String>)> =
        kinds.iter().filter_map(|k| discover(&p, k, &a.day, &a.answers).map(|d| (*k, d))).collect();
    let need = missing(asked.iter().flat_map(|x| x.1.clone()).collect());
    if !need.is_empty() {
        return reply(need, vec![]);
    }

    // 3. Their IMDb numbers, which is how the addons know them, the first ones first.
    let found = ranked(&p, &asked, &a.answers);
    let mut items: Vec<Value> = Vec::new();
    let mut used: HashSet<&str> = HashSet::new();
    for batch in found.chunks(BATCH) {
        let path = |f: &Found| format!("/{}/{}/external_ids", f.kind, f.id);
        let need = missing(batch.iter().map(path).collect());
        if !need.is_empty() {
            return reply(need, items);
        }
        for f in batch {
            let imdb = a.answers.get(&path(f)).and_then(|x| x["imdb_id"].as_str()).filter(|x| x.starts_with("tt"));
            if let Some(imdb) = imdb.filter(|x| used.insert(x)) {
                items.push(json!(to_pick(f.d, f.kind, imdb, String::new())));
            }
        }
    }
    reply(vec![], items)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn place(q: &str) -> Option<u8> {
        parse(q, "2026-12-25").map(|p| p.place)
    }

    #[test]
    fn titles_are_no_topics() {
        for q in ["home alone", "the office", "war horse", "space jam", "love actually", "american horror story", "the christmas chronicles",
            "breaking bad", "about time", "1917", "movies", "", "wonder woman 1984", "the matrix", "a", "new", "good", "best new", "new girl", "good will hunting", "action jackson"] {
            assert_eq!(place(q), None, "{q}");
        }
    }

    #[test]
    fn topics() {
        for q in ["christmas", "Christmas movies", "best christmas movies", "scary movie", "80s movies", "80's horror movies", "chrismas movies",
            "korean movies", "movies from 1999", "disney movies", "movies based on a true story", "valentine's day", "new movies", "halloween", "marvel"] {
            assert_eq!(place(q), Some(1), "{q}");
        }
        for q in ["horror", "sci-fi", "romantic comedy", "80s horror", "documentaries", "new comedies", "best horror"] {
            assert_eq!(place(q), Some(0), "{q}");
        }
        for q in ["alien", "space", "shark movies", "bee movie", "movies about the french revolution", "korean"] {
            assert_eq!(place(q), Some(2), "{q}");
        }
        assert_eq!(parse("movies about the french revolution", "").unwrap().lookups, ["french revolution"]);
        assert_eq!(parse("christmas horror movies about sharks", "").unwrap().topics.len(), 2);
        assert_eq!(decade("90s"), Some((1990, 1999)));
        assert_eq!(decade("2000s"), Some((2000, 2009)));
        assert_eq!(decade("20s"), Some((2020, 2029)));
        assert_eq!(decade("boss"), None);
    }

    /// Answers every request as TMDB would and returns the last reply and all paths asked for.
    fn run(query: &str, kind: &str, tmdb: impl Fn(&str) -> Value) -> (Value, Vec<String>) {
        let mut a = Args { query: query.into(), kind: kind.into(), day: "2026-12-25".into(), has_key: true, ..Args::default() };
        let mut asked = Vec::new();
        for _ in 0..8 {
            let r = step(&a).unwrap();
            let need: Vec<String> = r["need"].as_array().unwrap().iter().map(|x| x.as_str().unwrap().to_string()).collect();
            if need.is_empty() {
                return (r, asked);
            }
            for path in need {
                a.answers.insert(path.clone(), tmdb(&path));
                asked.push(path);
            }
        }
        panic!("never done");
    }

    fn tmdb(path: &str) -> Value {
        if path.starts_with("/search/keyword?query=christmas") {
            return json!({"results": [{"id": 1, "name": "christmas tree"}, {"id": 207317, "name": "christmas"}]});
        }
        if path.starts_with("/search/keyword?query=shark") {
            return json!({"results": [{"id": 7, "name": "shark"}, {"id": 8, "name": "shark attack"}]});
        }
        if path.starts_with("/search/keyword") {
            return json!({"results": []});
        }
        if path.starts_with("/discover/movie") && path.contains("page=1") {
            return json!({"results": [
                {"id": 1, "title": "Lethal Weapon", "overview": "Two cops.", "vote_count": 5000, "vote_average": 7.1},
                {"id": 2, "title": "Home Alone", "overview": "Kevin is left behind at Christmas.", "vote_count": 4000, "vote_average": 7.4, "poster_path": "/h.jpg", "release_date": "1990-11-16"},
                {"id": 3, "title": "No number", "overview": "Santa", "vote_count": 100, "vote_average": 5.0}]});
        }
        if path.starts_with("/discover/tv") && path.contains("page=1") {
            return json!({"results": [{"id": 2, "name": "The Santa Clauses", "overview": "Santa retires.", "vote_count": 100, "vote_average": 7.0}]});
        }
        match path {
            "/movie/1/external_ids" => json!({"imdb_id": "tt0093409"}),
            "/movie/2/external_ids" => json!({"imdb_id": "tt0099785"}),
            "/tv/2/external_ids" => json!({"imdb_id": "tt18075456"}),
            _ => Value::Null,
        }
    }

    fn names(r: &Value) -> Vec<&str> {
        r["items"].as_array().unwrap().iter().map(|m| m["name"].as_str().unwrap()).collect()
    }

    #[test]
    fn christmas_movies() {
        let (r, asked) = run("Christmas movies", "both", tmdb);
        assert_eq!(names(&r), ["Home Alone", "Lethal Weapon"]);
        assert_eq!(r["items"][0]["id"], "tt0099785");
        assert_eq!(r["items"][0]["type"], "movie");
        assert!(asked.iter().any(|p| p.starts_with("/discover/movie") && p.ends_with("&with_keywords=207317")), "{asked:?}");
        assert!(!asked.iter().any(|p| p.contains("/tv")));

        // Without "movies": shows too, unless the filter is on Movies.
        let (r, _) = run("christmas", "both", tmdb);
        assert_eq!(names(&r), ["Home Alone", "The Santa Clauses", "Lethal Weapon"]);
        assert_eq!(r["items"][1]["type"], "series");
        assert_eq!(names(&run("christmas", "movie", tmdb).0).len(), 2);
        assert!(step(&Args { query: "christmas movies".into(), kind: "series".into(), has_key: true, ..Args::default() }).is_none());
    }

    #[test]
    fn requests() {
        let q = |s: &str| run(s, "both", tmdb).1.into_iter().find(|p| p.starts_with("/discover")).unwrap_or_default();
        assert!(q("80s horror movies").ends_with("&with_genres=27&primary_release_date.gte=1980-01-01&primary_release_date.lte=1989-12-31"));
        assert!(q("christmas horror movies").ends_with("&with_genres=27&with_keywords=207317"));
        assert!(q("sharks movies").ends_with("&with_keywords=7"));
        assert!(q("christmas movies about sharks").ends_with("&with_keywords=207317%2C7"));
        assert!(q("korean shows").ends_with("&with_original_language=ko"));
        assert!(q("new comedies").ends_with("&with_genres=35&primary_release_date.gte=2025-01-01&primary_release_date.lte=2026-12-25"));
        // A subject TMDB has no keyword for: no titles, and no list of everything.
        let (r, asked) = run("bee movie", "both", tmdb);
        assert!(names(&r).is_empty() && !asked.iter().any(|p| p.starts_with("/discover")));
    }

    #[test]
    fn failures_and_no_key() {
        let (r, _) = run("christmas movies", "both", |_| Value::Null);
        assert!(names(&r).is_empty());
        let no_key = |q: &str| step(&Args { query: q.into(), ..Args::default() }).map(|r| r["needsKey"] == true);
        assert_eq!(no_key("christmas movies"), Some(true));
        assert_eq!(no_key("bee movie"), None);
        assert_eq!(no_key("home alone"), None);
    }
}
