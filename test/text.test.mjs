// Run: unzip the data packs into DIR, then: DIR=... node --test test/
import test from 'node:test'; import assert from 'node:assert'; import fs from 'node:fs';
import * as T from '../web/text.js'; import { explain, grammar, contextSense, plain } from '../web/explain.js';
const D = process.env.DIR, j = p => JSON.parse(fs.readFileSync(`${D}/${p}`));
T.setBooks(j('books.json'));
test('references', () => {
  const r = s => { const x = T.parseRef(s); return x && [x.b, x.c, x.v, x.end].join('.'); };
  assert.equal(r('John 3:16'), '43.3.16.0'); assert.equal(r('1 cor 13:4-7'), '46.13.4.7'); assert.equal(r('1Cor.13.4'), '46.13.4.0');
  assert.equal(r('Matt.5.1-Matt.5.3'), '40.5.1.3'); assert.equal(r('ps 23'), '19.23.0.0'); assert.equal(r('Jude 3'), '65.1.3.0'); assert.equal(r('Scofield:Ro 7:6'), '45.7.6.0');
  assert.equal(r('II Kings 2:1'), '12.2.1.0'); assert.equal(r('faith'), null); assert.equal(r('love'), null); assert.equal(r('John 99'), null); assert.equal(r('gen'), '1.1.0.0'); assert.equal(r('Joh 3:16'), '43.3.16.0'); assert.equal(r('mark'), '41.1.0.0');
  assert.deepEqual('see Joh 3:16; Ro 8:28-30, 1Co 2:1.'.match(T.REF_IN_TEXT), ['Joh 3:16', 'Ro 8:28-30', '1Co 2:1']);
});
// The ESV text itself is not used in tests. The BSB stands in: its known word links are turned
// into position tags, then words are dropped or added to imitate a later revision.
test('tags survive wording changes', () => {
  let seed = 7; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (const [drift, floor] of [[0, 0.99], [0.03, 0.93]]) {
    let ok = 0, all = 0;
    for (const ch of ['1/1', '43/3', '45/8', '19/51', '23/53']) for (const toks of Object.values(j(`bsb/${ch}.json`))) {
      const words = [], tags = [], hints = [], truth = [];
      for (const [t, , strong] of toks) {
        const ws = T.splitWords(t); if (!ws.length) continue;
        const key = ws.findLastIndex(w => !T.isSmall(w.w)), at = key < 0 ? ws.length - 1 : key;
        ws.forEach((w, i) => { words.push({ w: w.w }); truth.push(i === at ? tags.length : -1); });
        tags.push([[words.length - ws.length + at + 1], [[strong, -1]]]); hints.push(rnd() < 0.7 ? T.stems(ws[at].w) : new Set(['zzz']));
      }
      const w2 = [], t2 = [];
      words.forEach((w, i) => { if (truth[i] < 0 && rnd() < drift) return; w2.push(w); t2.push(truth[i]); if (rnd() < drift) { w2.push({ w: 'indeed' }); t2.push(-1); } });
      const got = T.align(w2, tags, hints);
      t2.forEach((t, i) => { if (t >= 0) { all++; if (got[i]?.exact && got[i].tag === t) ok++; } });
    }
    console.log(`drift ${drift}: ${(100 * ok / all).toFixed(1)}% of ${all}`); assert.ok(ok / all > floor);
  }
});
test('numerals are matched by value', () => {
  const got = T.align(T.splitWords('When Adam had lived 130 years he'), [[[2], [['H121', 0]]], [[4], [['H2421', 0]]], [[], [['H3967', 1]], 130], [[5], [['H8141', 2]]]], [new Set(['adam']), new Set(['liv']), new Set(), new Set(['year'])]);
  assert.deepEqual(got.map(g => g.tag), [0, 0, 1, 1, 2, 3, 3]);
});
const word = (ref, i, english) => {
  const [b, c, v] = ref, w = j(`orig/${b}/${c}.json`)[v][i], s = w.s.replace(/^([HG])0*(\d+).*/, '$1$2'), f = s[0] + Math.floor(+s.slice(1) / 100);
  const es = j(`lex/${f}.json`)[s];
  return explain({ english, version: 'BSB', verse: T.vid(b, c, v), strong: s, word: w, entry: es.find(e => e[0] === w.s) || es[0], conc: j(`conc/${f}.json`)[s], def: j(`defs/${f}.json`)[s], fields: grammar(w.m, j('morph.json')) });
};
test('explanations', () => {
  for (const [r, i, e] of [[[43, 3, 16], 2, 'loved'], [[43, 3, 16], 12, 'only'], [[1, 1, 1], 0, 'beginning'], [[1, 1, 1], 1, 'created'], [[19, 23, 1], 1, 'shepherd'], [[45, 3, 25], 3, 'propitiation'], [[43, 3, 16], 21, 'perish']]) {
    const x = word(r, i, e); assert.ok(x.reasons.length || x.note, e);
    console.log('\n' + e, '|', x.context, '|', x.literal, '\n note:', x.note?.text, '\n ' + x.reasons.join('\n ')); console.log(' senses:', x.senses.slice(0, 9).map(s => (s.likely ? '*' : '') + s.label + ' ' + s.text.slice(0, 70)).join(' / '));
  }
  assert.equal(contextSense(': country;_planet»land:2_country;_planet'), 'country');
});

test('a translation without tags is matched through a tagged one', () => {
  const bsb = [['God', '', 'G2316', 0], ['so', '', 'G3779', 1], ['loved', '', 'G25', 2], ['the', '', 'G3588', 3], ['world', '.', 'G2889', 4]];
  const toks = T.tokens(bsb, [], { G25: ['', '', 'to love'], G2889: ['', '', 'world'] }, () => '');
  const words = T.splitWords('For God cherished the world');
  const got = T.match(words, toks).map(a => a && toks[a.tag].strong + (a.exact ? '' : '?') + (a.guess ? '~' : ''));
  assert.deepEqual(got, ['G2316?', 'G2316', 'G25~', 'G2889?', 'G2889']);
});
test('a psalm title inside verse 1 is split off', () => {
  assert.deepEqual(T.splitTitle('A Psalm of David. The Lord is my shepherd.', 'A Psalm of David.'), ['A Psalm of David.', 'The Lord is my shepherd.']);
  assert.equal(T.splitTitle('Jehovah is my shepherd. I shall not want.', 'A Psalm of David.'), null);
});

test('the reason follows the meaning, never a count', () => {
  const love = word([43, 3, 16], 2, 'loved');
  assert.ok(love.written && /affection/.test(love.reasons[0])); assert.ok(love.reasons.length);
  for (const [r, n] of [[[43, 3, 16], 25], [[1, 1, 1], 7], [[45, 8, 28], 15], [[19, 23, 1], 6]]) for (let i = 0; i < n; i++) {
    let x; try { x = word(r, i, 'the'); } catch { continue; }
    assert.ok(!/\d+ (of|times)/.test(x.reasons.join(' ')), x.reasons.join(' '));
  }
});
test('a direct wording is spelled out, another wording is admitted', () => {
  assert.equal(plain('“Chains” is direct.', 'the chains'), '“Chains” says directly what the original word means.');
  assert.equal(plain('“Variation” is direct.', 'change'), 'The plain sense is “Variation”, and “change” puts it in other words.');
  assert.equal(plain('“Elevation” is direct, of Zion.', 'elevation'), '“Elevation” says directly what the original word means. It is said of Zion.');
  assert.equal(plain('“Bear” is a guess.', 'the Bear'), '“Bear” is a guess.');
});
test('every word of the Bible has a definition and a reason with valid patterns', () => {
  let n = 0, made = 0;
  for (const f of fs.readdirSync(D + '/defs')) for (const [k, d] of Object.entries(j('defs/' + f))) {
    n++; made += d.n || 0; assert.ok(d.w?.length, k); assert.ok(d.d, k); for (const [p, t] of d.w) { new RegExp(p, 'i'); assert.ok(t, k); }
  }
  for (const f of fs.readdirSync(D + '/conc')) for (const k of Object.keys(j('conc/' + f))) assert.ok(j(`defs/${k[0]}${Math.floor(k.slice(1) / 100)}.json`)[k]?.d, k);
  assert.equal(n, 13204); assert.equal(made, 1668);
});
