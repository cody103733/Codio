// Guided study: a passage in three steps. What it says (look, and mark words), what it means, and how to live it.
// Each study is one of the reader's notes, in the folder "Guided study", so it is found, linked, searched and backed up with
// the others and can be changed there too. The answers stand in the text of the note under their questions. The note also
// keeps guided: {a, z, step, marks}. A mark is a place, never a word of the text: {v, o} is the word of the Hebrew or Greek
// at that place, and shows in every version; {v, w, ver} is the English word at that place, for words with no original.

import { TAP } from './phone.js';
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
export const FOLDER = 'Guided study';
/** The steps: [name, what to do, [[question, a hint], ...]]. The questions fit any passage. */
export const STEPS = [
  ['What it says', 'Read it slowly, twice if you can. Look before you explain.', [
    ['Who is here, and what do they say or do?', 'Speakers, listeners, and those they talk about'],
    ['Which words or ideas come back?', 'Mark them in the passage above'],
    ['What do you notice about time, place or order?', 'When, where, first, then, therefore, but'],
    ['What surprises you, or is hard to understand?', 'Leave the answer for the next step']]],
  ['What it means', 'Write your own answer first. Then open what others say.', [
    ['How does it follow from what comes before, and lead to what comes after?', 'Read the verses on both sides'],
    ['What did it mean for the people who first heard it?', 'What did they know, fear or hope for?'],
    ['What does it show about God, and about people?', 'What God is like, what he has done, what we need'],
    ['What is the main point, in one sentence?', 'Try it without looking']]],
  ['How to live it', 'Choose one thing you can really do.', [
    ['Is there a promise to trust, a command to follow, a sin to leave or an example to learn from?', 'It may have only one of these, or none'],
    ['What will you do about it, and by when?', 'Something you could tell a friend on that day'],
    ['What do you want to say to God about it?', 'A short prayer from the words of the passage']]],
];
export const KINDS = [['again', 'Comes back', 'gold'], ['god', 'God', 'blue'], ['people', 'People', 'green'], ['when', 'Time and place', 'violet'], ['join', 'Joining word', 'rose']];

const HEAD = /^#+\s+(.*?)\s*$/, ASK = q => `**${q}**`, ALL = new Set(STEPS.flatMap(s => s[2].map(q => ASK(q[0]))));
/** Where an answer stands in the lines of a note: [the line of its question, the line after its last]. */
function place(lines, q) {
  const at = lines.findIndex(l => l.trim() === ASK(q)); if (at < 0) return null;
  let end = at + 1; while (end < lines.length && !HEAD.test(lines[end]) && !ALL.has(lines[end].trim())) end++;
  return [at, end];
}
/** The answer to a question in the text of a note. */
export function answer(text, q) { const lines = (text || '').split('\n'), p = place(lines, q); return p ? lines.slice(p[0] + 1, p[1]).join('\n').trim() : ''; }
/** The text of the note with a new answer. Everything else in it, also what the reader added in Notes, stays as it is. */
export function setAnswer(text, q, said) {
  const lines = (text || '').split('\n'), p = place(lines, q), body = said.trim() ? [ASK(q), ...said.replace(/\s+$/, '').split('\n'), ''] : [];
  // A line of an answer that looks like a heading or a question would end the answer, so it gets a space of its own.
  for (let i = 1; i < body.length; i++) if (HEAD.test(body[i]) || ALL.has(body[i].trim())) body[i] = body[i].replace(/^#+\s+/, '').replace(/^\*\*(.*)\*\*$/, '$1');
  if (p) lines.splice(p[0], p[1] - p[0], ...body);
  else if (body.length) {
    const s = STEPS.findIndex(x => x[2].some(y => y[0] === q)), qs = STEPS[s][2].map(x => x[0]);
    let head = lines.findIndex(l => l.match(HEAD)?.[1] === STEPS[s][0]);
    if (head < 0) { // the heading of the first later step that is there, or the end
      const later = STEPS.slice(s + 1).map(x => lines.findIndex(l => l.match(HEAD)?.[1] === x[0])).filter(i => i >= 0); head = later.length ? Math.min(...later) : lines.length;
      if (head === lines.length) while (head && !lines[head - 1].trim()) { lines.pop(); head--; }
      lines.splice(head, 0, ...(head && lines[head - 1].trim() ? [''] : []), `## ${STEPS[s][0]}`, ''); head = lines.findIndex(l => l.match(HEAD)?.[1] === STEPS[s][0]);
    }
    // After the question before it, or in front of the next one, or at the end of the part. So the reader's own lines stay their own.
    const k = qs.indexOf(q), before = qs.slice(0, k).map(x => place(lines, x)).filter(Boolean).at(-1), next = qs.slice(k + 1).map(x => place(lines, x)).find(Boolean);
    let at = before ? before[1] : next ? next[0] : head + 1; if (!before && !next) while (at < lines.length && !HEAD.test(lines[at])) at++;
    if (at && lines[at - 1].trim()) body.unshift(''); lines.splice(at, 0, ...body);
  }
  return lines.join('\n').trim();
}
/** The words of a verse in the order of the page, with the place of the original word each one stands for: [{w, before, o}].
 *  text: the verse as printed. words: the linked words of the open chapter that belong to it. split: how Lantern cuts words. */
export function lay(text, words, split) {
  const cut = split(text), fits = cut.length === words.length; let at = 0;
  const out = cut.map((c, i) => { const before = text.slice(at, c.start), l = fits && words[i].link?.exact ? words[i].link.list.map(x => x[1]).filter(x => x >= 0) : []; at = c.end; return { w: c.w, before, o: l }; });
  return { words: out, after: text.slice(at) };
}
/** Marks after a word was chosen: the same kind again takes the mark away, another kind changes it. m: {v, o} or {v, w, ver}. */
export function flip(marks, list, kind) {
  const same = (x, m) => x.v === m.v && (m.o !== undefined ? x.o === m.o : x.w === m.w && x.ver === m.ver), old = list.every(m => marks.some(x => same(x, m) && x.k === kind));
  return [...marks.filter(x => !list.some(m => same(x, m))), ...old ? [] : list.map(m => ({ ...m, k: kind }))];
}
/** Original words that come back in these verses, the most frequent first: [[strong, [{v, o}, ...]], ...]. */
export function again(orig, a, z, plain, skip) {
  const by = new Map(); for (let v = a; v <= z; v++) (orig[v] || []).forEach((w, o) => { if (w.e) return; const s = plain(w.s); if (!skip(s, w.m)) (by.get(s) || by.set(s, []).get(s)).push({ v, o }); });
  return [...by].filter(x => x[1].length > 1).sort((x, y) => y[1].length - x[1].length);
}

export default function guided(app) {
  const { h, $, S, T, data, empty, icon, toast, VIEWS } = app;
  const G = { open: '', kind: 'again', list: false }, redraw = () => app.refresh('guided');
  const mine = () => S.notes.filter(n => n.guided).sort((a, b) => (b.updated || 0) - (a.updated || 0));
  const note = () => S.notes.find(n => n.id === G.open && n.guided);
  const span = n => { const { a, z } = n.guided; return T.refName(a, z > a ? z : 0); };
  const at = n => { const p = T.unvid(n.guided.a); return { ...p, end: T.unvid(n.guided.z).v }; };
  const keep = n => { n.updated = Date.now(); app.save('notes'); app.refresh('notes', 'guided'); };
  const answered = (n, i) => STEPS[i][2].filter(q => answer(n.text, q[0])).length, count = n => STEPS.reduce((s, _, i) => s + answered(n, i), 0), total = STEPS.reduce((s, x) => s + x[2].length, 0);

  // ---------- beginning
  /** The part of the chapter that the open verse belongs to: from the outline, or some verses around it. */
  async function section() {
    const n = S.books[S.b - 1].v[S.c - 1], v = S.v || 1; if (S.end) return [S.v, S.end];
    const l = (await data('guide.json').catch(() => null))?.[S.b]?.c?.[S.c]?.[1]?.find(x => x[0] <= v && x[1] >= v); if (l && l[1] - l[0] < 40) return l;
    return n < 26 ? [1, n] : [v, Math.min(n, v + 11)];
  }
  function begin(a, z) {
    const n = { id: uid(), title: `Guided study: ${T.refName(a, z > a ? z : 0)}`, text: '', tags: [{ k: 'verse', a, z }], folder: FOLDER, made: Date.now(), updated: Date.now(), guided: { a, z, step: 0, marks: [] } };
    S.notes.push(n); app.save('notes'); app.paintTags(); return n;
  }
  const open = async (n, step) => { G.open = n.id; G.list = false; if (step !== undefined) n.guided.step = step; const p = at(n); if (S.b !== p.b || S.c !== p.c) await app.go(p.b, p.c, p.v, 0, { still: true }); app.show('guided'); redraw(); };
  app.openGuided = id => { const n = S.notes.find(n => n.id === id && n.guided); if (n) return open(n); G.list = true; app.show('guided'); redraw(); };
  /** The study begun last that still has steps to go, for the home page. */
  app.nextGuided = () => { const n = mine().find(n => count(n) < total && !n.guided.done); return n && { title: span(n), about: `Step ${n.guided.step + 1} of 3: ${STEPS[n.guided.step][0].toLowerCase()}`, open: () => open(n) }; };

  async function start() {
    const [a, z] = await section(), most = S.books[S.b - 1].v[S.c - 1], ref = h('input.field', { value: T.refName({ b: S.b, c: S.c, v: a, end: z > a ? z : 0 }), 'aria-label': 'Passage', autocomplete: 'off' });
    const go = e => { e.preventDefault(); const r = T.parseRef(ref.value); if (!r) return toast('Type a passage such as John 3:1-21.'); const n = S.books[r.b - 1].v[r.c - 1], x = r.v || 1, y = Math.min(r.v ? r.end || r.v : n, n); if (y - x > 59) return toast('Choose up to 60 verses. Shorter is better here.'); open(begin(T.vid(r.b, r.c, x), T.vid(r.b, r.c, y))); };
    const l = mine();
    return [h('div', h('h3.gloss.big', 'Guided study'), h('p', { style: 'margin-top:8px' }, 'Study a passage in three steps: what it says, what it means, and how to live it. You do the looking, and Lantern keeps your place.')),
      h('form.row', { style: 'flex-wrap:nowrap', onsubmit: go }, ref, h('button.btn', 'Begin')), empty(`A part of ${app.chapterName([S.b, S.c])} is filled in. Change it to any passage of up to 60 verses${most > 60 ? '' : ', or a whole chapter'}.`),
      l.length ? h('div', h('div.sub', 'Your guided studies'), h('div.found', l.map(n => h('button.found-row.two', { onclick: () => open(n) }, h('b', span(n)), h('span.quiet', count(n) === total ? 'All questions answered' : `At step ${n.guided.step + 1}, with ${count(n)} of ${total} questions answered`))))) : null,
      h('p.quiet', `Your answers are kept as a note in the folder “${FOLDER}”.`)];
  }

  // ---------- the passage, with words to mark
  async function passage(n) {
    const p = at(n), ver = S.shown, here = S.b === p.b && S.c === p.c;
    if (!here) return h('div.card', h('p', `${span(n)} is not open beside this.`), h('button.btn.plain', { onclick: () => open(n) }, `Open ${span(n)}`));
    const vs = await app.passage(n.guided.a, n.guided.z, ver), box = h('div.gtext'), els = [];
    const kindOf = (v, w, i) => n.guided.marks.find(m => m.v === v && (m.o !== undefined ? w.o.includes(m.o) : m.w === i && m.ver === ver))?.k;
    const paint = () => { for (const e of els) { const k = kindOf(e.v, e.word, e.i); e.el.dataset.k = k || ''; e.el.setAttribute('aria-pressed', String(!!k)); } };
    for (const [id, text] of vs) {
      const v = id % 1000, { words, after } = lay(text, S.words.filter(w => w.v === v), T.splitWords), line = [h('sup', String(v))];
      words.forEach((word, i) => { const el = h('button.gm', { onclick: () => { n.guided.marks = flip(n.guided.marks, word.o.length ? word.o.map(o => ({ v, o })) : [{ v, w: i, ver }], G.kind); keep(n); paint(); tally(); } }, word.w); els.push({ el, v, word, i }); line.push(word.before, el); });
      box.append(...line, after, ' ');
    }
    if (!vs.length) box.append(empty(`${app.label(ver)} does not include this passage.`));
    const pens = h('div.row.pens', { role: 'group', 'aria-label': 'What to mark' }, KINDS.map(([k, name, color]) => h('button.chip.color', { 'aria-pressed': String(G.kind === k), 'data-k': k, onclick: () => { G.kind = k; for (const b of pens.children) b.setAttribute('aria-pressed', String(b.dataset.k === k)); } }, h('i', { style: `background:var(--h-${color})` }), name)));
    const heb = S.b < 40, dull = /^(H1961|H559|H3605|H853|G3956|G3004|G2036|G1510|G2192|G1096|G5100|G846)$/, small = s => { const x = [...T.stems(S.gloss[s]?.[2] || '')]; return !x.length || x.every(T.isSmall); };
    const rep = again(S.orig || {}, p.v, p.end, app.plainStrong, (s, m) => dull.test(s) || !S.gloss[s] || !(heb ? /(^H|^A|\/)[NVA]/ : /^[NVA]-/).test(m) || small(s)).slice(0, 10), chips = h('div.row');
    /** The words that come back, by what they are in Hebrew or Greek, so that different English for one word is seen too. */
    const tally = () => chips.replaceChildren(...rep.map(([s, l]) => h('button.chip', { title: `${S.gloss[s][1]}. Mark all ${l.length}`, 'aria-pressed': String(l.every(m => n.guided.marks.some(x => x.v === m.v && x.o === m.o && x.k === 'again'))), onclick: () => { n.guided.marks = flip(n.guided.marks, l, 'again'); keep(n); paint(); tally(); } }, `${S.gloss[s][2].replace(/^[^:]+: (?=\S)/, '').split(/[,;/]/)[0]} `, h('span.quiet', `${l.length} times`))));
    paint(); tally();
    return h('div.stack', h('p.quiet', `Choose a color, then ${TAP().toLowerCase()} words to mark them.`), pens, box, rep.length ? h('div', h('div.sub', `Words that come back, by the ${heb ? 'Hebrew' : 'Greek'}`), chips) : null);
  }

  // ---------- the questions
  function ask(n, [q, hint], i) {
    const id = 'gask' + i, area = h('textarea.field', { id, rows: 3, value: answer(n.text, q), placeholder: hint, oninput: () => { n.text = setAnswer(n.text, q, area.value); keep(n); steps?.(n); } });
    return h('div.gask', h('label', { htmlFor: id }, q), area);
  }
  let steps = null;
  /** The question written for this chapter, when notes by an AI are shown. which: 0 on the text, 1 on life. */
  async function own(n, which) {
    const p = at(n), q = app.noai() ? null : (await data('questions.json').catch(() => null))?.[p.b]?.[p.c - 1]?.[which]; if (!q) return null;
    return h('div.gown', h('p', q), app.source({ ai: `Claude wrote this question on ${app.chapterName([p.b, p.c])}.` }));
  }
  const more = (title, fill) => { const body = h('div.gmore'), d = h('details', h('summary', title), body); d.addEventListener('toggle', async () => { body.replaceChildren(empty('Loading…')); try { const k = [await fill()].flat(3).filter(Boolean); body.replaceChildren(...k.length ? k : [empty('Nothing here for this passage.')]); } catch (e) { body.replaceChildren(h('p.bad', e.message)); } }, { once: true }); return d; };
  /** What others say, closed until the reader opens it. */
  function helps(n) {
    const p = at(n), last = S.books[p.b - 1].v[p.c - 1], here = S.b === p.b && S.c === p.c, verses = Array.from({ length: p.end - p.v + 1 }, (_, i) => p.v + i);
    const read = async (a, z) => (await app.passage(a, z, S.shown)).map(([v, t]) => [h('sup', v % 1000), t, ' ']);
    return h('div', h('div.sub', 'What others say'), h('div.stack.helps',
      more('The verses on both sides', async () => {
        const back = p.v > 1 ? [p.c, Math.max(1, p.v - 5), p.v - 1] : p.c > 1 ? [p.c - 1, Math.max(1, S.books[p.b - 1].v[p.c - 2] - 4), S.books[p.b - 1].v[p.c - 2]] : null, on = p.end < last ? [p.c, p.end + 1, Math.min(last, p.end + 5)] : p.c < S.books[p.b - 1].ch ? [p.c + 1, 1, 5] : null;
        const part = async (name, x) => x && h('div', h('div.sub', name), h('p.vtext', await read(T.vid(p.b, x[0], x[1]), T.vid(p.b, x[0], x[2])))); return [await part('Before', back), await part('After', on)];
      }),
      more('Other passages', async () => {
        const x = await data(`xref/${p.b}/${p.c}.json`) || {}, seen = new Set(), l = []; for (const v of verses) for (const r of (x[v] || []).slice(0, verses.length > 12 ? 1 : 2)) { if (l.length < 12 && !seen.has(r[0])) { seen.add(r[0]); l.push([v, r]); } }
        if (!l.length) return null; const got = await app.api(`/api/verses?v=${app.quoted()}&ids=${l.map(([, r]) => r.join('-'))}`); return h('div.hits', got.map((g, i) => { const e = app.hit(g); e.querySelector('strong').textContent = `${T.refName(g.id)}, on verse ${l[i][0]}`; return e; }));
      }),
      app.hardIn ? more('Hard passages here', async () => app.hardIn(n.guided.a, n.guided.z)) : null,
      here ? more('Commentaries', () => app.commentsOn([p.v, p.end])) : null,
      app.noai() ? null : more('About this chapter', async () => { const g = (await data('guide.json'))?.[p.b]?.c?.[p.c]; return g && [h('b', g[0]), h('p', app.linkify(document.createTextNode(g[2]))), app.source({ ai: 'Claude wrote this note. No scholar has checked it.' })]; })));
  }
  /** The study as a page for a group or for paper, in the study builder. */
  function handout(n) {
    const s = app.newStudy(span(n), 'blank', { t: 'verse', a: n.guided.a, z: n.guided.z, ver: S.shown });
    for (const [name, , qs] of STEPS) { s.blocks.push({ t: 'heading', text: name }); for (const [q] of qs) s.blocks.push({ t: 'text', text: [q, answer(n.text, q)].filter(Boolean).join('\n') }); }
    app.save('studies'); app.openStudy(s.id);
  }

  VIEWS.guided = async () => {
    if (!G.open && !G.list) { const v = S.v ? T.vid(S.b, S.c, S.v) : 0, c = T.vid(S.b, S.c, 0); G.open = mine().find(n => v ? n.guided.a <= v && n.guided.z >= v : n.guided.a > c && n.guided.a < c + 999)?.id || ''; }
    const n = note(); if (!n || G.list) { steps = null; return start(); }
    const i = Math.min(2, n.guided.step || 0), [name, about, qs] = STEPS[i], to = k => { n.guided.step = k; app.save('notes'); redraw(); };
    const bar = h('div.gsteps', { role: 'group', 'aria-label': 'Steps' }); steps = n => bar.replaceChildren(...STEPS.map(([t], k) => { const full = answered(n, k) === STEPS[k][2].length; return h('button', { 'aria-current': k === i ? 'step' : null, 'aria-label': `Step ${k + 1}: ${t}${full ? ', answered' : ''}`, onclick: () => to(k) }, h('i', full ? '✓' : k + 1), t); })); steps(n);
    const end = i < 2 ? h('button.btn', { onclick: () => to(i + 1) }, `Next: ${STEPS[i + 1][0].toLowerCase()}`) : h('button.btn', { onclick: () => { n.guided.done = Date.now(); keep(n); G.open = ''; G.list = true; toast('Kept in your notes'); redraw(); } }, 'Finish');
    return [h('div', h('button.link', { onclick: () => { G.list = true; redraw(); } }, '← All guided studies'), h('h3.gloss.big', { style: 'margin-top:8px' }, span(n))), bar, h('div', h('h4.gname', name), h('p.quiet', about)),
      i === 0 ? await passage(n) : null, h('div.gasks', qs.map((q, k) => ask(n, q, k))), i === 0 ? await own(n, 0) : i === 2 ? await own(n, 1) : null, i === 1 ? helps(n) : null,
      h('div.row.turn', i ? h('button.btn.plain', { onclick: () => to(i - 1) }, 'Back') : null, end),
      h('div.row', h('button.chip', { onclick: () => app.openNote(n.id) }, icon('note'), 'Open as a note'), i === 2 ? h('button.chip', { onclick: async () => { const p = at(n); await app.go(p.b, p.c, p.v, p.end > p.v ? Math.min(p.end, p.v + 2) : 0); app.learn(); } }, 'Learn it by heart') : null, h('button.chip', { title: 'Put it in the study builder, to print it or open it in Word', onclick: () => handout(n) }, 'Print or share'))];
  };
}
