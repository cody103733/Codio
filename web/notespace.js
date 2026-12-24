// The notes page: notebooks, topics and Bible books on the left, the list of notes beside them, and the open note.
// One click from the home page and from the bar. The note itself is drawn by notePane in notebook.js.

import { HERE } from './phone.js';
import { renderText } from './editor.js';

const ROW = 86, HEAD = 34;
const VIEWS = [['all', 'All notes', 'note'], ['recent', 'Recent', 'clock'], ['pinned', 'Pinned', 'pin'], ['verse', 'On a verse', 'lib'], ['unfiled', 'Not in a notebook', 'inbox'], ['trash', 'Trash', 'trash']];
const SORTS = [['updated', 'Last changed'], ['made', 'Date made'], ['title', 'Title'], ['bible', 'Bible order']];
const NONE = { all: ['No notes yet', 'Write your first one, or bring in notes you already have.'], recent: ['Nothing recent', 'Notes you change will be listed here.'], pinned: ['Nothing pinned', 'Pin the notes you come back to often. They also stay at the top of every list.'], verse: ['No notes on a verse', 'In the Bible text, choose a verse number, then Note.'], unfiled: ['Every note has a notebook', 'Notes without one would be listed here.'], trash: ['The trash is empty', 'Notes you delete wait here for 30 days, so you can bring them back.'] };
const long = () => new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
/** Ways to begin a note: [name, about, title, text]. PLACE stands for the passage or topic at hand. */
export const STARTS = [
  ['Blank note', 'An empty page', () => '', ''],
  ['Sermon notes', 'Speaker, passage, main points', () => `Sermon notes, ${long()}`, '**Speaker:** \n**Passage:** PLACE\n\n## Main point\n\n## Outline\n\n1. \n\n## What stood out to me\n\n## What I will do\n\n- [ ] '],
  ['Passage study', 'Observe, interpret, apply', p => p ? `Study of ${p}` : 'Passage study', '**Passage:** PLACE\n\n## Observe\n\nWhat does it say? Who, where, when, and which words repeat?\n\n## Interpret\n\nWhat did it mean to the first readers?\n\n## Apply\n\nWhat does it ask of me?\n\n- [ ] '],
  ['Word study', 'One Hebrew or Greek word', () => 'Word study: ', '**Word:** \n**Found in:** PLACE\n\n## What it meant at the time\n\n## Where else it is used\n\n- \n\n## What it adds to this passage\n'],
  ['Prayer', 'Thanks, requests, answers', () => `Prayer, ${long()}`, '## Thanks\n\n- \n\n## Requests\n\n- [ ] \n\n## Answers\n\n- '],
  ['Topic study', 'Gather passages on one subject', p => p ? `Study of ${p}` : 'Topic study', '**Question:** \n\n## Passages\n\n- PLACE\n\n## What they say together\n\n## What I still want to know\n'],
];

export default function notespace(app) {
  const { h, $, $$, S, T, icon, iconBtn, toast, N } = app, page = $('#notespace'), desk = $('#desk'), button = $('#notesbtn');
  const V = { view: 'all', folder: '', topic: '', book: 0, chapter: 0, q: '', sort: 'updated', note: '', picked: new Set(), picking: false, folds: {} };
  let open = false, ready = false, mode = '', level = 'list', pane = null, draft = null, items = [], notes = [], tops = [], height = 0, last = -1, stale = true;
  const count = n => n.toLocaleString('en-US'), many = (n, one, more = one + 's') => `${count(n)} ${n === 1 ? one : more}`, folder = id => S.folders.find(f => f.id === id), topic = id => S.topics.find(t => t.id === id);

  // ---------- the frame
  const side = h('nav.ns-side', { 'aria-label': 'Notebooks and topics' }), shade = h('div.ns-shade', { onclick: () => drawer(false) }), listHead = h('header.ns-top'), bulk = h('div.ns-bulk', { hidden: true }), rows = h('div.ns-rows'), info = h('div.ns-none', { hidden: true });
  const scroller = h('div.ns-scroll', { tabIndex: 0, role: 'listbox', 'aria-label': 'Notes', 'aria-multiselectable': 'true' }, rows, info), sort = h('button.link.ns-sort', { 'aria-haspopup': 'menu', onclick: () => sortMenu() }), said = h('span.quiet', { role: 'status' });
  const q = h('input', { type: 'search', placeholder: 'Search notes', 'aria-label': 'Search notes', autocomplete: 'off', spellcheck: false, oninput: () => { V.q = q.value; V.picked.clear(); if (V.q) V.sorted = ''; fresh(true); }, onfocus: () => hint(true), onblur: () => hint(false), onkeydown: e => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); if (q.value) { q.value = V.q = ''; fresh(true); } else scroller.focus(); } if (e.key === 'ArrowDown' || e.key === 'Enter') { e.preventDefault(); const i = items.findIndex(x => x.note); if (i >= 0) { if (e.key === 'Enter') pick(items[i].note); else show(items[i].note.id, true); scroller.focus(); } } } });
  const tips = h('p.quiet.ns-tips', { hidden: true }, 'Try words, a passage such as Romans 8, an “exact phrase”, or -word to leave a word out.'), hint = on => { tips.hidden = !on || !!V.q; };
  const list = h('section.ns-list', { 'aria-label': 'Notes' }, listHead, h('label.ns-find', icon('search'), q), tips, bulk, h('div.ns-bar', said, sort), scroller), note = h('section.ns-note', { 'aria-label': 'The open note' });
  page.append(side, shade, list, note);

  const setLevel = l => { level = l; page.dataset.level = l; };
  const drawer = on => { page.classList.toggle('drawer', on); if (on) $('button', side)?.focus({ preventScroll: true }); };
  const layout = () => { const w = page.clientWidth, m = w >= 1080 ? 'wide' : w >= 700 ? 'mid' : 'one'; if (!w || m === mode) return; mode = m; page.dataset.mode = m; drawer(false); head(); if (pane || draft || V.note) noteHead(); };
  new ResizeObserver(() => { if (open) { layout(); paint(); } }).observe(page);

  app.notesOpen = () => open;
  const close = () => { if (!open) return; pane?.flush(); open = false; page.hidden = true; desk.classList.remove('innotes'); document.body.classList.remove('noteson'); button.setAttribute('aria-pressed', 'false'); app.shutPopup(); shutNote(); remember(); app.refresh('notes'); app.paintTags(); };
  const remember = () => { S.set.notes = { view: V.view, folder: V.folder, topic: V.topic, book: V.book, chapter: V.chapter, sort: V.sort, note: V.note, folds: V.folds }; app.saveSet(); };
  const home = app.home; app.home = on => { close(); home(on); };
  /** Opens the notes page. Any of view, folder, topic, book, chapter and q choose the list; note opens one. */
  app.openNotes = (to = {}) => {
    if (!ready) { ready = true; const { note, ...old } = S.set.notes || {}; Object.assign(V, old); V.note = N.get(note) ? note : ''; if (V.folder && !folder(V.folder) || V.topic && !topic(V.topic)) choose({}); }
    const was = open; app.shutPopup();
    if (!open) { app.shutPanelNote(); home(false); app.markVerse(); open = true; page.hidden = false; desk.classList.add('innotes'); document.body.classList.add('noteson'); button.setAttribute('aria-pressed', 'true'); layout(); setLevel('list'); }
    if (['view', 'folder', 'topic', 'book', 'q'].some(k => to[k] !== undefined)) { choose(to); V.q = q.value = to.q || ''; setLevel('list'); }
    if (to.draft) { fresh(true); start(to.draft); }
    else if (to.note) { fresh(true); let n = N.get(to.note); if (!n && /^v\d+$/.test(to.note)) n = N.verseNote(+to.note.slice(1)); if (n && !n.gone && !notes.includes(n) && N.get(n.id)) { choose({}); V.q = q.value = ''; fresh(true); } if (n) start(n, to.write); }
    else { fresh(!was); if (!was && mode !== 'one' && V.note && !pane) show(V.note); else if (!pane && !V.note) blank(); }
    if (!to.note && !to.draft && mode !== 'one' && !was) scroller.focus({ preventScroll: true });
  };
  button.onclick = () => open ? leave() : app.openNotes();
  const leave = () => close();
  const choose = to => { Object.assign(V, { view: to.view || 'all', folder: to.folder || '', topic: to.topic || '', book: to.book || 0, chapter: to.chapter || 0 }); V.picked.clear(); V.picking = false; if (to.book) V.sort = 'bible'; else if (V.sort === 'bible' && !to.keep) V.sort = 'updated'; };
  const goto = to => { choose(to); q.value = V.q = ''; drawer(false); setLevel('list'); fresh(true); remember(); scroller.scrollTop = 0; };

  // ---------- the side: views, notebooks, topics, Bible books
  const isOn = x => x.folder ? V.folder === x.folder : x.topic ? V.topic === x.topic : x.book ? V.book === x.book && (V.chapter || 0) === (x.chapter || 0) : !V.folder && !V.topic && !V.book && V.view === x.view;
  const sideRow = (to, name, ic, n, more) => h('div.srow', { 'data-to': JSON.stringify(to) }, h('button.sgo', { 'aria-current': isOn(to) ? 'true' : null, onclick: () => goto(to) }, icon(ic), h('span', name), n === undefined || n === '' ? null : h('i', count(n))), more);
  const fold = (key, name, add, kids) => { const on = !V.folds[key]; return h('section', h('div.shead', h('button', { 'aria-expanded': String(on), onclick: () => { V.folds[key] = on ? 1 : 0; remember(); drawSide(); } }, icon(on ? 'down' : 'right'), name), add), on ? kids() : null); };
  function drawSide() {
    const c = N.counts(), top = side.scrollTop, tree = app.allFolders(), shutUnder = [];
    const nb = () => {
      const out = []; for (const { folder: f, kids, depth } of tree) {
        while (shutUnder.length && shutUnder.at(-1) >= depth) shutUnder.pop(); if (shutUnder.length) continue;
        const has = !!(kids?.length), shut = !!V.folds['f' + f.id]; if (has && shut) shutUnder.push(depth);
        const r = sideRow({ folder: f.id }, f.name, 'folder', c.folders.get(f.id) || 0, iconBtn('dots', `More for ${f.name}`, e => folderMenu(e.currentTarget, f)));
        r.style.setProperty('--d', depth); r.draggable = true; r.dataset.folder = f.id; if (has) r.prepend(h('button.twist', { 'aria-label': shut ? `Open ${f.name}` : `Close ${f.name}`, 'aria-expanded': String(!shut), onclick: () => { V.folds['f' + f.id] = shut ? 0 : 1; remember(); drawSide(); } }, icon(shut ? 'right' : 'down')));
        out.push(r);
      }
      return out.length ? out : h('p.quiet.shint', 'Notebooks keep notes together, such as one for each class, book or year.');
    };
    const tp = () => {
      const l = [...S.topics].sort((a, b) => a.name.localeCompare(b.name)), cutAt = V.folds.alltopics || l.length <= 14 ? l.length : 12, some = l.filter((t, i) => i < cutAt || t.id === V.topic);
      return l.length ? [some.map(t => sideRow({ topic: t.id }, t.name, 'tag', c.topics.get(t.id) || 0, iconBtn('dots', `More for ${t.name}`, e => topicMenu(e.currentTarget, t)))), l.length > 14 ? h('button.link.smore', { onclick: () => { V.folds.alltopics = V.folds.alltopics ? 0 : 1; drawSide(); } }, V.folds.alltopics ? 'Show fewer' : `Show all ${count(l.length)}`) : null] : h('p.quiet.shint', 'Type # in a note to give it a topic, such as #Grace.');
    };
    const bk = () => { const l = S.books.filter(b => c.books.get(b.n)); return l.length ? l.map(b => [sideRow({ book: b.n }, b.name, 'lib', c.books.get(b.n)), V.book === b.n && b.ch > 1 ? h('div.schaps', [...N.chapters(b.n)].sort((x, y) => x[0] - y[0]).map(([n, k]) => h('button', { 'aria-current': V.chapter === n ? 'true' : null, title: `${T.refName({ b: b.n, c: n, v: 0 })}: ${many(k, 'note')}`, onclick: () => goto({ book: b.n, chapter: V.chapter === n ? 0 : n }) }, n))) : null]) : h('p.quiet.shint', 'Notes that name a passage are sorted by Bible book here.'); };
    side.replaceChildren(h('header.ns-top', mode === 'one' ? [iconBtn('home', 'Home', () => app.home(true)), h('h2', 'Notes'), h('button.link', { onclick: leave }, 'Bible')] : [h('h2', 'Notes'), mode === 'mid' ? iconBtn('close', 'Close this list', () => drawer(false)) : null]),
      h('div.sbody', h('section', VIEWS.map(([k, name, ic]) => sideRow({ view: k }, name, ic, k === 'recent' ? '' : c[k] || (k === 'all' ? 0 : ''), null))),
        fold('notebooks', 'Notebooks', iconBtn('plus', 'New notebook', e => nameBox(e.currentTarget, 'New notebook', '', v => { const f = N.addFolder(v, ''); V.folds.notebooks = 0; goto({ folder: f.id }); })), nb),
        fold('topics', 'Topics', iconBtn('plus', 'New topic', e => nameBox(e.currentTarget, 'New topic', '', v => { const t = app.newTopic(v); V.folds.topics = 0; goto({ topic: t.id }); })), tp),
        fold('bible', 'Bible books', null, bk),
        h('section.sfoot', h('button.sgo', { onclick: () => app.openHighlights() }, icon('pen'), h('span', 'Highlighted verses')), h('button.sgo', { onclick: e => importMenu(e.currentTarget) }, icon('import'), h('span', 'Bring in notes')), h('button.sgo', { onclick: () => app.backupDialog() }, icon('download'), h('span', 'Back up')))));
    side.scrollTop = top; const b = $('.sbody', side); if (b && drawSide.at) b.scrollTop = drawSide.at; b?.addEventListener('scroll', () => { drawSide.at = b.scrollTop; }, { passive: true });
  }
  /** A small field for a name, beside what was clicked. */
  function nameBox(anchor, label, value, take) {
    const f = h('input.field', { value, 'aria-label': label, placeholder: label, autocomplete: 'off' });
    app.popup(anchor, label, h('form.namebox', { onsubmit: e => { e.preventDefault(); const v = f.value.trim(); app.shutPopup(); if (v) take(v); } }, f, h('button.btn', 'Save')), { cls: 'picker' }); f.select();
  }
  const rename = (id, was, take) => { // in place of its name in the list, or beside the title when the list is not on the screen
    const r = $(`.srow[data-to='${JSON.stringify(id)}'] .sgo span`, side); if (!r?.offsetParent) return nameBox($('h2', listHead) || listHead, 'Name', was, take);
    const f = h('input.field.inplace', { value: was, 'aria-label': 'Name' }); let done = false; const end = ok => { if (done) return; done = true; const v = f.value.trim(); if (ok && v && v !== was) take(v); drawSide(); };
    f.onblur = () => end(true); f.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') end(true); if (e.key === 'Escape') { e.preventDefault(); end(false); } }; r.closest('.sgo').replaceWith(f); f.focus(); f.select();
  };
  const folderMenu = (a, f) => app.menu(a, f.name, [
    { name: 'New note here', icon: 'plus', act: () => { goto({ folder: f.id }); begin(STARTS[0]); } }, { name: 'New notebook inside', icon: 'folder', act: () => nameBox(a.isConnected ? a : side, 'New notebook', '', v => { V.folds['f' + f.id] = 0; goto({ folder: N.addFolder(v, f.id).id }); }) }, null,
    { name: 'Rename', icon: 'pen', act: () => rename({ folder: f.id }, f.name, v => { N.renameFolder(f.id, v); fresh(); }) },
    { name: 'Move into another notebook', icon: 'restore', act: () => app.pickFolder(a.isConnected ? a : listHead, f.up || '', id => { if (N.moveFolder(f.id, id) === false) toast('A notebook cannot go inside itself.'); fresh(); }, { none: 'Not inside another', skip: f.id }) },
    { name: 'Export these notes', icon: 'download', act: () => save(N.query({ folder: f.id }), f.name) }, null,
    { name: 'Delete the notebook', extra: 'Its notes are kept', icon: 'trash', bad: true, act: () => { const back = N.removeFolder(f.id), was = V.folder === f.id; if (was) goto(f.up ? { folder: f.up } : {}); fresh(); app.undo(`Deleted the notebook “${f.name}”. Its notes were kept.`, () => { back(); fresh(); }); } }]);
  const topicMenu = (a, t) => app.menu(a, t.name, [
    { name: 'New note on this topic', icon: 'plus', act: () => { goto({ topic: t.id }); begin(STARTS[0]); } }, { name: `Passages on this topic (${t.items.length})`, icon: 'lib', act: () => { app.home(false); app.openTopic(t.id); } },
    { name: 'Rename', icon: 'pen', act: () => rename({ topic: t.id }, t.name, v => { t.name = v; app.save('topics'); fresh(); pane?.redraw(); }) }, { name: 'Export these notes', icon: 'download', act: () => save(N.query({ topic: t.id }), t.name) }, null,
    { name: 'Delete the topic', extra: 'Its notes are kept', icon: 'trash', bad: true, act: () => { const i = S.topics.indexOf(t); S.topics.splice(i, 1); app.save('topics'); if (V.topic === t.id) goto({}); fresh(); app.undo(`Deleted the topic “${t.name}”. Its notes were kept.`, () => { S.topics.splice(i, 0, t); app.save('topics'); fresh(); }); } }]);

  // ---------- the list
  const NAMES = Object.fromEntries(VIEWS.map(([k, n]) => [k, n]));
  const named = () => V.folder ? folder(V.folder)?.name || 'Notebook' : V.topic ? topic(V.topic)?.name || 'Topic' : V.book ? V.chapter ? app.chapterName([V.book, V.chapter]) : S.books[V.book - 1].name : NAMES[V.view];
  function head() {
    const f = V.folder && folder(V.folder), t = V.topic && topic(V.topic), up = f?.up ? N.path(f.up).join(' › ') : '', trash = V.view === 'trash' && !f && !t && !V.book;
    listHead.replaceChildren(...[mode === 'one' ? h('button.link.sback', { onclick: () => { setLevel('side'); drawSide(); } }, icon('left'), 'Notebooks') : mode === 'mid' ? iconBtn('menu', 'Notebooks and topics', () => drawer(true)) : null, h('div.nstitle', up && mode !== 'one' ? h('small', up) : null, h('h2', { ondblclick: () => f ? rename({ folder: f.id }, f.name, v => { N.renameFolder(f.id, v); fresh(); }) : null }, named())),
      f || t ? iconBtn('dots', `More for ${named()}`, e => f ? folderMenu(e.currentTarget, f) : topicMenu(e.currentTarget, t)) : null,
      trash ? notes.length ? h('button.btn.plain', { onclick: empty }, 'Empty') : null : h('div.newnote', h('button.btn', { title: 'New note (Alt+Shift+N)', onclick: () => begin(STARTS[0]) }, icon('plus'), 'New'), h('button.btn', { title: 'Start from a page with headings', 'aria-label': 'Start from a page with headings', 'aria-haspopup': 'menu', onclick: e => startMenu(e.currentTarget) }, icon('down')))].filter(Boolean));
  }
  /** The passage a note is filed under in the list in view. */
  const place = n => { const l = N.passages(n); if (!V.book) return l[0]; const low = V.book * 1e6 + V.chapter * 1000, high = low + (V.chapter ? 999 : 999999); return l.filter(p => p.z >= low && p.a <= high).sort((x, y) => x.a - y.a)[0] || l[0]; };
  const age = t => { const d = new Date(t), now = new Date(), days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 864e5); return days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : days < 7 ? 'Earlier this week' : days < 30 ? 'Earlier this month' : d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }); };
  /** Runs the search again and draws the parts that show it. */
  function fresh(all) {
    if (!open) return; stale = false; if (V.folder && !folder(V.folder) || V.topic && !topic(V.topic)) choose({});
    const s = V.q.trim(), plain = !V.folder && !V.topic && !V.book && (V.view === 'trash' || V.view === 'recent'), by = s && !V.sorted || plain ? undefined : V.sort; notes = N.query({ view: V.view, folder: V.folder || undefined, topic: V.topic || undefined, book: V.book || undefined, chapter: V.chapter || undefined, q: s, sort: by });
    const trash = V.view === 'trash'; items = []; let was = null; const put = (n, name) => { if (name && name !== was) { items.push({ head: name }); was = name; } items.push({ note: n }); };
    sort.hidden = plain && !s; if (s && by === undefined) for (const n of notes) put(n);
    else if (by === 'bible') for (const n of notes) { const p = place(n), u = p && T.unvid(p.a); put(n, !u ? 'Without a passage' : V.chapter ? null : V.book ? T.refName({ b: u.b, c: u.c, v: 0 }) : S.books[u.b - 1].name); }
    else { const pins = trash || V.view === 'pinned' || V.view === 'recent' ? [] : notes.filter(n => n.pin); for (const n of pins) put(n, 'Pinned'); for (const n of notes) if (!pins.length || !n.pin) put(n, trash ? null : by === 'title' ? pins.length ? 'All' : null : age(by === 'made' ? n.made : n.updated)); }
    tops = []; height = 0; for (const x of items) { tops.push(height); height += x.head ? HEAD : ROW; }
    rows.style.height = height + 'px'; if (all && !V.keep) scroller.scrollTop = 0;
    for (const id of V.picked) if (!notes.some(n => n.id === id)) V.picked.delete(id);
    const none = !items.length, [a, b] = s ? ['No notes match', 'Try fewer words, or search all notes.'] : V.folder ? ['This notebook is empty', 'Write a note here, or drag notes onto its name.'] : V.topic ? ['No notes on this topic', 'Type # in a note to give it this topic.'] : V.book ? ['No notes here', 'Notes that name this passage will be listed here.'] : NONE[V.view];
    info.hidden = !none; if (none) info.replaceChildren(h('b', a), h('p.quiet', b), s && !(V.view === 'all' && !V.folder && !V.topic && !V.book) ? h('button.btn.plain', { onclick: () => { choose({}); fresh(true); } }, 'Search all notes') : !s && V.view === 'all' && !V.folder && !V.topic && !V.book ? h('button.btn.plain', { onclick: e => importMenu(e.currentTarget) }, 'Bring in notes') : null);
    said.textContent = s ? `${count(notes.length)} found in ${named()}` : many(notes.length, 'note'); sort.replaceChildren(s && !V.sorted ? 'Best match' : SORTS.find(x => x[0] === V.sort)[1], icon('down'));
    head(); drawBulk(); drawSide(); paint(true);
  }
  const made = new Map(); let sig = '';
  const find = y => { let a = 0, z = tops.length - 1; while (a < z) { const m = (a + z + 1) >> 1; if (tops[m] <= y) a = m; else z = m - 1; } return a; };
  /** Draws only the rows that can be seen. */
  function paint(all) {
    if (!open || page.hidden) return; if (all) { made.clear(); }
    const y = scroller.scrollTop, H = scroller.clientHeight || 600, from = Math.max(0, find(y) - 6), to = items.length ? Math.min(items.length - 1, find(y + H) + 6) : -1, keep = new Set(), key = `${from}-${to}`;
    if (!all && key === sig) return; sig = key;
    for (let i = from; i <= to; i++) { keep.add(i); if (!made.has(i)) { const e = items[i].head ? h('div.nhead', { role: 'presentation' }, items[i].head) : noteRow(items[i].note, i); e.style.top = tops[i] + 'px'; made.set(i, e); } }
    for (const i of made.keys()) if (!keep.has(i)) made.delete(i);
    const el = [...made.entries()].sort((a, b) => a[0] - b[0]).map(x => x[1]); if (all) rows.replaceChildren(...el); else { const now = new Set(el); for (const c of [...rows.children]) if (!now.has(c)) c.remove(); for (const e of el) if (!e.isConnected) rows.append(e); }
    const on = $('.nrow[aria-selected=true]', rows); if (on) scroller.setAttribute('aria-activedescendant', on.id); else scroller.removeAttribute('aria-activedescendant');
  }
  scroller.addEventListener('scroll', () => { paint(); }, { passive: true });
  const marked = ({ text, marks }) => { const out = []; let at = 0; for (const [a, z] of marks || []) { if (a < at) continue; out.push(text.slice(at, a), h('mark', text.slice(a, z))); at = z; } out.push(text.slice(at)); return out; };
  const inTitle = t => marked({ text: t, marks: N.marks(t, V.q) });
  function noteRow(n, i) {
    const s = V.q.trim(), p = place(n), more = N.passages(n).length - 1, f = !V.folder && n.folder && folder(n.folder), sel = V.picked.has(n.id), text = s ? N.hits(n, V.q, 150) : { text: N.snippet(n, 150) };
    return h('div.nrow' + (V.picking || V.picked.size ? '.picking' : ''), { role: 'option', id: 'nr-' + n.id, 'data-id': n.id, 'data-i': i, draggable: V.view !== 'trash', 'aria-selected': String(V.picked.size ? sel : V.note === n.id) },
      h('span.ncheck', h('input', { type: 'checkbox', checked: sel, tabIndex: -1, 'aria-label': `Choose ${N.title(n)}` })),
      h('b', s ? inTitle(N.title(n)) : N.title(n)), h('time', n.pin ? icon('pin') : null, app.noteDay(V.view === 'trash' ? n.gone : V.sort === 'made' ? n.made : n.updated)), h('p', marked(text)), h('small', p ? h('em', app.spanName(p.a, p.z), more > 0 ? ` +${more}` : '') : null, f ? h('span', icon('folder'), f.name) : null));
  }
  const pick = n => { V.picked.clear(); setLevel('note'); show(n.id); paint(true); drawBulk(); };
  const toggle = (id, on = !V.picked.has(id)) => { if (on) V.picked.add(id); else V.picked.delete(id); };
  rows.addEventListener('click', e => {
    const r = e.target.closest('.nrow'); if (!r) return; const i = +r.dataset.i, n = items[i]?.note; if (!n) return; const box = e.target.closest('.ncheck');
    if (e.shiftKey && last >= 0) { const [a, z] = [Math.min(last, i), Math.max(last, i)]; for (let k = a; k <= z; k++) if (items[k]?.note) V.picked.add(items[k].note.id); }
    else if (box || e.ctrlKey || e.metaKey || V.picking) toggle(n.id); else { last = i; return pick(n); }
    last = i; paint(true); drawBulk();
  });
  rows.addEventListener('pointerdown', e => { if (e.shiftKey) e.preventDefault(); });
  rows.addEventListener('contextmenu', e => { const r = e.target.closest('.nrow'); if (!r || app.touch) return; e.preventDefault(); const n = N.get(r.dataset.id); if (n) noteMenu({ getBoundingClientRect: () => ({ left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY }) }, n); });
  scroller.addEventListener('keydown', e => {
    if (e.target !== scroller) return; const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8, Home: -1e9, End: 1e9 }[e.key];
    if (step) { e.preventDefault(); if (!notes.length) return; const only = items.map((x, i) => x.note ? i : -1).filter(i => i >= 0), now = only.findIndex(i => items[i].note.id === V.note), to = only[Math.max(0, Math.min(only.length - 1, now < 0 ? 0 : now + step))], n = items[to].note; if (e.shiftKey) { if (V.note) V.picked.add(V.note); V.picked.add(n.id); } show(n.id, true); into(to); paint(true); drawBulk(); }
    else if (e.key === 'Enter') { e.preventDefault(); if (V.note) { setLevel('note'); pane?.focus(); } }
    else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); const l = V.picked.size ? [...V.picked] : V.note ? [V.note] : []; if (l.length) V.view === 'trash' ? forever(l) : trash(l); }
    else if (e.key === ' ' && V.note) { e.preventDefault(); toggle(V.note); paint(true); drawBulk(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); all(); }
    else if (e.key === 'Escape' && (V.picked.size || V.picking)) { e.preventDefault(); e.stopPropagation(); unpick(); }
  });
  const into = i => { const a = tops[i] - HEAD, z = tops[i] + ROW, y = scroller.scrollTop, H = scroller.clientHeight; if (a < y) scroller.scrollTop = Math.max(0, a); else if (z > y + H) scroller.scrollTop = z - H; };
  const all = () => { for (const n of notes) V.picked.add(n.id); paint(true); drawBulk(); }, unpick = () => { V.picked.clear(); V.picking = false; paint(true); drawBulk(); };
  const sortMenu = () => app.menu(sort, 'Order', [...(V.q.trim() ? [{ name: 'Best match', on: !V.sorted, act: () => { V.sorted = ''; fresh(true); } }] : []), ...SORTS.map(([k, name]) => ({ name, on: V.sort === k && (!V.q.trim() || !!V.sorted), act: () => { V.sort = k; V.sorted = V.q.trim() ? k : ''; fresh(true); remember(); } })), null, { name: 'Choose several notes', icon: 'check', act: () => { V.picking = true; paint(true); drawBulk(); } }]);

  // ---------- several notes at once
  function drawBulk() {
    const l = [...V.picked], n = l.length; bulk.hidden = !n && !V.picking; if (bulk.hidden) return; const gone = V.view === 'trash';
    const b = (ic, name, act, bad) => h('button.icon' + (bad ? '.bad' : ''), { title: name, 'aria-label': name, disabled: !n, onclick: act }, icon(ic));
    bulk.replaceChildren(h('label.check', h('input', { type: 'checkbox', checked: n > 0 && n === notes.length, onchange: e => e.target.checked ? all() : (V.picked.clear(), paint(true), drawBulk()) }), n ? `${count(n)} chosen` : 'Choose all'),
      ...(gone ? [b('restore', 'Put back', () => putBack(l)), b('trash', 'Delete forever', () => forever(l), true)] : [
        b('folder', 'Move to a notebook', e => app.pickFolder(e.currentTarget, null, id => { N.move(l, id); unpick(); fresh(); toast(id ? `Moved ${many(n, 'note')} to ${folder(id).name}` : `Took ${many(n, 'note')} out of their notebooks`); })),
        b('tag', 'Add a topic or link', () => tagMany(l)), b('pin', 'Pin or unpin', () => { const on = !l.every(id => N.get(id)?.pin); N.pin(l, on); unpick(); fresh(); }), b('download', 'Export', () => save(l.map(id => N.get(id)).filter(Boolean), 'Chosen notes')), b('trash', 'Move to the trash', () => trash(l), true)]),
      iconBtn('close', 'Done choosing', unpick));
  }
  function tagMany(l) {
    const box = h('div.row'), draw = () => box.replaceChildren(...[...new Map(l.flatMap(id => N.get(id)?.tags || []).map(t => [JSON.stringify([t.k, t.id, t.a, t.z, t.part]), t])).values()].slice(0, 30).map(t => { const g = app.tagTarget(t); return g && h('span.tagchip', h('button', icon(app.tagIcon(t)), h('span', g.name)), iconBtn('close', `Take ${g.name} off these notes`, () => { N.dropTag(l, t); draw(); fresh(); })); }).filter(Boolean));
    draw(); app.dialog(`Topics and links for ${many(l.length, 'note')}`, h('p.quiet', 'What you add here goes on every note you chose.'), app.tagField(t => { N.addTag(l, t); draw(); fresh(); }), h('div', h('div.sub', 'On these notes now'), box), h('div.row', { style: 'min-height:170px;align-items:end' }, h('button.btn', { onclick: () => { $('#dialog').close(); unpick(); } }, 'Done')));
  }
  function trash(l) {
    l = l.filter(id => N.get(id)); if (!l.length) return; const at = items.findIndex(x => x.note?.id === l[0]), one = N.title(N.get(l[0])), mine = l.includes(V.note); if (mine) shutNote(); N.trash(l); V.picked.clear(); V.picking = false; if (mine) V.note = ''; fresh();
    if (mine) { const n = mode === 'one' ? null : items.slice(Math.max(0, at)).find(x => x.note)?.note || notes.at(-1); if (n) show(n.id); else { setLevel('list'); blank(); } paint(true); }
    app.undo(l.length === 1 ? `Moved “${one.length > 40 ? one.slice(0, 38) + '…' : one}” to the trash` : `Moved ${many(l.length, 'note')} to the trash`, () => { N.restore(l); fresh(); if (mine) { show(l[0]); paint(true); } });
  }
  const putBack = l => { N.restore(l); shutNote(); V.note = ''; V.picked.clear(); fresh(); blank(); toast(l.length === 1 ? 'Put back' : `Put back ${many(l.length, 'note')}`); };
  const sure = (title, text, yes, act) => app.dialog(title, h('p', text), h('div.row', h('button.btn', { onclick: () => { $('#dialog').close(); act(); } }, yes), h('button.btn.plain', { onclick: () => $('#dialog').close() }, 'Keep them')));
  const forever = l => sure('Delete forever?', `${l.length === 1 ? 'This note' : `These ${count(l.length)} notes`} cannot be brought back from the trash after this.`, 'Delete forever', () => { shutNote(); N.erase(l); V.note = ''; V.picked.clear(); fresh(); blank(); });
  const empty = () => sure('Empty the trash?', `${many(notes.length, 'note')} will be deleted forever.`, 'Empty the trash', () => { shutNote(); N.emptyTrash(); V.note = ''; fresh(true); blank(); });

  // ---------- dragging notes and notebooks onto a notebook
  let drag = null;
  page.addEventListener('dragstart', e => { const n = e.target.closest?.('.nrow'), f = e.target.closest?.('.srow[data-folder]'); if (!n && !f) return; drag = n ? { notes: V.picked.has(n.dataset.id) ? [...V.picked] : [n.dataset.id] } : { folder: f.dataset.folder }; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', n ? N.title(N.get(n.dataset.id)) : folder(drag.folder).name); if (drag.notes?.length > 1) { const g = h('div.dragged', many(drag.notes.length, 'note')); document.body.append(g); e.dataTransfer.setDragImage(g, 10, 10); setTimeout(() => g.remove()); } });
  page.addEventListener('dragend', () => { drag = null; for (const x of $$('.srow.over', side)) x.classList.remove('over'); });
  const spot = e => { const r = drag && e.target.closest?.('.srow'); if (!r) return null; const to = JSON.parse(r.dataset.to); return to.folder && to.folder !== drag.folder || drag.notes && (to.topic || ['unfiled', 'pinned', 'trash'].includes(to.view)) || drag.folder && to.view === 'all' ? [r, to] : null; };
  side.addEventListener('dragover', e => { const x = spot(e); for (const r of $$('.srow.over', side)) if (r !== x?.[0]) r.classList.remove('over'); if (x) { e.preventDefault(); x[0].classList.add('over'); } });
  side.addEventListener('drop', e => {
    const x = spot(e); if (!x) return; e.preventDefault(); const to = x[1], l = drag.notes, f = drag.folder; drag = null;
    if (f) { if (N.moveFolder(f, to.folder || '') === false) toast('A notebook cannot go inside itself.'); } else if (to.folder) { N.move(l, to.folder); toast(`Moved ${many(l.length, 'note')} to ${folder(to.folder).name}`); } else if (to.topic) N.addTag(l, { k: 'topic', id: to.topic }); else if (to.view === 'pinned') N.pin(l, true); else if (to.view === 'unfiled') N.move(l, ''); else return trash(l);
    V.picked.clear(); fresh(); pane?.redraw();
  });

  // ---------- the open note
  const shutNote = () => { pane?.destroy(); pane = null; draft = null; };
  function blank() { shutNote(); note.replaceChildren(h('div.ns-blank', icon('note'), h('b', S.notes.length ? 'Choose a note, or begin a new one' : 'Your notes live here'), S.notes.length ? null : h('p.quiet', `Write about any passage, keep notes in notebooks, and find them again by word, topic or verse. Everything stays on ${HERE()}.`), h('div.starts', STARTS.map(s => h('button', { onclick: () => begin(s) }, h('b', s[0]), h('span', s[1])))))); }
  /** Puts a note on the screen. quick leaves the keyboard in the list. */
  function show(id, quick) {
    if (pane?.note.id === id) return; const n = N.get(id); if (!n) return blank(); shutNote(); V.note = id; if (n.gone) gone(n); else put(n); if (!quick) remember(); if (quick) for (const e of $$('.nrow', rows)) e.setAttribute('aria-selected', String(V.picked.size ? V.picked.has(e.dataset.id) : e.dataset.id === id));
  }
  function put(n) { pane = app.notePane(n, { page: true }); note.replaceChildren(h('header.ns-top'), h('div.ns-page', pane.el)); noteHead(); }
  function noteHead() {
    const n = pane?.note, top = $('.ns-top', note); if (!n || !top) return; const p = place(n);
    top.replaceChildren(...[mode === 'one' ? h('button.link.sback', { onclick: () => { pane.flush(); setLevel('list'); fresh(); } }, icon('left'), named()) : null, h('span', { style: 'flex:1' }),
      iconBtn('pin', n.pin ? 'Unpin' : 'Pin to the top', e => { if (!N.get(n.id)) return; N.pin([n.id], !n.pin); fresh(); noteHead(); }, { 'aria-pressed': String(!!n.pin) }),
      h('button.text.beside', { title: 'Open this note beside the Bible text', 'aria-label': 'Open beside the Bible', onclick: () => beside(n) }, icon('split'), mode === 'one' ? 'Bible' : p ? `Open with ${T.refName({ ...T.unvid(p.a), v: 0 })}` : 'Open with the Bible'), iconBtn('dots', 'More', e => noteMenu(e.currentTarget, n))].filter(Boolean));
  }
  function gone(n) { note.replaceChildren(h('header.ns-top', mode === 'one' ? h('button.link.sback', { onclick: () => setLevel('list') }, icon('left'), 'Trash') : null, h('span', { style: 'flex:1' }), h('button.btn', { onclick: () => putBack([n.id]) }, 'Put back'), h('button.btn.plain', { onclick: () => forever([n.id]) }, 'Delete forever')), h('div.ns-page', h('div.notepane.page', h('p.quiet', `Deleted ${app.noteDay(n.gone)}. The trash empties itself after 30 days.`), h('h2.gonetitle', N.title(n)), h('div.prose.read', { onclick: e => { const a = e.target.closest('a'), href = a?.getAttribute('href') || '', t = a && app.tagOf(href); if (a && !/^https?:/.test(href)) { e.preventDefault(); if (t) app.tagTarget(t)?.open(); } } }, renderText(n.text || ''))))); }
  function beside(n) { pane?.flush(); const p = place(n), v = p && T.unvid(p.a); if (N.get(n.id)) V.note = n.id; close(); app.panelNote(n.id); if (v) app.go(v.b, v.c, p.z - p.a > 0 && v.v === 1 && app.spanName(p.a, p.z) === app.chapterName([v.b, v.c]) ? 0 : v.v, p.z > p.a && v.v > 1 ? p.z % 1000 : 0); }
  /** Opens a note to write in, stored already or still empty. */
  function start(n, write = true) { shutNote(); V.picked.clear(); V.note = N.get(n.id) ? n.id : ''; draft = V.note ? null : n; put(n); setLevel('note'); paint(true); drawBulk(); const i = items.findIndex(x => x.note === n); if (i >= 0) into(i); if (write) setTimeout(() => pane?.focus(!!n.text && !n.title), 30); }
  /** A new note that belongs where the reader is: the notebook, topic or chapter in view. */
  function begin([, , title, text]) {
    drawer(false); const p = V.book ? named() : '', t = V.topic && topic(V.topic), tags = []; if (t) tags.push({ k: 'topic', id: t.id });
    if (V.book && V.chapter) tags.push({ k: 'verse', a: T.vid(V.book, V.chapter, 1), z: T.vid(V.book, V.chapter, S.books[V.book - 1].v[V.chapter - 1]) });
    const n = N.make({ title: title(p || t?.name || ''), text: text.replace('- PLACE', p ? `- ${p}` : '- ').replace('PLACE', p), tags, ...(V.folder ? { folder: V.folder } : {}) }); if (V.view === 'trash') goto({}); if (n.title || n.text) { N.touch(n); fresh(); }
    start(n);
  }
  const startMenu = a => app.menu(a, 'New note', STARTS.map(s => ({ name: s[0], extra: s[1], icon: s === STARTS[0] ? 'note' : 'study', act: () => begin(s) })));
  const noteMenu = (a, n) => { if (n.gone) return app.menu(a, 'Note', [{ name: 'Put back', icon: 'restore', act: () => putBack([n.id]) }, { name: 'Delete forever', icon: 'trash', bad: true, act: () => forever([n.id]) }]); const kept = !!N.get(n.id); return app.menu(a, 'Note', [
    { name: n.pin ? 'Unpin' : 'Pin to the top', icon: 'pin', off: !kept, act: () => { N.pin([n.id], !n.pin); fresh(); noteHead(); } }, { name: 'Move to a notebook', icon: 'folder', act: () => { const at = pane?.note === n ? pane.nbook : $(`#nr-${CSS.escape(n.id)}`) || listHead; app.pickFolder(at, n.folder || '', id => { if (kept) N.move([n.id], id); else n.folder = id; pane?.redraw(); fresh(); }); } },
    { name: 'Open with the Bible', icon: 'split', act: () => beside(n) }, { name: 'Add to my study', icon: 'study', off: !kept, act: () => { if (pane?.note === n) pane.flush(); app.addBlock({ t: 'note', ref: n.ref, title: N.title(n), text: n.text }); toast('Added to your study'); } }, null,
    { name: 'Copy a link to this note', extra: 'Paste it in another note', icon: 'tag', off: !kept, act: () => app.copy(`[${N.title(n).replace(/[[\]\\]/g, '')}](note:${n.id})`) }, { name: 'Make a copy', icon: 'doc', off: !kept, act: () => { if (pane?.note === n) pane.flush(); const d = N.duplicate(n.id); fresh(); if (d) start(d); } }, { name: 'Export', icon: 'download', off: !kept, act: () => { if (pane?.note === n) pane.flush(); save([n], N.title(n)); } }, { name: 'Print', icon: 'print', act: () => print(n) }, null,
    { name: 'Move to the trash', icon: 'trash', bad: true, off: !kept, act: () => trash([n.id]) }]); };
  async function print(n) {
    if (pane?.note === n) pane.flush(); const paper = h('div', { id: 'paper' }, h('h1', N.title(n)), n.ref ? h('p.fine', `On ${T.refName(n.ref)}`) : null, renderText(n.text || '')); $('#paper')?.remove(); document.body.append(paper);
    await Promise.all($$('img', paper).map(i => i.decode?.().catch(() => {}))); $('#toast').classList.remove('on'); const name = document.title; document.title = N.title(n); addEventListener('afterprint', () => { document.title = name; paper.remove(); }, { once: true }); window.print();
  }

  // ---------- in and out
  function save(l, name) { if (!l.length) return toast('There are no notes to export.'); pane?.flush(); const a = h('a', { href: URL.createObjectURL(new Blob([N.exportText(l)], { type: 'text/markdown' })), download: (name || 'Notes').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80) + '.md' }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 9000); if (!S.ios) toast(`Saved ${many(l.length, 'note')} to your Downloads folder`); }
  const picker = more => h('input', { type: 'file', multiple: true, hidden: true, onchange: e => { bring([...e.target.files]); e.target.value = ''; }, ...more }), files = picker({ accept: '.txt,.md,.markdown,text/plain,text/markdown' }), dir = picker({ webkitdirectory: true }); page.append(files, dir);
  async function bring(l) {
    const ok = l.filter(f => /\.(txt|md|markdown)$/i.test(f.name) && f.size < 5e6); if (!ok.length) return toast('No text files were found. Lantern can bring in files that end in .txt or .md.');
    toast(`Reading ${many(ok.length, 'file')}…`); const read = []; for (const f of ok) read.push({ name: f.name, text: await f.text(), ...(f.webkitRelativePath ? { path: f.webkitRelativePath } : {}) });
    const made = N.importFiles(read, V.folder || ''); goto(V.folder ? { folder: V.folder } : { view: 'all' }); toast(`Brought in ${many(made.length, 'note')}${l.length > ok.length ? `. ${many(l.length - ok.length, 'other file')} left out` : ''}`);
  }
  const importMenu = a => app.menu(a, 'Bring in notes', [{ name: 'Choose files', extra: 'Text files, .txt or .md', icon: 'doc', act: () => files.click() }, ...(S.ios ? [] : [{ name: 'Choose a folder', extra: 'Folders inside it become notebooks', icon: 'folder', act: () => dir.click() }]), null, { name: 'Export all my notes', icon: 'download', off: !S.notes.length, act: () => save(N.query({ sort: 'bible' }), 'My Bible notes') }]);
  page.addEventListener('dragover', e => { if (!drag && !e.target.closest('.ns-note') && e.dataTransfer?.types.includes('Files')) e.preventDefault(); });
  page.addEventListener('drop', e => { if (!drag && !e.target.closest('.ns-note') && e.dataTransfer?.files.length) { e.preventDefault(); bring([...e.dataTransfer.files]); } });

  // ---------- keeping up
  let soon = 0;
  N.subscribe(() => { stale = true; if (!open) return app.homeAgain(); if (draft && N.get(draft.id)) { V.note = draft.id; draft = null; remember(); } clearTimeout(soon); soon = setTimeout(() => { if (open && stale && !$('.inplace', side)) fresh(); }, 160); });
  addEventListener('keydown', e => {
    if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyN' && !$('#dialog').open) { e.preventDefault(); if (e.shiftKey) { if (!open) app.openNotes(); begin(STARTS[0]); } else if (open) leave(); else app.openNotes(); return; }
    if (!open || $('#dialog').open) return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f' || e.key === '/' && !e.ctrlKey && !e.altKey && !e.target.closest?.('input,textarea,[contenteditable]')) { e.preventDefault(); setLevel(mode === 'one' ? 'list' : level); q.focus(); q.select(); }
    if (e.key === 'Escape' && page.classList.contains('drawer')) drawer(false);
  });
}
