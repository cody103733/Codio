// The heart of the notes, without a page. Run: DIR=<unzipped data> node --test test/notecore.test.mjs
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
import * as T from '../web/text.js'; import notecore, { plainText, simpleText } from '../web/notecore.js';
const books = JSON.parse(fs.readFileSync(`${process.env.DIR}/books.json`)); T.setBooks(books);
const wait = ms => new Promise(ok => setTimeout(ok, ms)), J3 = T.vid(43, 3, 16), ids = l => l.map(n => n.id).sort();
/** An app with only what the notes need. disk plays the part of the server's store. */
function start(notes = [], more = {}) {
  const disk = new Map(), saves = [], app = { S: { books, notes, trash: [], folders: [], topics: [], studies: [], sermons: [], shelf: [], lib: [], ...more }, T, save: k => saves.push(k), saveNotes: (put = [], del = []) => { for (const id of del) disk.set(id, null); for (const n of put) disk.set(n.id, JSON.parse(JSON.stringify(n))); saves.push([put.length, del.length]); } };
  notecore(app); app.fixNotes(); return { app, N: app.N, S: app.S, disk, saves };
}

test('markup comes off and plain old notes stay as they are', () => {
  const old = 'Line one\nline two (2 * 3 * 4 = 24)\n\na == b and c == d, 5*6*7, file_name_x';
  assert.equal(plainText(old), old); assert.equal(simpleText(old), old);
  const t = '# Head\n\nSome **bold *and slanted* words**, ==marked==, ++under++, ~~old~~.\n\n- [x] done\n- [ ] open\n- dot\n\n1. first\n\n> said\n\n---\n\n![a.png](/files/ab.png)\n[Grace](topic:x) and [site](https://a.b/c_(d)) \\*real star\\*';
  assert.equal(plainText(t).replace(/\n+/g, '|'), 'Head|Some bold and slanted words, marked, under, old.|done|open|dot|1. first|said|Grace and site *real star*');
  assert.match(simpleText(t), /☑ done\n☐ open\n- dot\n\n1\. first/);
});

test('names, tags and passages', () => {
  const { N, S } = start([{ ref: J3, text: 'Old note, see Rom 8:28-30' }, { id: 'n', title: '', text: '**First** line\nMore here, [Hope](topic:t1) and [A book](doc:b%20k#4)', tags: [{ k: 'verse', a: T.vid(45, 8, 1), z: T.vid(45, 8, 39) }, { k: 'study', id: 'gone' }] }]);
  const [v, n] = S.notes; assert.equal(v.id, 'v' + J3); assert.equal(N.title(v), 'Note on John 3:16'); assert.equal(N.title(n), 'First line'); assert.equal(N.snippet(n), 'More here, Hope and A book');
  assert.deepEqual(N.passages(v), [{ a: J3, z: J3 }, { a: T.vid(45, 8, 28), z: T.vid(45, 8, 30) }]);
  assert.deepEqual(N.tagsOf(n).slice(2), [{ k: 'topic', id: 't1' }, { k: 'doc', id: 'b k', part: 4 }]);
  assert.deepEqual(ids(N.linksTo({ k: 'topic', id: 't1' })), ['n']); assert.equal(N.linksTo({ k: 'doc', id: 'b k' }).length, 1); assert.equal(N.linksTo({ k: 'doc', id: 'b k', part: 5 }).length, 0);
  assert.equal(N.linksTo({ k: 'topic', id: 'nothing' }).length, 0);
});

test('the notes on a passage', () => {
  const psalm = { k: 'verse', a: T.vid(19, 23, 1), z: T.vid(19, 23, 6) }, john = { k: 'verse', a: T.vid(43, 1, 1), z: T.vid(43, 21, 25) }, over = { k: 'verse', a: T.vid(43, 3, 36), z: T.vid(43, 4, 2) };
  const { N } = start([{ id: 'a', text: 'x', tags: [psalm] }, { id: 'b', text: 'x', tags: [john] }, { id: 'c', text: 'John 3:16 and John 3:14-17', tags: [] }, { ref: J3, text: 'own', tags: [] }, { id: 'd', text: 'x', tags: [over] }]);
  assert.equal(N.on(T.vid(19, 23, 4))[0].wide, undefined, 'a whole chapter still marks its verses'); assert.equal(N.on(T.vid(43, 9, 2))[0].wide, true);
  const l = N.on(J3); assert.deepEqual(l.map(x => x.note.id), ['v' + J3, 'c', 'b']); assert.ok(l[0].own); assert.equal(l[1].a, J3); assert.equal(l[1].all.length, 2); assert.ok(l[2].wide);
  assert.ok(!N.on(T.vid(43, 4, 1)).find(x => x.note.id === 'd').wide); assert.equal(N.on(T.vid(43, 3, 1), T.vid(43, 3, 36)).length, 4); assert.equal(N.on(T.vid(1, 1, 1)).length, 0);
  assert.equal(N.counts().books.get(43), 4); assert.equal(N.chapters(43).get(3), 4); assert.equal(N.chapters(43).get(9), 1);
});

test('searching', () => {
  const { N, S } = start([
    { id: 'title', title: 'Grace upon grace', text: 'Nothing else', updated: 1 }, { id: 'text', title: 'Other', text: 'He speaks of grâce and\ntruth here. A disgrace too.', updated: 5 }, { id: 'topic', title: 'Third', text: 'x', updated: 3, tags: [{ k: 'topic', id: 't' }] },
    { id: 'rom', title: 'Paul', text: 'x', updated: 2, tags: [{ k: 'verse', a: T.vid(45, 8, 1), z: T.vid(45, 8, 4) }] }, { id: 'hidden', title: 'Rest', text: 'only disgrace', updated: 9 }, { id: 'greek', title: 'λόγος', text: 'ἐν ἀρχῇ ἦν ὁ λόγος', updated: 4 }], { topics: [{ id: 't', name: 'Graces', items: [] }] });
  const q = (s, more) => N.query({ q: s, ...more }).map(n => n.id);
  assert.deepEqual(q('grac'), ['title', 'topic', 'text']); assert.deepEqual(q('truth grace'), ['text']); assert.deepEqual(q('"grace and truth"'), ['text']); assert.deepEqual(q('grace -truth'), ['title', 'topic']);
  assert.deepEqual(q('Rom 8'), ['rom']); assert.deepEqual(q('romans 8:3-9 paul'), ['rom']); assert.deepEqual(q('Rom 9'), []); assert.deepEqual(q('ΛΟΓΟΣ αρχη'), ['greek']); assert.deepEqual(q('"'), q(''));
  assert.deepEqual(q('grace', { sort: 'updated' }), ['text', 'topic', 'title']); assert.deepEqual(q('', { sort: 'title' }).slice(0, 2), ['title', 'text']); assert.deepEqual(q('', { sort: 'bible' })[0], 'rom'); assert.deepEqual(q('', { book: 45, chapter: 8 }), ['rom']); assert.deepEqual(q('', { topic: 't' }), ['topic']);
  const n = S.notes.find(n => n.id === 'text'), h = N.hits(n, 'grace truth'); assert.deepEqual(h.marks.map(([a, z]) => h.text.slice(a, z)), ['grâce', 'truth']);
  const long = N.make({ text: 'word '.repeat(300) + 'the needle here ' + 'word '.repeat(300) }), f = N.hits(long, 'needle', 80); assert.ok(f.text.length < 90); assert.deepEqual(f.marks.map(([a, z]) => f.text.slice(a, z)), ['needle']);
  assert.deepEqual(N.marks('Grace upon grace', 'grace'), [[0, 5], [11, 16]]);
});

test('writing, blank notes and news', async () => {
  const { N, S, disk } = start(), news = []; const stop = N.subscribe(e => news.push(e)); await wait(5); news.length = 0;
  const v = N.verseNote(J3); assert.equal(N.verseNote(J3), v); assert.equal(S.notes.length, 0); N.touch(v); assert.equal(disk.size, 0, 'an empty note is not kept');
  v.text = 'a'; N.touch(v); v.text = 'ab'; N.touch(v); assert.equal(N.get(v.id), v); assert.equal(disk.get(v.id).text, 'ab'); assert.equal(news.length, 0); await wait(5); assert.deepEqual(news, [{ kind: 'list', ids: [v.id] }]);
  v.text = 'ab John 3:17'; N.touch(v); assert.equal(N.on(J3 + 1).length, 1); v.text = 'abc'; N.touch(v); assert.equal(N.on(J3 + 1).length, 0); await wait(5); news.length = 0; v.text = 'abcd'; N.touch(v); await wait(5); assert.equal(news[0].kind, 'note'); stop();
  v.text = ''; N.touch(v); assert.equal(S.notes.length, 0); assert.equal(disk.get(v.id), null); assert.equal(N.verseNote(J3), v);
  const n = N.make({ title: 'T' }); assert.equal(N.flip(n, { k: 'topic', id: 'x' }), true); assert.equal(N.counts().topics.get('x'), 1); N.flip(n, { k: 'topic', id: 'x' }); assert.equal(N.counts().topics.get('x'), undefined);
  const c = N.duplicate(n.id); assert.equal(c.title, 'T (copy)'); assert.notEqual(c.id, n.id); N.pin([c.id, n.id]); assert.equal(N.query({ view: 'pinned' }).length, 2); N.addTag([c.id], { k: 'topic', id: 'y' }); N.dropTag([c.id], { k: 'topic', id: 'y' }); assert.equal(c.tags.length, 0);
});

test('the trash', () => {
  const now = Date.now(), { N, S, disk } = start([{ ref: J3, text: 'first', updated: 1 }, { id: 'old', text: 'x', gone: now - 31 * 864e5 }, { id: 'new', text: 'y', gone: now - 864e5 }]);
  assert.equal(disk.get('old'), null, 'emptied after 30 days'); assert.deepEqual(ids(S.trash), ['new']);
  N.trash(['v' + J3]); assert.equal(N.on(J3).length, 0); assert.ok(disk.get('v' + J3).gone); assert.equal(N.counts().trash, 2); assert.equal(N.query({ view: 'trash', q: 'first' }).length, 1);
  const fresh = N.verseNote(J3); fresh.text = 'second'; N.touch(fresh); const first = S.trash.find(n => n.text === 'first'); assert.notEqual(first.id, fresh.id); assert.equal(disk.get(first.id).text, 'first', 'a new note on the verse does not write over the one in the trash'); assert.equal(disk.get('v' + J3).text, 'second');
  N.restore([first.id]); assert.equal(N.on(J3).length, 2); assert.equal(N.title(first), 'Note on John 3:16'); assert.equal(first.ref, undefined);
  N.trash([fresh.id]); N.restore([fresh.id]); assert.equal(N.verseNote(J3), fresh); assert.equal(disk.get('v' + J3).gone, undefined);
  N.emptyTrash(); assert.equal(S.trash.length, 0); assert.equal(disk.get('new'), null);
});

test('notebooks', () => {
  const { N, S } = start([{ id: 'a', text: 'a' }, { id: 'b', text: 'b' }, { id: 'c', text: 'c', folder: 'lost' }]), x = N.addFolder('Sermons'), y = N.addFolder('2024', x.id), z = N.addFolder('Hope', y.id);
  assert.equal(N.addFolder('sermons').id, x.id); N.move(['a'], y.id); N.move(['b'], z.id); assert.equal(N.counts().folders.get(x.id), 2); assert.equal(N.counts().unfiled, 1, 'a notebook that is gone does not count'); assert.equal(N.query({ folder: x.id }).length, 2); assert.deepEqual(N.path(z.id), ['Sermons', '2024', 'Hope']);
  assert.equal(N.moveFolder(x.id, z.id), false); assert.equal(N.moveFolder(x.id, x.id), false);
  const back = N.removeFolder(y.id); assert.deepEqual(N.path(z.id), ['Sermons', 'Hope']); assert.equal(S.notes[0].folder, x.id); back(); assert.deepEqual(N.path(z.id), ['Sermons', '2024', 'Hope']); assert.equal(S.notes[0].folder, y.id); assert.equal(N.counts().folders.get(y.id), 2);
  const t = N.tree(); assert.equal(t[0].kids[0].kids[0].folder.name, 'Hope'); assert.equal(t[0].kids[0].kids[0].depth, 2);
  x.up = z.id; assert.equal(N.tree().length, 1, 'notebooks inside each other still show'); assert.ok(N.path(z.id).length <= 3);
});

test('files in and out', () => {
  const { N, S } = start();
  const l = N.importFiles([{ name: 'Hope.md', path: 'Sermons/2024/Hope.md', text: '# Living hope\r\n\r\nSee 1 Pet 1:3\r\n' }, { name: 'plain.txt', text: 'Just words' }, { name: 'o.md', text: '---\ntitle: Kept\ntags: [Easter, joy]\n---\nBody' }, { name: 'rule.md', text: '---\nNot: that kind\n---\nBody' }, { name: 'empty.md', text: ' ' }]);
  assert.deepEqual(l.map(N.title), ['Living hope', 'plain', 'Kept', 'rule']); assert.equal(l[0].text, 'See 1 Pet 1:3'); assert.deepEqual(N.path(l[0].folder), ['Sermons', '2024']); assert.deepEqual(S.topics.map(t => t.name), ['Easter', 'joy']); assert.match(l[3].text, /Not: that kind/); assert.equal(N.on(T.vid(60, 1, 3)).length, 1);
  l[1].text += ' [Living hope](note:' + l[0].id + ')[x](topic:gone)'; l[1].tags.push({ k: 'topic', id: 'gone' }); N.touch(l[1]); const out = N.exportText(l); assert.match(out, /Notebook: Sermons \/ 2024/); assert.match(out, /Just words Living hopex\n/); assert.match(out, /Tags: Easter, joy/); assert.match(N.exportText([l[0]]), /^# Living hope\n\nSee/);
});

/** Notes of about 1.5 KB with headings, lists, passages, tags and notebooks. */
export function many(count) {
  let seed = 11; const rnd = n => (seed = seed * 16807 % 2147483647) % n, words = 'grace faith the of and in to that is hope mercy covenant promise king people word spirit truth light lord love shepherd river mountain because therefore when should people’s nothing always remember question reading church prayer morning evening write'.split(' ');
  const verse = () => { const b = rnd(66), c = rnd(books[b].v.length); return [b + 1, c + 1, rnd(books[b].v[c]) + 1]; }, say = n => Array.from({ length: n }, () => words[rnd(words.length)]).join(' ');
  return Array.from({ length: count }, (_, i) => { const v = verse(), a = T.vid(...v), own = i % 5 === 0; return { id: own ? 'v' + a + (i % 1000 ? 'x' + i : '') : 'n' + i, ...(own ? { ref: a } : {}), title: own ? '' : `${say(3)} ${i}`, text: `## ${say(4)}\n\n${say(70)} **${say(3)}** ${T.refName(T.vid(...verse()))} ${say(60)}\n\n- ${say(8)}\n- ${say(9)}\n\n${say(60)} (${T.refName(T.vid(...verse()))}) [${say(1)}](topic:t${rnd(40)}) ${say(20)}`, tags: i % 3 ? [{ k: 'topic', id: 't' + rnd(40) }] : [{ k: 'verse', a: T.vid(v[0], v[1], 1), z: T.vid(v[0], v[1], books[v[0] - 1].v[v[1] - 1]) }], made: i, updated: i, folder: i % 4 ? 'f' + rnd(60) : undefined }; });
}
test('10,000 notes stay quick', async t => {
  const notes = many(10000), size = notes.reduce((n, x) => n + x.text.length, 0) / notes.length, folders = Array.from({ length: 60 }, (_, i) => ({ id: 'f' + i, name: 'Notebook ' + i, up: i > 9 ? 'f' + i % 10 : '', n: i })), topics = Array.from({ length: 40 }, (_, i) => ({ id: 't' + i, name: 'Topic ' + i, items: [] }));
  const time = (name, most, f, times = 1) => { const l = []; for (let i = 0; i < times; i++) { const a = performance.now(); f(i); l.push(performance.now() - a); } l.sort((a, b) => a - b); const mid = l[times >> 1]; t.diagnostic(`${name}: ${mid.toFixed(2)} ms${times > 1 ? ` (middle of ${times}, slowest ${l.at(-1).toFixed(2)})` : ''}`); assert.ok(mid < most, `${name} took ${mid} ms`); };
  t.diagnostic(`notes of ${Math.round(size)} letters`);
  time('index, asked for at once', 2500, () => start(structuredClone(notes), { folders, topics }).N.on(J3));
  let last = performance.now(), worst = 0; const { N, S } = start(notes, { folders, topics }), a = last, beat = setInterval(() => { const n = performance.now(); worst = Math.max(worst, n - last); last = n; }, 1);
  while (!N.ready) await wait(1); const ready = performance.now() - a; while (!N.warm) await wait(1); clearInterval(beat); t.diagnostic(`index in the background: ${ready.toFixed(0)} ms, with search text ${(performance.now() - a).toFixed(0)} ms, longest pause ${worst.toFixed(1)} ms`); assert.ok(worst < 250);
  for (const q of ['grace', 'covenant mountain -river', '"grace faith"', 'Rom 8', 'John 3:16-18', 'zzz', 'g', 'topic 7']) time(`search ${q}`, 200, () => N.query({ q }), 9);
  for (const sort of ['updated', 'title', 'bible']) { if (sort === 'title') time('first sort by title', 1500, () => N.query({ sort })); time(`list by ${sort}`, 200, () => N.query({ sort }), 9); }
  time('counts, fresh', 200, () => { N.pin(['n1'], !N.get('n1').pin); N.counts(); }, 9); time('counts, kept', 5, () => N.counts(), 9);
  time('typing in one note', 20, i => { const n = S.notes[4001 + i]; n.text += ' and more John 3:16'; N.touch(n); }, 50); time('typing, and the counts after it', 20, i => { const n = S.notes[7]; n.text += 'x'; N.touch(n); N.counts(); }, 50);
  time('marks for a chapter', 60, () => { for (let v = 1; v < 37; v++) N.on(T.vid(43, 3, v)); }, 9); time('50 rows with what was found', 100, () => { for (const n of S.notes.slice(0, 50)) N.hits(n, 'grace hope'); }, 9);
  time('filing all of them', 3000, () => N.move(S.notes.map(n => n.id), 'f1')); time('all to the trash', 2000, () => N.trash([...S.notes])); time('all back', 3000, () => N.restore([...S.trash])); assert.equal(S.notes.length, 10000);
});
