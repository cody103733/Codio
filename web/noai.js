// Hiding what Claude wrote. One switch in Settings (S.set.noai) takes every explanation, definition, introduction and note
// that an AI wrote out of the data as it comes in, so no tool can show it by mistake. What other people wrote stays, and so
// do lists that Claude only put in order (which passages belong together, who listens to whom); those say so in their source line.
// A new text by Claude needs a line here, or a check of app.noai() where it is drawn. test/noai.test.mjs goes through all of them.

/** Tools that hold nothing but what Claude wrote. */
export const ONLY_AI = new Set(['courses']);

const each = (x, f) => x && Object.fromEntries(Object.entries(x).map(([k, v]) => [k, f(v)]));
const RULES = [
  // introductions, outlines and notes on chapters; courses; questions; illustrations; explanations of manuscripts
  [/^(guide|courses|questions|illustrations|manuscripts)\.json$/, () => null],
  [/^quotes\.json$/, l => l?.map(([a, z, src, q, , marks]) => [a, z, src, q, '', marks])],
  [/^gospels\.json$/, l => l?.map(([part, list]) => [part, list.map(([title, refs]) => [title, refs, ''])])],
  [/^subjects\.json$/, l => l?.map(t => ({ ...t, t: '' }))],
  // STEPBible had Claude write its descriptions of people and places, the short ones too (see the page of STEPBible-Data).
  [/^people\.json$/, x => each(x, ({ b, d, ...p }) => p)],
  [/^places\.json$/, l => l?.map(({ d, ...p }) => p)],
  [/^confessions\.json$/, x => x && ({ ...x, docs: x.docs.map(d => ({ ...d, about: '' })) })],
  [/^fathers\.json$/, x => x && ({ ...x, writers: x.writers.map(w => ({ ...w, who: '' })) })],
  [/^hard\.json$/, x => x && ({ ...x, list: x.list.map(({ o, ...e }) => e) })],
  [/^hard\/\d+\.json$/, x => each(x, ({ o, ...e }) => e)],
  // definitions and reasons for each word. Those of rare names (n) are made from STEPBible's descriptions
  [/^defs\//, x => each(x, ({ w, d, ...e }) => e)],
  // origins; those marked n were written by Claude, the others come from Strong
  [/^origins\//, x => each(x, e => e.n ? { k: e.k } : e)],
];
/** The data of one file without what Claude wrote. */
export function strip(path, x) { const r = RULES.find(([re]) => re.test(path)); return r ? r[1](x) : x; }
