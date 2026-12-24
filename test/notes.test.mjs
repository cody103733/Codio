// The faint letters that finish a link, and folders in a backup.
import test from 'node:test'; import assert from 'node:assert/strict'; import { execFileSync } from 'node:child_process';
import * as T from '../web/text.js'; import { complete, inWriting, tail } from '../web/complete.js'; import { merge } from '../web/merge.js'; import { when, stamp } from '../web/notespage.js';
const B = JSON.parse(execFileSync('sh', ['-c', 'for z in "$1"/*.zip; do unzip -p "$z" books.json 2>/dev/null && break; done', '', new URL('../data', import.meta.url).pathname], { maxBuffer: 1e8 })); T.setBooks(B);
const here = { b: 43, c: 3, v: 16, end: 0 };
test('a passage is finished from what is typed', () => {
  assert.deepEqual(complete('Rom', B).books.map(b => b.name), ['Romans']); assert.equal(complete('Rom', B).hint, ' chapter:verse');
  assert.equal(complete('J', B).books[0].name, 'John'); assert.equal(complete('Jo', B, here).full, 'John 3:16'); assert.equal(complete('Jn 3', B, here).full, 'John 3:16'); assert.equal(tail('Jn 3', 'John 3:16'), ':16');
  assert.equal(complete('Romans 8', B, here).hint, ':verse'); assert.equal(complete('Romans 8:', B, here).hint, 'verse'); assert.equal(complete('Romans 8:28-', B).hint, 'last verse'); assert.equal(complete('1 co', B).books[0].name, '1 Corinthians'); assert.equal(complete('Jude', B).hint, ' verse');
  assert.equal(complete('John 40', B).bad, 'John has 21 chapters'); assert.equal(complete('John 3:99', B).bad, 'John 3 has 36 verses'); for (const q of ['Grace', 'Lesson 3', 'the love of God', '']) assert.equal(complete(q, B), null, q);
});
test('running text is left alone unless it is a passage', () => {
  for (const t of ['the Son', 'He will act', 'Mark ', 'Room 8', 'John 3:16', 'a song', 'I am']) assert.equal(inWriting(t, B, here), null, t);
  assert.equal(inWriting('See Rom', B, here).full, 'Romans '); assert.equal(inWriting('See Romans ', B, here, true).hint, 'chapter:verse'); assert.equal(inWriting('in 1 Cor 13', B, here).hint, ':verse');
});
test('every verse is written so that it is found again as a link', () => {
  for (const b of B) for (const [a, z] of [[1, 0], [1, 2]]) { const n = T.refName(T.vid(b.n, b.ch, a), z), m = [...`See ${n}.`.matchAll(T.REF_IN_TEXT)]; assert.equal(m.length, 1, n); const r = T.parseRef(m[0][0]); assert.deepEqual([r.b, r.c, r.v, r.end], [b.n, b.ch, a, z], n); }
});
test('folders and pins survive joining a backup', () => {
  const mine = { settings: { folders: ['Romans'], size: 20 }, notes: [{ id: 'a', text: 'x', tags: [], updated: 5 }, { id: 'b', text: 'y', tags: [], folder: 'Romans', updated: 1 }] }, theirs = { settings: { folders: ['romans', 'John'], size: 30 }, notes: [{ id: 'a', text: 'x', tags: [], folder: 'John', updated: 1 }, { ref: 43003016, text: 'old' }] };
  const m = merge(mine, theirs); assert.deepEqual(m.settings, { folders: ['Romans', 'John'], size: 20 }); assert.equal(m.notes.find(n => n.id === 'a').folder, 'John'); assert.equal(m.notes.find(n => n.id === 'b').folder, 'Romans'); assert.equal(m.notes.find(n => n.id === 'v43003016').text, 'old');
});
test('dates of notes', () => {
  const now = new Date(2026, 11, 24, 15).getTime(), day = 864e5; assert.equal(when(now, now), 'Today'); assert.equal(when(now - day, now), 'Yesterday'); assert.equal(when(now - 4 * day, now), 'Last 7 days'); assert.equal(when(now - 20 * day, now), 'Last 30 days'); assert.equal(when(new Date(2026, 5, 1).getTime(), now), 'June'); assert.equal(when(new Date(2025, 5, 1).getTime(), now), 'June 2025'); assert.equal(when(0, now), 'Earlier'); assert.match(stamp(now, now), /^3:00\sPM$/);
});
