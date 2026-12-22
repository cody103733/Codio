import test from 'node:test';
import assert from 'node:assert/strict';
import { merge, summary, joinText } from '../web/merge.js';

test('joining a backup keeps both sides', () => {
  const mine = { settings: { size: 20 }, notes: [{ ref: 1, text: 'Later', updated: 9 }, { ref: 2, text: 'Same' }], marks: { 5: 'gold' }, topics: [{ id: 'x', name: 'Grace', items: [{ a: 1, z: 1 }] }], plans: [{ id: 'p', done: { 0: 1 } }], memory: [{ a: 1, z: 1, last: 1, box: 1 }] };
  const theirs = { settings: { size: 30 }, notes: [{ ref: 1, text: 'Earlier', updated: 3 }, { ref: 2, text: 'Same' }, { ref: 3, text: 'New' }], marks: { 5: 'blue', 6: 'rose' }, topics: [{ id: 'y', name: 'grace', items: [{ a: 1, z: 1 }, { a: 2, z: 3 }] }], studies: [{ id: 's' }], plans: [{ id: 'p', done: { 1: 2 } }], memory: [{ a: 1, z: 1, last: 5, box: 4 }] };
  const m = merge(mine, theirs);
  assert.deepEqual(m.notes.map(n => n.text), ['Later\n\nEarlier', 'Same', 'New']);
  assert.deepEqual(m.marks, { 5: 'gold', 6: 'rose' });
  assert.equal(m.settings.size, 20);
  assert.equal(m.topics.length, 1); assert.equal(m.topics[0].items.length, 2);
  assert.deepEqual(m.plans[0].done, { 0: 1, 1: 2 });
  assert.equal(m.memory[0].box, 4); assert.equal(m.studies.length, 1);
  assert.deepEqual(merge(m, theirs).notes.map(n => n.text), ['Later\n\nEarlier', 'Same', 'New'], 'joining twice changes nothing');
});
test('summary reads as a sentence', () => {
  assert.equal(summary({}), 'settings only');
  assert.equal(summary({ notes: [1], marks: { 1: 'gold', 2: 'gold' }, plans: [1] }), '1 note, 2 highlighted verses and 1 reading plan');
  assert.equal(joinText('', 'a'), 'a');
});
