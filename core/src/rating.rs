//! Star ratings, half to five stars in half steps (DESIGN.md "Ratings"): what the control shows and how it moves, when
//! to ask "How was it?", and the list of ratings each profile keeps. The apps draw the control their own way (big stars
//! to slide over on phones, left and right on a TV, the pointer and the arrow keys on Windows) and store the list.
//!
//! The list: `{"tt0111161": {"stars": 4.5, "type": "movie", "name": "...", "at": <ms>}}`. 0 stars is a rating taken
//! back; `asked` marks a title that was asked about and not rated, so no device asks twice.

use serde_json::{json, Map, Value};

/// Where the control starts on a title without a rating: the middle, so every rating is at most five steps away.
const START: f64 = 2.5;

/// To the nearest half star, within half and five.
fn half(stars: f64) -> f64 {
    ((stars * 2.0).round() / 2.0).clamp(0.5, 5.0)
}

fn word(stars: f64) -> &'static str {
    match (stars * 2.0) as i64 {
        0 => "Not rated",
        1..=2 => "Hated it",
        3..=4 => "Didn't like it",
        5 => "It was OK",
        6..=7 => "Liked it",
        8..=9 => "Really liked it",
        _ => "Loved it",
    }
}

/// How a number of stars looks: `{stars, fills, label, word, button}`. `fills` is how full each of the five stars is
/// (0, 0.5 or 1), `button` the words on a title page's button.
pub fn view(stars: f64) -> Value {
    let stars = if stars > 0.0 { half(stars) } else { 0.0 };
    let label = if stars.fract() == 0.0 { format!("{stars:.0}") } else { format!("{stars:.1}") };
    let fills: Vec<f64> = (0..5).map(|i| (stars - i as f64).clamp(0.0, 1.0)).collect();
    json!({
        "stars": stars,
        "fills": fills,
        "button": if stars > 0.0 { format!("★ {label}") } else { "☆ Rate".to_string() },
        "label": label,
        "word": word(stars),
    })
}

/// `ratingControl {stars, step?, at?}` -> the view after a move. `step`: that many half stars up or down (-1, 1).
/// `at`: a finger or pointer that far along the five stars (0 to 1). Neither: the control opens, on the title's rating
/// or in the middle.
pub fn control(a: &Value) -> Value {
    let now = a["stars"].as_f64().filter(|s| *s > 0.0).unwrap_or(START);
    if let Some(x) = a["at"].as_f64() {
        return view(half((x * 10.0).ceil() / 2.0));
    }
    view(half(now + a["step"].as_f64().unwrap_or(0.0) * 0.5))
}

fn list(v: &Value) -> Map<String, Value> {
    v.as_object().cloned().unwrap_or_default()
}

/// The stars given to a title, 0 for none.
pub fn stars_of(all: &Value, id: &str) -> f64 {
    all[id]["stars"].as_f64().unwrap_or(0.0)
}

/// `ratingSave {all, id, type, name, stars, now}` -> `{all, toast}`. 0 stars takes the rating back.
pub fn save(a: &Value) -> Value {
    let mut all = list(&a["all"]);
    let stars = a["stars"].as_f64().filter(|s| *s > 0.0).map(half).unwrap_or(0.0);
    let id = a["id"].as_str().unwrap_or("");
    if !id.is_empty() {
        all.insert(id.into(), json!({ "stars": stars, "type": a["type"], "name": a["name"], "at": a["now"] }));
    }
    let toast = if stars > 0.0 { format!("Rated {}. Your suggestions will follow.", view(stars)["button"].as_str().unwrap_or("")) } else { "Rating removed".into() };
    json!({ "all": all, "toast": toast })
}

/// `ratingAsk {all, id, part, hasNext, type, name, now}` -> the list with the title marked as asked when now is the time
/// to ask "How was it?", else null: a movie, or a show's last episode, watched to the end, never rated or asked about.
pub fn ask(a: &Value) -> Value {
    let id = a["id"].as_str().unwrap_or("");
    if !id.starts_with("tt") || a["part"].as_f64().unwrap_or(0.0) <= 0.88 || a["hasNext"] == true || !a["all"][id].is_null() {
        return Value::Null;
    }
    let mut all = list(&a["all"]);
    all.insert(id.into(), json!({ "stars": 0, "type": a["type"], "name": a["name"], "at": a["now"], "asked": true }));
    Value::Object(all)
}

/// Two devices' lists as one: the newest rating of each title. A title only asked about never hides a rating.
pub fn join(a: &Value, b: &Value) -> Value {
    let mut out = list(a);
    let rank = |v: &Value| (v["asked"] != true, v["at"].as_f64().unwrap_or(0.0));
    for (id, v) in list(b) {
        if out.get(&id).map_or(true, |o| rank(&v) > rank(o)) {
            out.insert(id, v);
        }
    }
    Value::Object(out)
}

/// A short text that changes whenever the list does.
pub fn print(all: &Value) -> String {
    let mut lines: Vec<String> = list(all).iter().map(|(id, v)| format!("{id} {} {}", v["stars"].as_f64().unwrap_or(0.0), v["at"].as_f64().unwrap_or(0.0))).collect();
    if lines.is_empty() {
        return String::new();
    }
    lines.sort();
    format!("{}:{:08x}", lines.len(), crate::foryou::fnv(&lines.join("\n")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_control() {
        assert_eq!(control(&json!({}))["stars"], 2.5);
        assert_eq!(control(&json!({"stars": 0}))["stars"], 2.5);
        assert_eq!(control(&json!({"stars": 4}))["label"], "4");
        assert_eq!(control(&json!({"stars": 2.5, "step": 1}))["stars"], 3.0);
        assert_eq!(control(&json!({"stars": 5, "step": 1}))["stars"], 5.0);
        assert_eq!(control(&json!({"stars": 0.5, "step": -1}))["stars"], 0.5);
        // The left half of the third star is 2.5, its right half 3; past the edges stays on the scale.
        for (x, stars) in [(-0.2, 0.5), (0.0, 0.5), (0.45, 2.5), (0.55, 3.0), (0.99, 5.0), (1.4, 5.0)] {
            assert_eq!(control(&json!({"at": x}))["stars"], stars, "{x}");
        }
        assert_eq!(view(3.5)["fills"], json!([1.0, 1.0, 1.0, 0.5, 0.0]));
        assert_eq!((view(3.5)["button"].as_str(), view(0.0)["button"].as_str()), (Some("★ 3.5"), Some("☆ Rate")));
    }

    #[test]
    fn save_and_ask() {
        let a = json!({"all": null, "id": "tt1", "type": "movie", "name": "A", "part": 0.95, "now": 5});
        let marked = ask(&a);
        assert_eq!(stars_of(&marked, "tt1"), 0.0);
        let mut again = a.clone();
        again["all"] = marked.clone();
        assert!(ask(&again).is_null());
        for (k, v) in [("part", json!(0.5)), ("hasNext", json!(true)), ("id", json!("kitsu:1"))] {
            let mut b = a.clone();
            b[k] = v;
            assert!(ask(&b).is_null(), "{k}");
        }
        let s = save(&json!({"all": marked, "id": "tt1", "type": "movie", "name": "A", "stars": 4.5, "now": 9}));
        assert_eq!(stars_of(&s["all"], "tt1"), 4.5);
        assert!(s["all"]["tt1"]["asked"].is_null());
    }

    #[test]
    fn joining() {
        let a = json!({"tt1": {"stars": 4, "at": 1}, "tt2": {"stars": 2, "at": 9}, "tt3": {"stars": 5, "at": 1}});
        let b = json!({"tt1": {"stars": 0, "at": 5}, "tt2": {"stars": 3, "at": 3}, "tt3": {"stars": 0, "at": 8, "asked": true}, "tt4": {"stars": 1, "at": 1}});
        let j = join(&a, &b);
        assert_eq!(["tt1", "tt2", "tt3", "tt4"].map(|i| stars_of(&j, i)), [0.0, 2.0, 5.0, 1.0]);
        assert_eq!(print(&j), print(&join(&b, &a)));
        assert_ne!(print(&a), print(&j));
        assert_eq!(print(&Value::Null), "");
    }
}
