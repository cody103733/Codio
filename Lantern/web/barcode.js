// Reads the barcode on the back of a book (EAN-13) from a picture. Browsers on iPhone and Windows cannot do this themselves.

const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const FIRST = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];
/** The widths of the four stripes that make each digit. */
const runs = s => s.match(/0+|1+/g).map(x => x.length), DIGIT = L.map(runs), flip = a => [...a].reverse();

/** Whether the last digit of a 13-digit ISBN, or the last sign of a 10-digit one, fits the others. */
export function isISBN(s) {
  s = s.replace(/[^\dXx]/g, '').toUpperCase();
  if (/^97[89]\d{10}$/.test(s)) return [...s].reduce((n, d, i) => n + d * (i % 2 ? 3 : 1), 0) % 10 === 0;
  return /^\d{9}[\dX]$/.test(s) && [...s].reduce((n, d, i) => n + (d === 'X' ? 10 : +d) * (10 - i), 0) % 11 === 0;
}
/** Finds an EAN-13 number in one row of brightness values, read from left to right. */
function readRow(row) {
  const n = row.length, edges = []; // where dark and light change, judged against the brightness nearby
  const w = Math.max(12, n >> 4), sum = new Float64Array(n + 1); for (let i = 0; i < n; i++) sum[i + 1] = sum[i] + row[i];
  let dark = false;
  for (let i = 1; i < n; i++) {
    const a = Math.max(0, i - w), z = Math.min(n, i + w + 1), mid = (sum[z] - sum[a]) / (z - a), now = row[i] < mid - 6 ? true : row[i] > mid + 6 ? false : dark;
    if (now !== dark) { const p = row[i - 1], q = row[i], f = p === q ? 0 : Math.min(1, Math.max(0, (mid - p) / (q - p))); edges.push(i - 1 + f); dark = now; }
  }
  const wide = edges.slice(1).map((e, i) => e - edges[i]); // widths[0] is the first dark stripe
  const near = (at, count, want, unit) => { let bad = 0; for (let k = 0; k < count; k++) bad += Math.abs(wide[at + k] / unit - want[k]); return bad; };
  const digit = (at, sets) => {
    const unit = (wide[at] + wide[at + 1] + wide[at + 2] + wide[at + 3]) / 7; let best = [1.9, -1, ''];
    for (const [name, turn] of sets) for (let d = 0; d < 10; d++) { const bad = near(at, 4, turn ? flip(DIGIT[d]) : DIGIT[d], unit); if (bad < best[0]) best = [bad, d, name]; }
    return best;
  };
  for (let s = 0; s + 59 <= wide.length; s += 2) { // 3 + 24 + 5 + 24 + 3 stripes, starting with a dark one
    const unit = (wide[s] + wide[s + 1] + wide[s + 2]) / 3; if (near(s, 3, [1, 1, 1], unit) > 1.2) continue;
    const all = wide.slice(s, s + 59).reduce((a, b) => a + b, 0) / 95; if (Math.abs(all / unit - 1) > .45 || near(s + 27, 5, [1, 1, 1, 1, 1], all) > 2.5) continue;
    let code = '', kinds = '';
    for (let k = 0; k < 6; k++) { const [, d, name] = digit(s + 3 + k * 4, [['L', false], ['G', true]]); if (d < 0) break; code += d; kinds += name; }
    const lead = FIRST.indexOf(kinds); if (code.length < 6 || lead < 0) continue;
    for (let k = 0; k < 6; k++) { const [, d] = digit(s + 32 + k * 4, [['R', false]]); if (d < 0) break; code += d; }
    code = lead + code; if (code.length === 13 && isISBN(code)) return code;
  }
  return '';
}
/** Looks for an ISBN in a picture. data: RGBA bytes. Tries rows, then columns, in both directions. */
export function findISBN({ data, width, height }) {
  const grey = (x, y) => { const i = 4 * (y * width + x); return .3 * data[i] + .59 * data[i + 1] + .11 * data[i + 2]; }, votes = {};
  for (const tall of [false, true]) {
    const long = tall ? height : width, across = tall ? width : height, step = Math.max(1, Math.floor(across / 90));
    for (let k = 0; k * step < across / 2; k++) for (const side of k ? [-1, 1] : [1]) {
      const at = Math.floor(across / 2) + side * k * step; if (at < 1 || at >= across - 1) continue;
      const row = new Float32Array(long); for (let i = 0; i < long; i++) row[i] = tall ? (grey(at - 1, i) + grey(at, i) + grey(at + 1, i)) / 3 : (grey(i, at - 1) + grey(i, at) + grey(i, at + 1)) / 3;
      const code = readRow(row) || readRow(row.slice().reverse()); if (code && (votes[code] = (votes[code] || 0) + 1) > 1) return code;
    }
  }
  return Object.keys(votes)[0] || '';
}
