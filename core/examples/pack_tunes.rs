//! Writes tunes.bin from what tunes/make.py prepared: pack_tunes tunes.json vectors.f32 tunes.bin
//! vectors.f32: the mean, then the tags, then the artists and albums, each as little-endian floats.
use codio_core::titles::{pack, Bytes, Source};
use codio_core::tunes::{pack_end, Tunes};

fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let j: serde_json::Value = serde_json::from_slice(&std::fs::read(&a[0]).expect("tunes.json")).expect("json");
    let text = |v: &serde_json::Value| v.as_str().unwrap_or("").to_string();
    let texts = |v: &serde_json::Value| v.as_array().into_iter().flatten().map(text).collect::<Vec<String>>();
    let tags = texts(&j["tags"]);
    let list = j["list"].as_array().expect("list");
    let raw: Vec<f32> = std::fs::read(&a[1]).expect("vectors").chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
    let dim = raw.len() / (1 + tags.len() + list.len());
    let mut rows = raw.chunks_exact(dim).map(<[f32]>::to_vec);
    let mean = rows.next().expect("mean");
    let tags: Vec<(String, Vec<f32>)> = tags.into_iter().zip(rows.by_ref()).collect();
    let found: Vec<Source> = list
        .iter()
        .zip(rows)
        .enumerate()
        .map(|(n, (t, vector))| Source {
            imdb: format!("tt{n}"),
            series: t["album"] == true,
            name: text(&t["name"]),
            year: t["year"].as_u64().unwrap_or(0) as u16,
            genres: vec![],
            popularity: t["popularity"].as_f64().unwrap_or(0.0) as f32,
            tags: texts(&t["tags"]),
            vector,
        })
        .collect();
    let end: Vec<(String, String, u8, String)> =
        list.iter().map(|t| (text(&t["id"]), text(&t["artist"]), t["genres"].as_u64().unwrap_or(0).min(127) as u8 | if t["hand"] == true { 0x80 } else { 0 }, text(&t["by"]))).collect();
    let mut b = pack(&found, &tags, &mean, j["version"].as_u64().unwrap_or(0) as u32);
    b.extend(pack_end(&end));
    std::fs::write(&a[2], &b).expect("write");
    let t = Tunes::open(Bytes::Memory(b)).expect("what was written can be read");
    println!("{} artists and albums, {} numbers each", t.titles().len(), dim);
}
