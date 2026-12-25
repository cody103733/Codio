//! Music by mood and by taste (DESIGN.md "Music by mood"): "rainy day jazz", "80s synth pop", "like Norah Jones" find
//! artists and albums by what they sound like, and what you play and heart picks the ones suggested to you. Everything
//! happens on the device, with the music data (tunes.bin, made by tunes/make.py) and the search model the movies use.
//!
//! tunes.bin is a movie data file (titles.rs) with artists and albums in it instead of movies and shows, and at its
//! end, for each of them, its MusicBrainz id, an album's artist, and how many of its first tags are genres.

use crate::foryou::{dot, scored, taste, varied, Best, Info, Mine, Query, Scored, Seed};
use crate::titles::{likeness, Bytes, Cursor, Titles};
use crate::topic::{decade, fits, index, key, words_of, Index, Part, FILLER, LIST, NATIONS, NEW};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, RwLock};

const MARK: &[u8; 8] = b"CODIOU01";
/// Bytes per artist or album: its id, an album's artist's id, how many genres (the top bit: its moods were written by hand).
const RECORD: usize = 33;
type Id = [u8; 16];

pub struct Tunes {
    t: Titles,
    /// `RECORD` each.
    records: Vec<u8>,
    /// Where each album's artist name ends in `by`.
    ends: Vec<u32>,
    by: String,
    by_id: HashMap<Id, u32>,
}

fn id_of(text: &str) -> Option<Id> {
    let hex: Vec<u8> = text.bytes().filter(|b| *b != b'-').collect();
    if hex.len() != 32 {
        return None;
    }
    let mut out = [0; 16];
    for (o, h) in out.iter_mut().zip(hex.chunks_exact(2)) {
        *o = u8::from_str_radix(std::str::from_utf8(h).ok()?, 16).ok()?;
    }
    Some(out)
}

fn id_text(id: &[u8]) -> String {
    let hex: String = id.iter().map(|b| format!("{b:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &hex[..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..])
}

impl Tunes {
    pub fn open(bytes: Bytes) -> Option<Tunes> {
        let t = Titles::open(bytes)?;
        let mut c = Cursor::new(t.rest());
        if c.take(8)? != MARK {
            return None;
        }
        let records = c.take(t.len().checked_mul(RECORD)?)?.to_vec();
        let ends: Vec<u32> = (0..t.len()).map(|_| c.u32()).collect::<Option<_>>()?;
        let by = String::from_utf8(c.take(ends.last().map_or(0, |e| *e as usize))?.to_vec()).ok()?;
        if ends.windows(2).any(|w| w[0] > w[1]) || ends.iter().any(|e| !by.is_char_boundary(*e as usize)) {
            return None;
        }
        let by_id = records.chunks_exact(RECORD).enumerate().filter_map(|(i, r)| Some((r[..16].try_into().ok()?, i as u32))).collect();
        Some(Tunes { records, ends, by, by_id, t })
    }

    pub fn titles(&self) -> &Titles {
        &self.t
    }
    fn at(&self, id: &str) -> Option<usize> {
        self.by_id.get(&id_of(id)?).map(|i| *i as usize)
    }
    fn is_album(&self, i: usize) -> bool {
        self.t.series(i)
    }
    fn id(&self, i: usize) -> String {
        id_text(&self.records[i * RECORD..i * RECORD + 16])
    }
    /// The artist's id: an album's, or its own.
    fn artist(&self, i: usize) -> &[u8] {
        let at = i * RECORD + if self.is_album(i) { 16 } else { 0 };
        &self.records[at..at + 16]
    }
    fn by(&self, i: usize) -> &str {
        let from = if i == 0 { 0 } else { self.ends[i - 1] as usize };
        &self.by[from..self.ends[i] as usize]
    }
    fn genre_count(&self, i: usize) -> usize {
        (self.records[i * RECORD + 32] & 0x7f) as usize
    }
    fn by_hand(&self, i: usize) -> bool {
        self.records[i * RECORD + 32] & 0x80 != 0
    }
    fn genres(&self, i: usize) -> Vec<String> {
        self.t.tags_of(i).take(self.genre_count(i)).map(|g| self.t.tags[g].clone()).collect()
    }

    /// As the apps' Music pages expect it (musicweb.rs has the same shapes).
    fn item(&self, i: usize) -> Value {
        let id = self.id(i);
        if !self.is_album(i) {
            let g = self.genres(i);
            return json!({ "id": id, "name": self.t.name(i), "detail": (!g.is_empty()).then(|| capital(&g[..g.len().min(2)].join(" · "))) });
        }
        let year = self.t.year(i);
        let artist = Some(self.artist(i)).filter(|a| a.iter().any(|b| *b != 0)).map(id_text);
        json!({
            "id": id, "title": self.t.name(i), "artist": self.by(i), "artistMbid": artist,
            "year": (year > 0).then(|| year.to_string()), "artworkURL": crate::musicweb::cover_url(&id, 250),
        })
    }
}

impl crate::foryou::Titles for Tunes {
    fn len(&self) -> usize {
        self.t.len()
    }
    fn find(&self, id: &str) -> Option<usize> {
        self.at(id)
    }
    fn vector(&self, i: usize) -> &[i8] {
        self.t.vector(i)
    }
    fn info(&self, i: usize) -> Info {
        Info {
            imdb: self.id(i), series: self.is_album(i), name: self.t.name(i).into(), year: self.t.year(i).into(), genres: self.genres(i),
            popularity: self.t.popularity(i),
        }
    }
    fn popularity(&self, i: usize) -> f32 {
        self.t.popularity(i)
    }
}

/// Only the artists, or only the albums: `list` has their places in the file, in order.
struct Half<'a> {
    t: &'a Tunes,
    list: Vec<usize>,
}

impl crate::foryou::Titles for Half<'_> {
    fn len(&self) -> usize {
        self.list.len()
    }
    fn find(&self, id: &str) -> Option<usize> {
        self.list.binary_search(&self.t.at(id)?).ok()
    }
    fn vector(&self, i: usize) -> &[i8] {
        self.t.vector(self.list[i])
    }
    fn info(&self, i: usize) -> Info {
        self.t.info(self.list[i])
    }
    fn popularity(&self, i: usize) -> f32 {
        self.t.t.popularity(self.list[i])
    }
}

fn capital(s: &str) -> String {
    let mut c = s.chars();
    c.next().map(|f| f.to_uppercase().chain(c).collect()).unwrap_or_default()
}

static OPEN: RwLock<Option<Arc<Tunes>>> = RwLock::new(None);

/// The music data; None until an app has opened it.
pub fn tunes() -> Option<Arc<Tunes>> {
    OPEN.read().ok()?.clone()
}

/// Puts new data in place; false (and nothing changes) when the file is broken.
pub fn set_tunes(bytes: Bytes) -> bool {
    let Some(t) = Tunes::open(bytes) else { return false };
    OPEN.write().map(|mut o| *o = Some(Arc::new(t))).is_ok()
}

/// What tunes/make.py adds to the end of the file `titles::pack` made: for each (id, artist's id, genres, artist).
pub fn pack_end(list: &[(String, String, u8, String)]) -> Vec<u8> {
    let mut b = MARK.to_vec();
    for (id, artist, genres, _) in list {
        b.extend(id_of(id).unwrap_or_default());
        b.extend(id_of(artist).unwrap_or_default());
        b.push(*genres);
    }
    let mut end = 0u32;
    for x in list {
        end += x.3.len() as u32;
        b.extend(end.to_le_bytes());
    }
    list.iter().for_each(|x| b.extend(x.3.as_bytes()));
    b
}

// ---------------------------------------------------------------- by mood

const ARTIST_WORDS: &[&str] = &["artist", "artists", "band", "bands", "singer", "singers", "musician", "musicians", "group", "groups"];
const ALBUM_WORDS: &[&str] = &["album", "albums", "record", "records"];
const MUSIC_WORDS: &[&str] = &["music", "song", "songs", "tune", "tunes", "playlist", "playlists", "vibe", "vibes", "mix", "track", "tracks", "sounds", "stuff"];
const MOOD_FILLER: &[&str] = &["to", "while", "when", "im", "feeling", "mood", "listen", "play", "day", "time"];

/// What people type -> the tag in the music data.
#[rustfmt::skip]
const SAME: &[(&str, &str)] = &[
    ("hip hop", "hip-hop"), ("rap", "hip-hop"), ("rnb", "r&b"), ("r and b", "r&b"), ("rhythm and blues", "r&b"), ("edm", "electronic dance music"),
    ("xmas", "christmas"), ("holiday", "christmas"), ("studying", "study"), ("homework", "study"), ("focus", "study"), ("concentration", "study"), ("work out", "workout"),
    ("gym", "workout"), ("running", "workout"), ("exercise", "workout"), ("sleeping", "sleep"), ("fall asleep", "sleep"), ("bedtime", "sleep"), ("relaxing", "calm"), ("relax", "calm"),
    ("chill", "chill"), ("chilled", "chill"), ("chillout", "chill"), ("mellow", "mellow"), ("driving", "road trip"), ("drive", "road trip"), ("sad", "sad"), ("depressing", "sad"),
    ("breakup", "heartbreak"), ("break up", "heartbreak"), ("broken heart", "heartbreak"), ("happy", "happy"), ("cheerful", "happy"), ("feel good", "feel-good"),
    ("love songs", "romantic"), ("romance", "romantic"), ("dinner", "dinner party"), ("raining", "rainy day"), ("rainy", "rainy day"), ("rain", "rainy day"),
    ("pump up", "energetic"), ("hype", "energetic"), ("upbeat", "upbeat"), ("dancing", "dance party"), ("party", "dance party"), ("club", "dance party"), ("late night", "late night"),
    ("night", "late night"), ("summer", "summer"), ("beach", "summer"), ("oldies", "1950s"), ("acoustic guitar", "acoustic"), ("no words", "instrumental"), ("without words", "instrumental"),
    ("movie", "film score"), ("soundtrack", "film score"), ("worship", "contemporary worship music"), ("christian", "contemporary christian music"),
    ("country", "country"), ("classical", "classical"), ("female", "female vocals"), ("women", "female vocals"), ("woman", "female vocals"), ("kpop", "k-pop"), ("jpop", "j-pop"), ("lofi", "lo-fi"), ("lofi beats", "instrumental hip-hop"), ("lofi hip hop", "instrumental hip-hop"),
];

#[derive(Default)]
struct Plan {
    parts: Vec<Part>,
    /// Countries and decades: a must, not a matter of more or less.
    musts: Vec<usize>,
    years: Option<(u16, u16)>,
    subject: String,
    artists: bool,
    albums: bool,
    /// Before what was found by name, or after it.
    first: bool,
}

fn plan(query: &str, t: &Tunes, x: &Index, this_year: u16) -> Option<Plan> {
    let words = words_of(query);
    let is = |list: &[&str], w: &str| list.contains(&w);
    let any = |list: &[&str]| words.iter().any(|w| is(list, w));
    let (artists, albums) = (any(ARTIST_WORDS), any(ALBUM_WORDS));
    let marked = artists || albums || any(MUSIC_WORDS);
    let mut p = Plan { artists: artists || !albums, albums: albums || !artists, ..Plan::default() };
    let tag = |text: &str| {
        let same = SAME.iter().find(|s| s.0 == text).map_or(text, |s| s.1);
        x.by_key.get(&key(same)).copied()
    };
    let (mut subject, mut loose): (Vec<&str>, Vec<&str>) = (vec![], vec![]);
    let (mut asks, mut new) = (false, false);
    let flush = |loose: &mut Vec<&str>, p: &mut Plan| {
        while loose.last().is_some_and(|w| is(FILLER, w) || is(MOOD_FILLER, w)) {
            loose.pop();
        }
        if !loose.is_empty() {
            p.parts.push(Part::Loose(loose.join(" ")));
            loose.clear();
        }
    };
    let quiet = |w: &str| is(FILLER, w) || is(MOOD_FILLER, w) || is(LIST, w) || is(NEW, w) || is(ARTIST_WORDS, w) || is(ALBUM_WORDS, w) || is(MUSIC_WORDS, w);
    let mut i = 0;
    'words: while i < words.len() {
        let w = words[i].as_str();
        if let Some((from, to)) = decade(w) {
            flush(&mut loose, &mut p);
            match x.by_key.get(&key(&format!("{from}s"))) {
                Some(g) => p.musts.push(*g),
                None => p.years = Some((from, to)),
            }
            i += 1;
            continue;
        }
        for n in (1..=4.min(words.len() - i)).rev() {
            if n == 1 && quiet(w) {
                break;
            }
            let text = words[i..i + n].join(" ");
            let Some(g) = tag(&text) else { continue };
            flush(&mut loose, &mut p);
            if is(NATIONS, &t.t.tags[g]) {
                p.musts.push(g);
            } else if !p.parts.contains(&Part::Tag(g)) {
                p.parts.push(Part::Tag(g));
            }
            words[i..i + n].iter().for_each(|w| subject.push(w));
            i += n;
            continue 'words;
        }
        i += 1;
        if is(NEW, w) {
            new = true;
        } else if is(LIST, w) {
            asks = true;
        } else if is(ARTIST_WORDS, w) || is(ALBUM_WORDS, w) || is(MUSIC_WORDS, w) {
            flush(&mut loose, &mut p);
        } else if !(is(FILLER, w) || is(MOOD_FILLER, w)) || !loose.is_empty() {
            loose.push(w);
            subject.push(w);
        }
    }
    flush(&mut loose, &mut p);
    p.subject = subject.join(" ");
    if new && (marked || !p.parts.is_empty()) {
        p.years = p.years.or(Some((this_year.saturating_sub(2), this_year)));
    }
    if p.parts.is_empty() && p.musts.is_empty() && (p.years.is_none() || !marked) {
        return None;
    }
    let unknown = p.parts.iter().filter(|x| matches!(x, Part::Loose(_))).count();
    // Most searches are for a name or a song: words Codio can't place only count when the rest says it's a mood.
    if unknown > 0 && !marked && !asks && unknown == p.parts.len() && p.musts.is_empty() {
        return None;
    }
    let typed = words.join(" ");
    let named = named(t, &typed).is_some_and(|i| t.t.popularity(i) >= 0.35);
    p.first = !named && (marked || asks || unknown == 0);
    Some(p)
}

/// The best known artist or album that is called exactly this.
fn named(t: &Tunes, typed: &str) -> Option<usize> {
    let start = typed.chars().next()?;
    let plain = |n: &str| words_of(n).join(" ");
    let typed = typed.strip_prefix("the ").unwrap_or(typed);
    (0..t.t.len()).find(|i| {
        let n = t.t.name(*i);
        // Only names that can be it are looked at closely.
        let first = |s: &str| s.chars().next().map_or(true, |c| !c.is_ascii_alphanumeric() || c.to_ascii_lowercase() == start);
        let bare = n.strip_prefix("The ").unwrap_or(n);
        n.len() < typed.len() + 24 && (first(n) || first(bare)) && { let p = plain(bare); p == typed }
    })
}

/// Goes through the best of `found` and keeps artists or albums, at most `each` albums of one artist.
fn take(t: &Tunes, found: &[usize], albums: bool, n: usize, each: usize) -> Vec<usize> {
    let mut by: HashMap<&[u8], usize> = HashMap::new();
    found
        .iter()
        .copied()
        .filter(|i| t.is_album(*i) == albums)
        .filter(|i| {
            let c = by.entry(t.artist(*i)).or_default();
            *c += 1;
            *c <= each
        })
        .take(n)
        .collect()
}

fn find(p: &Plan, t: &Tunes, x: &Index) -> Vec<usize> {
    let titles = &t.t;
    let parts: Vec<_> = p.parts.iter().map(|part| fits(part, titles, x)).collect();
    let mut whole = vec![0f32; titles.dim()];
    if p.parts.len() > 1 && p.parts.iter().any(|x| matches!(x, Part::Loose(_))) {
        if let Some(v) = crate::titles::encoder().map(|e| e.encode(&p.subject)).filter(|v| v.len() == titles.dim()) {
            whole = v;
        }
    } else {
        parts.iter().filter_map(|x| x.1.as_ref()).for_each(|v| whole.iter_mut().zip(v).for_each(|(a, b)| *a += b));
        crate::encoder::unit(&mut whole);
    }
    let whole = whole.iter().any(|v| *v != 0.0).then(|| titles.centred(&whole));
    let told: Vec<_> = parts.iter().filter(|x| x.0.iter().any(|s| *s >= 0.3)).collect();
    let mut found: Vec<(f32, usize)> = Vec::new();
    for i in 0..titles.len() {
        if !p.musts.iter().all(|n| titles.tags_of(i).any(|g| g == *n)) || p.years.is_some_and(|y| !(y.0..=y.1).contains(&titles.year(i))) {
            continue;
        }
        let mut fit = 1f32;
        for (scores, _) in &told {
            let (mut best, mut next) = (0f32, 0f32);
            let (genres, sure) = (t.genre_count(i), t.by_hand(i));
            for (n, g) in titles.tags_of(i).enumerate() {
                // An artist's first genres are what they are known for.
                // A mood someone wrote down says more than one its genre usually has.
                let s = scores[g] * if n >= genres && sure { 1.1 } else { 1.0 - 0.03 * n.min(8) as f32 };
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
        let near = whole.as_ref().map_or(0.0, |w| likeness(w, titles.vector(i)).max(0.0));
        // Sounding a bit like it is enough when that is all there is to go by, not when a tag was asked for.
        if !parts.is_empty() && fit < 0.3 && (told.len() == parts.len() || near < 0.35) {
            continue;
        }
        found.push((fit + 0.6 * near + 0.45 * titles.popularity(i), i));
    }
    found.sort_by(|a, b| b.0.total_cmp(&a.0));
    found.into_iter().map(|f| f.1).collect()
}

/// The ones most like one artist or album, best first.
fn near(t: &Tunes, at: usize) -> Vec<usize> {
    let v: Vec<f32> = t.t.vector(at).iter().map(|x| *x as f32 / 127.0).collect();
    let q = Query::new(&v);
    let mut best = Best::new(400);
    (0..t.t.len()).filter(|i| *i != at && t.artist(*i) != t.artist(at)).for_each(|i| best.offer(i, q.like(t.t.vector(i)) + 0.15 * t.t.popularity(i)));
    // Of those, first the ones that share its genres.
    let mine = t.genres(at);
    let other = |i: usize| {
        let its = t.genres(i);
        let most = mine.len().min(its.len()).min(3);
        if most == 0 { 0.5 } else { 1.0 - its.iter().filter(|g| mine.contains(g)).count().min(most) as f32 / most as f32 }
    };
    let mut found: Vec<(usize, f32)> = best.done().into_iter().map(|(i, like)| (i, like - 0.2 * other(i))).collect();
    found.sort_by(|a, b| b.1.total_cmp(&a.1));
    found.into_iter().map(|x| x.0).collect()
}

fn row(t: &Tunes, id: &str, title: String, list: &[usize]) -> Option<Value> {
    let kind = if t.is_album(*list.first()?) { "albums" } else { "artists" };
    Some(json!({ "id": id, "title": title, "kind": kind, "items": list.iter().map(|i| t.item(*i)).collect::<Vec<_>>() }))
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct MoodArgs {
    pub query: String,
    /// "2026-12-25"
    pub day: String,
    /// Not interested: artist and album ids.
    pub hidden: Vec<String>,
}

/// `musicMood`: {first, rows: [{id, title, kind: "artists" or "albums", items}]}, or None when the words are a name, or
/// the music data isn't here yet. `first`: these rows go before what was found by name, else after it.
pub fn mood(a: &MoodArgs) -> Option<Value> {
    let t = tunes()?;
    mood_in(&t, a)
}

fn mood_in(t: &Tunes, a: &MoodArgs) -> Option<Value> {
    let words = words_of(&a.query);
    let hidden: HashSet<Id> = a.hidden.iter().filter_map(|h| id_of(h)).collect();
    let shown = |list: Vec<usize>| -> Vec<usize> {
        list.into_iter().filter(|i| !hidden.contains(t.artist(*i)) && !id_of(&t.id(*i)).is_some_and(|x| hidden.contains(&x))).collect()
    };
    // "like Norah Jones", "music similar to Radiohead"
    let like = words.iter().rposition(|w| w == "like" || w == "similar").map(|n| {
        let rest = &words[n + 1..];
        rest.strip_prefix(&["to".to_string()][..]).unwrap_or(rest).join(" ")
    });
    let (title, first, artists, albums, found) = match like.filter(|n| !n.is_empty()).and_then(|n| named(t, &n)) {
        Some(at) => (format!("like {}", t.t.name(at)), true, true, true, shown(near(t, at))),
        None => {
            let x = index(&t.t);
            let p = plan(&a.query, t, &x, a.day.get(..4).and_then(|y| y.parse().ok()).unwrap_or(0))?;
            (format!("for \u{201c}{}\u{201d}", a.query.trim()), p.first, p.artists, p.albums, shown(find(&p, t, &x)))
        }
    };
    let mut rows = Vec::new();
    if artists {
        rows.extend(row(t, "mood-artists", format!("Artists {title}"), &take(t, &found, false, 30, 1)));
    }
    if albums {
        rows.extend(row(t, "mood-albums", format!("Albums {title}"), &take(t, &found, true, 30, 2)));
    }
    (!rows.is_empty()).then(|| json!({ "first": first, "rows": rows }))
}

// ---------------------------------------------------------------- by taste

const MAX_SEEDS: usize = 60;

/// How much what you did says about your taste, by artist and album id. Playing: 1 for 15 songs, up to 1.6, half
/// after 90 days but never under 40 %. A heart on an artist is worth 1.2, on an album 1, on a song 0.4 for its artist
/// (up to 1.2). "Not interested" pushes away.
fn seeds(taste: &Value, now: f64) -> Vec<Seed> {
    let mut all: Vec<(String, String, f64)> = Vec::new();
    let mut place: HashMap<String, usize> = HashMap::new();
    let mut add = |id: &Value, name: &Value, w: f64| {
        let Some(id) = id.as_str().filter(|x| !x.is_empty()) else { return };
        let at = *place.entry(id.to_string()).or_insert_with(|| {
            all.push((id.to_string(), name.as_str().unwrap_or("").to_string(), 0.0));
            all.len() - 1
        });
        all[at].2 += w;
    };
    let list = |k: &str| taste[k].as_array().cloned().unwrap_or_default();
    let map = |k: &str| taste[k].as_object().cloned().unwrap_or_default();
    for (id, p) in map("plays") {
        let days = ((now - p["last"].as_f64().unwrap_or(0.0)) / 864e5).max(0.0);
        let fade = 0.4 + 0.6 * 0.5f64.powf(days / 90.0);
        add(&json!(id), &p["name"], ((1.0 + p["count"].as_f64().unwrap_or(0.0)).log2() / 4.0).min(1.6) * fade);
    }
    for a in list("likedArtists") {
        add(&a["id"], &a["name"], 1.2);
    }
    for a in list("likedAlbums") {
        add(&a["id"], &a["title"], 1.0);
        add(&a["artistMbid"], &a["artist"], 0.5);
    }
    let mut songs: HashMap<String, f64> = HashMap::new();
    for s in list("likedTracks") {
        let so_far = songs.entry(s["artistMbid"].as_str().unwrap_or("").to_string()).or_default();
        if *so_far < 1.2 {
            *so_far += 0.4;
            add(&s["artistMbid"], &s["artist"], 0.4);
        }
    }
    let hidden: Map<String, Value> = map("hiddenArtists").into_iter().chain(map("hiddenAlbums")).collect();
    all.retain(|x| !hidden.contains_key(&x.0));
    all.extend(hidden.iter().map(|(id, n)| (id.clone(), n.as_str().unwrap_or("").to_string(), -0.5)));
    let mut out: Vec<Seed> = all.into_iter().map(|(imdb, name, weight)| Seed { imdb, kind: "music".into(), name, weight }).collect();
    out.sort_by(|a, b| b.weight.abs().total_cmp(&a.weight.abs()).then(a.imdb.cmp(&b.imdb)));
    out
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct TasteArgs {
    /// What the app keeps: plays, likedTracks, likedAlbums, likedArtists, hiddenArtists, hiddenAlbums.
    pub taste: Value,
    pub now: f64,
    /// "2026-12-25": the picks change a little every day.
    pub day: String,
}

/// `musicForYou`: rows of artists and albums picked from everything you played and hearted together, or no rows when
/// the music data isn't here or knows nothing you play (the apps then show their rows from similar artists).
pub fn for_you(a: &TasteArgs) -> Value {
    match tunes() {
        Some(t) => json!({ "rows": rows(&t, a) }),
        None => json!({ "rows": [] }),
    }
}

fn rows(t: &Tunes, a: &TasteArgs) -> Vec<Value> {
    let mut mine = seeds(&a.taste, a.now);
    // What the data doesn't know can't take the place of what it does.
    mine.retain(|s| t.at(&s.imdb).is_some());
    let known: Vec<String> = mine.iter().map(|s| s.imdb.clone()).collect();
    mine.truncate(MAX_SEEDS);
    if !mine.iter().any(|s| s.weight > 0.0) {
        return vec![];
    }
    let mut like = taste(t, &mine);
    if like.groups.is_empty() {
        return vec![];
    }
    let mut taken = HashSet::new();
    let liked: Vec<&Mine> = like.mine.iter().filter(|m| m.weight > 0.0).collect();
    let place = |m: &Mine| (0..like.groups.len()).max_by(|a, b| dot(&like.groups[*a].vector, &m.vector).total_cmp(&dot(&like.groups[*b].vector, &m.vector)));
    let places: Vec<Option<usize>> = liked.iter().map(|m| place(m)).collect();
    let whole_titles: Vec<String> = (0..like.groups.len())
        .map(|n| group_title(&liked.iter().zip(&places).filter(|x| *x.1 == Some(n)).map(|x| *x.0).collect::<Vec<_>>(), &liked))
        .collect();
    for (g, title) in like.groups.iter_mut().zip(whole_titles) {
        g.title = if !title.is_empty() && taken.insert(title.clone()) { title } else { String::new() };
    }
    let hidden: HashSet<Id> = ["hiddenArtists", "hiddenAlbums"]
        .iter()
        .flat_map(|k| a.taste[*k].as_object().into_iter().flatten().filter_map(|(id, _)| id_of(id)))
        .collect();
    let played: HashSet<Id> = known.iter().filter_map(|id| id_of(id)).collect();
    // Each on its own: what is written about artists is more like other artists than like albums.
    let half = |albums: bool| scored(&Half { t, list: (0..t.t.len()).filter(|i| t.is_album(*i) == albums).collect() }, &like, &known, &a.day);
    let ((artists, outside), (albums, _)) = (half(false), half(true));
    // By artists you don't know yet.
    let new = |s: &&Scored| t.at(&s.info.imdb).is_some_and(|i| !hidden.contains(t.artist(i)) && !played.contains(t.artist(i)));
    let artists: Vec<&Scored> = artists.iter().filter(new).collect();
    let albums: Vec<&Scored> = albums.iter().filter(new).collect();
    let mut shown: HashSet<String> = HashSet::new();
    let mut out: Vec<Value> = Vec::new();
    let mut add = |id: &str, title: &str, picks: Vec<&Scored>, least: usize| {
        let places: Vec<usize> = picks.iter().filter(|s| !shown.contains(&s.info.imdb)).filter_map(|s| t.at(&s.info.imdb)).collect();
        let mut list = take(t, &places, places.first().is_some_and(|i| t.is_album(*i)), 20, 1);
        if list.len() < least {
            return;
        }
        list.truncate(20);
        list.iter().for_each(|i| {
            shown.insert(t.id(*i));
        });
        out.extend(row(t, id, title.into(), &list));
    };
    add("artists", "Artists for you", varied(&artists, 20, &like.groups), 4);
    add("albums", "Albums for you", varied(&albums, 30, &like.groups), 4);
    for (n, g) in like.groups.iter().enumerate().filter(|(_, g)| !g.title.is_empty()).take(4) {
        add(&format!("group-{n}"), &g.title, albums.iter().filter(|s| s.group == n).copied().collect(), 5);
    }
    add("different", "Something different", outside.iter().filter(new).collect(), 5);
    out
}

/// A row's name from what a group of yours has in common: the genres that set it apart from the rest of what you play
/// ("Hard bop · Cool jazz").
fn group_title(members: &[&Mine], mine: &[&Mine]) -> String {
    let mut count: HashMap<&str, f32> = HashMap::new();
    for m in members {
        for (n, g) in m.info.genres.iter().take(4).enumerate() {
            *count.entry(g).or_default() += 1.0 / (1.0 + 0.3 * n as f32);
        }
    }
    let rare = |g: &str| (1.0 + mine.len() as f32 / mine.iter().filter(|m| m.info.genres.iter().any(|x| x == g)).count().max(1) as f32).ln();
    let mut best: Vec<(String, f32)> = count.into_iter().map(|(g, n)| (g.to_string(), n * rare(g))).collect();
    best.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
    // "Indie rock · Rock" says no more than "Indie rock".
    let Some(first) = best.first().map(|b| b.0.clone()) else { return String::new() };
    let second = best.iter().skip(1).map(|b| &b.0).find(|g| !first.contains(g.as_str()) && !g.contains(first.as_str()));
    match second {
        Some(s) => format!("{} · {}", capital(&first), capital(s)),
        None => capital(&first),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::titles::{pack, Source};

    fn mbid(n: usize) -> String {
        format!("{n:08x}-0000-4000-8000-000000000000")
    }

    /// Tag vectors are one number each, so only the words count here.
    fn bytes() -> Vec<u8> {
        let tags = ["jazz", "metal", "rainy day", "1980s", "french", "workout", "bebop", "thrash metal"];
        // 40 jazz and 40 metal artists, each with an album.
        let (mut list, mut end) = (vec![], vec![]);
        for n in 0..160 {
            let (artist, album) = (n / 2, n % 2 == 1);
            let metal = artist % 2 == 1;
            let mut g = if metal { vec!["thrash metal", "metal", "workout"] } else { vec!["bebop", "jazz", "rainy day"] };
            let genres = 2;
            if artist % 4 < 2 {
                g.push("1980s");
            }
            if artist == 6 {
                g.push("french");
            }
            let mut v: Vec<f32> = tags.iter().map(|t| g.contains(t) as u8 as f32).collect();
            v.push((artist * 37 % 11) as f32 / 11.0);
            v.push((artist * 53 % 13) as f32 / 13.0);
            let name = format!("{}{artist}", if album { "Album " } else { "Player " });
            list.push(Source { imdb: format!("tt{n}"), series: album, name, year: if album { 1980 + artist as u16 } else { 0 }, popularity: 1.0 - n as f32 / 160.0,
                tags: g.iter().map(|s| s.to_string()).collect(), vector: v, ..Default::default() });
            end.push((mbid(n), if album { mbid(n - 1) } else { String::new() }, genres, if album { format!("Player {artist}") } else { String::new() }));
        }
        let one = |i: usize| (0..tags.len() + 2).map(|j| (i == j) as u8 as f32).collect::<Vec<f32>>();
        let tags: Vec<(String, Vec<f32>)> = tags.iter().enumerate().map(|(i, t)| (t.to_string(), one(i))).collect();
        let mean = vec![0.1; tags.len() + 2];
        let mut b = pack(&list, &tags, &mean, 20261225);
        b.extend(pack_end(&end));
        b
    }
    fn data() -> Tunes {
        Tunes::open(Bytes::Memory(bytes())).unwrap()
    }

    fn ask(q: &str) -> Option<Value> {
        mood_in(&data(), &MoodArgs { query: q.into(), day: "2026-12-25".into(), hidden: vec![] })
    }
    fn genres(row: &Value) -> Vec<bool> {
        let t = data();
        row["items"].as_array().unwrap().iter().map(|i| t.genres(t.at(i["id"].as_str().unwrap()).unwrap()).contains(&"jazz".to_string())).collect()
    }

    #[test]
    fn reads_what_it_packs() {
        let t = data();
        assert_eq!(t.at(&mbid(7)), Some(7));
        assert_eq!(t.at("nope"), None);
        assert_eq!(t.item(0), json!({ "id": mbid(0), "name": "Player 0", "detail": "Bebop · jazz" }));
        assert_eq!(t.item(3), json!({ "id": mbid(3), "title": "Album 1", "artist": "Player 1", "artistMbid": mbid(2), "year": "1981",
            "artworkURL": crate::musicweb::cover_url(&mbid(3), 250) }));
    }

    #[test]
    fn broken_files_are_refused() {
        let b = bytes();
        let whole = b.len();
        for n in (0..whole).step_by(97).chain(whole - 40..whole) {
            assert!(Tunes::open(Bytes::Memory(b[..n].to_vec())).is_none(), "{n}");
        }
    }

    #[test]
    fn moods() {
        let r = ask("rainy day jazz").unwrap();
        assert_eq!(r["first"], true);
        assert_eq!(r["rows"][0]["title"], "Artists for \u{201c}rainy day jazz\u{201d}");
        assert_eq!((r["rows"][0]["kind"].as_str(), r["rows"][1]["kind"].as_str()), (Some("artists"), Some("albums")));
        assert!(genres(&r["rows"][0]).iter().take(10).all(|j| *j));
        // "raining" is a rainy day, "gym" a workout.
        assert!(genres(&ask("something for when its raining").unwrap()["rows"][0])[0]);
        assert!(!genres(&ask("gym music").unwrap()["rows"][0])[0]);
        // Only albums, only the eighties.
        let r = ask("80s metal albums").unwrap();
        assert_eq!(r["rows"].as_array().unwrap().len(), 1);
        assert!(r["rows"][0]["items"].as_array().unwrap().iter().all(|i| (i["artist"].as_str().unwrap()[7..].parse::<usize>().unwrap()) % 4 < 2));
        assert_eq!(ask("french jazz").unwrap()["rows"][0]["items"][0]["name"], "Player 6");
    }

    #[test]
    fn names_are_left_alone() {
        assert_eq!(ask("bohemian rhapsody"), None);
        assert_eq!(ask("player 3"), None);
        assert_eq!(ask(""), None);
        assert_eq!(ask("the"), None);
    }

    #[test]
    fn like_somebody() {
        let r = ask("music like Player 4").unwrap();
        assert_eq!(r["rows"][0]["title"], "Artists like Player 4");
        assert!(genres(&r["rows"][0]).iter().take(5).all(|j| *j));
        assert!(r["rows"][0]["items"].as_array().unwrap().iter().all(|i| i["name"] != "Player 4"));
    }

    #[test]
    fn picks_from_what_you_play() {
        let now = 1_800_000_000_000.0;
        let play = |n: f64| json!({ "name": "x", "count": n, "last": now });
        let taste = json!({ "plays": { mbid(0): play(30.0), mbid(8): play(20.0) }, "likedArtists": [{ "id": mbid(12), "name": "y" }],
            "hiddenArtists": { mbid(16): "z" }, "likedTracks": [{ "title": "s", "artistMbid": "not known" }] });
        let t = data();
        let r = rows(&t, &TasteArgs { taste, now, day: "2026-12-25".into() });
        assert_eq!(r[0]["title"], "Artists for you");
        assert_eq!(r[1]["title"], "Albums for you");
        assert!(genres(&r[0]).iter().take(8).all(|j| *j));
        for row in &r {
            for i in row["items"].as_array().unwrap() {
                // Nobody you play already, nobody you hid, and no album of theirs.
                for by in [&i["id"], &i["artistMbid"]] {
                    assert!([0, 8, 12, 16].iter().all(|n| by != &json!(mbid(*n))), "{i}");
                }
            }
        }
        // Nothing the data knows: the apps show their other rows.
        assert!(rows(&t, &TasteArgs { taste: json!({ "plays": { "x": play(3.0) } }), now, day: String::new() }).is_empty());
        assert!(rows(&t, &TasteArgs::default()).is_empty());
    }

    #[test]
    fn hearts_and_plays_add_up() {
        let now = 1_800_000_000_000.0;
        let s = seeds(&json!({ "plays": { "a": { "count": 15, "last": now }, "b": { "count": 1, "last": now } },
            "likedTracks": [{ "artistMbid": "b" }, { "artistMbid": "b" }, { "artistMbid": "b" }, { "artistMbid": "b" }, { "artistMbid": "b" }], "hiddenArtists": { "c": "C" } }), now);
        let w = |id: &str| s.iter().find(|x| x.imdb == id).unwrap().weight;
        assert!((w("a") - 1.0).abs() < 1e-9 && (w("b") - 1.45).abs() < 1e-9 && w("c") < 0.0);
    }
}
