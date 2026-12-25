//! Tries searching by topic on real files: search <titles.bin> <model.bin> <words>...
use codio_core::titles::{map, set_encoder, set_titles};

fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    assert!(set_titles(map(&a[0]).expect("titles")) && set_encoder(map(&a[1]).expect("model")), "not good files");
    for q in &a[2..] {
        let at = std::time::Instant::now();
        let r = codio_core::topic::search(&codio_core::topic::Args { query: q.clone(), kind: "both".into(), day: "2026-12-25".into() });
        let ms = at.elapsed().as_millis();
        let names: Vec<String> = r.iter().flat_map(|r| r["items"].as_array().into_iter().flatten().take(14)).map(|m| format!("{} ({})", m["name"].as_str().unwrap_or(""), m["releaseInfo"].as_str().unwrap_or(""))).collect();
        println!("## {q} [{} | {ms} ms] {}", r.map_or("no topic".into(), |r| r["place"].to_string()), names.join(", "));
    }
}
