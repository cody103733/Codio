//! Writes titles.bin from what titles/build.py prepared: pack titles.json vectors.f32 titles.bin
//! vectors.f32: the mean, then the tags, then the titles, each as little-endian floats.
use codio_core::titles::{pack, Bytes, Source, Titles};

fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let j: serde_json::Value = serde_json::from_slice(&std::fs::read(&a[0]).expect("titles.json")).expect("json");
    let text = |v: &serde_json::Value| v.as_str().unwrap_or("").to_string();
    let texts = |v: &serde_json::Value| v.as_array().into_iter().flatten().map(text).collect::<Vec<String>>();
    let tags = texts(&j["tags"]);
    let titles = j["titles"].as_array().expect("titles");
    let raw: Vec<f32> = std::fs::read(&a[1]).expect("vectors").chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
    let dim = raw.len() / (1 + tags.len() + titles.len());
    let mut rows = raw.chunks_exact(dim).map(<[f32]>::to_vec);
    let mean = rows.next().expect("mean");
    let tags: Vec<(String, Vec<f32>)> = tags.into_iter().zip(rows.by_ref()).collect();
    let list: Vec<Source> = titles
        .iter()
        .zip(rows)
        .map(|(t, vector)| Source {
            imdb: text(&t["imdb"]),
            series: t["series"] == true,
            name: text(&t["name"]),
            year: t["year"].as_u64().unwrap_or(0) as u16,
            genres: texts(&t["genres"]),
            popularity: t["popularity"].as_f64().unwrap_or(0.0) as f32,
            tags: texts(&t["tags"]),
            vector,
        })
        .collect();
    let b = pack(&list, &tags, &mean, j["version"].as_u64().unwrap_or(0) as u32);
    std::fs::write(&a[2], &b).expect("write");
    let t = Titles::open(Bytes::Memory(b)).expect("what was written can be read");
    println!("{} titles, {} numbers each", t.len(), dim);
}
