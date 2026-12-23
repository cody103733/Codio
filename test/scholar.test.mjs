// Sentence grammar, the Greek and Latin Bibles, and citations, with the real data. DIR is the unpacked data.
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
import { joiners, lines, wordsIn } from '../web/sentence.js'; import { citation } from '../web/sources.js';
const DIR = process.env.DIR || '/tmp/d', read = p => JSON.parse(fs.readFileSync(`${DIR}/${p}`, 'utf8'));

test('a sentence keeps every word once, in lines', () => {
  for (const at of ['43/3', '45/5', '49/1', '1/3', '19/23', '23/53']) for (const s of read(`grammar/${at}.json`)) assert.deepEqual(lines(s).flatMap(l => l.items.map(i => i[0])), wordsIn(s));
});
test('John 3:16 is laid out by its clauses', () => {
  const s = read('grammar/43/3.json').find(s => wordsIn(s).some(w => w[0] === 16)), l = lines(s);
  assert.equal(l[0].depth, 0); assert.ok(l.some(x => joiners(x.clause)[0]?.[2] === 'G2443')); assert.equal(joiners(l[0].clause)[0][2], 'G1063');
});
test('the grammar covers the Bible, and its words match the text', () => {
  const books = read('books.json'); let lost = 0, all = 0, same = 0, words = 0;
  books.forEach((b, i) => b.v.forEach((n, c) => {
    if ((i + c) % 9) return;
    const got = read(`grammar/${i + 1}/${c + 1}.json`).flatMap(wordsIn), orig = read(`orig/${i + 1}/${c + 1}.json`), verses = new Set(got.map(w => w[0]));
    for (let v = 1; v <= n; v++) { all++; if (!verses.has(v)) lost++; }
    for (const w of got) if (w[2] && w[2] !== 'W' && orig[w[0]]) { words++; if (orig[w[0]].some(o => o.s.replace(/^([HG])0*(\d+).*/, '$1$2') === w[2])) same++; }
  }));
  assert.ok(lost / all < .01, `${lost} of ${all} verses missing`); assert.ok(same / words > .9, `${same} of ${words}`); console.log(`${lost} of ${all} verses missing, ${(100 * same / words).toFixed(1)}% of words found`);
});
test('the Greek and Latin Bibles', () => {
  const l = read('lxx.json'), v = read('vulgate.json'); assert.equal(l.length, 52); assert.equal(v.length, 73);
  for (const [k, , cs] of l) for (const c of cs) assert.ok(read(`greek/${k}/${c}.json`).length);
  assert.match(read('greek/GEN/1.json')[0][2].map(w => w[0]).join(' '), /^ἘΝ ἀρχῇ ἐποίησεν|^Ἐν ἀρχῇ ἐποίησεν/i);
  assert.match(read('latin/43/1.json')[1][0], /^In principio erat Verbum/); assert.equal(read('latinmap.json')[1]['50:23'], '50:22');
  assert.equal(read('meet/H12.json').H1285[1][0][0], 'G1242');
});
test('citations', () => {
  assert.equal(citation('jfb', 'John 3:16'), 'Robert Jamieson, A. R. Fausset and David Brown, A Commentary, Critical and Explanatory, on the Old and New Testaments (1871), on John 3:16.');
  assert.equal(citation('easton', 'Ark', '', true), '“Ark,” in M. G. Easton, Illustrated Bible Dictionary (1897).'); assert.equal(citation('mine', 'Ruth 1', 'My notes'), 'My notes, on Ruth 1.');
});
