//! The movie data every app downloads once and keeps (titles.bin, made by titles/build.py): 40,000 or so movies and
//! shows, most popular first, each with its name, year, genres, tags ("christmas", "heist", "cozy") and a vector, a
//! list of numbers that captures what it is about. Titles about similar things have similar vectors. Topic search
//! (topic.rs) and the suggestions both read it. The file is mapped, not copied into memory, so a TV with little
//! memory can drop it and read it again.

use crate::encoder::Encoder;
use std::collections::HashMap;
use std::sync::{Arc, OnceLock, RwLock};

/// As shown to the viewer, the most telling first. The order is part of the file format: add new ones at the end.
pub const GENRES: [&str; 22] = [
    "Horror", "Science fiction", "Fantasy", "Superhero", "Western", "War", "Musical", "Mystery", "Crime", "Thriller", "Romance", "Animation",
    "Documentary", "Reality", "Biography", "Historical", "Sport", "Action", "Adventure", "Comedy", "Family", "Drama",
];

pub enum Bytes {
    #[cfg(not(target_arch = "wasm32"))]
    File(memmap2::Mmap),
    Memory(Vec<u8>),
}

impl std::ops::Deref for Bytes {
    type Target = [u8];
    fn deref(&self) -> &[u8] {
        match self {
            #[cfg(not(target_arch = "wasm32"))]
            Bytes::File(m) => m,
            Bytes::Memory(v) => v,
        }
    }
}

pub fn signed(b: &[u8]) -> &[i8] {
    // SAFETY: u8 and i8 have the same size and alignment, and every bit pattern is valid for both.
    unsafe { std::slice::from_raw_parts(b.as_ptr() as *const i8, b.len()) }
}

/// Reads little-endian numbers; None at the end of the file, so a cut-off download never gets in.
pub struct Cursor<'a> {
    b: &'a [u8],
    pub at: usize,
}

impl<'a> Cursor<'a> {
    pub fn new(b: &'a [u8]) -> Self {
        Cursor { b, at: 0 }
    }
    pub fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        let r = self.b.get(self.at..self.at.checked_add(n)?)?;
        self.at += n;
        Some(r)
    }
    pub fn u32(&mut self) -> Option<u32> {
        self.take(4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }
    pub fn f32s(&mut self, n: usize) -> Option<Vec<f32>> {
        Some(self.take(n.checked_mul(4)?)?.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect())
    }
}

/// Bytes per title in the first table: IMDb number, genres, year, popularity, flags.
const RECORD: usize = 12;

pub struct Titles {
    bytes: Bytes,
    len: usize,
    dim: usize,
    version: String,
    /// Subtracted from a text's numbers before it is compared with titles (theirs have it subtracted already).
    mean: Vec<f32>,
    records: usize,
    names: Blob,
    tag_ids: Blob,
    vectors: usize,
    pub tags: Vec<String>,
    tag_vectors: usize,
    /// Where the file ends; the music data (tunes.rs) has more after it.
    end: usize,
    by_imdb: Vec<(u32, u32)>,
    /// What the titles of one country have in common, by its tag; worked out when first asked for.
    origins: OnceLock<Vec<(usize, Vec<f32>)>>,
}

/// Country tags (titles/tags.py) whose titles look alike for where they're from more than for what they're about.
/// American and British ones don't: most titles are.
const COUNTRIES: [&str; 36] = [
    "french", "german", "italian", "spanish", "japanese", "korean", "indian", "chinese", "hong kong", "taiwanese", "mexican", "brazilian", "argentine",
    "swedish", "danish", "norwegian", "finnish", "dutch", "belgian", "swiss", "austrian", "polish", "czech", "russian", "hungarian", "turkish", "israeli",
    "thai", "indonesian", "filipino", "south african", "egyptian", "iranian", "irish", "australian", "new zealand",
];
/// How much of a title's country is taken out of what it is about. Not all: it is a part of the taste too.
const COUNTRY_OUT: f32 = 0.6;

/// Pieces of different lengths, one after another, with a table of where each starts.
struct Blob {
    offsets: usize,
    data: usize,
    len: usize,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Info<'a> {
    pub imdb: String,
    pub series: bool,
    pub name: &'a str,
    /// 0 when it isn't known.
    pub year: u16,
    pub genres: Vec<&'static str>,
    /// 0 to 1: how many people read about it on Wikipedia, and in how many languages it is there.
    pub popularity: f32,
}

impl Titles {
    pub fn open(bytes: Bytes) -> Option<Titles> {
        let mut c = Cursor::new(&bytes);
        if c.take(8)? != b"CODIOT01" {
            return None;
        }
        let (len, dim, tag_count, version) = (c.u32()? as usize, c.u32()? as usize, c.u32()? as usize, c.u32()?);
        if dim == 0 || dim > 4096 || tag_count > 65536 {
            return None;
        }
        let mean = c.f32s(dim)?;
        let records = c.at;
        c.take(len.checked_mul(RECORD)?)?;
        let blob = |c: &mut Cursor, n: usize| -> Option<Blob> {
            let offsets = c.at;
            let table = c.take(n.checked_add(1)?.checked_mul(4)?)?;
            let at = |i: usize| u32::from_le_bytes([table[i * 4], table[i * 4 + 1], table[i * 4 + 2], table[i * 4 + 3]]);
            if at(0) != 0 || (0..n).any(|i| at(i) > at(i + 1)) {
                return None;
            }
            let data = c.at;
            c.take(at(n) as usize)?;
            Some(Blob { offsets, data, len: n })
        };
        let names = blob(&mut c, len)?;
        let tag_ids = blob(&mut c, len)?;
        let tag_names = blob(&mut c, tag_count)?;
        let vectors = c.at;
        c.take(len.checked_mul(dim)?)?;
        let tag_vectors = c.at;
        c.take(tag_count.checked_mul(dim)?)?;
        let end = c.at;
        let mut t = Titles {
            end, len, dim, version: version.to_string(), mean, records, names, tag_ids, vectors, tags: vec![], tag_vectors, by_imdb: vec![], origins: OnceLock::new(), bytes,
        };
        t.tags = (0..tag_count).map(|i| String::from_utf8_lossy(t.piece(&tag_names, i)).into_owned()).collect();
        t.by_imdb = (0..len).map(|i| (t.number(i, 0), i as u32)).collect();
        t.by_imdb.sort_unstable();
        // A tag number that doesn't exist would be a broken file.
        if (0..len).any(|i| t.tags_of(i).any(|g| g >= tag_count)) {
            return None;
        }
        Some(t)
    }

    /// What comes after the titles.
    pub(crate) fn rest(&self) -> &[u8] {
        &self.bytes[self.end..]
    }

    fn piece(&self, b: &Blob, i: usize) -> &[u8] {
        let at = |i: usize| {
            let o = b.offsets + i * 4;
            u32::from_le_bytes([self.bytes[o], self.bytes[o + 1], self.bytes[o + 2], self.bytes[o + 3]]) as usize
        };
        debug_assert!(i < b.len);
        &self.bytes[b.data + at(i)..b.data + at(i + 1)]
    }

    fn number(&self, i: usize, at: usize) -> u32 {
        let o = self.records + i * RECORD + at;
        u32::from_le_bytes([self.bytes[o], self.bytes[o + 1], self.bytes[o + 2], self.bytes[o + 3]])
    }

    pub fn len(&self) -> usize {
        self.len
    }
    pub fn is_empty(&self) -> bool {
        self.len == 0
    }
    pub fn dim(&self) -> usize {
        self.dim
    }
    /// The day the data was made, as "20261225".
    pub fn version(&self) -> &str {
        &self.version
    }

    /// Where a title is, by its IMDb id ("tt0099785").
    pub fn find(&self, imdb: &str) -> Option<usize> {
        let n: u32 = imdb.strip_prefix("tt")?.parse().ok()?;
        self.by_imdb.binary_search_by_key(&n, |x| x.0).ok().map(|i| self.by_imdb[i].1 as usize)
    }

    /// What a title is about: length 127 or so, the average of all titles taken out, so unrelated ones are near 0.
    pub fn vector(&self, i: usize) -> &[i8] {
        signed(&self.bytes[self.vectors + i * self.dim..self.vectors + (i + 1) * self.dim])
    }

    fn origins(&self) -> &[(usize, Vec<f32>)] {
        self.origins.get_or_init(|| {
            let mut sums: Vec<(usize, usize, Vec<f32>)> =
                self.tags.iter().enumerate().filter(|(_, t)| COUNTRIES.contains(&t.as_str())).map(|(n, _)| (n, 0, vec![0.0; self.dim])).collect();
            for i in 0..self.len {
                for tag in self.tags_of(i) {
                    if let Ok(at) = sums.binary_search_by_key(&tag, |s| s.0) {
                        sums[at].1 += 1;
                        sums[at].2.iter_mut().zip(self.vector(i)).for_each(|(s, x)| *s += *x as f32);
                    }
                }
            }
            // A handful of titles share more than their country.
            sums.retain(|s| s.1 >= 40);
            sums.into_iter().map(|(tag, _, mut v)| { crate::encoder::unit(&mut v); (tag, v) }).collect()
        })
    }

    /// `vector` as numbers of length 1, with most of what the title's country gives it taken out: compare this with other
    /// titles' vectors, or a Korean thriller is most like Korean romances.
    pub fn about(&self, i: usize) -> Vec<f32> {
        let mut v: Vec<f32> = self.vector(i).iter().map(|x| *x as f32).collect();
        crate::encoder::unit(&mut v);
        for tag in self.tags_of(i) {
            if let Some((_, o)) = self.origins().iter().find(|o| o.0 == tag) {
                let part = COUNTRY_OUT * v.iter().zip(o).map(|(a, b)| a * b).sum::<f32>();
                v.iter_mut().zip(o).for_each(|(x, o)| *x -= part * o);
            }
        }
        crate::encoder::unit(&mut v);
        v
    }

    /// Made to be sexy and little known for anything else ("sexploitation"): found by name, never suggested out of the blue.
    pub fn explicit(&self, i: usize) -> bool {
        const TAGS: [&str; 4] = ["sexploitation", "commedia sexy", "sex and zen", "porn"];
        self.popularity(i) < 0.5 && self.tags_of(i).any(|t| TAGS.iter().any(|x| self.tags[t].contains(x)))
    }

    pub fn tag_vector(&self, tag: usize) -> &[i8] {
        signed(&self.bytes[self.tag_vectors + tag * self.dim..self.tag_vectors + (tag + 1) * self.dim])
    }

    /// The numbers of a title's tags, in `tags`.
    pub fn tags_of(&self, i: usize) -> impl Iterator<Item = usize> + '_ {
        self.piece(&self.tag_ids, i).chunks_exact(2).map(|b| u16::from_le_bytes([b[0], b[1]]) as usize)
    }

    pub fn name(&self, i: usize) -> &str {
        std::str::from_utf8(self.piece(&self.names, i)).unwrap_or("")
    }
    pub fn series(&self, i: usize) -> bool {
        self.bytes[self.records + i * RECORD + 11] & 1 == 1
    }
    pub fn year(&self, i: usize) -> u16 {
        (self.number(i, 8) & 0xffff) as u16
    }
    pub fn popularity(&self, i: usize) -> f32 {
        self.bytes[self.records + i * RECORD + 10] as f32 / 255.0
    }

    pub fn info(&self, i: usize) -> Info<'_> {
        let g = self.number(i, 4);
        Info {
            imdb: format!("tt{:07}", self.number(i, 0)),
            series: self.series(i),
            name: self.name(i),
            year: self.year(i),
            genres: GENRES.iter().enumerate().filter(|(n, _)| g >> n & 1 == 1).map(|x| *x.1).collect(),
            popularity: self.popularity(i),
        }
    }

    /// A text's numbers from the encoder, made comparable with `vector`.
    pub fn centred(&self, v: &[f32]) -> Vec<f32> {
        let mut out: Vec<f32> = v.iter().zip(&self.mean).map(|(a, b)| a - b).collect();
        crate::encoder::unit(&mut out);
        out
    }
}

/// How alike a unit-length list of numbers and a stored one are: 1 the same, 0 unrelated.
pub fn likeness(v: &[f32], stored: &[i8]) -> f32 {
    v.iter().zip(stored).map(|(a, b)| a * *b as f32).sum::<f32>() / 127.0
}

// ---------------------------------------------------------------- the open files

#[derive(Default)]
struct Open {
    titles: Option<Arc<Titles>>,
    encoder: Option<Arc<Encoder>>,
}

fn open_files() -> &'static RwLock<Open> {
    static OPEN: OnceLock<RwLock<Open>> = OnceLock::new();
    OPEN.get_or_init(Default::default)
}

/// The movie data; None until an app has opened it.
pub fn titles() -> Option<Arc<Titles>> {
    open_files().read().ok()?.titles.clone()
}

pub fn encoder() -> Option<Arc<Encoder>> {
    open_files().read().ok()?.encoder.clone()
}

/// Puts new data in place; false (and nothing changes) when the file is broken.
pub fn set_titles(bytes: Bytes) -> bool {
    let Some(t) = Titles::open(bytes) else { return false };
    open_files().write().map(|mut o| o.titles = Some(Arc::new(t))).is_ok()
}

pub fn set_encoder(bytes: Bytes) -> bool {
    let Some(e) = Encoder::open(bytes) else { return false };
    open_files().write().map(|mut o| o.encoder = Some(Arc::new(e))).is_ok()
}

#[cfg(not(target_arch = "wasm32"))]
pub fn map(path: &str) -> Option<Bytes> {
    let f = std::fs::File::open(path).ok()?;
    // SAFETY: the apps never change these files in place; a new version is a new file, renamed over the old one.
    unsafe { memmap2::Mmap::map(&f) }.ok().map(Bytes::File)
}

// ---------------------------------------------------------------- making the file

/// One title for `pack`; `vector` needs no particular length.
#[derive(Clone, Debug, Default, serde::Deserialize)]
#[serde(default)]
pub struct Source {
    pub imdb: String,
    pub series: bool,
    pub name: String,
    pub year: u16,
    pub genres: Vec<String>,
    pub popularity: f32,
    pub tags: Vec<String>,
    pub vector: Vec<f32>,
}

/// titles.bin from titles in order (most popular first) and the tags' own numbers; `mean` is taken out of every title.
pub fn pack(list: &[Source], tags: &[(String, Vec<f32>)], mean: &[f32], version: u32) -> Vec<u8> {
    let dim = mean.len();
    let mut b = b"CODIOT01".to_vec();
    for n in [list.len() as u32, dim as u32, tags.len() as u32, version] {
        b.extend(n.to_le_bytes());
    }
    mean.iter().for_each(|m| b.extend(m.to_le_bytes()));
    for t in list {
        let imdb: u32 = t.imdb.trim_start_matches("tt").parse().unwrap_or(0);
        let genres = GENRES.iter().enumerate().filter(|(_, g)| t.genres.iter().any(|x| x == *g)).fold(0u32, |a, (i, _)| a | 1 << i);
        b.extend(imdb.to_le_bytes());
        b.extend(genres.to_le_bytes());
        b.extend(t.year.to_le_bytes());
        b.push((t.popularity.clamp(0.0, 1.0) * 255.0).round() as u8);
        b.push(t.series as u8);
    }
    let mut blob = |pieces: Vec<Vec<u8>>| {
        let mut at = 0u32;
        b.extend(at.to_le_bytes());
        for p in &pieces {
            at += p.len() as u32;
            b.extend(at.to_le_bytes());
        }
        pieces.iter().for_each(|p| b.extend(p));
    };
    let number: HashMap<&str, u16> = tags.iter().enumerate().map(|(i, t)| (t.0.as_str(), i as u16)).collect();
    blob(list.iter().map(|t| t.name.as_bytes().to_vec()).collect());
    blob(list.iter().map(|t| t.tags.iter().filter_map(|g| number.get(g.as_str())).flat_map(|n| n.to_le_bytes()).collect()).collect());
    blob(tags.iter().map(|t| t.0.as_bytes().to_vec()).collect());
    let mut put = |v: Vec<f32>| b.extend(v.iter().map(|x| (x * 127.0).round().clamp(-127.0, 127.0) as i8 as u8));
    for t in list {
        let mut v: Vec<f32> = t.vector.iter().zip(mean).map(|(a, m)| a - m).collect();
        crate::encoder::unit(&mut v);
        put(v);
    }
    for t in tags {
        let mut v = t.1.clone();
        crate::encoder::unit(&mut v);
        put(v);
    }
    b
}

impl crate::foryou::Titles for Titles {
    fn len(&self) -> usize {
        self.len()
    }
    fn find(&self, imdb: &str) -> Option<usize> {
        self.find(imdb)
    }
    fn vector(&self, i: usize) -> &[i8] {
        self.vector(i)
    }
    fn popularity(&self, i: usize) -> f32 {
        self.popularity(i)
    }
    fn about(&self, i: usize) -> Vec<f32> {
        self.about(i)
    }
    fn explicit(&self, i: usize) -> bool {
        self.explicit(i)
    }
    fn info(&self, i: usize) -> crate::foryou::Info {
        let n = self.info(i);
        crate::foryou::Info {
            imdb: n.imdb,
            series: n.series,
            name: n.name.to_string(),
            year: n.year.into(),
            genres: n.genres.iter().map(|g| g.to_string()).collect(),
            popularity: n.popularity,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_country_is_no_theme() {
        // First number: Korean. The others: thriller, romance.
        let t = |n: usize, v: [f32; 3], tags: &[&str]| Source {
            imdb: format!("tt{:07}", n + 1), name: format!("T{n}"), year: 2000, popularity: 0.4, series: false, genres: vec!["Drama".into()],
            tags: tags.iter().map(|s| s.to_string()).collect(), vector: v.to_vec(),
        };
        let mut list: Vec<Source> = (0..60).map(|n| t(n, if n % 2 == 0 { [0.9, 0.4, 0.0] } else { [0.9, 0.0, 0.4] }, &["korean"])).collect();
        list.push(t(60, [0.0, 1.0, 0.0], &["sexploitation"]));
        let tags = [("korean".to_string(), vec![1.0, 0.0, 0.0]), ("sexploitation".to_string(), vec![0.0, 1.0, 0.0])];
        let t = Titles::open(Bytes::Memory(pack(&list, &tags, &[0.0; 3], 20261225))).unwrap();
        let of_thriller = |v: &[f32]| (likeness(v, t.vector(60)), likeness(v, t.vector(1)));
        let plain: Vec<f32> = t.vector(0).iter().map(|x| *x as f32 / 127.0).collect();
        let (thriller, romance) = of_thriller(&plain);
        assert!(thriller < romance);
        let (thriller, romance) = of_thriller(&t.about(0));
        assert!(thriller > romance, "{thriller} {romance}");
        assert!(t.explicit(60) && !t.explicit(0));
    }

    fn sample() -> Vec<u8> {
        let t = |imdb: &str, name: &str, v: [f32; 3], tags: &[&str]| Source {
            imdb: imdb.into(), name: name.into(), year: 1990, popularity: 0.5, series: name == "Dark", genres: vec!["Comedy".into()],
            tags: tags.iter().map(|s| s.to_string()).collect(), vector: v.to_vec(),
        };
        let list = [t("tt0099785", "Home Alone", [1.0, 0.0, 0.0], &["christmas", "cozy"]), t("tt12345678", "Dark", [0.0, 1.0, 0.0], &[])];
        pack(&list, &[("christmas".into(), vec![2.0, 0.0, 0.0]), ("cozy".into(), vec![0.0, 0.0, 1.0])], &[0.0, 0.0, 0.0], 20261225)
    }

    #[test]
    fn reads_what_it_packs() {
        let t = Titles::open(Bytes::Memory(sample())).unwrap();
        assert_eq!((t.len(), t.dim(), t.version()), (2, 3, "20261225"));
        assert_eq!(t.find("tt12345678"), Some(1));
        assert_eq!(t.find("tt0000001"), None);
        assert_eq!(t.find("kitsu:1"), None);
        let i = t.info(t.find("tt0099785").unwrap());
        assert_eq!((i.imdb.as_str(), i.name, i.year, i.series, i.genres.as_slice()), ("tt0099785", "Home Alone", 1990, false, &["Comedy"][..]));
        assert!((i.popularity - 0.5).abs() < 0.01 && t.info(1).series);
        assert_eq!(t.tags_of(0).map(|g| t.tags[g].as_str()).collect::<Vec<_>>(), ["christmas", "cozy"]);
        assert_eq!(t.vector(1), [0, 127, 0]);
        assert_eq!(t.tag_vector(0), [127, 0, 0]);
    }

    #[test]
    fn broken_files_are_refused() {
        let b = sample();
        for n in 0..b.len() {
            assert!(Titles::open(Bytes::Memory(b[..n].to_vec())).is_none(), "{n}");
        }
        assert!(Encoder::open(Bytes::Memory(b)).is_none());
    }
}
