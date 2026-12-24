// For people who preach or teach: a planner for the year, illustrations, and questions to discuss.

import { HERE } from './phone.js';
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6), DAY = 864e5;
const day = (y, m, d) => Math.round(Date.UTC(y, m, d) / DAY), date = n => new Date(n * DAY);
/** The day number of Easter Sunday in the western churches (the method of Meeus, Jones and Butcher). */
export function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = b >> 2, e = b % 4, g = Math.floor((8 * b + 13) / 25), H = (19 * a + b - d - g + 15) % 30, i = c >> 2, k = c % 4, l = (32 + 2 * e + 2 * i - H - k) % 7, m = Math.floor((a + 11 * H + 19 * l) / 433), month = Math.floor((H + l - 7 * m + 90) / 25);
  return day(y, month - 1, (H + l - 7 * m + 33 * month + 19) % 32);
}
/** Days of the church year that many churches mark: day number -> name. */
export function holyDays(y) {
  const e = easter(y), christmas = day(y, 11, 25), advent = christmas - (date(christmas).getUTCDay() || 7) - 21;
  return new Map([[day(y, 0, 6), 'Epiphany'], [e - 46, 'Ash Wednesday'], [e - 7, 'Palm Sunday'], [e - 3, 'Maundy Thursday'], [e - 2, 'Good Friday'], [e, 'Easter'], [e + 39, 'Ascension Day'], [e + 49, 'Pentecost'], [e + 56, 'Trinity Sunday'], [advent, 'First Sunday of Advent'], [advent + 7, 'Second Sunday of Advent'], [advent + 14, 'Third Sunday of Advent'], [advent + 21, 'Fourth Sunday of Advent'], [christmas - 1, christmas - 1 === advent + 21 ? 'Fourth Sunday of Advent, Christmas Eve' : 'Christmas Eve'], [christmas, 'Christmas Day']]);
}
/** Splits a book into about as many readings as there are weeks, along the lines of its outline. parts: [first verse, last verse, title, chapter title, verses]. */
export function portions(parts, weeks) {
  const n = Math.max(1, Math.min(weeks, parts.length)), total = parts.reduce((a, p) => a + p[4], 0), groups = []; let at = 0, left = total;
  for (let g = 0; g < n; g++) {
    const goal = left / (n - g), own = []; let size = 0;
    while (at < parts.length && parts.length - at > n - g - 1 && (!own.length || size + parts[at][4] / 2 <= goal)) { own.push(parts[at]); size += parts[at++][4]; }
    if (g === n - 1) while (at < parts.length) { own.push(parts[at]); size += parts[at++][4]; }
    left -= size; groups.push({ a: own[0][0], z: own.at(-1)[1], title: own.length === 1 ? own[0][2] : [...own].sort((x, y) => own.filter(o => o[3] === y[3]).reduce((s, o) => s + o[4], 0) - own.filter(o => o[3] === x[3]).reduce((s, o) => s + o[4], 0))[0][3] });
  }
  return groups;
}
/** A calendar file that Outlook, Google and Apple calendars can read. */
export function calendar(list, name) {
  const text = s => s.replace(/([\\;,])/g, '\\$1').replace(/\r?\n/g, '\\n'), iso = n => date(n).toISOString().slice(0, 10).replace(/-/g, ''), fold = l => { const out = []; let line = '', size = 0; for (const c of l) { const n = new TextEncoder().encode(c).length; if (size + n > 73) { out.push(line); line = ' '; size = 1; } line += c; size += n; } return [...out, line].join('\r\n'); };
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Lantern//Bible study//EN', `X-WR-CALNAME:${text(name)}`, ...list.flatMap(s => ['BEGIN:VEVENT', `UID:${s.id}@lantern`, `DTSTAMP:${iso(s.date)}T000000Z`, `DTSTART;VALUE=DATE:${iso(s.date)}`, `DTEND;VALUE=DATE:${iso(s.date + 1)}`, `SUMMARY:${text(s.summary)}`, ...s.about ? [`DESCRIPTION:${text(s.about)}`] : [], 'END:VEVENT']), 'END:VCALENDAR', ''].map(fold).join('\r\n');
}

export default function sermons(app) {
  const { h, $, S, T, data, empty, iconBtn, toast, dialog, VIEWS } = app;
  const now = new Date(), today = day(now.getFullYear(), now.getMonth(), now.getDate()), P = { tab: 'plan', year: now.getFullYear(), all: false, q: '', scope: '' }, again = () => app.refresh('sermons');
  const say = (n, o = { weekday: 'short', month: 'short', day: 'numeric' }) => date(n).toLocaleDateString('en-US', { ...o, timeZone: 'UTC' }), iso = n => date(n).toISOString().slice(0, 10), from = s => Math.round(Date.parse(s + 'T00:00:00Z') / DAY);
  const refOf = s => s.a ? T.refName(s.a, s.z > s.a ? s.z : 0) : '';
  /** The name of a passage that can run over several chapters. */
  const span = s => { if (!s.a) return ''; const a = T.unvid(s.a), z = T.unvid(s.z || s.a), b = S.books[a.b - 1]; if (a.c === z.c) return a.v === 1 && z.v === b.v[a.c - 1] && b.ch > 1 ? `${b.name} ${a.c}` : refOf(s); return a.v === 1 && z.v === b.v[z.c - 1] ? `${b.name} ${a.c}–${z.c}` : `${b.name} ${a.c}:${a.v}–${z.c}:${z.v}`; };
  /** Reads "John 3:16-18", "John 3" and "John 3-4" or "John 3:1-4:10". */
  const passage = t => { const m = t.trim().match(/^(.*?\D)\s*(\d+)(?::(\d+))?\s*[-–]\s*(\d+):(\d+)$/) || (!/:/.test(t) && t.trim().match(/^(.*?\D)\s*(\d+)()\s*[-–]\s*(\d+)()$/)); if (m) { const r = T.parseRef(`${m[1]} ${m[2]}`); if (!r) return null; const b = S.books[r.b - 1], c = +m[4]; if (c < r.c || c > b.ch) return null; return { a: T.vid(r.b, r.c, +m[3] || 1), z: T.vid(r.b, c, Math.min(+m[5] || b.v[c - 1], b.v[c - 1])) }; } const r = T.parseRef(t); return r && { a: T.vid(r.b, r.c, r.v || 1), z: T.vid(r.b, r.c, r.v ? r.end || r.v : S.books[r.b - 1].v[r.c - 1]) }; };
  const keep = s => { s.updated = Date.now(); app.save('sermons'); };
  const inYear = y => S.sermons.filter(s => s.date >= day(y, 0, 1) && s.date < day(y + 1, 0, 1)).sort((a, b) => a.date - b.date);

  // ---------- the planner
  function edit(s, isNew) {
    const f = (name, el) => h('label', h('span', name), el), when = h('input.field', { type: 'date', value: iso(s.date), required: true }), title = h('input.field', { value: s.title, placeholder: 'Title' }), ref = h('input.field', { value: span(s), placeholder: 'John 3:1-21' }), series = h('input.field', { value: s.series, placeholder: 'Series', list: 'series-names' }), note = h('textarea.field', { rows: 3, value: s.note, placeholder: 'Notes' });
    const msg = h('p.bad'), close = () => { $('#dialog').close(); again(); };
    const take = () => { const r = ref.value.trim() ? passage(ref.value) : { a: 0, z: 0 }; if (!r) { msg.textContent = 'Type a passage such as John 3:1-21 or Ruth 1-2.'; return false; } if (!when.value) return false; Object.assign(s, { date: from(when.value), title: title.value.trim(), series: series.value.trim(), note: note.value }, r); if (isNew) { S.sermons.push(s); isNew = false; } keep(s); return true; };
    const study = S.studies.find(x => x.id === s.study);
    dialog(isNew ? 'Plan a sermon or lesson' : 'Sermon or lesson', h('form.stack', { onsubmit: e => { e.preventDefault(); if (take()) { P.year = date(s.date).getUTCFullYear(); close(); } } }, f('Date', when), f('Title', title), f('Passage', ref), f('Series', series), h('datalist', { id: 'series-names' }, [...new Set(S.sermons.map(x => x.series).filter(Boolean))].map(x => h('option', { value: x }))), f('Notes', note), msg,
      h('div.row', h('button.btn', 'Save'), h('button.btn.plain', { type: 'button', onclick: () => { if (!take()) return; if (!study) { const made = app.newStudy(s.title || span(s) || 'Untitled sermon', 'sermon', s.a && Math.floor(s.a / 1000) === Math.floor(s.z / 1000) ? { t: 'verse', a: s.a, z: s.z, ver: S.shown } : null); s.study = made.id; keep(s); } close(); app.openStudy(s.study); } }, study ? 'Open its study' : 'Write it in the study builder'), study ? h('button.btn.plain', { type: 'button', onclick: () => { close(); app.preach(study); } }, 'Preach') : null,
        S.sermons.includes(s) ? h('button.link', { type: 'button', onclick: () => { const i = S.sermons.indexOf(s); S.sermons.splice(i, 1); app.save('sermons'); close(); app.undo('Deleted', () => { S.sermons.splice(i, 0, s); app.save('sermons'); again(); }); } }, 'Delete') : null)));
  }
  /** The next sermon or lesson in the planner, for the home page. */
  app.nextSermon = () => {
    const s = S.sermons.filter(s => s.date >= today).sort((a, b) => a.date - b.date)[0]; if (!s) return null;
    return { title: s.title || span(s) || 'Untitled', when: [say(s.date, { weekday: 'long', month: 'long', day: 'numeric' }), s.title && span(s)].filter(Boolean).join(', '), open: () => { app.show('sermons'); edit(s); } };
  };
  const blank = n => ({ id: uid(), date: n, title: '', series: '', note: '', a: 0, z: 0, study: '' });
  const weekday = () => S.set.preachDay ?? 0, DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const next = (n, wd) => n + (wd - date(n).getUTCDay() + 7) % 7;
  async function series() {
    const all = await data('guide.json'), book = h('select.field', { 'aria-label': 'Book' }, S.books.map((b, i) => h('option', { value: i + 1, selected: i + 1 === S.b }, b.name))), weeks = h('input.field', { type: 'number', min: 1, max: 200, style: 'width:6em', 'aria-label': 'Weeks' }), start = h('input.field', { type: 'date', value: iso(next(today + 1, weekday())), 'aria-label': 'First date' }), out = h('div.stack'), skip = h('input', { type: 'checkbox', checked: true });
    const parts = b => !all ? S.books[b - 1].v.map((n, i) => [T.vid(b, i + 1, 1), T.vid(b, i + 1, n), app.chapterName([b, i + 1]), app.chapterName([b, i + 1]), n]) : Object.entries(all[b].c).flatMap(([c, [title, l]]) => l.map(([a, z, t]) => [T.vid(b, +c, a), T.vid(b, +c, z), t, title, z - a + 1])); let rows = [];
    const guess = () => { const b = +book.value, n = S.books[b - 1].ch; weeks.value = n < 4 ? Math.min(parts(b).length, n * 3) : Math.min(n, 52); draw(); };
    const draw = () => {
      const b = +book.value, got = portions(parts(b), Math.max(1, +weeks.value || 1)), name = S.books[b - 1].name; let n = start.value ? from(start.value) : today; rows = [];
      for (const g of got) { while (skip.checked && S.sermons.some(s => s.date === n)) n += 7; rows.push({ ...blank(n), title: g.title, a: g.a, z: g.z, series: name }); n += 7; }
      out.replaceChildren(h('p.quiet', got.length < +weeks.value ? `${name} has ${got.length} ${all ? 'sections in Lantern’s outline' : 'chapters'}, so this is the most weeks it can fill.` : `${got.length} ${got.length === 1 ? 'week' : 'weeks'}, ending ${say(rows.at(-1).date, { month: 'long', day: 'numeric', year: 'numeric' })}.`), h('div.found.short', rows.map(r => h('div.kinrow', h('span.quiet', say(r.date)), h('div', h('b', r.title), h('div.quiet', span(r)))))));
    };
    for (const x of [weeks, start, skip]) x.oninput = draw; book.onchange = guess; guess();
    dialog('Plan a series through a book', h('div.stack', h('div.row', book, 'over', weeks, 'weeks'), h('label', h('span', 'First date'), start), h('label.check', skip, 'Skip weeks that already have a sermon'), out, h('div.row', h('button.btn', { onclick: () => { for (const r of rows) S.sermons.push({ ...r, updated: Date.now() }); app.save('sermons'); P.year = date(rows[0].date).getUTCFullYear(); $('#dialog').close(); again(); toast(`Planned ${rows.length} ${rows.length === 1 ? 'week' : 'weeks'}`); } }, 'Add to the planner')), app.source({ ai: 'The titles come from the passage guide, written by Claude. Change them, and the passages, as you like.' })));
  }
  async function exportPlan(list) {
    const blocks = Object.values(Object.groupBy(list, s => date(s.date).getUTCMonth())).flatMap(l => [{ t: 'heading', text: say(l[0].date, { month: 'long' }) }, { t: 'text', text: l.map(s => `- ${say(s.date)}: ${[s.title, span(s), s.series].filter(Boolean).join(', ')}`).join('\n') }]);
    app.output({ title: `Preaching plan for ${P.year}`, blocks }, 'word');
  }
  function planner() {
    const list = inYear(P.year), feast = holyDays(P.year), wd = weekday(), slots = new Map(); for (let n = next(day(P.year, 0, 1), wd); n < day(P.year + 1, 0, 1); n += 7) slots.set(n, []);
    for (const s of list) slots.has(s.date) ? slots.get(s.date).push(s) : slots.set(s.date, [s]); for (const [n] of feast) if (!slots.has(n)) slots.set(n, []);
    const first = P.all || P.year !== now.getFullYear() ? 0 : today - 7, rows = [...slots].filter(([n]) => n >= first).sort((a, b) => a[0] - b[0]), months = Map.groupBy(rows, ([n]) => date(n).getUTCMonth());
    const row = ([n, l]) => (l.length ? l : [null]).map(s => h('button.slot' + (s ? '' : '.free') + (n === next(today, wd) ? '.next' : ''), { onclick: () => s ? edit(s) : edit(blank(n), true) }, h('span', say(n)), h('div', feast.has(n) ? h('small', feast.get(n)) : null, s ? [h('b', s.title || span(s) || 'Untitled'), h('div.quiet', [s.title && span(s), s.series].filter(Boolean).join(' · '))] : h('span.quiet', 'Free'))));
    const pickDay = h('select.field', { 'aria-label': 'Day of the week', style: 'width:auto', onchange: () => { S.set.preachDay = +pickDay.value; app.saveSet(); again(); } }, DAYS.map((d, i) => h('option', { value: i, selected: i === wd }, `${d}s`)));
    return [h('div.row', iconBtn('left', 'The year before', () => { P.year--; again(); }), h('h3.gloss', String(P.year)), iconBtn('right', 'The year after', () => { P.year++; again(); }), h('span', { style: 'flex:1' }), pickDay),
      h('div.row', h('button.btn', { onclick: () => edit(blank(next(today, wd)), true) }, 'Add one'), h('button.btn.plain', { onclick: series }, 'Plan a series')),
      first ? h('button.link', { onclick: () => { P.all = true; again(); } }, 'Show earlier weeks') : null,
      ...[...months].map(([, l]) => h('div', h('div.sub', say(l[0][0], { month: 'long' })), h('div.slots', l.map(row)))),
      list.length ? h('div.row', h('button.chip', { onclick: () => exportPlan(list) }, 'Word'), h('button.chip', { onclick: () => { const file = calendar(list.map(s => ({ id: s.id, date: s.date, summary: [s.title, span(s)].filter(Boolean).join(', ') || 'Sermon', about: [s.series, s.note].filter(Boolean).join('\n') })), 'Preaching plan'); const a = h('a', { href: URL.createObjectURL(new Blob([file], { type: 'text/calendar' })), download: `Preaching plan ${P.year}.ics` }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 9000); if (!S.ios) toast('Saved to your Downloads folder. Open it to add the plan to your calendar.'); } }, 'Calendar file')) : null,
      h('p.quiet', 'Easter and the days that depend on it follow the western churches.')];
  }

  // ---------- illustrations
  const editStory = (s, isNew) => {
    const title = h('input.field', { value: s.title, placeholder: 'Title' }), text = h('textarea.field', { rows: 7, value: s.text, placeholder: 'The story, picture or quotation' }), tags = h('input.field', { value: s.tags.join(', '), placeholder: 'Hope, waiting' }), source = h('input.field', { value: s.source || '', placeholder: 'Where it comes from' }), f = (n, e) => h('label', h('span', n), e), used = [...s.used || []], usedBox = h('div');
    const drawUsed = () => usedBox.replaceChildren(used.length ? h('p.quiet', `Used on ${used.map(n => say(n, { month: 'short', day: 'numeric', year: 'numeric' })).join('; ')}`) : '', h('button.link', { type: 'button', onclick: () => { if (!used.includes(today)) used.push(today); drawUsed(); } }, 'I used this today')); drawUsed();
    dialog(isNew ? 'Add an illustration' : 'Illustration', h('form.stack', { onsubmit: e => { e.preventDefault(); if (!text.value.trim()) return toast('Write the illustration first.'); Object.assign(s, { title: title.value.trim() || text.value.trim().split(/\s+/).slice(0, 6).join(' '), text: text.value.trim(), tags: tags.value.split(',').map(x => x.trim()).filter(Boolean), source: source.value.trim(), used, updated: Date.now() }); if (isNew) S.stories.unshift(s); app.save('stories'); $('#dialog').close(); again(); } }, f('Title', title), f('Text', text), f('Themes, with commas', tags), f('Source', source), usedBox,
      h('div.row', h('button.btn', 'Save'), S.stories.includes(s) ? h('button.link', { type: 'button', onclick: () => { const i = S.stories.indexOf(s); S.stories.splice(i, 1); app.save('stories'); $('#dialog').close(); again(); app.undo('Deleted', () => { S.stories.splice(i, 0, s); app.save('stories'); again(); }); } }, 'Delete') : null)));
  };
  async function stories() {
    const built = (await data('illustrations.json')) || [], field = h('input.field', { value: P.q, placeholder: 'A theme or a word, such as patience', 'aria-label': 'Find an illustration', oninput: () => { P.q = field.value; draw(); } }), list = h('div.stack'), all = [...S.stories.map(s => ({ ...s, own: s })), ...built.map(b => ({ title: b.n, text: b.t, tags: b.g }))], themes = [...new Set(built.flatMap(b => b.g))].sort();
    const chips = h('div.row', themes.map(t => h('button.chip', { onclick: () => { P.q = field.value = t; draw(); } }, t)));
    const draw = () => {
      const q = P.q.trim().toLowerCase(), got = q ? all.filter(s => s.tags.some(t => t.toLowerCase().startsWith(q)) || `${s.title} ${s.text}`.toLowerCase().includes(q)).sort((a, b) => b.tags.some(t => t.toLowerCase() === q) - a.tags.some(t => t.toLowerCase() === q)) : S.stories.map(s => ({ ...s, own: s }));
      chips.hidden = !!q; list.replaceChildren(...got.map(s => h('div.card', h('b', s.title), h('p', { style: 'margin:4px 0' }, s.text), h('p.quiet', [s.tags.join(', '), s.source, s.own?.used?.length ? `used ${s.own.used.length === 1 ? 'once' : `${s.own.used.length} times`}` : ''].filter(Boolean).join(' · ')), h('div.row.small', app.addButton(() => ({ t: 'guide', title: s.title, text: s.text, ...s.own ? { own: 1 } : {} })), s.own ? h('button.link', { onclick: () => editStory(s.own) }, 'Edit') : h('button.link', { onclick: () => editStory({ id: uid(), title: s.title, text: s.text, tags: s.tags, source: 'Lantern', used: [] }, true) }, 'Make it mine')))));
      if (q && !got.length) list.append(empty('Nothing fits yet. Add one of your own, or try a wider theme.'));
    };
    draw();
    return [h('div.row', { style: 'flex-wrap:nowrap' }, field, h('button.btn', { onclick: () => editStory({ id: uid(), title: '', text: '', tags: [], used: [] }, true) }, 'Add mine')), chips, list, app.source({ ai: 'The illustrations that come with Lantern are everyday pictures written by Claude. They are comparisons, not true stories. Your own are saved with your notes.' })];
  }

  // ---------- questions
  async function questions() {
    const all = (await data('questions.json')) || {}, name = app.chapterName([S.b, S.c]), got = all[S.b]?.[S.c - 1], guide = (await data('guide.json'))?.[S.b]?.c[S.c];
    if (!got) return empty('The questions are missing from Lantern’s data folder.');
    const here = guide?.[1] || [], open = ['What stands out to you, or surprises you, in this passage?', ...got, 'What will you do, or do differently, because of this passage?'];
    return [h('div', h('p.quiet', name), h('h3.gloss.big', 'Questions to discuss')), h('ol.questions', open.map(q => h('li', q))),
      h('div.row', app.addButton(() => ({ t: 'guide', title: `Questions on ${name}`, text: '', list: open })), h('button.chip', { onclick: () => app.output({ title: `Questions on ${name}`, blocks: [{ t: 'text', text: open.map((q, i) => `${i + 1}. ${q}`).join('\n\n') }] }, 'print') }, 'Print')),
      here.length ? h('div', h('div.sub', 'Take it section by section'), h('ol.outline', here.map(([a, z, t]) => h('li', h('button', { onclick: () => app.go(S.b, S.c, a) }, h('span', a === z ? `${a}` : `${a}–${z}`), t))))) : null,
      app.source({ ai: 'The questions on each chapter were written for Lantern by Claude. Open another chapter to see its questions.' })];
  }
  VIEWS.sermons = async () => [h('div.seg.fill', [['plan', 'Planner'], ['stories', 'Illustrations'], ['ask', 'Questions']].filter(([k]) => k !== 'ask' || !app.noai()).map(([k, n]) => h('button', { 'aria-pressed': String(P.tab === k), onclick: () => { P.tab = k; again(); } }, n))), ...[P.tab === 'plan' ? planner() : P.tab === 'stories' ? await stories() : await questions()].flat()];
}
