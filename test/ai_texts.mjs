// Every text in the data that Claude (or another AI) wrote, for the tests of the switch that hides them (web/noai.js).
import fs from 'node:fs'; import { STANDS } from '../web/sources.js'; import { TIMELINE } from '../web/timeline.js'; import { NOTES } from '../web/notes.js';
const words = s => s.toLowerCase().normalize('NFC').replace(/<[^>]*>/g, ' ').split(/[^\p{L}\p{N}]+/u).filter(Boolean), SIZE = 7;
/** [where it stands, text]. DIR: the unpacked data. */
export function aiTexts(DIR) {
  const read = p => fs.existsSync(`${DIR}/${p}`) ? JSON.parse(fs.readFileSync(`${DIR}/${p}`, 'utf8')) : null, all = d => fs.existsSync(`${DIR}/${d}`) ? fs.readdirSync(`${DIR}/${d}`).map(f => [f, read(`${d}/${f}`)]) : [], out = [], add = (at, ...l) => { for (const t of l.flat(3)) if (typeof t === 'string' && t) out.push([at, t]); };
  for (const [n, b] of Object.entries(read('guide.json'))) { add(`guide ${n}`, b.writer, b.held, b.other, b.see, b.date, b.to, b.setting, b.about, b.outline.map(o => o[2])); for (const [c, x] of Object.entries(b.c)) add(`guide ${n}:${c}`, x[0], x[1].map(o => o[2]), x[2]); }
  for (const c of read('courses.json')) add(`course ${c.id}`, c.about, c.lessons.map(l => [l.text, l.try, l.q.ask, l.q.why, l.q.answers]));
  for (const [b, l] of Object.entries(read('questions.json'))) add(`questions ${b}`, l);
  for (const s of read('illustrations.json')) add('illustration', s.t);
  for (const m of read('manuscripts.json')) add(`manuscripts ${m[0]}`, m[4]);
  for (const q of read('quotes.json')) add(`quotes ${q[0]}`, q[4]);
  for (const [, l] of read('gospels.json')) for (const e of l) add(`gospels ${e[0]}`, e[2]);
  for (const t of read('subjects.json')) add(`subject ${t.n}`, t.t);
  for (const d of read('confessions.json').docs) add(`confession ${d.id}`, d.about);
  for (const w of read('fathers.json')?.writers || []) add(`writer ${w.name}`, w.who);
  for (const [f, x] of all('defs')) for (const [s, e] of Object.entries(x)) { if (!e.n) add(`definition ${s}`, e.d); add(`reason ${s}`, (e.w || []).map(w => w[1])); }
  for (const [f, x] of all('origins')) for (const [s, e] of Object.entries(x)) if (e.n) add(`origin ${s}`, e.t);
  for (const [i, p] of Object.entries(read('people.json'))) add(`person ${i}`, p.d); for (const p of read('places.json')) add(`place ${p.n}`, p.d);
  for (const [f, x] of all('hard')) for (const [i, e] of Object.entries(x)) add(`hard passage ${i}`, e.o);
  // Texts that stand in the code: where a writer stands, the timeline, and notes on words that are not from the ESV's preface.
  for (const [k, x] of Object.entries(STANDS)) add(`stand ${k}`, x[1]); for (const t of TIMELINE) add(`timeline ${t.name}`, t.note); for (const [k, l] of Object.entries(NOTES)) for (const n of l) if (n.source === 'study') add(`word note ${k}`, n.text);
  return out;
}
/** Finds AI texts in other text by runs of seven words. allow: text that people wrote, whose own runs do not count. */
export function finder(texts, allow = []) {
  const runs = new Map(), key = (w, i) => w.slice(i, i + SIZE).join(' ');
  for (const [at, t] of texts) { const w = words(t); for (let i = 0; i + SIZE <= w.length; i++) runs.set(key(w, i), at); }
  for (const t of allow) { const w = words(t); for (let i = 0; i + SIZE <= w.length; i++) runs.delete(key(w, i)); }
  return text => { const hits = new Map(); for (const w of text.split(/[|\n]/).map(words)) for (let i = 0; i + SIZE <= w.length; i++) { const at = runs.get(key(w, i)); if (at) hits.set(at, key(w, i)); } return [...hits]; };
}
