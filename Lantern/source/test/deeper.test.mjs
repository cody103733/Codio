import test from 'node:test';
import assert from 'node:assert/strict';
import { outline, family } from '../web/diagram.js';
import { readVariant } from '../web/manuscripts.js';
import { merge, summary } from '../web/merge.js';

test('a first diagram covers every word once and names the links', () => {
  const words = 'Therefore, since we have been justified through faith, we have peace with God, so that we may rejoice because He is good.'.split(' '), lines = outline(words);
  assert.equal(lines[0].f, 0); assert.equal(lines.at(-1).t, words.length);
  lines.slice(1).forEach((l, i) => assert.equal(l.f, lines[i].t));
  assert.equal(lines.filter(l => l.m).length, 1);
  const kinds = lines.map(l => l.k); assert.ok(kinds.includes('Purpose') && kinds.includes('Reason'), kinds.join());
  assert.deepEqual(outline([]), []);
});
test('a line moves with the deeper lines under it', () => {
  const l = [0, 1, 2, 1, 0].map(d => ({ d }));
  assert.equal(family(l, 0), 4); assert.equal(family(l, 1), 2); assert.equal(family(l, 4), 1);
});
test('notes on the Greek text', () => {
  const [a] = readVariant('λαβὼν (t=labōn) having taken - G2983=V-2AAP-NSM in: TR+Byz');
  assert.deepEqual([a.word, a.gloss, a.later], ['λαβὼν', 'having taken', true]);
  assert.deepEqual(readVariant('nothing to read'), []);
});
test('joining a backup keeps diagrams from both sides', () => {
  const m = merge({ diagrams: [{ id: 'a', name: 'Mine' }] }, { diagrams: [{ id: 'a', name: 'Theirs' }, { id: 'b' }] });
  assert.deepEqual(m.diagrams.map(d => d.id), ['a', 'b']); assert.equal(m.diagrams[0].name, 'Mine');
  assert.match(summary({ diagrams: [1] }), /1 .*diagram/);
});
