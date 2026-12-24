// The switch that hides what an AI wrote, on all of the data, and the answers of a guided study. DIR is the unpacked data.
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
import { strip } from '../web/noai.js'; import { aiTexts, finder } from './ai_texts.mjs';
import { STEPS, answer, setAnswer, flip, lay, again } from '../web/guided.js'; import { splitWords } from '../web/text.js'; import { fixNotes, merge } from '../web/merge.js';
const DIR = process.env.DIR || '/tmp/dd', read = p => JSON.parse(fs.readFileSync(`${DIR}/${p}`, 'utf8'));

test('with the switch on, no file gives out a text that an AI wrote', () => {
  const texts = aiTexts(DIR), find = finder(texts, [...read('gospels.json').flatMap(([, l]) => l.map(e => e[0])), ...read('places.json').flatMap(x => [x.n, ...x.at.map(s => s[3])])]); // the names of the Gospel events and of places stay
  assert.ok(texts.length > 25000, `${texts.length} texts`); let files = 0;
  const flat = x => typeof x === 'string' ? x : x && typeof x === 'object' ? Object.values(x).map(flat).join(' | ') : '';
  const go = (p, note) => { const x = read(p), before = find(flat(x)).length, left = /^(defs|origins)\//.test(p) ? [] : find(flat(strip(p, x))); // the old lexicons can use the same few words, so their fields are checked
    if (p.startsWith('defs/')) assert.ok(Object.values(strip(p, x)).every(e => !e.d && !e.w), p); if (p.startsWith('origins/')) assert.ok(Object.entries(strip(p, x)).every(([s, e]) => !e.n && (!x[s].n || !e.t && !e.e)), p); assert.deepEqual(left, [], p); if (note) assert.ok(before, `${p} had texts to hide`); files++; };
  for (const p of ['guide', 'courses', 'questions', 'illustrations', 'manuscripts', 'quotes', 'gospels', 'subjects', 'confessions', 'people', 'places']) go(p + '.json', true);
  if (fs.existsSync(`${DIR}/fathers.json`)) go('fathers.json', true);
  for (const d of ['defs', 'origins', 'hard']) if (fs.existsSync(`${DIR}/${d}`)) for (const f of fs.readdirSync(`${DIR}/${d}`)) go(`${d}/${f}`);
  assert.ok(files > 150, String(files));
});
test('what people wrote is still there', () => {
  const g = strip('defs/G0.json', read('defs/G0.json')); assert.ok(g.G1.s.length); assert.equal(g.G1.d, undefined); assert.ok(Object.values(strip('people.json', read('people.json'))).every(p => p.n && !p.b && !p.d));
  assert.equal(strip('gospels.json', read('gospels.json')).length, read('gospels.json').length); assert.equal(strip('quotes.json', read('quotes.json')).length, read('quotes.json').length);
  assert.ok(strip('subjects.json', read('subjects.json')).every(t => t.v.length)); assert.deepEqual(strip('bsb/43/3.json', { 16: 1 }), { 16: 1 }); assert.ok(strip('origins/G0.json', read('origins/G0.json')).G13.t);
  const c = strip('confessions.json', read('confessions.json')); assert.ok(c.docs.every(d => d.cite && d.year) && c.at);
});
test('answers live in the text of a note, and the reader’s own lines stay', () => {
  const Q = STEPS.flatMap(s => s[2].map(q => q[0])); assert.equal(new Set(Q).size, Q.length); let t = '';
  for (const i of [5, 2, 9, 0, 10, 7]) t = setAnswer(t, Q[i], `Answer ${i}\n\n- a list\n- of two`); for (const i of [5, 2, 9, 0, 10, 7]) assert.equal(answer(t, Q[i]), `Answer ${i}\n\n- a list\n- of two`);
  const order = [...t.matchAll(/^\*\*(.*)\*\*$/gm)].map(m => Q.indexOf(m[1])); assert.deepEqual(order, [0, 2, 5, 7, 9, 10]); assert.deepEqual([...t.matchAll(/^## (.*)$/gm)].map(m => m[1]), STEPS.map(s => s[0]));
  let own = 'My own first line\n\n' + t + '\n\n## Afterwards\n\nA remark'; own = setAnswer(own, Q[1], 'New'); own = setAnswer(own, Q[0], ''); assert.ok(own.startsWith('My own first line\n\n## What it says') && own.endsWith('## Afterwards\n\nA remark')); assert.equal(answer(own, Q[0]), ''); assert.equal(answer(own, Q[1]), 'New'); assert.equal(answer(own, Q[10]), 'Answer 10\n\n- a list\n- of two');
  let x = setAnswer('', Q[0], `# not a heading\n**${Q[1]}**\nend`); assert.equal(answer(x, Q[1]), ''); assert.ok(answer(x, Q[0]).endsWith('end'));
  for (const typed of ['a', 'a ', 'a\n', 'a\n\nb', '']) { x = setAnswer(x, Q[3], typed); assert.equal(answer(x, Q[3]), typed.trim()); }
  assert.equal(setAnswer(setAnswer('', Q[3], 'one'), Q[3], 'one'), setAnswer('', Q[3], 'one'));
});
test('marks are places, and a word can be marked, changed and cleared', () => {
  let m = flip([], [{ v: 3, o: 5 }], 'god'); assert.deepEqual(m, [{ v: 3, o: 5, k: 'god' }]); m = flip(m, [{ v: 3, o: 5 }], 'again'); assert.equal(m[0].k, 'again'); assert.equal(m.length, 1); m = flip(m, [{ v: 3, w: 1, ver: 'KJV' }], 'join'); assert.equal(m.length, 2); m = flip(m, [{ v: 3, w: 1, ver: 'BSB' }], 'join'); assert.equal(m.length, 3); m = flip(m, [{ v: 3, o: 5 }], 'again'); assert.equal(m.length, 2);
  const l = lay('For God so loved', [{ link: { exact: true, list: [['G1063', 1]] } }, { link: { exact: true, list: [['G2316', 4]] } }, { link: null }, { link: { exact: false, list: [['G25', 2]] } }], splitWords); assert.deepEqual(l.words.map(w => w.o), [[1], [4], [], []]); assert.equal(l.words.map(w => w.before + w.w).join('') + l.after, 'For God so loved');
  const rep = again(read('orig/43/3.json'), 16, 21, s => s.replace(/^([HG])0*(\d+).*/, '$1$2'), () => false); assert.ok(rep.find(x => x[0] === 'G2889')[1].length >= 4, 'world comes back in John 3:16-21');
});
test('a guided study comes through a backup', () => {
  const n = { id: 'g', title: 'x', text: 'a', tags: [], updated: 5, folder: 'Guided study', guided: { a: 43003016, z: 43003018, step: 1, marks: [{ v: 16, o: 2, k: 'god' }] } };
  assert.deepEqual(fixNotes([n])[0].guided, n.guided); assert.deepEqual(merge({ notes: [{ ...n, updated: 9 }] }, { notes: [n] }).notes[0].guided, n.guided); assert.deepEqual(merge({ notes: [] }, { notes: [n] }).notes[0].guided, n.guided);
});
