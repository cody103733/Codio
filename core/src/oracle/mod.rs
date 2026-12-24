//! The regex versions of the source-text checks, as they were before the hand-written scanners (2026-12-24). Tests
//! only: `fuzz` compares every scanner with its regex on real and random texts, so a result can never drift.
#![allow(dead_code)]
pub mod episode;
pub mod language;
pub mod quality;

/// Random texts made of the pieces the checks look for, plus real addon lines.
pub fn texts(count: usize) -> Vec<String> {
    const PIECES: &[&str] = &[
        "s", "S", "e", "E", "x", "X", "0", "1", "2", "5", "05", "02", "123", "1234", "12345", " ", " ", ".", "_", "-",
        "[", "]", "(", ")", "&", "to", "\n", "\t", "+", "GB", "gb", "TiB", "MB", "TB", ",", "4K", "2160p", "1080p",
        "720p", "sd", "uhd", "DV", "dv", "DoVi", "Dolby", "Vision", "REMUX", "iso", "bdmv", "Complete", "UHD", "Blu",
        "ray", "BluRay", "season", "Seasons", "all", "integrale", "[RD+]", "[TB download]", "[RD", "download]",
        "⚡", "⏳", "instant", "cached", "uncached", "é", "💾", "🇰🇷", "eng", "english", "korean", "KOREAN", "ita",
        "multi", "MULTi", "dual", "dub", "dubbed", "sub", "subs", "ESub", "subtitles", "Subtitle", "hard", "subbed", ":", "esubs", "audio", "hindi", "The", "Office", "Psycho",
        "Pass", "Show", "v", "v2", ".mkv", ".MP4", ".ts", "a", "b", "z", "İ", "K", "ſ",
    ];
    let mut seed: u64 = 0x2545F4914F6CDD1D;
    let mut next = move |n: usize| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        (seed % n as u64) as usize
    };
    let mut out: Vec<String> = [
        "Torrentio\n4k DV | HDR\nThe.Office.US.S02E05.2160p.WEB-DL.DV.HDR10.mkv\n👤 12 💾 4.2 GB ⚙️ TPB",
        "[RD+] Comet\n1080p\nThe Office S02E04-E06 1080p BluRay x265\n💾 1,5 GB",
        "[SubsPlease] Psycho-Pass - 05 (1080p).mkv",
        "  [Group]   Show Name - 12v2 [720p].mkv",
        "[A - 05 ] Show.mkv",
        "The Office Seasons 1 to 3 Complete UHD BluRay REMUX",
        "Show S01 - S03 1080p",
        "Show Season 2 & 4",
        "Movie.2024.KOREAN.ENG.SUBS.1080p",
        "Movie.2024.Hindi.Dubbed.1080p 🇮🇳",
        "Movie Complete.UHD.Blu-ray DoVi",
        "x 12.5.3 GiB 700mb",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    // Half the texts mostly from the pieces of episode tags, so tags (and near misses) are common.
    const TAG: &[&str] = &[
        "s", "S", "e", "E", "x", "0", "1", "2", "3", "5", "9", " ", " - ", "-", ".", "_", "season", "Season ", "to", "&",
        "v", "[", "]", "Show ", "The Office ", ".mkv", "(",
    ];
    for i in 0..count {
        let len = next(40);
        if i % 3 == 2 {
            // Near-tags: "S" digits [sep] "E" digits [sep "-" sep "E" digits] in random shapes.
            let mut t = String::new();
            for _ in 0..1 + next(3) {
                t += ["", " ", "x", ".", "[", "The Office "][next(6)];
                t += ["s", "S", "", "season "][next(4)];
                t += &"0123"[..1 + next(3)];
                t += ["", " ", ".", "-", "_", " - ", "x", "X"][next(8)];
                t += ["e", "E", "", "s"][next(4)];
                t += &"05123"[..next(5)];
                t += ["", "-", " - ", ".", "e", "-e", " ", "x", "&", " to ", "v2"][next(11)];
                t += &"067"[..next(3)];
                t += ["", " ", "a", "9", ".mkv", "\n", "]"][next(7)];
            }
            out.push(t);
            continue;
        }
        let pieces = if i % 2 == 0 { PIECES } else { TAG };
        out.push((0..len).map(|_| if next(5) == 0 { PIECES[next(PIECES.len())] } else { pieces[next(pieces.len())] }).collect());
    }
    out
}
