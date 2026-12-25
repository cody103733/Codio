//! Tries For You and "More like this" on the real file: picks <titles.bin> "Heat=5" "Zodiac" "Cats=1" ... (no stars: only
//! watched to the end), or picks <titles.bin> like "Heat" "Dune:2021" ...
use codio_core::foryou::{for_you, more_like_this, Args, Rows};
use codio_core::titles::{map, set_titles, titles};
use serde_json::{json, Map, Value};

fn show(r: &Rows, n: usize) {
    for row in &r.rows {
        let names: Vec<String> = row.items.iter().take(n).map(|m| format!("{} ({})", m.name, m.release_info.as_deref().unwrap_or("?"))).collect();
        println!("  [{}] {}", row.title, names.join(", "));
    }
    if r.rows.is_empty() {
        println!("  {}: {}", r.state, r.message);
    }
}

fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    assert!(set_titles(map(&a[0]).expect("titles")), "not a good file");
    let t = titles().unwrap();
    // "Dune:2021" says which one; otherwise the best known with that name.
    let find = |name: &str| {
        let (name, year) = name.rsplit_once(':').and_then(|(n, y)| Some((n, y.parse::<u16>().ok()?))).map_or((name, None), |(n, y)| (n, Some(y)));
        let i = (0..t.len())
            .filter(|i| t.info(*i).name.eq_ignore_ascii_case(name) && year.map_or(true, |y| t.info(*i).year == y))
            .max_by(|a, b| t.info(*a).popularity.total_cmp(&t.info(*b).popularity));
        if i.is_none() {
            println!("(not in the file: {name})");
        }
        i.map(|i| (t.info(i).imdb.clone(), t.info(i).series, t.info(i).name.to_string()))
    };
    if a[1] == "like" {
        for (id, _, name) in a[2..].iter().filter_map(|n| find(n)) {
            println!("## {name}");
            show(&more_like_this(Some(&*t), &Args { imdb: id, day: "2026-12-25".into(), ..Default::default() }), 14);
        }
        return;
    }
    let (mut items, mut ratings) = (Vec::new(), Map::new());
    for x in &a[1..] {
        let (name, stars) = x.split_once('=').map_or((x.as_str(), None), |(n, s)| (n, s.parse::<f64>().ok()));
        let Some((id, series, name)) = find(name) else { continue };
        let kind = if series { "series" } else { "movie" };
        items.push(json!({"_id": id, "type": kind, "name": name, "removed": false, "temp": false,
            "state": {"timesWatched": 1, "lastWatched": "2026-12-01T00:00:00Z"}}));
        if let Some(s) = stars {
            ratings.insert(id, json!({"stars": s, "type": kind, "name": name, "at": 1796083200000f64}));
        }
    }
    let at = std::time::Instant::now();
    let r = for_you(Some(&*t), &Args { items, ratings: Value::Object(ratings), now: 1798156800000.0, day: "2026-12-25".into(), ..Default::default() });
    println!("{} ms", at.elapsed().as_millis());
    show(&r, 16);
}
