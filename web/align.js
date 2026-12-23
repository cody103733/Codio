// Finds where each verse begins in a recording, from the pauses in it and the length of what is read between them.

/** About how long a text takes to say, in letters: a comma or a full stop is a short rest. */
export const spoken = t => t.replace(/[\s\p{P}]/gu, '').length + 3 * (t.match(/[,;:—]/g) || []).length + 8 * (t.match(/[.?!](?=[\s”’")]|$)/g) || []).length;

const rest = t => /[.?!][”’")\]]*$/.test(t) ? 1 : /[;:—][”’")\]]*$/.test(t) ? .7 : /,[”’")\]]*$/.test(t) ? .4 : .1; // how surely a reader stops here
const phrases = texts => texts.flatMap((t, verse) => (t.trim().match(/.+?(?:[,;:.?!—]+[”’")\]]*(?=\s|$)|—|$)/gu) || ['']).map((p, i) => ({ verse, first: !i, size: Math.max(2, p.replace(/[\s\p{P}]/gu, '').length), rest: rest(p.trim()) })));

/**
 * texts: the text of each verse in order. sound: {length, quiet: [[from, to], …]} in seconds.
 * Gives the second at which each verse begins. The text is cut at its punctuation, and the phrases are laid over the
 * stretches of speech between the pauses so that the lengths fit and the longer pauses fall at the stronger stops.
 */
export function align(texts, sound) {
  const n = texts.length; if (!n) return [];
  const { length } = sound, quiet = [], size = texts.map(t => Math.max(4, spoken(t))), sum = size.reduce((a, b) => a + b, 0), intro = Math.min(3, length * .1);
  const even = () => { let at = intro; return size.map(s => { const x = at; at += s / sum * (length - intro); return x; }); };
  for (const [a, b] of sound.quiet) { const last = quiet.at(-1); if (last && a - last[1] < .25) last[1] = b; else quiet.push([a, b]); } // a breath does not end a pause
  const end = quiet.length && quiet.at(-1)[1] > length - .6 ? quiet.pop()[0] : length;
  const spots = quiet.map(([from, at]) => ({ from, at, long: at - from })); if (spots.length < 2) return even();
  if (spots[0].from > .3) spots.unshift({ from: 0, at: 0, long: .3 });
  spots.push({ from: end, at: end, long: 1 });
  const P = phrases(texts), N = P.length, M = spots.length, before = [0]; for (const p of P) before.push(before.at(-1) + p.size);
  const passed = [0]; for (const s of spots) passed.push(passed.at(-1) + .75 * Math.min(1, Math.max(0, s.long - .12) / .6)); // a pause in the middle of a phrase is unlikely
  const skipped = [0]; for (const p of P) skipped.push(skipped.at(-1) + .8 * p.rest * p.rest);                             // and so is a full stop without one
  let starts = null, rate = (end - intro) / before[N] * .85;
  for (let round = 0; round < 4; round++) {
    // cost[i][j]: the first i phrases have been read when the pause j comes.
    const cost = Array.from({ length: N + 1 }, () => new Float64Array(M).fill(Infinity)), prev = Array.from({ length: N + 1 }, () => new Array(M).fill(null));
    for (let j = 0; j < M && spots[j].at < Math.max(25, length * .15); j++) { const s = spots[j]; cost[0][j] = -1.5 * Math.min(1, Math.max(0, s.long - .45) / .8) + (s.at < 6 ? 0 : (s.at - 6) * .5) + (s.at < .6 ? .25 : 0); }
    for (let i = 0; i < N; i++) for (let j = 0; j < M - 1; j++) {
      const c = cost[i][j]; if (c === Infinity) continue;
      for (let q = i + 1; q <= Math.min(N, i + 8); q++) {
        const want = (before[q] - before[i]) * rate + .1;
        for (let k = j + 1; k < M; k++) {
          const took = spots[k].from - spots[j].at; if (took > want * 2.5 + 1) break; if (took < want * .35 - .2 || (q === N) !== (k === M - 1)) continue;
          const d = Math.log(Math.max(.05, took) / want), r = P[q - 1].rest, x = c + d * d * (4 + Math.min(10, want * 12)) + passed[k] - passed[j + 1] + skipped[q - 1] - skipped[i] + .8 * Math.abs(r - Math.min(1, spots[k].long / .7));
          if (x < cost[q][k]) { cost[q][k] = x; prev[q][k] = [i, j]; }
        }
      }
    }
    if (cost[N][M - 1] === Infinity) { rate *= 1.12; continue; }
    const at = new Array(N + 1); let i = N, j = M - 1;
    while (prev[i][j]) { const [a, b] = prev[i][j], from = spots[b].at, to = spots[j].from; for (let x = a; x < i; x++) at[x] = from + (to - from) * (before[x] - before[a]) / (before[i] - before[a]); i = a; j = b; }
    starts = P.flatMap((p, x) => p.first ? [at[x]] : []);
    let talk = 0, k = j; for (let x = j; x < M - 1; x++) talk += spots[x + 1].from - spots[x].at; const now = talk / before[N]; if (Math.abs(now / rate - 1) < .01) break; rate = now;
  }
  return starts || even();
}
/** The number of the verse being read at a moment: the last one that has begun. */
export function verseAt(starts, t) { let i = -1; while (i + 1 < starts.length && starts[i + 1] <= t + .05) i++; return i; }
