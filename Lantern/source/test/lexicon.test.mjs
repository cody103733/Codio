// The lexicon: word order, small words, and the origins data.   DIR=<unzipped data> node --test test/lexicon.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { brief, firstPart, gather, isContent, originParts } from '../web/lexicon.js';
const DIR = process.env.DIR || 'data', data = f => JSON.parse(fs.readFileSync(`${DIR}/${f}`, 'utf8'));

test('every word by verse, with its other places', () => {
  const orig = { 2: [{ s: 'G3588' }, { s: 'G2316' }], 1: [{ s: 'G0025' }, { s: 'G3588' }] };
  const l = gather(orig, s => s.replace(/^G0*/, 'G'));
  assert.deepEqual(l.map(x => [x.v, x.words.map(e => e.strong)]), [[1, ['G25', 'G3588']], [2, ['G3588', 'G2316']]]);
  assert.deepEqual(l[1].words[0].all.map(a => [a.v, a.oi]), [[1, 1], [2, 0]]);
});
test('small words', () => {
  for (const m of ['N-NSM', 'V-AAI-3S', 'A-NSM', 'ADV', 'N-NSM-P']) assert.ok(isContent(m, false), m);
  for (const m of ['T-NSM', 'CONJ', 'PREP', 'P-1NS']) assert.ok(!isContent(m, false), m);
  for (const m of ['HR/Ncfsa', 'HVqp3ms', 'HNpm', 'HC/Vqw3ms']) assert.ok(isContent(m, true), m);
  for (const m of ['HTo', 'HR', 'HC']) assert.ok(!isContent(m, true), m);
});
test('origins name real words and read as plain text', () => {
  const gloss = data('gloss.json'); let n = 0, notes = 0;
  for (const f of fs.readdirSync(`${DIR}/origins`)) for (const [s, o] of Object.entries(data(`origins/${f}`))) {
    assert.equal(f, `${s[0]}${Math.floor(s.slice(1) / 100)}.json`); n++; notes += !!o.n;
    for (const k of o.k || []) assert.ok(gloss[k], `${s}: ${k}`);
    if (!o.t) continue;
    const parts = originParts(o.t), text = parts.filter(p => typeof p === 'string').join('');
    for (const p of parts) if (p.strong) assert.ok(gloss[p.strong], `${s}: ${p.strong}`);
    assert.doesNotMatch(text, /[{}*]|\(\)|\b(\w+) \1 |[GH]\d/, `${s}: ${o.t}`);
  }
  assert.ok(n > 13000 && notes > 390, `${n}, ${notes}`);
  assert.match(data('origins/G0.json').G26.t, /\{G25\}/);
});

test('a short definition for the table', () => {
  assert.equal(brief('Didaskō was to teach, a skill as much as a doctrine, and was used of training a chorus.', 'to teach'), 'to teach, a skill as much as a doctrine');
  assert.equal(brief('Kosmos meant order and adornment. More.', 'world'), 'world; order and adornment');
  assert.equal(brief('Gar gives the reason.', 'for'), 'for');
  assert.equal(brief(undefined, 'Zur'), 'Zur');
  assert.equal(firstPart('From the verb {G25}. The noun is rare.'), 'From the verb {G25}');
});
