// The confessions, Spurgeon's sermons and the two views in the guide, with the real data. DIR is the unpacked data.
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
import { STANDS } from '../web/sources.js';
const DIR = process.env.DIR || '/tmp/d', read = p => JSON.parse(fs.readFileSync(`${DIR}/${p}`, 'utf8')), books = read('books.json');
const real = (b, c, a, z) => { const n = books[b - 1]?.v[c - 1]; return n && a >= 0 && a <= z && z <= n; };

test('every citation in the confessions names a verse there is, and leads to a part that cites it', () => {
  const x = read('confessions.json'), docs = x.docs.map(d => read(`confessions/${d.id}.json`)); let n = 0;
  assert.equal(x.docs.length, 21); for (const g of ['Baptist', 'Presbyterian', 'Dutch Reformed', 'Lutheran', 'All']) assert.ok(x.docs.some(d => d.group === g));
  for (const [b, cs] of Object.entries(x.at)) for (const [c, l] of Object.entries(cs)) for (const [a, z, d, u, p, i] of l) {
    assert.ok(real(+b, +c, a, z), `${b} ${c}:${a}-${z}`); const part = docs[d].units[u].p[p][i];
    assert.ok(part[1].some(r => r[0] === b * 1e6 + c * 1e3 + a), `${x.docs[d].id} ${u}`); assert.ok(part[0].trim()); n++;
  }
  assert.ok(n > 9000, n);
  docs.forEach((d, i) => { let at = 0; for (const [name, a, z] of d.pages) { assert.ok(name); assert.equal(a, at); at = z + 1; } assert.equal(at, d.units.length, x.docs[i].id); });
});
test('well known proofs stand where they should', () => {
  const x = read('confessions.json'), cites = (id, b, c, v) => { const d = x.docs.findIndex(e => e.id === id), us = read(`confessions/${id}.json`).units; return x.at[b][c].filter(l => l[2] === d && l[0] <= v && v <= l[1]).map(l => us[l[3]].n); };
  assert.ok(cites('wcf', 55, 3, 16).includes('1.2')); assert.ok(cites('wsc', 46, 10, 31).includes('1')); assert.ok(cites('1689', 40, 28, 19).length); assert.ok(cites('heidelberg', 45, 14, 8).includes('1'));
  assert.ok(cites('large', 2, 20, 3).length); assert.ok(cites('small', 40, 6, 13).length === 2); assert.ok(cites('dort', 45, 9, 11).length); assert.ok(cites('augsburg', 42, 10, 16).length);
});
test('the sermons stand by their passages, and say which wording they have', () => {
  const { sermons, at } = read('spurgeon.json'); assert.equal(sermons.length, 3534); assert.equal(new Set(sermons.map(s => s[0])).size, 3534);
  for (const s of sermons) { for (const [a, z] of s[5]) assert.ok(real(Math.floor(a / 1e6), Math.floor(a / 1e3) % 1e3, a % 1e3, books[Math.floor(a / 1e6) - 1].v[Math.floor(a / 1e3) % 1e3 - 1]) && z >= a, s[1]); assert.match(s[3], /^18[5-9]\d-\d\d-\d\d$|^1[89]\d\d$/); }
  for (const [b, cs] of Object.entries(at)) for (const [c, l] of Object.entries(cs)) for (const [a, z, i] of l) { assert.ok(real(+b, +c, a, z)); assert.ok(sermons[i]); }
  let old = 0, now = 0, no = 0, nn = 0; const thee = t => (t.match(/\b(thee|thou|thy|hath|doth)\b/gi) || []).length;
  for (const [i, s] of sermons.entries()) if (i % 9 === 0) { const t = read(`spurgeon/${s[0]}.json`), w = t.p.filter(p => !/^[>#]/.test(p)).join(' '); assert.ok(w.length > 1000, s[1]); if (s[6]) { old += thee(w); no++; } else { now += thee(w); nn++; } }
  assert.ok(old / no > 40 && now / nn < 2, `${old / no} ${now / nn}`);
});
test('the guide gives the traditional view, the other view and where to check together', () => {
  const g = Object.values(read('guide.json')).filter(b => b.held); assert.ok(g.length >= 30); for (const b of g) assert.ok(b.other && b.see && b.held.length > 80);
});
test('every commentary in the library says where its writer stands', () => {
  const packs = fs.readdirSync(new URL('../library-packs/', import.meta.url)).map(f => f.replace('.zip', '')), dictionaries = ['easton', 'smith', 'isbe', 'nave', 'torrey', 'hitchcock', 'opendict'];
  for (const id of packs) if (!dictionaries.includes(id)) assert.ok(STANDS[id]?.[0] && STANDS[id][1].length > 40, id);
  for (const id of Object.keys(STANDS)) assert.ok(packs.includes(id), id);
});
