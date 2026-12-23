//! Picking what to download from a title's sources: one source per quality, and the one to use for a wanted quality.

use crate::quality::{is_cached, is_uncached, parse_quality, parse_size_gb, Quality, QUALITIES};
use crate::rank::{stream_text, Stream};
use serde::Serialize;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadOption {
    pub quality: Option<Quality>,
    pub url: String,
    pub bytes: u64,
    pub cached: bool,
    /// The first line of the source's description (or title, or name).
    pub description: String,
    /// The index of the source in the list it came from.
    pub index: usize,
}

fn first_line(s: &Stream) -> String {
    let text = s.description.as_deref().or(s.title.as_deref()).or(s.name.as_deref()).unwrap_or("");
    text.split('\n').next().unwrap_or("").to_string()
}

fn downloadable(s: &Stream) -> Option<&str> {
    let url = s.url.as_deref()?;
    let lower = url.get(..17).unwrap_or(url).to_ascii_lowercase();
    let http = lower.starts_with("http://") || lower.starts_with("https://");
    // Not torrents, and not a file this device is already serving to itself.
    (http && s.info_hash.is_none() && !lower.starts_with("http://127.0.0.1")).then_some(url)
}

/// 0 = debrid-cached (starts now), 1 = can't tell, 2 = the debrid service would still have to download it.
fn cache_score(s: &Stream, text: &str) -> u8 {
    if is_uncached(text) {
        2
    } else if s.cached == Some(true) || is_cached(text) {
        0
    } else {
        1
    }
}

/// Best source per quality, best quality first, sources that don't say their quality last. Inside a quality: cached
/// first, then auto-play's ranking, then the list's order. Only http(s) sources.
pub fn download_options(streams: &[Stream]) -> Vec<DownloadOption> {
    // (option, cache score, rank)
    let mut best: Vec<(DownloadOption, u8, i64)> = Vec::new();
    for (index, s) in streams.iter().enumerate() {
        let Some(url) = downloadable(s) else { continue };
        let text = stream_text(s);
        let quality = s.quality.as_deref().and_then(Quality::parse_name).or_else(|| parse_quality(&text));
        let score = cache_score(s, &text);
        let rank = s.rank.filter(|r| *r >= 0).unwrap_or(i64::MAX);
        let option = DownloadOption {
            quality,
            url: url.to_string(),
            bytes: parse_size_gb(&text).map(|gb| (gb * 1e9).round() as u64).unwrap_or(0),
            cached: score == 0,
            description: first_line(s),
            index,
        };
        match best.iter_mut().find(|(o, _, _)| o.quality == option.quality) {
            Some(old) if (score, rank) < (old.1, old.2) => *old = (option, score, rank),
            Some(_) => {}
            None => best.push((option, score, rank)),
        }
    }
    let order = |q: Option<Quality>| q.and_then(|q| QUALITIES.iter().position(|x| *x == q)).unwrap_or(99);
    best.sort_by_key(|(o, _, _)| order(o.quality));
    best.into_iter().map(|(o, _, _)| o).collect()
}

/// The wanted quality, else the closest lower one, else the closest higher one, else the first option.
pub fn pick_download(options: &[DownloadOption], want: Option<&str>) -> Option<usize> {
    if options.is_empty() {
        return None;
    }
    let Some(w) = want.and_then(Quality::parse_name).and_then(|q| QUALITIES.iter().position(|x| *x == q)) else {
        return Some(0);
    };
    let find = |i: usize| options.iter().position(|o| o.quality == Some(QUALITIES[i]));
    (w..QUALITIES.len()).find_map(find).or_else(|| (0..w).rev().find_map(find)).or(Some(0))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(name: &str, url: Option<&str>) -> Stream {
        Stream { name: Some(name.into()), url: url.map(str::to_string), ..Default::default() }
    }

    #[test]
    fn one_per_quality_instant_first() {
        let streams = [
            s("1080p 💾 2 GB", Some("https://a")),
            s("⚡ 1080p", Some("https://b")),
            s("4K", Some("https://c")),
            s("720p", None),
            s("no tag", Some("http://d")),
        ];
        let o = download_options(&streams);
        let urls: Vec<&str> = o.iter().map(|o| o.url.as_str()).collect();
        assert_eq!(urls, ["https://c", "https://b", "http://d"]);
        assert_eq!(download_options(&streams[..1])[0].bytes, 2_000_000_000);
    }

    #[test]
    fn hints_from_native_apps() {
        let mut a = s("1080p", Some("https://a"));
        a.rank = Some(3);
        let mut b = s("1080p", Some("https://b"));
        b.rank = Some(1);
        let mut c = s("no tag", Some("https://c"));
        c.quality = Some("720p".into());
        c.cached = Some(true);
        let local = s("1080p", Some("http://127.0.0.1:8080/x"));
        let waiting = s("[TB download] 1080p", Some("https://w"));
        let o = download_options(&[waiting, a, b, c, local]);
        let urls: Vec<&str> = o.iter().map(|o| o.url.as_str()).collect();
        assert_eq!(urls, ["https://b", "https://c"]);
        assert!(o[1].cached);
    }

    #[test]
    fn picks_wanted_then_lower_then_higher() {
        let o = download_options(&[s("4K", Some("https://c")), s("720p", Some("https://e"))]);
        assert_eq!(pick_download(&o, Some("1080p")), Some(1));
        assert_eq!(pick_download(&o, Some("480p")), Some(1));
        assert_eq!(pick_download(&o, None), Some(0));
        assert_eq!(pick_download(&[], Some("1080p")), None);
    }
}
