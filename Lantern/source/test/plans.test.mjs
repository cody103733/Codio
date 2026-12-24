import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { schedule, firstLetters, check } from '../web/plans.js';

const guide = JSON.parse(fs.readFileSync(new URL('./chapters.json', import.meta.url)));
const books = guide.map(v => ({ v }));

test('a plan reads every chapter once, in order', () => {
  for (const [tracks, days] of [[['1-66'], 365], [['1-39', '40-66'], 365], [['1-17', '18-22', '23-39', '40-66'], 365], [['40-66'], 90], [['40-43'], 30], [['19-19', '20-20'], 31], [['45-57'], 30], [['65-65'], 30]]) {
    const plan = schedule({ tracks, days }, books), seen = plan.flat().flatMap(r => Array.from({ length: r.z - r.a + 1 }, (_, i) => `${r.b}.${r.a + i}`));
    const want = tracks.flatMap(t => { const [a, z] = t.split('-').map(Number); return books.slice(a - 1, z).flatMap((b, i) => b.v.map((_, c) => `${a + i}.${c + 1}`)); });
    assert.equal(plan.length, days);
    assert.deepEqual([...seen].sort(), [...want].sort());
    if (want.length >= days && tracks.length === 1) assert.ok(plan.filter(d => !d.length).length <= days * .06, `${tracks} has ${plan.filter(d => !d.length).length} empty days`);
  }
});
test('first letters keep the punctuation', () => assert.equal(firstLetters('In the beginning, God’s word'), 'I t b, G w'));
test('typed words are compared with the verse', () => {
  const r = check('In the beginning was the Word,', 'in the beginning the word');
  assert.equal(r.right, 5); assert.equal(r.total, 6); assert.deepEqual(r.words.filter(w => !w[1]).map(w => w[0]), ['was']);
});
