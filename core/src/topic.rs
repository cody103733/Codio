//! Searching by topic: "christmas movies", "80s horror", "something cozy for a rainy day" find titles by what they are
//! about, not by their name (DESIGN.md "Searching by topic"). Everything happens on the device, with the movie data
//! (titles.rs) and the small model (encoder.rs); no website is asked.
//!
//! 1. The words that say what kind of list it is are taken out: movies or shows, "80s", "from 1999", "new", "best".
//! 2. What is left is split into tags the movie data knows ("christmas", "haunted house"). Words that are no tag go
//!    through the model, which finds the tags that mean about the same ("brain twister" -> "mind-bending").
//! 3. A title scores by how well its tags fit every part, how close its vector is to the whole, and how well known
//!    it is.

use crate::titles::{likeness, titles, Titles};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;

const SHOWN: usize = 60;

const MOVIE_WORDS: &[&str] = &["movie", "movies", "film", "films", "flick", "flicks"];
const SHOW_WORDS: &[&str] = &["show", "shows", "series", "tv", "sitcom", "sitcoms"];
pub(crate) const FILLER: &[&str] = &[
    "a", "an", "the", "any", "some", "of", "with", "about", "for", "from", "in", "on", "to", "and", "that", "are", "is", "or", "set",
    "watch", "me", "my", "i", "want", "where", "which", "something", "please", "find", "based", "like", "someone", "somebody", "people", "gets", "goes", "going", "being", "has", "have", "who", "when", "while", "you", "your",
];
/// "A list, please": says nothing about the subject.
pub(crate) const LIST: &[&str] = &["best", "top", "good", "great", "popular", "famous", "favorite", "favourite", "really"];
pub(crate) const NEW: &[&str] = &["new", "newest", "latest", "recent"];

/// What people type -> the tag in the movie data.
#[rustfmt::skip]
pub(crate) const SAME: &[(&str, &str)] = &[
    ("xmas", "christmas"), ("christmassy", "christmas"), ("x mas", "christmas"),
    ("make you cry", "tearjerker"), ("makes you cry", "tearjerker"), ("make me cry", "tearjerker"), ("tear jerker", "tearjerker"), ("sad", "tearjerker"),
    ("hilarious", "funny"), ("laugh", "funny"), ("frightening", "scary"), ("terrifying", "scary"),
    ("romcom", "romantic comedy"), ("rom com", "romantic comedy"), ("romantic", "romance"), ("love story", "romance"),
    ("scifi", "science fiction"), ("sci fi", "science fiction"), ("cartoon", "animation"), ("animated", "animation"),
    ("documentaries", "documentary"), ("biopic", "biography"), ("biographical", "biography"), ("sports", "sport"),
    ("kid", "family"), ("children", "family"), ("childrens", "family"), ("family friendly", "family"),
    ("going crazy", "madness"), ("goes crazy", "madness"), ("going insane", "madness"), ("insane", "madness"), ("crazy", "madness"),
    ("ww2", "world war ii"), ("wwii", "world war ii"), ("world war 2", "world war ii"), ("world war two", "world war ii"), ("second world war", "world war ii"),
    ("ww1", "world war i"), ("wwi", "world war i"), ("world war 1", "world war i"), ("world war one", "world war i"), ("first world war", "world war i"),
    ("actual events", "true story"), ("real life", "true story"), ("real story", "true story"), ("true events", "true story"),
    ("bollywood", "indian"), ("hindi", "indian"), ("mcu", "marvel"), ("ghibli", "studio ghibli"),
    ("feelgood", "feel good"), ("mind blowing", "mind bending"), ("mindfuck", "mind bending"), ("trippy", "mind bending"),
    ("post apocalyptic", "post apocalypse"), ("apocalyptic", "post apocalypse"), ("dystopian", "dystopia"), ("heartwarming", "heartwarming"),
    ("cowboy", "western"), ("outer space", "space"), ("gangster", "gangsters"), ("mob", "mafia"), ("spies", "spy"), ("espionage", "spy"),
];

/// Countries are a must, not a matter of more or less.
pub(crate) const NATIONS: &[&str] = &[
    "american", "british", "canadian", "australian", "irish", "french", "german", "italian", "spanish", "japanese", "south korean", "korean", "indian",
    "chinese", "hong kong", "taiwanese", "mexican", "brazilian", "argentine", "swedish", "danish", "norwegian", "finnish", "dutch", "belgian", "polish",
    "russian", "turkish", "israeli", "thai", "indonesian", "filipino", "south african", "iranian", "new zealand",
];

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct Args {
    pub query: String,
    /// The Search filter: "both", "movie" or "series".
    pub kind: String,
    /// "2026-12-25"
    pub day: String,
}

pub(crate) fn words_of(query: &str) -> Vec<String> {
    let plain: String = query
        .chars()
        .filter(|c| !matches!(c, '\'' | '\u{2019}' | '\u{2018}'))
        .map(|c| if c.is_alphanumeric() || c == '&' { c } else { ' ' })
        .collect();
    crate::music::normalise(&plain).split(' ').filter(|w| !w.is_empty()).map(str::to_string).collect()
}

/// One form for one and many: "zombies" and "zombie" (both "zomby"), "comedies" and "comedy".
fn stem(w: &str) -> String {
    if let Some(s) = w.strip_suffix("ies").or_else(|| w.strip_suffix("ie")).filter(|s| s.len() > 1) {
        return format!("{s}y");
    }
    match w {
        "wolves" => return "wolf".into(),
        "werewolves" => return "werewolf".into(),
        "thieves" => return "thief".into(),
        _ => {}
    }
    if let Some(s) = w.strip_suffix("es").filter(|s| s.ends_with("ch") || s.ends_with("sh") || s.ends_with('x') || s.ends_with("ss") || s.ends_with("ro")) {
        return s.to_string();
    }
    match w.strip_suffix('s') {
        Some(s) if s.len() > 2 && !s.ends_with(['s', 'u', 'i']) => s.to_string(),
        _ => w.to_string(),
    }
}

pub(crate) fn key(text: &str) -> String {
    words_of(text).iter().map(|w| stem(w)).collect::<Vec<_>>().join(" ")
}

/// The tags by their words, made once for each data file.
pub(crate) struct Index {
    version: String,
    pub(crate) by_key: HashMap<String, usize>,
    pub(crate) keys: Vec<String>,
}

pub(crate) fn index(t: &Titles) -> std::sync::Arc<Index> {
    use std::sync::{Arc, Mutex};
    /// The movie data's and the music data's.
    static LAST: Mutex<Vec<Arc<Index>>> = Mutex::new(Vec::new());
    let version = format!("{}/{}/{}", t.version(), t.len(), t.tags.len());
    let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(i) = last.iter().find(|i| i.version == version) {
        return i.clone();
    }
    let keys: Vec<String> = t.tags.iter().map(|g| key(g)).collect();
    let mut by_key = HashMap::new();
    keys.iter().enumerate().for_each(|(i, k)| {
        by_key.entry(k.clone()).or_insert(i);
    });
    let i = Arc::new(Index { version, by_key, keys });
    if last.len() >= 2 {
        last.remove(0);
    }
    last.push(i.clone());
    i
}

/// "80s", "1980s", "eighties" -> 1980-1989.
pub(crate) fn decade(w: &str) -> Option<(u16, u16)> {
    let named = ["twenties", "thirties", "forties", "fifties", "sixties", "seventies", "eighties", "nineties"];
    let from = if let Some(i) = named.iter().position(|n| *n == w) {
        1920 + 10 * i as u16
    } else {
        let n = w.strip_suffix('s')?;
        if !n.ends_with('0') || !n.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        match (n.len(), n.parse::<u16>().ok()?) {
            (2, d) if d >= 30 => 1900 + d,
            (2, d) => 2000 + d,
            (4, y) if (1900..=2090).contains(&y) => y,
            _ => return None,
        }
    };
    Some((from, from + 9))
}

#[derive(Debug, PartialEq)]
pub(crate) enum Part {
    /// A tag of the movie data.
    Tag(usize),
    /// Words that are none.
    Loose(String),
}

#[derive(Debug, Default)]
struct Plan {
    parts: Vec<Part>,
    nations: Vec<usize>,
    /// The subject as typed, for the model.
    subject: String,
    /// First and last year.
    years: Option<(u16, u16)>,
    /// "movies like Inception": the title.
    like: Option<usize>,
    movies: bool,
    shows: bool,
    /// Where the titles go among those found by name (see `search::merged`).
    place: u8,
}

fn parse(query: &str, day: &str, t: &Titles, x: &Index) -> Option<Plan> {
    let words = words_of(query);
    let is = |list: &[&str], w: &str| list.contains(&w);
    let (movies, shows) = (words.iter().any(|w| is(MOVIE_WORDS, w)), words.iter().any(|w| is(SHOW_WORDS, w)));
    let marked = movies || shows;
    let this_year: u16 = day.get(..4).and_then(|y| y.parse().ok()).unwrap_or(0);
    let mut p = Plan { movies: movies || !shows, shows: shows || !movies, ..Plan::default() };
    if let Some(at) = words.iter().position(|w| w == "like").filter(|_| marked) {
        let name = words[at + 1..].join(" ");
        let same = |i: &usize| {
            let n = words_of(t.name(*i)).join(" ");
            n == name || n.strip_prefix("the ") == Some(&name)
        };
        // The list runs from the best known down, so of two films with one name it's the one people mean.
        p.like = (0..t.len()).find(same).filter(|_| !name.is_empty());
        if p.like.is_some() {
            return Some(p);
        }
    }
    let tag = |text: &str| {
        let same = SAME.iter().find(|s| s.0 == text).map_or(text, |s| s.1);
        x.by_key.get(&key(same)).copied()
    };
    let mut subject: Vec<&str> = Vec::new();
    let mut loose: Vec<&str> = Vec::new();
    let (mut asks, mut new) = (false, false);
    let mut i = 0;
    let flush = |loose: &mut Vec<&str>, p: &mut Plan| {
        // Fillers count inside a phrase ("lost in space"), not around it or alone.
        while loose.last().is_some_and(|w| is(FILLER, w)) {
            loose.pop();
        }
        if !loose.is_empty() {
            p.parts.push(Part::Loose(loose.join(" ")));
            loose.clear();
        }
    };
    'words: while i < words.len() {
        let w = words[i].as_str();
        // The longest tag first: "haunted house" before "house".
        for n in (1..=5.min(words.len() - i)).rev() {
            if n == 1 && (is(MOVIE_WORDS, w) || is(SHOW_WORDS, w) || is(FILLER, w) || is(LIST, w) || is(NEW, w)) {
                break;
            }
            let text = words[i..i + n].join(" ");
            let Some(g) = tag(&text) else { continue };
            flush(&mut loose, &mut p);
            if is(NATIONS, &t.tags[g]) {
                p.nations.push(g);
            } else if !p.parts.contains(&Part::Tag(g)) {
                p.parts.push(Part::Tag(g));
            }
            words[i..i + n].iter().for_each(|w| subject.push(w));
            i += n;
            continue 'words;
        }
        i += 1;
        if let Some(d) = decade(w) {
            p.years = Some(d);
            flush(&mut loose, &mut p);
        } else if is(NEW, w) {
            new = true;
        } else if marked && w.len() == 4 && w.parse::<u16>().is_ok_and(|y| y >= 1900 && y <= this_year + 1) {
            let y = w.parse().unwrap_or(0);
            p.years = Some((y, y));
        } else if is(MOVIE_WORDS, w) || is(SHOW_WORDS, w) {
            flush(&mut loose, &mut p);
        } else if is(LIST, w) {
            asks = true;
        } else if !is(FILLER, w) || !loose.is_empty() {
            loose.push(w);
            subject.push(w);
        }
    }
    flush(&mut loose, &mut p);
    p.subject = subject.join(" ");
    if new {
        p.years = p.years.or(Some((this_year.saturating_sub(1), this_year)));
    }
    let unknown = p.parts.iter().any(|x| matches!(x, Part::Loose(_)));
    if p.parts.is_empty() && p.nations.is_empty() && (p.years.is_none() || !marked) {
        return None;
    }
    let typed = words.join(" ");
    // Only names with the same first letter are looked at closely.
    let first = |s: &str| s.chars().find(|c| c.is_alphanumeric()).map(|c| c.to_ascii_lowercase()).filter(char::is_ascii);
    let start = first(&typed);
    let named = |whole: bool| {
        (0..t.len()).find(|i| {
            let n = t.name(*i);
            let bare = n.strip_prefix("The ").unwrap_or(n);
            let close = |s: &str| start.is_none() || first(s).is_none() || first(s) == start;
            if !close(n) && !close(bare) {
                return false;
            }
            let n = words_of(t.name(*i)).join(" ");
            let bare = n.strip_prefix("the ").unwrap_or(&n);
            n == typed || bare == typed || (!whole && (n.starts_with(&typed) || bare.starts_with(&typed)))
        })
    };
    if unknown && !marked && !asks {
        // Most likely a title, or the start of one being typed.
        if p.subject.split(' ').count() < 2 || named(false).is_some() {
            return None;
        }
    }
    // A film that is really called that comes first ("Alien", "Scary Movie"), and so do names when the words are vague.
    p.place = if unknown {
        if marked || asks { 1 } else { 2 }
    } else if named(true).is_some_and(|i| t.popularity(i) >= 0.4) {
        if marked { 1 } else { 2 }
    } else if marked || asks {
        0
    } else {
        1
    };
    Some(p)
}

/// How well each tag fits a part, 0 to 1.
pub(crate) fn fits(part: &Part, t: &Titles, x: &Index) -> (Vec<f32>, Option<Vec<f32>>) {
    let (text, vector, own) = match part {
        Part::Tag(g) => (x.keys[*g].clone(), Some(t.tag_vector(*g).iter().map(|v| *v as f32 / 127.0).collect::<Vec<_>>()), Some(*g)),
        Part::Loose(s) => (key(s), crate::titles::encoder().map(|e| e.encode(s)).filter(|v| v.len() == t.dim()), None),
    };
    let words: Vec<&str> = text.split(' ').filter(|w| !FILLER.contains(w)).collect();
    let scores = (0..t.tags.len())
        .map(|g| {
            if Some(g) == own {
                return 1.0;
            }
            let has: Vec<&str> = x.keys[g].split(' ').collect();
            let shared = words.iter().filter(|w| has.contains(w)).count();
            // "christmas" in "christmas comedy" is worth nearly all; one word of two only a little.
            let by_words = if shared == 0 {
                0.0
            } else if shared == words.len() {
                0.65 + 0.3 * shared as f32 / has.len() as f32
            } else {
                0.4 * shared as f32 / words.len().max(has.len()) as f32
            };
            let by_meaning = vector.as_ref().map_or(0.0, |v| ((likeness(v, t.tag_vector(g)) - 0.42) / 0.4).clamp(0.0, 1.0) * 0.8);
            f32::max(by_words, by_meaning)
        })
        .collect();
    (scores, vector)
}

/// The nearest titles to one ("movies like Inception"), well-known ones a bit first.
fn alike(p: &Plan, t: &Titles, to: usize) -> Vec<usize> {
    let v: Vec<f32> = t.vector(to).iter().map(|v| *v as f32 / 127.0).collect();
    let mut found: Vec<(f32, usize)> = (0..t.len())
        .filter(|i| *i != to && if t.series(*i) { p.shows } else { p.movies })
        .map(|i| (likeness(&v, t.vector(i)) + 0.25 * t.popularity(i), i))
        .collect();
    found.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    found.truncate(SHOWN);
    found.into_iter().map(|f| f.1).collect()
}

fn find(p: &Plan, t: &Titles, x: &Index) -> Vec<usize> {
    if let Some(to) = p.like {
        return alike(p, t, to);
    }
    let parts: Vec<_> = p.parts.iter().map(|part| fits(part, t, x)).collect();
    let mut whole = vec![0f32; t.dim()];
    if p.parts.len() > 1 && p.parts.iter().any(|x| matches!(x, Part::Loose(_))) {
        if let Some(v) = crate::titles::encoder().map(|e| e.encode(&p.subject)).filter(|v| v.len() == t.dim()) {
            whole = v;
        }
    } else {
        parts.iter().filter_map(|x| x.1.as_ref()).for_each(|v| whole.iter_mut().zip(v).for_each(|(a, b)| *a += b));
        crate::encoder::unit(&mut whole);
    }
    let whole = whole.iter().any(|v| *v != 0.0).then(|| t.centred(&whole));
    // Words that no tag comes near only count through the whole.
    let told: Vec<_> = parts.iter().filter(|x| x.0.iter().any(|s| *s >= 0.3)).collect();
    // A list by likeness, or only words no tag comes near: the plot has to be close.
    let least = if told.is_empty() && !parts.is_empty() { 0.3 } else { 0.0 };
    let mut found: Vec<(f32, f32, usize)> = Vec::new();
    for i in 0..t.len() {
        if !(if t.series(i) { p.shows } else { p.movies }) || p.years.is_some_and(|y| !(y.0..=y.1).contains(&t.year(i))) {
            continue;
        }
        if !p.nations.iter().all(|n| t.tags_of(i).any(|g| g == *n)) {
            continue;
        }
        let mut fit = 1f32;
        for (scores, _) in &told {
            let (mut best, mut next) = (0f32, 0f32);
            for g in t.tags_of(i) {
                let s = scores[g];
                if s > best {
                    (best, next) = (s, best);
                } else if s > next {
                    next = s;
                }
            }
            fit *= (best + 0.15 * next).max(0.08);
        }
        if !told.is_empty() {
            fit = fit.powf(1.0 / told.len() as f32);
        }
        let near = whole.as_ref().map_or(0.0, |w| likeness(w, t.vector(i)).max(0.0));
        // Nothing in its tags says so: only when the plot is very close.
        if near < least || (!told.is_empty() && fit < 0.3 && near < 0.35) {
            continue;
        }
        found.push((fit + 0.6 * near + 0.45 * t.popularity(i), fit, i));
    }
    // Popular titles that fit only half as well as the best ones ("It" among spooky films for kids) are left out.
    let top = found.iter().map(|f| f.1).fold(0.0, f32::max);
    found.retain(|f| f.1 >= 0.55 * top);
    found.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    found.truncate(SHOWN);
    found.into_iter().map(|f| f.2).collect()
}

/// A title as the apps' pages expect it. The poster comes from the same place as the catalogs' own.
pub fn meta(t: &Titles, i: usize) -> Value {
    let n = t.info(i);
    let mut m = json!({
        "id": n.imdb, "type": if n.series { "series" } else { "movie" }, "name": n.name, "genres": &n.genres[..n.genres.len().min(3)],
        "poster": format!("https://images.metahub.space/poster/small/{}/img", n.imdb),
        "background": format!("https://images.metahub.space/background/medium/{}/img", n.imdb),
    });
    if n.year > 0 {
        m["releaseInfo"] = json!(n.year.to_string());
    }
    m
}

/// None: not a topic, or the movie data isn't here yet. Otherwise {place, items}.
pub fn search(a: &Args) -> Option<Value> {
    let t = titles()?;
    let x = index(&t);
    let mut p = parse(&a.query, &a.day, &t, &x)?;
    match a.kind.as_str() {
        "movie" => p.shows = false,
        "series" => p.movies = false,
        _ => {}
    }
    let items: Vec<Value> = find(&p, &t, &x).into_iter().map(|i| meta(&t, i)).collect();
    (!items.is_empty()).then(|| json!({ "place": p.place, "items": items }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::titles::{pack, Bytes, Source};

    /// Tag vectors are one number each, so only the words count here; the model has its own check (titles/check.py).
    fn data() -> Titles {
        let tags = ["christmas", "christmas comedy", "heist", "Horror", "zombies", "haunted house", "world war ii", "south korean", "romantic comedy", "space",
            "tearjerker", "mind-bending", "Comedy", "aliens"];
        let n = tags.len();
        let one = |i: usize| (0..n).map(|j| (i == j) as u8 as f32).collect::<Vec<f32>>();
        let t = |id: u32, name: &str, year: u16, pop: f32, series: bool, g: &[&str]| Source {
            imdb: format!("tt{id:07}"), name: name.into(), year, popularity: pop, series, genres: vec![], tags: g.iter().map(|s| s.to_string()).collect(),
            vector: g.iter().fold(vec![0.0; n], |mut v, s| { v[tags.iter().position(|x| x == s).unwrap()] = 1.0; v }),
        };
        let list = [
            t(1, "Alien", 1979, 0.9, false, &["Horror", "space", "aliens"]),
            t(2, "Home Alone", 1990, 0.9, false, &["christmas comedy", "Comedy"]),
            t(3, "Die Hard", 1988, 0.8, false, &["christmas", "heist"]),
            t(4, "Kingdom", 2019, 0.6, true, &["zombies", "south korean", "Horror"]),
            t(5, "Train to Busan", 2016, 0.7, false, &["zombies", "south korean", "tearjerker"]),
            t(6, "Poltergeist", 1982, 0.6, false, &["haunted house", "Horror"]),
            t(7, "Elf", 2003, 0.8, false, &["christmas", "Comedy"]),
        ];
        let tags: Vec<(String, Vec<f32>)> = tags.iter().enumerate().map(|(i, g)| (g.to_string(), one(i))).collect();
        Titles::open(Bytes::Memory(pack(&list, &tags, &vec![0.0; n], 1))).unwrap()
    }

    fn names(q: &str) -> Option<(u8, Vec<String>)> {
        let t = data();
        let x = index(&t);
        let p = parse(q, "2026-12-25", &t, &x)?;
        Some((p.place, find(&p, &t, &x).into_iter().map(|i| t.name(i).to_string()).collect()))
    }

    fn found(q: &str) -> Vec<String> {
        names(q).unwrap_or_else(|| panic!("no topic: {q}")).1
    }

    #[test]
    fn finds_by_topic() {
        assert_eq!(found("Christmas movies"), ["Die Hard", "Elf", "Home Alone"]);
        assert_eq!(found("xmas"), ["Die Hard", "Elf", "Home Alone"]);
        assert_eq!(found("zombie movies"), ["Train to Busan"]);
        assert_eq!(found("zombies"), ["Train to Busan", "Kingdom"]);
        assert_eq!(found("korean zombie shows"), ["Kingdom"]);
        assert_eq!(found("80s horror"), ["Poltergeist"]);
        assert_eq!(found("movies that make you cry"), ["Train to Busan"]);
        assert_eq!(found("christmas heist")[0], "Die Hard");
        assert_eq!(found("movies from 1990"), ["Home Alone"]);
        assert_eq!(found("shows like train to busan"), ["Kingdom"]);
        assert!(!found("movies like alien").contains(&"Alien".to_string()));
        assert_eq!(found("scary haunted houses")[0], "Poltergeist");
    }

    #[test]
    fn titles_are_no_topics() {
        for q in ["home alone", "home al", "the office", "interstellar", "movies", "", "the", "1917", "new", "best"] {
            assert!(names(q).is_none(), "{q}");
        }
    }

    #[test]
    fn places() {
        assert_eq!(names("christmas movies").unwrap().0, 0);
        assert_eq!(names("christmas").unwrap().0, 1);
        assert_eq!(names("alien").unwrap().0, 2); // The film first.
        assert_eq!(names("alien movies").unwrap().0, 0);
    }

    #[test]
    fn stems() {
        for (a, b) in [("zombies", "zomby"), ("zombie", "zomby"), ("comedies", "comedy"), ("witches", "witch"), ("heroes", "hero"), ("sharks", "shark"), ("chess", "chess"), ("wolves", "wolf")] {
            assert_eq!(stem(a), b);
        }
        assert_eq!(decade("90s"), Some((1990, 1999)));
        assert_eq!(decade("20s"), Some((2020, 2029)));
        assert_eq!(decade("boss"), None);
    }
}
