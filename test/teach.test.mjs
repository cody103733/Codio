// Barcodes, the sermon planner's dates and series, and the teaching texts.
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
import { isISBN, findISBN } from '../web/barcode.js';
import { easter, holyDays, portions, calendar } from '../web/sermons.js';
const D = process.env.DIR || 'data', read = f => JSON.parse(fs.readFileSync(`${D}/${f}.json`)), iso = n => new Date(n * 864e5).toISOString().slice(0, 10);

const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'], FIRST = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'], not = s => [...s].map(c => 1 - c).join(''), back = s => [...s].reverse().join('');
const bars = code => '101' + [...code.slice(1, 7)].map((d, i) => FIRST[code[0]][i] === 'L' ? L[d] : back(not(L[d]))).join('') + '01010' + [...code.slice(7)].map(d => not(L[d])).join('') + '101';
/** A photograph of a barcode: turned, blurred, unevenly lit and grainy. */
function photo(code, { width = 640, height = 480, unit = 3, turn = 0, noise = 0, shade = 0 } = {}) {
  const b = bars(code), data = new Uint8ClampedArray(4 * width * height), cos = Math.cos(turn), sin = Math.sin(turn); let seed = 7; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let sum = 0; for (const o of [-.35, 0, .35]) { const dx = x + o - width / 2, dy = y - height / 2, u = (dx * cos + dy * sin) / unit + 47.5, v = -dx * sin + dy * cos; sum += Math.abs(v) < 80 && b[Math.floor(u)] === '1' ? 30 : 225; }
    const g = (sum / 3) * (1 - shade * x / width) + (rnd() - .5) * noise, i = 4 * (y * width + x); data[i] = data[i + 1] = data[i + 2] = g; data[i + 3] = 255;
  }
  return { data, width, height };
}
test('ISBN check digits', () => { for (const s of ['978-0-306-40615-7', '0306406152', '080442957X']) assert.ok(isISBN(s), s); for (const s of ['9780306406158', '0306406153', '5901234123457', '12']) assert.ok(!isISBN(s), s); });
test('reads a barcode from a picture', () => {
  const codes = ['9780306406157', '9781433502415', '9780830814183', '9791034304103'].filter(isISBN); assert.ok(codes.length > 1);
  for (const c of codes) for (const [name, o] of Object.entries({ plain: {}, small: { unit: 2 }, tilted: { turn: .12 }, sideways: { turn: Math.PI / 2, unit: 3 }, upside: { turn: Math.PI }, grainy: { noise: 40 }, shaded: { shade: .6, noise: 15 } })) assert.equal(findISBN(photo(c, o)), c, name);
  const { data, width, height } = photo(codes[0], { unit: .01, noise: 200 }); assert.equal(findISBN({ data, width, height }), '');
});
test('the church year', () => {
  for (const [y, d] of [[2000, '2000-04-23'], [2024, '2024-03-31'], [2025, '2025-04-20'], [2026, '2026-04-05'], [2027, '2027-03-28'], [2038, '2038-04-25']]) assert.equal(iso(easter(y)), d);
  const find = (y, n) => iso([...holyDays(y)].find(([, x]) => x.includes(n))[0]);
  assert.equal(find(2026, 'Ash'), '2026-02-18'); assert.equal(find(2026, 'Pentecost'), '2026-05-24'); assert.equal(find(2026, 'First Sunday of Advent'), '2026-11-29'); assert.equal(find(2022, 'First Sunday of Advent'), '2022-11-27'); assert.equal(find(2023, 'First Sunday of Advent'), '2023-12-03'); assert.equal(holyDays(2023).size, 15 - 1);
});
test('a book is split into weeks without gaps', () => {
  const guide = read('guide'), vid = (b, c, v) => b * 1e6 + c * 1e3 + v;
  for (const b of [8, 45, 50, 65]) { const parts = Object.entries(guide[b].c).flatMap(([c, [t, l]]) => l.map(([a, z, n]) => [vid(b, +c, a), vid(b, +c, z), n, t, z - a + 1]));
    for (const w of [1, 3, 8, 200]) { const g = portions(parts, w); assert.equal(g.length, Math.min(w, parts.length)); assert.equal(g[0].a, parts[0][0]); assert.equal(g.at(-1).z, parts.at(-1)[1]); for (let i = 1; i < g.length; i++) assert.equal(parts.findIndex(p => p[0] === g[i].a), parts.findIndex(p => p[1] === g[i - 1].z) + 1); assert.ok(g.every(x => x.title)); } }
});
test('the calendar file', () => { const s = calendar([{ id: 'a1', date: easter(2027), summary: 'Risen, indeed; ' + 'é'.repeat(80), about: 'one\ntwo' }], 'Plan'); assert.match(s, /DTSTART;VALUE=DATE:20270328\r\nDTEND;VALUE=DATE:20270329/); assert.ok(s.includes('Risen\\, indeed\\;')); assert.ok(s.split('\r\n').every(l => Buffer.byteLength(l) <= 75)); assert.ok(s.replace(/\r\n /g, '').includes('é'.repeat(80))); });
test('teaching texts are whole', () => {
  const books = read('books'), q = read('questions'), c = read('courses'); assert.ok(books.every((b, i) => q[i + 1].length === b.ch && q[i + 1].every(x => x.length === 2)));
  assert.equal(c.reduce((n, x) => n + x.lessons.length, 0), 38); assert.ok(c.every(x => x.lessons.every(l => l.q.answers.length === 3 && l.read.length))); assert.ok(read('illustrations').length > 60);
});
