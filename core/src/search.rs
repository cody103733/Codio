//! Search: one list from the addons' search results (best match first, then the most popular), and a spelling fix
//! ("the godfathr" -> "the godfather") from titles the app already knows (popular lists, the library).

use crate::music::normalise;
use serde::Deserialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct MergeArgs {
    pub query: String,
    /// Each search catalog's results, in the order the addon gave them (most popular first for Cinemeta).
    pub lists: Vec<Vec<Value>>,
    /// Titles found by topic (topic.rs), best first, and where they go: 0 first of all, 1 after titles named exactly
    /// like the query, 2 after every title whose name fits it.
    pub topic: Vec<Value>,
    #[serde(rename = "topicPlace")]
    pub topic_place: u8,
}

/// How well a title fits the query: 0 the same, 1 starts with it, 2 has every word, 3 close (a typo), 4 other.
pub fn fit(query: &str, name: &str) -> u8 {
    let (q, t) = (normalise(query), normalise(name));
    if q.is_empty() || t.is_empty() {
        return 4;
    }
    let bare = |s: &str| s.strip_prefix("the ").unwrap_or(s).to_string();
    if q == t || bare(&q) == bare(&t) {
        return 0;
    }
    if t.starts_with(&format!("{q} ")) || bare(&t).starts_with(&format!("{} ", bare(&q))) {
        return 1;
    }
    let words: Vec<&str> = t.split(' ').collect();
    if q.split(' ').all(|w| words.iter().any(|t| t.starts_with(w))) {
        return 2;
    }
    if distance(&q, &t) <= allowed(q.chars().count()) || (t.len() > q.len() && distance(&q, &t[..q.len().min(t.len())]) <= allowed(q.chars().count())) {
        return 3;
    }
    4
}

fn popularity(m: &Value) -> Option<f64> {
    m.get("popularity").and_then(Value::as_f64).filter(|p| p.is_finite())
}

/// All lists as one, each title once: best fit first; within a fit the most popular (the addon's own popularity
/// when every title has one, else the place in its list, so movies and shows take turns).
pub fn merge(a: &MergeArgs) -> Vec<Value> {
    merged(a).0
}

/// The list and its best fit (4 when nothing fits well: time to try the spelling fix).
pub fn merged(a: &MergeArgs) -> (Vec<Value>, u8) {
    let mut seen = HashSet::new();
    let mut items: Vec<(u8, f64, usize, usize, &Value)> = Vec::new();
    for (l, list) in a.lists.iter().enumerate() {
        for (pos, m) in list.iter().enumerate() {
            let id = m.get("id").and_then(Value::as_str).unwrap_or("");
            if id.is_empty() || !seen.insert(id.to_string()) {
                continue;
            }
            let name = m.get("name").and_then(Value::as_str).unwrap_or("");
            items.push((fit(&a.query, name), popularity(m).unwrap_or(f64::NAN), pos, l, m));
        }
    }
    let all_pop = !items.is_empty() && items.iter().all(|i| !i.1.is_nan());
    items.sort_by(|x, y| {
        x.0.cmp(&y.0)
            .then_with(|| if all_pop { y.1.partial_cmp(&x.1).unwrap_or(std::cmp::Ordering::Equal) } else { std::cmp::Ordering::Equal })
            .then(x.2.cmp(&y.2))
            .then(x.3.cmp(&y.3))
    });
    let best = items.first().map_or(4, |i| i.0);
    if a.topic.is_empty() {
        return (items.into_iter().map(|i| i.4.clone()).collect(), best);
    }
    let before = items.iter().take_while(|i| i.0 < [0, 1, 3][a.topic_place.min(2) as usize]).count();
    let mut shown = HashSet::new();
    let all = items[..before].iter().map(|i| i.4).chain(&a.topic).chain(items[before..].iter().map(|i| i.4));
    let all = all.filter(|m| m["id"].as_str().is_some_and(|id| shown.insert(id.to_string()))).cloned().collect();
    (all, 0) // Found something: no spelling fix.
}

/// Typos allowed for a word or title of this many letters.
fn allowed(len: usize) -> usize {
    match len {
        0..=3 => 0,
        4..=5 => 1,
        6..=10 => 2,
        _ => 3,
    }
}

/// Damerau-Levenshtein (optimal string alignment): a swapped pair of letters counts as one typo.
pub fn distance(a: &str, b: &str) -> usize {
    let (a, b): (Vec<char>, Vec<char>) = (a.chars().collect(), b.chars().collect());
    let (n, m) = (a.len(), b.len());
    let mut d = vec![vec![0usize; m + 1]; n + 1];
    for (i, row) in d.iter_mut().enumerate() {
        row[0] = i;
    }
    for j in 0..=m {
        d[0][j] = j;
    }
    for i in 1..=n {
        for j in 1..=m {
            let cost = usize::from(a[i - 1] != b[j - 1]);
            let mut v = (d[i - 1][j] + 1).min(d[i][j - 1] + 1).min(d[i - 1][j - 1] + cost);
            if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] {
                v = v.min(d[i - 2][j - 2] + 1);
            }
            d[i][j] = v;
        }
    }
    d[n][m]
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct SuggestArgs {
    pub query: String,
    /// Titles the app knows, most popular first.
    pub titles: Vec<String>,
}

/// The query with its typos fixed, or None when it looks right (or nothing known is close).
pub fn suggest(a: &SuggestArgs) -> Option<String> {
    let q = normalise(&a.query);
    if q.chars().count() < 4 {
        return None;
    }
    let titles: Vec<String> = a.titles.iter().map(|t| normalise(t)).filter(|t| !t.is_empty()).collect();
    // A whole known title (or its start) close to the query.
    let mut best: Option<(usize, usize, &str)> = None;
    for (i, t) in titles.iter().enumerate() {
        if *t == q || t.starts_with(&format!("{q} ")) {
            return None;
        }
        let head: String = t.chars().take(q.chars().count()).collect();
        let d = distance(&q, t).min(if t.chars().count() > q.chars().count() { distance(&q, &head) } else { usize::MAX });
        if d > 0 && d <= allowed(q.chars().count()) && best.map_or(true, |b| (d, i) < (b.0, b.1)) {
            best = Some((d, i, t));
        }
    }
    // Word by word, from the words of all known titles (more common words win a tie).
    let mut count: HashMap<&str, (usize, usize)> = HashMap::new();
    for (i, t) in titles.iter().enumerate() {
        for w in t.split(' ') {
            let e = count.entry(w).or_insert((0, i));
            e.0 += 1;
        }
    }
    let mut changed = false;
    let fixed: Vec<String> = q
        .split(' ')
        .map(|w| {
            if count.contains_key(w) || w.chars().count() < 4 || w.bytes().all(|b| b.is_ascii_digit()) {
                return w.to_string();
            }
            let pick = count
                .iter()
                .filter(|(k, _)| k.len() + 3 >= w.len() && w.len() + 3 >= k.len())
                .map(|(k, c)| (distance(w, k), std::cmp::Reverse(c.0), c.1, *k))
                .filter(|x| x.0 <= allowed(w.chars().count()))
                .min();
            match pick {
                Some(p) => {
                    changed = true;
                    p.3.to_string()
                }
                None => w.to_string(),
            }
        })
        .collect();
    let by_words = changed.then(|| fixed.join(" "));
    match (best, by_words) {
        // The whole title when it needs no more typos than the word fix found words to change.
        (Some(b), _) => {
            let (d, _, t) = b;
            let full = a.titles.iter().find(|x| normalise(x) == t).cloned().unwrap_or_else(|| t.to_string());
            if d <= allowed(q.chars().count()) && !t.starts_with(&format!("{q} ")) {
                // A title longer than the query: keep only as many words as were typed.
                let words = q.split(' ').count();
                let typed: Vec<&str> = full.split_whitespace().take(words).collect();
                return Some(if normalise(&full).split(' ').count() > words { typed.join(" ") } else { full });
            }
            None
        }
        (None, w) => w,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn fits() {
        assert_eq!(fit("the office", "The Office"), 0);
        assert_eq!(fit("office", "The Office"), 0);
        assert_eq!(fit("breaking", "Breaking Bad"), 1);
        assert_eq!(fit("bad breaking", "Breaking Bad"), 2);
        assert_eq!(fit("breking bad", "Breaking Bad"), 3);
        assert_eq!(fit("friends", "Breaking Bad"), 4);
    }

    #[test]
    fn merges_by_fit_then_place() {
        let movies = vec![json!({"id": "m1", "name": "The Office Party"}), json!({"id": "m2", "name": "Office Space"})];
        let shows = vec![json!({"id": "s1", "name": "The Office"}), json!({"id": "s2", "name": "Office Girls"}), json!({"id": "m2", "name": "Office Space"})];
        let r = merge(&MergeArgs { query: "the office".into(), lists: vec![movies, shows], ..Default::default() });
        let ids: Vec<&str> = r.iter().map(|m| m["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["s1", "m1", "m2", "s2"]);
    }

    #[test]
    fn popularity_when_all_have_it() {
        let movies = vec![json!({"id": "m1", "name": "Dune", "popularity": 5.0})];
        let shows = vec![json!({"id": "s1", "name": "Dune", "popularity": 9.0})];
        let r = merge(&MergeArgs { query: "dune".into(), lists: vec![movies, shows], ..Default::default() });
        assert_eq!(r[0]["id"], "s1");
    }

    #[test]
    fn topic_titles_among_the_names() {
        let m = |id: &str, name: &str| json!({"id": id, "name": name});
        let ids = |place: u8, topic: Vec<Value>| -> String {
            let lists = vec![vec![m("a", "Alien"), m("b", "Alien Nation"), m("c", "Unrelated")]];
            let (r, best) = merged(&MergeArgs { query: "alien".into(), lists, topic, topic_place: place });
            assert_eq!(best, 0);
            r.iter().map(|m| m["id"].as_str().unwrap()).collect()
        };
        let topic = || vec![m("t", "Arrival"), m("a", "Alien")];
        assert_eq!(ids(0, topic()), "tabc");
        assert_eq!(ids(1, topic()), "atbc");
        assert_eq!(ids(2, topic()), "abtc");
        assert_eq!(ids(2, vec![]), "abc");
    }

    #[test]
    fn suggests() {
        let titles: Vec<String> = ["The Godfather", "Breaking Bad", "Stranger Things", "The Office", "Interstellar"].iter().map(|s| s.to_string()).collect();
        let s = |q: &str| suggest(&SuggestArgs { query: q.into(), titles: titles.clone() });
        assert_eq!(s("the godfathr").as_deref(), Some("The Godfather"));
        assert_eq!(s("intersteller").as_deref(), Some("Interstellar"));
        assert_eq!(s("strnager"), Some("Stranger".to_string()));
        assert_eq!(s("breaking bad"), None);
        assert_eq!(s("breaking"), None);
        assert_eq!(s("zzzzzzzz"), None);
    }
}
