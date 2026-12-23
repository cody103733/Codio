// Reading plans with progress, and learning verses by heart with spaced review.
import { TAP } from './phone.js';

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6), DAY = 864e5;
const day = (t = Date.now()) => { const d = new Date(t); return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY); };
const shown = (n, o = { weekday: 'long', month: 'long', day: 'numeric' }) => new Date(n * DAY).toLocaleDateString('en-US', { ...o, timeZone: 'UTC' });
const PLANS = [
  ['The whole Bible in a year', 'About 15 minutes a day, in order', ['1-66'], 365],
  ['Old and New Testament each day', 'Both testaments side by side for a year', ['1-39', '40-66'], 365],
  ['Four readings a day', 'History, poetry, prophets and New Testament, in a year', ['1-17', '18-22', '23-39', '40-66'], 365],
  ['The New Testament in 90 days', 'About 10 minutes a day', ['40-66'], 90],
  ['The four Gospels in 30 days', 'About 13 minutes a day', ['40-43'], 30],
  ['Psalms and Proverbs in a month', 'Five or so psalms and a chapter of Proverbs', ['19-19', '20-20'], 31],
  ['Paul’s letters in 30 days', 'Romans to Philemon', ['45-57'], 30],
];
const STEPS = [0, 1, 3, 7, 14, 30, 60, 120, 240]; // days until the next review

/** Splits the chapters of each track over the days, so that each day has about as many verses. */
export function schedule(plan, books) {
  const days = Array.from({ length: plan.days }, () => []);
  for (const track of plan.tracks) {
    const [from, to] = track.split('-').map(Number), list = []; let total = 0, at = 0;
    for (let b = from; b <= to; b++) books[b - 1].v.forEach((n, i) => { list.push([b, i + 1, n]); total += n; });
    // One chapter a day or fewer is spread by count. Longer readings are spread by verses.
    const even = list.length <= plan.days;
    list.forEach(([b, c, n], i) => { const d = Math.min(plan.days - 1, Math.floor(even ? i * plan.days / list.length : (at + n / 2) / total * plan.days)), last = days[d].at(-1); at += n; if (last && last.b === b && last.z === c - 1) last.z = c; else days[d].push({ b, a: c, z: c }); });
  }
  return days;
}
/** The first letter of each word, with punctuation kept. */
export const firstLetters = t => t.replace(/([\p{L}\d])[\p{L}\d'’]*/gu, '$1');
/** Compares typed words with the verse and marks the ones that are missing. */
export function check(text, typed) {
  const norm = s => s.toLowerCase().replace(/[^\p{L}\d]/gu, ''), a = text.split(/\s+/).filter(norm), b = typed.split(/\s+/).map(norm).filter(Boolean), L = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) L[i][j] = norm(a[i]) === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = []; let i = 0, j = 0; while (i < a.length) { if (j < b.length && norm(a[i]) === b[j]) { out.push([a[i++], true]); j++; } else if (j < b.length && L[i][j + 1] >= L[i + 1][j]) j++; else out.push([a[i++], false]); }
  return { words: out, right: L[0][0], total: a.length };
}

export default function plans(app) {
  const { h, $, S, T, empty, iconBtn, VIEWS, toast } = app;
  let tab = 'read', openDay = null, adding = false; const cache = new Map();
  const daysOf = p => { const k = `${p.tracks}.${p.days}`; if (!cache.has(k)) cache.set(k, schedule(p, S.books)); return cache.get(k); };
  const plan = () => S.plans.find(p => p.id === S.set.plan) || S.plans[0];
  const isDone = (p, d) => daysOf(p)[d].every((_, i) => p.done[`${d}.${i}`]);
  const name = r => S.books[r.b - 1].ch === 1 ? S.books[r.b - 1].name : `${S.books[r.b - 1].name} ${r.a}${r.z > r.a ? `–${r.z}` : ''}`;
  const minutes = r => `about ${Math.max(1, Math.round(S.books[r.b - 1].v.slice(r.a - 1, r.z).reduce((x, y) => x + y) * 25 / 220))} min`;
  const redraw = () => app.refresh('plans');
  const due = () => S.memory.filter(m => m.due <= day());

  VIEWS.plans = () => {
    const n = due().length;
    return [h('div.seg.fill', [['read', 'Reading plan'], ['learn', n ? `Memory (${n} due)` : 'Memory']].map(([k, t]) => h('button', { 'aria-pressed': String(tab === k), onclick: () => { tab = k; redraw(); } }, t))), ...(tab === 'read' ? reading() : memory())];
  };

  // ---------- reading plans
  function start(name, tracks, days) { const p = { id: uid(), name, tracks, days, start: day(), done: {} }; S.plans.push(p); S.set.plan = p.id; adding = false; openDay = null; app.saveSet(); app.save('plans'); redraw(); }
  function chooser() {
    const pick = (l, v) => h('select.field', { 'aria-label': l }, S.books.map((b, i) => h('option', { value: i + 1, selected: i + 1 === v }, b.name))), a = pick('From', S.b), z = pick('To', S.b), n = h('input.field', { type: 'number', min: 1, max: 1500, value: 30, style: 'width:90px', 'aria-label': 'Days' });
    return [h('div', h('h3.gloss', 'Choose a reading plan'), empty('It starts today. You can change the start date afterward.')), h('div.found', PLANS.map(([t, about, tracks, days]) => h('button.found-row.two', { onclick: () => start(t, tracks, days) }, h('b', t), h('span.quiet', about)))),
      h('div', h('div.sub', 'Or make your own'), h('form', { onsubmit: e => { e.preventDefault(); const [x, y] = [+a.value, +z.value].sort((p, q) => p - q), d = Math.max(1, Math.min(1500, Math.round(+n.value) || 30)); start(`${S.books[x - 1].name}${y > x ? ` to ${S.books[y - 1].name}` : ''} in ${d} days`, [`${x}-${y}`], d); } }, h('div.row', { style: 'flex-wrap:nowrap' }, a, h('span', 'to'), z), h('div.row', { style: 'margin-top:8px' }, 'in', n, 'days', h('button.btn', 'Start'))))];
  }
  function reading() {
    const p = plan(); if (!p || adding) return [...(p ? [h('button.link', { onclick: () => { adding = false; redraw(); } }, '← Back to my plan')] : []), ...chooser()];
    const days = daysOf(p), today = day() - p.start, firstOpen = days.findIndex((_, d) => !isDone(p, d)), finished = firstOpen < 0, d = Math.max(0, Math.min(p.days - 1, openDay ?? today)), read = days.filter((_, i) => isDone(p, i)).length, behind = finished ? 0 : Math.max(0, days.slice(0, Math.max(0, Math.min(today, p.days))).filter((_, i) => !isDone(p, i)).length);
    const set = (i, on) => { const k = `${d}.${i}`; if (on) p.done[k] = Date.now(); else delete p.done[k]; app.save('plans'); redraw(); };
    const which = h('select.field', { 'aria-label': 'Reading plan', onchange: () => { if (which.value === '+') adding = true; else S.set.plan = which.value; openDay = null; app.saveSet(); redraw(); } }, S.plans.map(x => h('option', { value: x.id, selected: x === p }, x.name)), h('option', { value: '+' }, 'Start another plan…'));
    const begins = h('input.mini', { type: 'date', value: new Date(p.start * DAY).toISOString().slice(0, 10), onchange: () => { const t = Date.parse(begins.value); if (!t) return; p.start = Math.round(t / DAY); openDay = null; app.save('plans'); redraw(); } });
    const to = i => { openDay = i; redraw(); }, wk = Math.floor(d / 7) * 7;
    return [which, h('div', h('div.progress', { role: 'progressbar', 'aria-valuenow': read, 'aria-valuemax': p.days }, h('i', { style: `width:${100 * read / p.days}%` })), h('p.quiet', finished ? 'You have finished this plan.' : `${read} of ${p.days} days read${behind ? `, ${behind} behind` : today > 0 && read > today ? `, ${read - today} ahead` : ''}. Ends ${shown(p.start + p.days - 1, { month: 'long', day: 'numeric', year: 'numeric' })}.`)),
      h('div.card', h('div.row', iconBtn('left', 'Day before', () => to(d - 1), { disabled: !d }), h('div', { style: 'flex:1;text-align:center' }, h('b', d === today ? 'Today' : shown(p.start + d)), h('div.quiet', `Day ${d + 1}${d === today ? `, ${shown(p.start + d)}` : ''}`)), iconBtn('right', 'Day after', () => to(d + 1), { disabled: d === p.days - 1 })),
        days[d].length ? h('div.readings', days[d].map((r, i) => h('div.reading', h('input', { type: 'checkbox', checked: !!p.done[`${d}.${i}`], 'aria-label': `${name(r)} read`, onchange: e => set(i, e.target.checked) }), h('button.link', { onclick: () => app.go(r.b, r.a) }, name(r)), h('span.quiet', minutes(r))))) : empty('Nothing to read on this day. Use it to catch up.')),
      h('div.week', days.slice(wk, wk + 7).map((_, i) => h('button', { 'aria-pressed': String(wk + i === d), class: isDone(p, wk + i) ? 'done' : wk + i < today ? 'late' : '', title: shown(p.start + wk + i), onclick: () => to(wk + i) }, h('span', shown(p.start + wk + i, { weekday: 'short' })), h('b', shown(p.start + wk + i, { day: 'numeric' }))))),
      h('div.row', behind ? h('button.chip', { title: 'Moves the plan so that the first unread day is today', onclick: () => { p.start = day() - firstOpen; openDay = null; app.save('plans'); redraw(); toast('The first unread day is now today'); } }, 'Start again from where I stopped') : null, behind ? h('button.chip', { onclick: () => to(firstOpen) }, 'Go to first unread day') : null, openDay !== null && today >= 0 && today < p.days ? h('button.chip', { onclick: () => to(null) }, 'Today') : null,
        h('label.row', 'Starts', begins),
        h('button.chip', { onclick: () => { const i = S.plans.indexOf(p); S.plans.splice(i, 1); app.save('plans'); redraw(); app.undo(`Removed “${p.name}”`, () => { S.plans.splice(i, 0, p); S.set.plan = p.id; app.save('plans'); redraw(); }); } }, 'Remove plan'))];
  }

  // ---------- for the home page
  app.openPlans = t => { tab = t; app.show('plans'); redraw(); };
  /** Today's part of the plan in use: what to read, and whether it was read. */
  app.todaysReading = () => {
    const p = plan(); if (!p) return null;
    const days = daysOf(p), d = day() - p.start, behind = days.slice(0, Math.max(0, Math.min(d, p.days))).filter((_, i) => !isDone(p, i)).length;
    if (d < 0) return { note: `${p.name} starts ${shown(p.start)}.`, list: [], behind: 0 };
    if (d >= p.days) return { note: behind ? `${p.name} has ended.` : `You have finished ${p.name}.`, list: [], behind };
    return { note: `${p.name}, day ${d + 1} of ${p.days}${days[d].length ? '' : '. Nothing to read today'}`, behind, list: days[d].map((r, i) => ({ name: name(r), time: minutes(r), done: !!p.done[`${d}.${i}`], go: () => app.go(r.b, r.a), set: on => { if (on) p.done[`${d}.${i}`] = Date.now(); else delete p.done[`${d}.${i}`]; app.save('plans'); redraw(); } })) };
  };
  app.toReview = () => { const n = Math.min(...S.memory.map(m => m.due)) - day(); return { due: due().map(refOf), all: S.memory.length, next: n === 1 ? 'tomorrow' : `in ${n} days` }; };
  app.reviewDue = () => review(due());

  // ---------- memory
  app.learn = () => {
    const a = T.vid(S.b, S.c, S.v), z = T.vid(S.b, S.c, S.end || S.v), have = S.memory.find(m => m.a === a && m.z === z); tab = 'learn';
    if (z - a > 11) return toast('Choose up to 12 verses at a time.');
    if (!have) { S.memory.push({ a, z, ver: S.shown, box: 0, due: day(), last: 0 }); app.save('memory'); toast('Added to your memory verses'); } else toast('Already in your memory verses');
    app.show('plans'); redraw();
  };
  const refOf = m => T.refName(m.a, m.z > m.a ? m.z : 0), LEVEL = ['New', 'Learning', 'Learning', 'Getting there', 'Getting there', 'Known', 'Known', 'Known well', 'Known well'];
  function memory() {
    const list = [...S.memory].sort((a, b) => a.due - b.due), now = due();
    if (!list.length) return [h('div', h('h3.gloss', 'Learn verses by heart'), h('p', { style: 'margin-top:8px' }, `${TAP()} a verse number in the text and choose Learn. Lantern then brings each verse back for review, a little later each time you know it.`))];
    const ahead = d => { const n = d - day(); return n <= 0 ? 'due now' : n === 1 ? 'tomorrow' : `in ${n} days`; };
    return [h('div.row', h('h3.gloss', { style: 'flex:1' }, now.length ? `${now.length} ${now.length === 1 ? 'verse' : 'verses'} to review` : 'Nothing is due today'), h('button.btn', { onclick: () => review(now.length ? now : list) }, now.length ? 'Review' : 'Practice anyway')),
      h('div.found', list.map(m => h('div.found-row', h('button.link', { style: 'font-weight:600', onclick: () => review([m]) }, refOf(m)), h('span.quiet', { style: 'flex:1' }, `${app.label(m.ver)}, ${LEVEL[m.box].toLowerCase()}, ${ahead(m.due)}`), iconBtn('close', `Stop learning ${refOf(m)}`, () => { const i = S.memory.indexOf(m); S.memory.splice(i, 1); app.save('memory'); redraw(); app.undo(`Removed ${refOf(m)}`, () => { S.memory.splice(i, 0, m); app.save('memory'); redraw(); }); }))))];
  }
  async function review(list) {
    list = [...list]; let at = 0, text = '', way = 'letters'; const box = h('div.review');
    const d = app.dialog('Memory review', box), next = () => { at++; at < list.length ? load() : (box.replaceChildren(h('h3.gloss.big', 'Done for now'), h('p', { style: 'margin:10px 0 16px' }, `You reviewed ${list.length} ${list.length === 1 ? 'passage' : 'passages'}.`), h('button.btn', { onclick: () => d.close() }, 'Close')), redraw()); };
    const grade = know => { const m = list[at]; m.box = know ? Math.min(STEPS.length - 1, m.box + 1) : Math.min(m.box, 1); m.last = Date.now(); m.due = day() + (know ? STEPS[m.box] : 0); if (!know) { if (list.filter(x => x === m).length < 3) list.push(m); } app.save('memory'); next(); };
    async function load() { const m = list[at]; way = m.box < 2 ? 'read' : m.box < 4 ? 'letters' : 'blank'; box.replaceChildren(empty('Loading…')); try { text = (await app.passage(m.a, m.z, m.ver)).map(x => x[1]).join(' '); draw(); } catch (e) { box.replaceChildren(h('p.bad', e.message), h('button.btn.plain', { onclick: next }, 'Skip')); } }
    function draw(shownAll) {
      const m = list[at], stage = h('div.stage'), foot = h('div.row');
      const words = text.split(/(\s+)/), gap = seed => words.map((w, i) => { if (!/\p{L}/u.test(w) || (i / 2 * 7 + seed) % 5 > 1.5) return w; const b = h('button.gap', { title: 'Show this word', onclick: () => b.replaceWith(h('mark', w)) }, '_'.repeat(Math.max(3, Math.min(w.length, 9)))); return b; });
      if (way === 'read' || shownAll) stage.append(text); else if (way === 'letters') stage.append(firstLetters(text)); else if (way === 'gaps') stage.append(...gap(m.box));
      else { const t = h('textarea.field', { rows: 5, placeholder: 'Type the passage from memory, or say it aloud and then choose Show', 'aria-label': 'Your answer' }); stage.append(t, h('div', { style: 'margin-top:8px' }, h('button.btn.plain', { onclick: () => { if (!t.value.trim()) return draw(true); const r = check(text, t.value); stage.replaceChildren(h('p', r.words.flatMap(([w, ok]) => [ok ? w : h('mark.miss', w), ' '])), h('p.quiet', { style: 'margin-top:8px' }, r.right === r.total ? 'Every word is right.' : `${r.right} of ${r.total} words. The marked ones were missing.`)); } }, 'Check'))); }
      foot.append(way !== 'read' && !shownAll ? h('button.btn.plain', { onclick: () => draw(true) }, 'Show') : '', h('span', { style: 'flex:1' }), h('button.btn.plain', { onclick: () => grade(false) }, 'Not yet'), h('button.btn', { onclick: () => grade(true) }, 'I knew it'));
      box.replaceChildren(h('div.row', h('h3.gloss.big', { style: 'flex:1' }, refOf(m)), h('span.quiet', `${at + 1} of ${list.length}`)), h('div.seg', [['read', 'Read'], ['letters', 'First letters'], ['gaps', 'Missing words'], ['blank', 'From memory']].map(([k, n]) => h('button', { 'aria-pressed': String(way === k), onclick: () => { way = k; draw(); } }, n))), stage, foot, m.ver === 'ESV' ? h('p.quiet', '(ESV) Text © Crossway.') : '');
    }
    load();
  }
}
