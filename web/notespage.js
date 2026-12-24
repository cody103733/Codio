// Notes as a page of their own, opened from the home page: folders, topics and Bible books on one side, the notes in the
// middle, and the open note. On a small screen these come one after the other. notebook.js holds the notes and the editor,
// which the Notes tab beside the Bible uses too, so both always show the same.

import { HERE, TAP, narrow, two } from './phone.js';
const DAY = 864e5;

/** The heading a note stands under when the newest come first. */
export function when(t, now = Date.now()) {
  const day = x => { const d = new Date(x); return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY); }, n = day(now) - day(t || 0);
  if (n <= 0) return 'Today'; if (n === 1) return 'Yesterday'; if (n < 7) return 'Last 7 days'; if (n < 30) return 'Last 30 days';
  const d = new Date(t || 0); return t ? d.toLocaleDateString('en-US', d.getFullYear() === new Date(now).getFullYear() ? { month: 'long' } : { month: 'long', year: 'numeric' }) : 'Earlier';
}
/** When a note was changed, as short as it can be said. */
export function stamp(t, now = Date.now()) {
  if (!t) return ''; const w = when(t, now), d = new Date(t);
  return w === 'Today' ? d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : w === 'Yesterday' ? w : w === 'Last 7 days' ? d.toLocaleDateString('en-US', { weekday: 'long' }) : d.toLocaleDateString('en-US', d.getFullYear() === new Date(now).getFullYear() ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
}

export default function notespage(app) {
  const { h, $, S, T, icon, iconBtn, empty } = app, B = app.notebook, { N } = B, page = $('#notes'), desk = $('#desk'), button = $('#notesbtn');
  const side = h('nav.nside', { 'aria-label': 'Folders' }), list = h('section.nlist', { 'aria-label': 'Notes' }), note = h('section.nnote', { 'aria-label': 'The open note' }); page.append(h('div.nin', side, list, note));
  const V = { k: 'all', id: '' }; let q = '', at = 'list';
  const same = (a, b) => (a || '').toLowerCase() === (b || '').toLowerCase(), many = (n, one, more = one + 's') => `${n} ${n === 1 ? one : more}`;
  const inBook = (n, b) => [n.ref && { k: 'verse', a: n.ref }, ...B.allTags(n)].some(t => t?.k === 'verse' && T.unvid(t.a).b === b);
  const VIEW = {
    all: { name: () => 'All notes', has: () => true },
    loose: { name: () => 'Not in a folder', has: n => !n.folder },
    folder: { name: () => V.id, has: n => same(n.folder, V.id) },
    topic: { name: () => S.topics.find(t => t.id === V.id)?.name || 'Topic', has: n => n.tags.some(t => t.k === 'topic' && t.id === V.id) },
    book: { name: () => S.books[V.id - 1].name, has: n => inBook(n, V.id) },
  };
  const to = where => { at = where; page.dataset.at = where; };

  // ---------- the folders
  function drawSide() {
    const row = (k, id, ico, name, n, more = {}) => h('button.nrow', { 'aria-current': V.k === k && (k === 'folder' ? same(V.id, id) : V.id === id) ? 'true' : null, onclick: () => see(k, id), ...more }, icon(ico), h('span', name), h('small', n || ''));
    const files = B.folders(), loose = S.notes.filter(n => !n.folder).length, topics = S.topics.map(t => [t, S.notes.filter(n => n.tags.some(x => x.k === 'topic' && x.id === t.id)).length]).filter(x => x[1]).sort((a, b) => a[0].name.localeCompare(b[0].name));
    const books = new Map(); for (const n of S.notes) for (const b of new Set([n.ref && T.unvid(n.ref).b, ...B.allTags(n).filter(t => t.k === 'verse').map(t => T.unvid(t.a).b)])) if (b) books.set(b, (books.get(b) || 0) + 1);
    const drop = f => ({ ondragover: e => { if (e.dataTransfer.types.includes('text/note')) { e.preventDefault(); e.currentTarget.classList.add('over'); } }, ondragleave: e => e.currentTarget.classList.remove('over'), ondrop: e => { e.preventDefault(); const n = B.byId(e.dataTransfer.getData('text/note')); if (n) { B.putIn(n, f); app.toast(f ? `Moved to ${f}` : 'Taken out of its folder'); draw(); } } });
    const top = side.scrollTop;
    side.replaceChildren(...[h('header', h('h1', 'Notes'), h('button.link.toList', { onclick: () => to('list') }, 'Done')),
      row('all', '', 'note', 'All notes', S.notes.length), files.length ? row('loose', '', 'doc', 'Not in a folder', loose, drop('')) : null,
      h('div.nhead', h('h2', 'Folders'), iconBtn('plus', 'New folder', () => B.newFolder(f => see('folder', f)))),
      files.length ? files.map(f => row('folder', f, 'folder', f, S.notes.filter(n => same(n.folder, f)).length, drop(f))) : h('button.link.nfirst', { onclick: () => B.newFolder(f => see('folder', f)) }, 'Make your first folder'),
      topics.length ? [h('div.nhead', h('h2', 'Topics')), topics.map(([t, n]) => row('topic', t.id, 'tag', t.name, n))] : null,
      books.size ? [h('div.nhead', h('h2', 'By book of the Bible')), [...books].sort((a, b) => a[0] - b[0]).map(([b, n]) => row('book', b, 'lib', S.books[b - 1].name, n))] : null,
      h('div.nhead', h('h2', 'More')), h('button.nrow', { onclick: () => app.openHighlights() }, icon('pen'), h('span', 'Highlighted verses')), S.notes.length ? h('button.nrow', { onclick: B.save }, icon('down'), h('span', 'Save all notes as a file')) : null].flat(2).filter(Boolean));
    side.scrollTop = top;
  }
  /** Shows the notes of a folder, topic or book. */
  function see(k, id = '') { V.k = k; V.id = id; q = ''; to('list'); keep(); draw(); list.querySelector('.nrows').scrollTop = 0; }
  const keep = () => { S.set.notesview = { ...V }; app.saveSet(); };

  // ---------- the notes in it
  let rows = null;
  function drawList() {
    const find = h('input.field', { type: 'search', value: q, placeholder: 'Find in my notes', 'aria-label': 'Find in my notes', oninput: () => { q = find.value; fill(); } }), order = h('select.mini', { 'aria-label': 'Order', onchange: () => { S.set.notesort = order.value; app.saveSet(); fill(); } }, B.ORDERS.map(([v, t]) => h('option', { value: v, selected: v === (S.set.notesort || 'new') }, t)));
    const top = rows?.scrollTop || 0; rows = h('div.nrows');
    list.replaceChildren(h('header', h('button.icon.toSide', { title: 'Folders', 'aria-label': 'Folders', onclick: () => { drawSide(); to('side'); } }, icon('folder')), h('h2', VIEW[V.k].name()), V.k === 'folder' ? [iconBtn('pen', 'Rename this folder', () => B.renameFolder(V.id)), iconBtn('trash', 'Remove this folder, but not its notes', () => B.dropFolder(V.id))] : null, h('button.btn.nnew', { onclick: () => start() }, icon('plus'), 'New note')), h('div.nfind', find, order), rows);
    fill(); rows.scrollTop = top;
  }
  function fill() {
    if (!rows) return; const by = S.set.notesort || 'new', here = S.notes.filter(VIEW[V.k].has), l = B.sorted(here.filter(n => B.fits(n, q)), by), out = []; let head = null;
    const pinned = l.filter(n => n.pin), others = l.filter(n => !n.pin), put = (n, title) => { if (title !== head) { head = title; if (title) out.push(h('h3', title)); } out.push(rowOf(n)); };
    for (const n of pinned) put(n, 'Pinned');
    for (const n of others) { const v = B.firstVerse(n); put(n, by === 'new' ? when(n.updated) : by === 'bible' ? v < 1e9 ? S.books[T.unvid(v).b - 1].name : 'No passage' : pinned.length ? 'Notes' : ''); }
    if (!l.length) out.push(h('div.nnone', here.length ? [empty('No notes here match.')] : S.notes.length ? [empty(V.k === 'folder' ? `This folder is empty. Start a note here${app.touch ? '' : ', or drag one onto the folder'}.` : 'There are no notes here yet.')] : [empty('Your notes will be listed here.')]));
    const more = q.trim() && V.k !== 'all' ? S.notes.filter(n => !VIEW[V.k].has(n) && B.fits(n, q)).length : 0; if (more) out.push(h('button.link.nmore', { onclick: () => { V.k = 'all'; V.id = ''; keep(); drawSide(); drawList(); } }, `${many(more, 'more note')} in other places`));
    rows.replaceChildren(...out);
  }
  function rowOf(n) {
    const t = B.title(n), s = B.snippet(n), body = s.startsWith(t.replace(/…$/, '')) && !n.title ? s.slice(t.replace(/…$/, '').length).trim() : s;
    return h('button.nitem', { 'aria-current': n.id === N.open ? 'true' : null, draggable: !app.touch, ondragstart: e => { e.dataTransfer.setData('text/note', n.id); e.dataTransfer.effectAllowed = 'move'; }, onclick: () => app.openNote(n.id) }, h('b', t), h('span.nwords', n.updated ? h('time', stamp(n.updated)) : null, body || (n.text ? '' : 'Nothing written yet')), n.folder && V.k !== 'folder' ? h('small', icon('folder'), n.folder) : null);
  }

  // ---------- the open note
  function drawNote() {
    const n = B.current();
    if (!n) return note.replaceChildren(h('div.nempty', icon('note'), h('h2', S.notes.length ? 'Choose a note, or start a new one' : 'Start your first note'), h('p', `Type @ while you write to link a verse or another note. With the Bible open beside your notes, choose Link and ${TAP().toLowerCase()} a verse.`), h('button.btn', { onclick: () => start() }, 'New note')));
    const pin = h('button.icon', { title: n.pin ? 'Take the pin off' : 'Pin to the top of the list', 'aria-label': n.pin ? 'Take the pin off' : 'Pin to the top of the list', 'aria-pressed': String(!!n.pin), onclick: () => { if (n.pin) delete n.pin; else n.pin = true; if (B.byId(n.id)) app.save('notes'); drawNote(); fill(); } }, icon('pin'));
    note.replaceChildren(h('header', h('button.link.toList', { onclick: () => { B.unlink(); N.open = ''; to('list'); draw(); } }, icon('left'), 'Notes'), h('span.nsaid', n.updated ? `Changed ${/^\d/.test(stamp(n.updated)) ? 'at' : /day/.test(stamp(n.updated)) ? '' : 'on'} ${stamp(n.updated).replace('Yesterday', 'yesterday')}` : `Saved on ${HERE()} as you type`),
      N.read ? h('button.chip', { onclick: () => { N.read = false; B.again(); B.focus(); } }, 'Edit') : h('button.chip', { onclick: () => { if (n.text?.trim()) { N.read = true; B.unlink(); B.again(); } } }, 'Done'),
      h('button.chip.nbeside', { title: 'Open the Bible with this note beside it', onclick: () => beside() }, icon('split'), h('span', 'Bible')), pin, h('span.nstudy', app.addButton(() => ({ t: 'note', ref: n.ref, title: B.title(n), text: app.noteText(n) }))), iconBtn('trash', 'Delete this note', () => { to('list'); B.remove(n); })), h('div.nbody', B.editor(n)));
  }
  /** A new note goes where the reader is: in the open folder, or under the open topic. */
  const start = () => app.newNote({ ...V.k === 'folder' && { folder: V.id }, ...V.k === 'topic' && { tags: [{ k: 'topic', id: V.id }] } });

  // ---------- opening and closing
  let open = false, drawn = '';
  function draw(light) { if (!open) return; const n = B.current(), key = n ? `${n.id}.${N.read}` : ''; drawSide(); drawList(); if (!light) { const top = key === drawn ? note.scrollTop : 0; drawNote(); note.scrollTop = top; } if (n && key !== drawn) to('note'); drawn = key; }
  function show(id) {
    const was = open; open = true; page.hidden = false; desk.classList.add('innotes'); button.setAttribute('aria-pressed', 'true'); app.home(false); app.markVerse(); $('#tip').hidden = true; B.drawAim();
    if (id) return app.openNote(id); if (id === '') { B.unlink(); N.open = ''; } if (B.current()) B.fresh(B.current()); drawn = ''; to(B.current() ? 'note' : 'list'); draw(); if (!was) page.focus({ preventScroll: true });
  }
  function shut() { if (!open) return; open = false; page.hidden = true; desk.classList.remove('innotes'); button.setAttribute('aria-pressed', 'false'); note.replaceChildren(); drawn = ''; N.kept = null; app.refresh('notes'); B.drawAim(); }
  /** The Bible with the open note beside it. With two panels, the first one stays free for words and commentaries. */
  function beside() { shut(); app.notesTab(); if (two(S)) { if (!S.set.tabs.includes('notes')) app.setTab(1, 'notes'); else app.refresh('notes'); } else { if (S.set.tabs[0] !== 'notes') app.setTab(0, 'notes'); else app.refresh('notes'); app.reveal(N.link ? 'half' : ''); } B.drawAim(); }
  /** Going to a passage from the page: the Bible opens, and an open note stays beside it. */
  const leave = () => { if (open) B.current() ? beside() : shut(); };

  app.notesPage = { show, shut, beside, leave, draw, see, list: () => { if (open) { fill(); drawSide(); } }, get open() { return open; }, begin: () => { Object.assign(V, S.set.notesview); if (V.k === 'topic' && !S.topics.some(t => t.id === V.id) || V.k === 'folder' && !B.folders().some(f => same(f, V.id)) || !VIEW[V.k]) { V.k = 'all'; V.id = ''; } } };
  button.onclick = () => open ? shut() : (app.notesPage.begin(), show());
  addEventListener('keydown', e => { if (open && (e.ctrlKey || e.metaKey) && e.altKey && e.key.toLowerCase() === 'n') { e.preventDefault(); start(); } });
}
