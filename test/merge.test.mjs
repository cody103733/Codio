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
test('joining notebooks, trash and pins', () => {
  const mine = { folders: [{ id: 'a', name: 'Sermons', up: '', n: 1 }, { id: 'b', name: 'Old', up: 'a', n: 1 }], topics: [{ id: 'g', name: 'Grace', items: [] }], notes: [{ id: '1', text: 'one', updated: 5, folder: 'a' }, { id: '2', text: 'two', updated: 5, gone: 9 }, { id: '3', text: 'three', updated: 5, gone: 6 }, { id: '4', text: 'four', updated: 5 }] };
  const theirs = { folders: [{ id: 'z', name: 'Hope', up: 'y', n: 1 }, { id: 'y', name: ' old', up: 'x', n: 1 }, { id: 'x', name: 'sermons', up: '', n: 1 }, { id: 'w', name: 'Old', up: '', n: 2 }], topics: [{ id: 'h', name: 'grace', items: [] }],
    notes: [{ id: '1', text: 'one', updated: 5, folder: 'z', pin: 1 }, { id: '2', text: 'two', updated: 7 }, { id: '3', text: 'three', updated: 8 }, { id: '4', text: 'four', updated: 5, gone: 8, folder: 'y' }, { id: '5', text: '[Grace](topic:h)', folder: 'z', tags: [{ k: 'topic', id: 'h' }] }] };
  const keep = JSON.stringify(theirs), m = merge(mine, theirs), n = Object.fromEntries(m.notes.map(n => [n.id, n]));
  assert.deepEqual(m.folders.map(f => [f.id, f.name, f.up]), [['a', 'Sermons', ''], ['b', 'Old', 'a'], ['z', 'Hope', 'b'], ['w', 'Old', '']]);
  assert.equal(n[1].folder, 'a'); assert.equal(n[1].pin, 1); assert.equal(n[2].gone, 9, 'trashed after the other was written'); assert.equal(n[3].gone, undefined, 'written after the other was trashed'); assert.equal(n[4].gone, 8); assert.equal(n[4].folder, 'b');
  assert.equal(n[5].folder, 'z'); assert.equal(n[5].text, '[Grace](topic:g)'); assert.equal(n[5].tags[0].id, 'g'); assert.equal(JSON.stringify(theirs), keep, 'the backup itself is not changed');
  assert.deepEqual(merge(m, theirs), m, 'joining twice changes nothing'); assert.deepEqual(Object.fromEntries(merge({}, theirs).folders.map(f => [f.id, f.up])), { x: '', y: 'x', z: 'y', w: '' });
  assert.equal(merge({ folders: [] }, { folders: [{ id: 'p', name: 'P', up: 'q' }, { id: 'q', name: 'Q', up: 'p' }] }).folders.length, 2);
  assert.equal(summary({ notes: [{}, { gone: 1 }], folders: [1] }), '1 note and 1 notebook');
});
