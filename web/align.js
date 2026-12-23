// Finds where each verse begins in a recording, from the pauses in it and the length of each verse.

/** About how long a text takes to say, in letters: a comma or a full stop is a short rest. */
export const spoken = t => t.replace(/[\s\p{P}]/gu, '').length + 3 * (t.match(/[,;:—]/g) || []).length + 8 * (t.match(/[.?!](?=[\s”’")]|$)/g) || []).length;

/**
 * texts: the text of each verse in order. sound: {length, quiet: [[from, to], …]} in seconds.
 * Gives the second at which each verse begins. A verse boundary is looked for in a pause, the longer the better,
 * at a place that fits the length of the verse before it.
 */
export function align(texts, sound) {
  const size = texts.map(t => Math.max(4, spoken(t))), total = size.reduce((a, b) => a + b, 0), { length, quiet } = sound, n = texts.length;
  if (!n) return [];
  const intro = Math.min(3, length * .1), even = () => { let at = intro; return size.map(s => { const x = at; at += s / total * (length - intro); return x; }); };
  if (quiet.length < n) return even();
  // The middle of the pause is the boundary; the verse itself begins where the pause ends.
  const spots = quiet.filter(([a, b]) => b < length - .5).map(([a, b]) => ({ at: b, from: a, long: b - a })), m = spots.length; if (!m) return even();
  if (spots[0].from > .3) spots.unshift({ at: 0, from: 0, long: .3 });
  const end = quiet.length && quiet.at(-1)[1] > length - .6 ? quiet.at(-1)[0] : length, M = spots.length;
  let best = null;
  // The speed of the reader follows from the time left after the opening words, which are of unknown length.
  for (let round = 0, rate = (end - intro) / total; round < 3; round++) {
    const cost = Array.from({ length: n }, () => new Float64Array(M).fill(Infinity)), prev = Array.from({ length: n }, () => new Int32Array(M).fill(-1));
    const rest = s => -1.1 * Math.min(1, s.long / .9); // a longer pause is a better place
    const off = (took, want) => { const d = Math.log(Math.max(.05, took) / want); return d * d * (6 + Math.min(20, want * 1.6)); };
    for (let j = 0; j < M && spots[j].at < Math.max(25, length * .15); j++) { const s = spots[j].at; cost[0][j] = -1.1 * Math.min(1, Math.max(0, spots[j].long - .45) / .5) + (s < 6 ? 0 : (s - 6) * .5) + (s < .6 ? .25 : 0); }
    for (let i = 1; i < n; i++) {
      const want = size[i - 1] * rate;
      for (let j = i; j < M; j++) for (let k = j - 1; k >= 0; k--) {
        const took = spots[j].at - spots[k].at; if (took > want * 3 + 2) break; if (took < want * .3 || cost[i - 1][k] === Infinity) continue;
        const c = cost[i - 1][k] + off(took, want) + rest(spots[j]); if (c < cost[i][j]) { cost[i][j] = c; prev[i][j] = k; }
      }
    }
    let at = -1, low = Infinity; const want = size[n - 1] * rate;
    for (let j = 0; j < M; j++) if (cost[n - 1][j] < Infinity) { const c = cost[n - 1][j] + off(end - spots[j].at, want); if (c < low) { low = c; at = j; } }
    if (at < 0) break;
    const path = Array(n); for (let i = n - 1; i >= 0; i--) { path[i] = at; at = prev[i][at]; }
    best = path.map(j => spots[j].at); rate = (end - best[0]) / total;
  }
  return best || even();
}
/** The number of the verse being read at a moment: the last one that has begun. */
export function verseAt(starts, t) { let i = -1; while (i + 1 < starts.length && starts[i + 1] <= t + .05) i++; return i; }
