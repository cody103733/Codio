//! Tries music by mood and by taste on real files:
//!   moods <tunes.bin> <model.bin> <words>...
//!   moods <tunes.bin> <model.bin> --taste <taste.json>   (what an app keeps: plays, likedArtists, ...)
use codio_core::titles::{map, set_encoder};
use codio_core::tunes::{for_you, mood, set_tunes, MoodArgs, TasteArgs};

fn show(rows: &serde_json::Value) {
    for r in rows.as_array().into_iter().flatten() {
        let names: Vec<String> = r["items"].as_array().into_iter().flatten().take(12)
            .map(|m| if m["title"].is_string() { format!("{} ({})", m["title"].as_str().unwrap_or(""), m["artist"].as_str().unwrap_or("")) } else { m["name"].as_str().unwrap_or("").into() }).collect();
        println!("   {}: {}", r["title"].as_str().unwrap_or(""), names.join(", "));
    }
}

fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    assert!(set_tunes(map(&a[0]).expect("tunes")) && set_encoder(map(&a[1]).expect("model")), "not good files");
    let day = "2026-12-25".to_string();
    if a[2] == "--taste" {
        let taste = serde_json::from_slice(&std::fs::read(&a[3]).expect("taste")).expect("json");
        let at = std::time::Instant::now();
        let r = for_you(&TasteArgs { taste, now: 1_798_160_000_000.0, day });
        println!("## suggestions, {} ms", at.elapsed().as_millis());
        return show(&r["rows"]);
    }
    for q in &a[2..] {
        let at = std::time::Instant::now();
        let r = mood(&MoodArgs { query: q.clone(), day: day.clone(), hidden: vec![] });
        println!("## {q} [{} | {} ms]", r.as_ref().map_or("a name".into(), |r| format!("first: {}", r["first"])), at.elapsed().as_millis());
        r.iter().for_each(|r| show(&r["rows"]));
    }
}
