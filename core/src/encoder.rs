//! The small language model that turns a few typed words into the same kind of numbers the movie data has
//! (all-MiniLM-L6-v2, Apache 2.0, see NOTICE.md): a 6-layer BERT with its weights in whole bytes, 23 MB. Only the
//! search text goes through it on the device; the titles went through it when the data file was made (titles/).

use crate::titles::{Bytes, Cursor};
use std::collections::HashMap;

/// Words of the model per search (a search is a few words; the rest is cut).
const MAX_TOKENS: usize = 32;

/// A weight table with one scale per row: `w[r][c] = scale[r] * bytes[r * cols + c]`.
struct Table {
    cols: usize,
    scale: Vec<f32>,
    at: usize,
}

struct Layer {
    /// query, key, value, output, intermediate, final: each with its bias.
    dense: Vec<(Table, Vec<f32>)>,
    /// The two normalisations: gain and bias.
    norm: [(Vec<f32>, Vec<f32>); 2],
}

pub struct Encoder {
    bytes: Bytes,
    vocab: HashMap<String, u32>,
    words: Table,
    positions: Table,
    kind: Vec<f32>,
    norm: (Vec<f32>, Vec<f32>),
    layers: Vec<Layer>,
    dim: usize,
    heads: usize,
}

impl Encoder {
    /// Reads model.bin (made by titles/model.py).
    pub fn open(bytes: Bytes) -> Option<Encoder> {
        let mut c = Cursor::new(&bytes);
        if c.take(8)? != b"CODIOM01" {
            return None;
        }
        let (dim, heads, layers) = (c.u32()? as usize, c.u32()? as usize, c.u32()? as usize);
        if dim == 0 || heads == 0 || dim % heads != 0 || layers > 24 {
            return None;
        }
        let len = c.u32()? as usize;
        let vocab = std::str::from_utf8(c.take(len)?).ok()?.split('\n').enumerate().map(|(i, w)| (w.to_string(), i as u32)).collect();
        fn table(c: &mut Cursor) -> Option<Table> {
            let (rows, cols) = (c.u32()? as usize, c.u32()? as usize);
            let scale = c.f32s(rows)?;
            let at = c.at;
            c.take(rows.checked_mul(cols)?)?;
            Some(Table { cols, scale, at })
        }
        let words = table(&mut c)?;
        let positions = table(&mut c)?;
        let kind = c.f32s(dim)?;
        let norm = (c.f32s(dim)?, c.f32s(dim)?);
        let mut out = Vec::new();
        for _ in 0..layers {
            let mut dense = Vec::new();
            for _ in 0..6 {
                let t = table(&mut c)?;
                let bias = c.f32s(t.scale.len())?;
                dense.push((t, bias));
            }
            let norm = [(c.f32s(dim)?, c.f32s(dim)?), (c.f32s(dim)?, c.f32s(dim)?)];
            out.push(Layer { dense, norm });
        }
        if words.cols != dim || positions.cols != dim {
            return None;
        }
        Some(Encoder { vocab, words, positions, kind, norm, layers: out, dim, heads, bytes })
    }

    fn row(&self, t: &Table, r: usize) -> (&[i8], f32) {
        let b = &self.bytes[t.at + r * t.cols..t.at + (r + 1) * t.cols];
        (crate::titles::signed(b), t.scale[r])
    }

    /// Lower case, accents off, split at spaces and punctuation, then the longest known pieces (WordPiece).
    pub fn tokens(&self, text: &str) -> Vec<u32> {
        use unicode_normalization::UnicodeNormalization;
        let id = |w: &str| self.vocab.get(w).copied();
        let unk = id("[UNK]").unwrap_or(100);
        let mut words: Vec<String> = vec![String::new()];
        for c in text.to_lowercase().nfd().filter(|c| !('\u{300}'..='\u{36f}').contains(c)) {
            if c.is_whitespace() || c.is_control() {
                words.push(String::new());
            } else if c.is_ascii_punctuation() || (!c.is_alphanumeric() && !c.is_ascii()) {
                words.push(c.to_string());
                words.push(String::new());
            } else if let Some(w) = words.last_mut() {
                w.push(c);
            }
        }
        let mut out = vec![id("[CLS]").unwrap_or(101)];
        for w in words.iter().filter(|w| !w.is_empty()) {
            let chars: Vec<char> = w.chars().collect();
            let mut pieces = Vec::new();
            let mut from = 0;
            while from < chars.len() {
                let found = (from + 1..=chars.len()).rev().find_map(|to| {
                    let s: String = chars[from..to].iter().collect();
                    id(&if from > 0 { format!("##{s}") } else { s }).map(|i| (i, to))
                });
                match found {
                    Some((i, to)) => {
                        pieces.push(i);
                        from = to;
                    }
                    None => {
                        pieces = vec![unk];
                        break;
                    }
                }
            }
            out.extend(pieces);
        }
        out.truncate(MAX_TOKENS - 1);
        out.push(id("[SEP]").unwrap_or(102));
        out
    }

    fn dense(&self, x: &[f32], d: &(Table, Vec<f32>)) -> Vec<f32> {
        let cols = d.0.cols;
        let mut out = Vec::with_capacity(x.len() / cols * d.1.len());
        for v in x.chunks_exact(cols) {
            for (r, bias) in d.1.iter().enumerate() {
                let (w, s) = self.row(&d.0, r);
                out.push(dot(w, v) * s + bias);
            }
        }
        out
    }

    /// The numbers for a text: the average over its tokens, length 1.
    pub fn encode(&self, text: &str) -> Vec<f32> {
        let ids = self.tokens(text);
        let (n, dim, size) = (ids.len(), self.dim, self.dim / self.heads);
        let mut x = Vec::with_capacity(n * dim);
        for (p, id) in ids.iter().enumerate() {
            let (w, ws) = self.row(&self.words, *id as usize);
            let (q, qs) = self.row(&self.positions, p);
            x.extend((0..dim).map(|i| w[i] as f32 * ws + q[i] as f32 * qs + self.kind[i]));
        }
        normalise(&mut x, &self.norm);
        for l in &self.layers {
            let (q, k, v) = (self.dense(&x, &l.dense[0]), self.dense(&x, &l.dense[1]), self.dense(&x, &l.dense[2]));
            let mut mixed = vec![0f32; n * dim];
            for h in 0..self.heads {
                let part = |m: &'_ [f32], t: usize| -> std::ops::Range<usize> { let _ = m; t * dim + h * size..t * dim + (h + 1) * size };
                for a in 0..n {
                    let mut w: Vec<f32> = (0..n)
                        .map(|b| q[part(&q, a)].iter().zip(&k[part(&k, b)]).map(|(x, y)| x * y).sum::<f32>() / (size as f32).sqrt())
                        .collect();
                    let top = w.iter().cloned().fold(f32::MIN, f32::max);
                    w.iter_mut().for_each(|x| *x = (*x - top).exp());
                    let sum: f32 = w.iter().sum();
                    for (b, w) in w.iter().enumerate() {
                        let from = &v[part(&v, b)];
                        mixed[part(&v, a)].iter_mut().zip(from).for_each(|(o, y)| *o += w / sum * y);
                    }
                }
            }
            add(&mut x, &self.dense(&mixed, &l.dense[3]));
            normalise(&mut x, &l.norm[0]);
            let mut f = self.dense(&x, &l.dense[4]);
            f.iter_mut().for_each(|y| *y = gelu(*y));
            add(&mut x, &self.dense(&f, &l.dense[5]));
            normalise(&mut x, &l.norm[1]);
        }
        let mut out = vec![0f32; dim];
        x.chunks_exact(dim).for_each(|t| add(&mut out, t));
        unit(&mut out);
        out
    }
}

/// Eight sums side by side, so the compiler can use the processor's wide registers.
fn dot(w: &[i8], x: &[f32]) -> f32 {
    let mut sums = [0f32; 8];
    let (wc, xc) = (w.chunks_exact(8), x.chunks_exact(8));
    let rest: f32 = wc.remainder().iter().zip(xc.remainder()).map(|(a, b)| *a as f32 * b).sum();
    for (a, b) in wc.zip(xc) {
        for i in 0..8 {
            sums[i] += a[i] as f32 * b[i];
        }
    }
    sums.iter().sum::<f32>() + rest
}

fn add(x: &mut [f32], y: &[f32]) {
    x.iter_mut().zip(y).for_each(|(a, b)| *a += b);
}

pub fn unit(x: &mut [f32]) {
    let n = x.iter().map(|v| v * v).sum::<f32>().sqrt();
    if n > 0.0 {
        x.iter_mut().for_each(|v| *v /= n);
    }
}

fn normalise(x: &mut [f32], (gain, bias): &(Vec<f32>, Vec<f32>)) {
    for t in x.chunks_exact_mut(gain.len()) {
        let n = t.len() as f32;
        let mean = t.iter().sum::<f32>() / n;
        let sd = (t.iter().map(|v| (v - mean) * (v - mean)).sum::<f32>() / n + 1e-12).sqrt();
        t.iter_mut().zip(gain.iter().zip(bias)).for_each(|(v, (g, b))| *v = (*v - mean) / sd * g + b);
    }
}

/// x * P(X <= x), with the error function to seven digits (Abramowitz and Stegun 7.1.26).
fn gelu(x: f32) -> f32 {
    let z = x.abs() / std::f32::consts::SQRT_2;
    let t = 1.0 / (1.0 + 0.3275911 * z);
    let tail = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) * (-z * z).exp();
    let erf = if x < 0.0 { tail - 1.0 } else { 1.0 - tail };
    0.5 * x * (1.0 + erf)
}
