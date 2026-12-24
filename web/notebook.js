// The notebook: notes on a verse or on their own, linked to verses, to each other and to other documents.
// It also draws the two marks in the Bible text: a page for a note on that verse, a tag where something else points to it.
// Tags hold references only: {k: 'verse', a, z}, {k: 'note' | 'study' | 'topic' | 'shelf' | 'sermon', id}, {k: 'doc', id, part}.
// In the writing, a verse is written plainly (John 3:16) and anything else as [[its name]]. Such a tag also keeps the name as
// written, in: 'its name', so the link still works after a rename, and goes when the words are taken out (own: it was a tag before).
// A note may have a folder (its name) and pin: true. S.set.folders lists the folders in the reader's order, also the empty ones.
// notespage.js shows the same notes as a page of their own.

import { HERE, TAP, narrow } from './phone.js';
import notespage from './notespage.js';
import { fixNotes, sameTag } from './merge.js';
import { complete, inWriting, bookName, shape, tail, ghost } from './complete.js';
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const BRACKET = /\[\[([^\[\]\n]{1,120})\]\]/g, clean = t => t.replace(/\[/g, '(').replace(/\]/g, ')').replace(/\s+/g, ' ').trim().slice(0, 120);
const KINDS = { verse: ['lib', 'Passage'], note: ['note', 'Note'], study: ['study', 'Study'], topic: ['tag', 'Topic'], doc: ['doc', 'Document'], shelf: ['book', 'Printed book'], sermon: ['study', 'Sermon'] };

export default function notebook(app) {
  const { h, $, $$, S, T, api, empty, icon, iconBtn, toast, VIEWS } = app;
  const N = { open: '', read: false, q: '', show: 'all', sort: 'new', draft: null, kept: null, link: null };
  /** Draws the notes again wherever they show: in the study panel or on their own page. */
  const again = () => { N.kept = null; app.refresh('notes'); app.notesPage?.draw(); };
  const byId = id => S.notes.find(n => n.id === id);
  const at = () => S.v ? T.vid(S.b, S.c, S.v) : 0;
  const place = () => ({ b: S.b, c: S.c, v: S.v, end: S.end });
  const here = () => S.v ? { k: 'verse', a: at(), z: T.vid(S.b, S.c, S.end || S.v) } : null;
  const span = (a, z) => { const p = T.unvid(a); return p.v === 1 && z - a + 1 === S.books[p.b - 1].v[p.c - 1] && z > a ? app.chapterName([p.b, p.c]) : T.refName(a, z > a ? z : 0); };
  const bare = t => t.replace(/\*\*/g, '').replace(BRACKET, '$1');
  const first = n => (n.text || '').split('\n').map(l => bare(l.replace(/^[#>*\-\s]+/, '')).trim()).find(Boolean) || '';
  const cut = (t, n) => t.length > n ? t.slice(0, n).replace(/\s\S*$/, '') + '…' : t;
  const title = app.noteTitle = n => n.title?.trim() || (n.ref ? `Note on ${T.refName(n.ref)}` : cut(first(n), 60) || 'Untitled note');
  const snippet = n => cut(bare((n.text || '').replace(/^(?:[#>]+|[-*•])\s+/gm, '')).replace(/\s+/g, ' ').trim(), 170);
  /** The text of a note for a study or another program, without the signs around links. */
  app.noteText = n => (n.text || '').replace(BRACKET, '$1');
  app.fixNotes = () => { S.notes = fixNotes(S.notes); };

  // ---------- tags
  const said = new WeakMap(); // the passages and the [[names]] written in the text of a note, found once for each text
  function inText(n) {
    const t = n.text || '', old = said.get(n); if (old?.t === t) return old;
    const l = [], names = [...t.matchAll(BRACKET)].map(m => m[1]);
    for (const m of t.replace(BRACKET, ' ').matchAll(T.REF_IN_TEXT)) { const r = T.parseRef(m[0]); if (r?.v) { const x = passage(r); if (!l.some(y => sameTag(x, y))) l.push(x); } }
    const x = { t, l, names }; said.set(n, x); return x;
  }
  let index = null, built = 0; // what has which name, for links typed by hand
  const everything = () => {
    if (index && performance.now() - built < 1500) return index;
    index = new Map(); built = performance.now(); const add = (name, tag) => { const k = clean(name || '').toLowerCase(); if (k && !index.has(k)) index.set(k, tag); };
    for (const n of S.notes) add(title(n), { k: 'note', id: n.id }); for (const x of S.studies) add(x.title, { k: 'study', id: x.id }); for (const x of S.topics) add(x.name, { k: 'topic', id: x.id }); for (const m of S.lib) if (m.kind === 'book') add(m.name, { k: 'doc', id: m.id }); for (const b of S.shelf) add(b.title, { k: 'shelf', id: b.id });
    return index;
  };
  /** What [[name]] in a note points to, or null when nothing has that name. */
  function named(n, name) {
    const t = n.tags.find(x => x.in === name && target(x)); if (t) return t;
    const r = /\d$/.test(name) && T.parseRef(name); if (r) return passage(r);
    const x = everything().get(name.toLowerCase()); return x && !(x.k === 'note' && x.id === n.id) && target(x) ? x : null;
  }
  const allTags = n => { const { l, names } = inText(n), out = [...n.tags]; for (const x of [...l, ...names.map(m => named(n, m))]) if (x && !out.some(y => sameTag(x, y))) out.push(x); return out; };
  const passage = r => ({ k: 'verse', a: T.vid(r.b, r.c, r.v || 1), z: T.vid(r.b, r.c, r.v ? r.end || r.v : S.books[r.b - 1].v[r.c - 1]) });
  /** The name of what a tag points to and how to open it, or null when it was deleted. */
  function target(t) {
    if (t.k === 'verse') { const p = T.unvid(t.a); return { name: span(t.a, t.z), open: () => app.go(p.b, p.c, p.v, t.z > t.a ? t.z % 1000 : 0) }; }
    if (t.k === 'note') { const n = byId(t.id); return n && { name: title(n), open: () => app.openNote(n.id) }; }
    if (t.k === 'study') { const s = S.studies.find(s => s.id === t.id); return s && { name: s.title || 'Untitled study', open: () => app.openStudy(s.id) }; }
    if (t.k === 'topic') { const x = S.topics.find(x => x.id === t.id); return x && { name: x.name, open: () => app.openTopic(x.id) }; }
    if (t.k === 'doc') { const m = S.lib.find(m => m.id === t.id); return m && { name: t.name ? `${m.name}: ${t.name}` : m.name, open: () => app.openDocument(m.id, t.part ?? -1) }; }
    if (t.k === 'shelf') { const b = S.shelf.find(b => b.id === t.id); return b && { name: b.title, open: () => app.openPrinted(b.id) }; }
    if (t.k === 'sermon') { const s = S.sermons.find(s => s.id === t.id); return s && { name: s.title || 'Planned sermon', open: () => app.show('sermons') }; }
    return null;
  }
  const covers = (x, id) => x.k === 'verse' && x.a <= id && x.z >= id;

  // ---------- where a verse is tagged
  let docs = { at: '', list: [] }; // what the reader's own documents cite in the open chapter
  /** Everything of the reader's that points to a verse, apart from the note on the verse itself. */
  function tagsOn(id) {
    const out = [], add = (k, name, text, open, a) => out.push({ k, name, text, open, a });
    for (const n of S.notes) { if (n.ref === id) continue; const x = allTags(n).find(x => covers(x, id)); if (x) add('note', title(n), snippet(n), () => app.openNote(n.id), x.a); }
    for (const s of S.studies) { const b = s.blocks.find(b => (b.t === 'verse' || b.t === 'diagram') && b.a <= id && (b.z || b.a) >= id); if (b) add('study', s.title || 'Untitled study', 'Study', () => app.openStudy(s.id), b.a); }
    for (const t of S.topics) { const i = t.items.find(i => i.a <= id && i.z >= id); if (i) add('topic', t.name, 'Topic', () => app.openTopic(t.id), i.a); }
    for (const s of S.sermons) if (s.a && s.a <= id && s.z >= id) add('sermon', s.title || 'Planned sermon', 'Sermon plan', () => app.show('sermons'), s.a);
    for (const b of S.shelf) for (const n of b.notes || []) if (n.a && n.a <= id && n.z >= id) add('shelf', b.title, [n.page && `Page ${n.page}`, n.text].filter(Boolean).join('. '), () => app.openPrinted(b.id), n.a);
    for (const d of docs.list) { const r = (d.refs || []).find(r => r[0] <= id && r[1] >= id && r[1] % 1000 !== 999); if (r) add('doc', `${d.book}: ${d.key}`, d.text, () => app.openDocument(d.id, d.n), r[0]); }
    return out;
  }
  app.tagsOn = tagsOn;
  /** Draws the marks beside the verse numbers. A passage of several verses is marked where it begins. */
  function paint() {
    const own = new Map(S.notes.filter(n => n.ref).map(n => [n.ref, n]));
    for (const e of $$('#text .vn')) {
      const v = +e.dataset.v, id = T.vid(S.b, S.c, v), list = tagsOn(id), starts = list.filter(x => x.a === id || v === 1 && x.a < id).length, n = own.get(id), name = T.refName(id);
      let box = e.nextElementSibling?.classList.contains('vmk') ? e.nextElementSibling : null; const want = `${n ? 1 : 0}.${starts ? list.length : 0}`;
      if (want === '0.0') { box?.remove(); continue; }
      if (!box) e.after(box = h('span.vmk')); if (box.dataset.is === want) continue; box.dataset.is = want;
      box.replaceChildren(...[n && h('button.mk.own', { title: `Your note on ${name}`, 'aria-label': `Your note on ${name}`, 'data-id': id }, icon('note')),
        starts && h('button.mk.tagged', { title: `${name} is tagged ${list.length === 1 ? 'once' : list.length + ' times'}`, 'aria-label': `${name} is tagged ${list.length === 1 ? 'once' : list.length + ' times'}`, 'aria-haspopup': 'dialog', 'data-id': id, 'data-n': list.length > 1 ? list.length : '' }, icon('tag'))].filter(Boolean));
    }
  }
  app.paintTags = async () => {
    paint(); const key = `${S.b}.${S.c}.${S.lib.filter(m => m.kind === 'book').map(m => m.id + m.count)}`; if (docs.at === key) return;
    docs = { at: key, list: [] }; if (!S.lib.some(m => m.kind === 'book')) return;
    const from = T.vid(S.b, S.c, 1), list = await api(`/api/books?from=${from}&to=${T.vid(S.b, S.c, S.books[S.b - 1].v[S.c - 1])}`).catch(() => []);
    if (docs.at === key) { docs.list = list; paint(); }
  };
  $('#text').addEventListener('click', e => {
    const b = e.target.closest('.mk'); if (!b) return;
    e.stopImmediatePropagation(); const id = +b.dataset.id; if (b.matches('.own')) app.openNote('v' + id); else list(b, id);
  }, true);

  // ---------- the list that a tag opens
  const pop = h('div', { id: 'tags', role: 'dialog', hidden: true }); document.body.append(pop); let from = null;
  const shut = back => { if (pop.hidden) return; pop.hidden = true; if (back) from?.focus(); };
  function list(b, id) {
    if (!pop.hidden && from === b) return shut();
    const all = tagsOn(id); from = b; pop.setAttribute('aria-label', `Where ${T.refName(id)} is tagged`);
    pop.replaceChildren(h('header', h('b', `${T.refName(id)} is tagged in`), iconBtn('close', 'Close', () => shut(true))), h('div.taglist', all.map(row)), h('button.link', { onclick: () => { shut(); const p = T.unvid(id); S.v = p.v; S.end = 0; app.topicDialog(); } }, 'Tag this verse in another note'));
    pop.hidden = false; const r = b.getBoundingClientRect(), box = pop.getBoundingClientRect();
    pop.style.left = Math.max(8, Math.min(innerWidth - box.width - 8, r.left - 20)) + 'px'; pop.style.top = Math.max(8, r.bottom + 8 + box.height < innerHeight ? r.bottom + 8 : r.top - box.height - 8) + 'px'; $('.tagrow', pop)?.focus({ focusVisible: false });
  }
  const row = x => h('button.tagrow', { onclick: () => { shut(); x.open(); } }, icon(KINDS[x.k][0]), h('span', h('b', x.name), x.text && x.text !== x.name ? h('span', cut(x.text, 130)) : null));
  document.addEventListener('pointerdown', e => { if (!pop.hidden && !pop.contains(e.target) && !e.target.closest?.('.mk.tagged')) shut(); }, true);
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !pop.hidden) { e.stopPropagation(); shut(true); } }, true);
  $('#reader').addEventListener('scroll', () => shut(), { passive: true });

  // ---------- keeping notes
  const blank = n => !n.text?.trim() && !n.title?.trim() && !n.tags.length;
  let soon = 0;
  const same = n => {
    n.updated = Date.now(); index = null;
    if (n.tags.some(t => t.in && !n.text.includes(`[[${t.in}]]`))) n.tags = n.tags.filter(t => !t.in || t.own || n.text.includes(`[[${t.in}]]`)).map(t => { if (t.in && !n.text.includes(`[[${t.in}]]`)) { delete t.in; delete t.own; } return t; });
    // A name typed by hand, or brought back with Ctrl+Z, is tied to its note as soon as it is complete.
    for (const m of inText(n).names) if (!n.tags.some(t => t.in === m)) { const t = named(n, m); if (t && t.k !== 'verse') { const old = n.tags.find(x => sameTag(x, t)); if (!old) n.tags.push({ ...t, in: m }); else if (!old.in) { old.in = m; old.own = 1; } } }
    const i = S.notes.indexOf(n); if (blank(n)) { if (i >= 0) S.notes.splice(i, 1); } else if (i < 0) S.notes.push(n); app.save('notes'); clearTimeout(soon); soon = setTimeout(() => { paint(); app.notesPage?.list(); }, 250);
  };
  const make = (more = {}) => ({ id: uid(), text: '', tags: [], made: Date.now(), ...more });
  /** Writes the present names into the links of a note, after something it points to was renamed. */
  const fresh = n => { let did = false; for (const t of n.tags) { const g = t.in && target(t), name = g && clean(g.name); if (name && name !== t.in && n.text.includes(`[[${t.in}]]`)) { n.text = n.text.replaceAll(`[[${t.in}]]`, `[[${name}]]`); t.in = name; did = true; } } if (did) app.save('notes'); };
  const verseNote = id => byId('v' + id) || (N.draft?.ref === id ? N.draft : N.draft = make({ id: 'v' + id, ref: id }));
  const focus = () => setTimeout(() => { const t = $(app.notesPage?.open ? '#notes textarea.notetext' : '.panel textarea.notetext'); t?.focus(); t?.setSelectionRange(t.value.length, t.value.length); }, 30);
  /** Opens a note to read. A note on a verse that has none yet opens empty. */
  app.openNote = (id, write) => { const n = byId(id); if (N.link && N.link.id !== id) unlink(); if (!n && /^v\d+$/.test(id)) verseNote(+id.slice(1)); if (n) fresh(n); N.open = id; N.read = !write && !!n?.text; if (!app.notesPage?.open) { app.notesTab(); app.show('notes'); } again(); if (write) focus(); };
  app.newNote = (more = {}) => { const n = N.draft = make(more); if (!blank(n)) same(n); unlink(); N.open = n.id; N.read = false; if (!app.notesPage?.open) { app.notesTab(); app.show('notes'); } again(); focus(); return n; };
  /** Adds a tag to a note, or takes it off. */
  const flip = (n, t) => { const i = n.tags.findIndex(x => sameTag(x, t)); if (i >= 0) n.tags.splice(i, 1); else n.tags.push(t); same(n); };
  const remove = n => { const i = S.notes.indexOf(n); N.open = ''; N.draft = null; unlink(); index = null; if (i >= 0) { S.notes.splice(i, 1); app.save('notes'); paint(); app.undo(`Deleted “${title(n)}”`, () => { S.notes.splice(i, 0, n); app.save('notes'); paint(); again(); }); } again(); };

  // ---------- finding something to tag
  /** Passages, notes and documents that fit what was typed: [{tag, name, kind}]. */
  function find(q, skip) {
    q = q.trim(); const low = q.toLowerCase(), out = [], fits = t => !low || low.split(/\s+/).every(w => (t || '').toLowerCase().includes(w)), add = (tag, name, extra = '') => out.push({ tag, name, extra });
    const r = q && /\d/.test(q) ? T.parseRef(q) : null; if (r) { const t = passage(r); add(t, span(t.a, t.z)); }
    if (!q && here()) add(here(), span(here().a, here().z));
    const most = q ? 5 : 3, lately = (a, b) => (b.updated || 0) - (a.updated || 0);
    for (const n of S.notes.filter(n => n !== skip && fits(title(n) + ' ' + n.text)).sort((a, b) => fits(title(b)) - fits(title(a)) || lately(a, b)).slice(0, most)) add({ k: 'note', id: n.id }, title(n), n.title || n.ref ? cut(first(n), 60) : '');
    for (const s of S.studies.filter(s => fits(s.title)).sort(lately).slice(0, most)) add({ k: 'study', id: s.id }, s.title || 'Untitled study');
    for (const t of S.topics.filter(t => fits(t.name)).slice(0, most)) add({ k: 'topic', id: t.id }, t.name);
    for (const m of S.lib.filter(m => m.kind === 'book' && fits(m.name)).slice(0, most)) add({ k: 'doc', id: m.id }, m.name);
    for (const b of S.shelf.filter(b => fits(`${b.title} ${b.author}`)).slice(0, most)) add({ k: 'shelf', id: b.id }, b.title, b.author);
    if (q) for (const s of S.sermons.filter(s => fits(s.title)).slice(0, most)) add({ k: 'sermon', id: s.id }, s.title);
    return out;
  }
  const choices = (q, skip) => {
    const l = find(q, skip), t = q.trim(); if (!t) return l;
    const c = complete(q, S.books, place());
    if (c) {
      l.unshift(...c.books.map(b => ({ part: bookName(b) + ' ', name: bookName(b), hint: ` ${shape(b)}`, extra: `Then type ${shape(b) === 'verse' ? 'the verse' : 'chapter:verse'}`, icon: 'lib' })));
      if (c.full) { const tag = passage(T.parseRef(c.full)), i = l.findIndex(x => x.tag && sameTag(x.tag, tag)); if (i >= 0) l.splice(i, 1); l.unshift({ tag, name: span(tag.a, tag.z), extra: 'Open in the Bible now' }); }
      else if (l[0] && !l[0].part) l[0].hint = c.hint; if (c.bad) l.unshift({ bad: true, name: c.bad, icon: 'lib' });
    }
    if (!S.topics.some(x => x.name.toLowerCase() === t.toLowerCase()) && !l.some(x => x.bad || x.tag?.k === 'verse')) l.push({ name: `New topic “${t}”`, icon: 'plus', make: () => { const x = { id: uid(), name: t, about: '', items: [] }; S.topics.push(x); app.save('topics'); return { k: 'topic', id: x.id }; } }, { name: `New note “${t}”`, icon: 'plus', make: () => { const n = make({ title: t }); S.notes.push(n); app.save('notes'); return { k: 'note', id: n.id }; } });
    return l;
  };
  /** Shows choices for what was typed. Arrow keys move, Enter takes one. moved is called when another one is chosen. */
  function menu(take, moved = () => {}) {
    const box = h('div.suggest', { role: 'listbox', hidden: true }); let l = [], on = 0;
    const draw = () => box.replaceChildren(...l.map((x, i) => h('button.tagrow', { type: 'button', role: 'option', 'aria-selected': String(i === on), disabled: !!x.bad, onpointerdown: e => e.preventDefault(), onclick: () => use(i) }, icon(x.icon || KINDS[x.tag.k][0]), h('span', h('b', x.name), x.extra ? h('span', x.extra) : null), x.tag ? h('i', KINDS[x.tag.k][1]) : null)));
    const use = (i = on) => { const x = l[i]; if (!x || x.bad) return; shutMenu(); take(x.part ? x : x.make ? x.make() : x.tag); }, shutMenu = () => { box.hidden = true; l = []; };
    return { box, use, set: list => { l = list; on = 0; box.hidden = !l.length; draw(); }, shut: shutMenu, get open() { return !box.hidden; }, get row() { return l[on]; },
      key: e => { if (box.hidden || e.isComposing) return false; if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { on = (on + (e.key === 'ArrowDown' ? 1 : l.length - 1)) % l.length; draw(); box.children[on].scrollIntoView({ block: 'nearest' }); moved(); } else if (e.key === 'Enter' || e.key === 'Tab') use(); else if (e.key === 'Escape') { shutMenu(); moved(); } else return false; e.preventDefault(); e.stopPropagation(); return true; } };
  }
  const away = (field, done) => setTimeout(() => { if (document.activeElement !== field) done(); }, 120);
  /** The faint letters for a row of the menu: the rest of its name, and the shape of what is still missing. */
  function faint(q, x) {
    if (!x || x.make || !q.trim() && x.tag?.k !== 'verse') return null; if (x.bad) return { add: '', hint: `  ${x.name}` };
    const add = !x.name.toLowerCase().replace(/–/g, '-').startsWith(q.toLowerCase().replace(/–/g, '-')) ? x.tag?.k === 'verse' ? tail(q, x.name) : '' : x.name.slice(q.length);
    return { add, hint: /\s$/.test(q) ? (x.hint || '').trimStart() : x.hint || '' };
  }
  /** A box to type a verse or the name of a note in. take gets the tag that was chosen. */
  function linkField(n, label, placeholder, take) {
    const look = () => { m.set(choices(field.value, n)); shade(); }, shade = () => g.show(field.value.trim() && m.open && document.activeElement === field ? faint(field.value, m.row) : null);
    const field = h('input.field', { placeholder, 'aria-label': label, autocomplete: 'off', spellcheck: false, oninput: look, onfocus: look, onblur: () => away(field, () => { m.shut(); shade(); }), onkeydown: e => { if (e.key === 'ArrowRight' && g.now?.add && field.selectionStart === field.value.length) { e.preventDefault(); m.use(); } else m.key(e); } });
    const m = menu(x => { if (x.part) { field.value = x.part; field.focus(); return look(); } field.value = ''; g.show(null); take(x); }, () => shade()), g = ghost(h, field, { take: () => m.use() });
    return { field, box: h('div.menuhost', g.box, m.box) };
  }

  // ---------- folders
  const lower = s => (s || '').toLowerCase();
  /** The names of all folders, in the reader's order. */
  const folders = () => { const l = [...S.set.folders || []]; for (const n of S.notes) if (n.folder && !l.some(f => lower(f) === lower(n.folder))) l.push(n.folder); return l; };
  const addFolder = name => { name = clean(name); const old = folders().find(f => lower(f) === lower(name)); if (old) return old; S.set.folders = [...folders(), name]; app.saveSet(); return name; };
  /** Asks for the name of a folder. */
  const askName = (head, value, does, done) => { const f = h('input.field', { value, maxLength: 60, placeholder: 'Such as Romans, Sermons or Questions', 'aria-label': 'Name of the folder' }); app.dialog(head, h('form.row', { style: 'flex-wrap:nowrap', onsubmit: e => { e.preventDefault(); if (!clean(f.value)) return; $('#dialog').close(); done(clean(f.value)); } }, f, h('button.btn', does))); f.focus(); f.select(); };
  const newFolder = done => askName('New folder', '', 'Make it', name => { const f = addFolder(name); again(); done?.(f); });
  const putIn = (n, folder) => { if (folder) n.folder = folders().find(f => lower(f) === lower(folder)) || folder; else delete n.folder; if (byId(n.id)) app.save('notes'); };
  function renameFolder(old) {
    askName(`Rename “${old}”`, old, 'Rename', name => { const same = folders().find(f => lower(f) === lower(name) && f !== old); name = same || name; S.set.folders = folders().map(f => f === old ? name : f).filter((f, i, l) => l.indexOf(f) === i); for (const n of S.notes) if (lower(n.folder) === lower(old)) n.folder = name; app.saveSet(); app.save('notes'); app.notesPage?.see('folder', name); });
  }
  /** Takes a folder away. Its notes stay. */
  function dropFolder(old) {
    const l = folders(), mine = S.notes.filter(n => lower(n.folder) === lower(old)); S.set.folders = l.filter(f => f !== old); for (const n of mine) delete n.folder; app.saveSet(); app.save('notes'); app.notesPage?.see('all');
    app.undo(`Removed the folder “${old}”. Its notes are still here.`, () => { S.set.folders = l; for (const n of mine) n.folder = old; app.saveSet(); app.save('notes'); app.notesPage?.see('folder', old); });
  }
  const folderPick = n => { const s = h('select.mini.folderpick', { 'aria-label': 'Folder', onchange: () => { if (s.value !== '+') { putIn(n, s.value.slice(2)); app.notesPage?.draw(true); return; } s.value = n.folder ? 'f:' + n.folder : ''; newFolder(f => { putIn(n, f); again(); }); } }, h('option', { value: '' }, 'No folder'), folders().map(f => h('option', { value: 'f:' + f, selected: lower(f) === lower(n.folder) }, f)), h('option', { value: '+' }, 'New folder…')); return s; };

  // ---------- links in the writing
  /** The words that stand for a link: a verse as it is, anything else in double brackets. */
  function wordsFor(t) {
    if (t.k !== 'verse') return `[[${clean(target(t).name)}]]`;
    const p = T.unvid(t.a), bk = S.books[p.b - 1]; return p.v === 1 && t.z > t.a && t.z - t.a + 1 === bk.v[p.c - 1] && bk.ch > 1 ? `[[${T.refName({ b: p.b, c: p.c, v: 0 })}]]` : T.refName(t.a, t.z > t.a ? t.z : 0);
  }
  /** Remembers what [[name]] stands for, so that it still fits after a rename. */
  const hold = (n, t) => { if (t.k === 'verse') return; const name = clean(target(t).name), old = n.tags.find(x => sameTag(x, t)); for (const x of n.tags) if (x !== old && x.in === name) { delete x.in; if (!x.own) x.gone = 1; delete x.own; } n.tags = n.tags.filter(x => !x.gone); if (!old) n.tags.push({ ...t, in: name }); else if (!old.in) { old.in = name; old.own = 1; } same(n); };

  // ---------- choosing a verse in the Bible for a link
  /** On a phone or tablet the keyboard would cover the Bible, so it only comes up when you ask for it. */
  const fingers = () => app.touch || S.ios || narrow.matches;
  const desk = $('#desk'), pill = h('div', { id: 'picker', role: 'status', hidden: true }); $('#reader').prepend(pill);
  const aiming = () => !!N.link && !app.notesPage?.open;
  function drawAim() {
    const on = aiming(), L = N.link; desk.classList.toggle('picking', on); pill.hidden = !on; if (!on) { glow(0); return; }
    pill.replaceChildren(icon('link'), h('b', L.range ? L.first ? `${TAP()} the last verse` : `${TAP()} the first verse` : `${TAP()} a verse to link it`), h('button.chip', { 'aria-pressed': String(!!L.range), title: 'Link a passage of several verses', onclick: () => { L.range = !L.range; L.first = 0; glow(0); drawAim(); } }, 'Several verses'), h('button.chip', { onclick: () => unlink(true) }, 'Cancel'));
  }
  const glow = (v, from = v) => { const [a, z] = v < from ? [v, from] : [from, v]; for (const w of S.words) w.el.classList.toggle('aim', !!v && w.v >= a && w.v <= z); };
  const chosen = () => N.link?.first && N.link.first.b === S.b && N.link.first.c === S.c ? N.link.first.v : 0;
  /** The verse at a place in the text, also between its words. */
  function verseAt(e) {
    const vn = e.target.closest('.vn,.mk'), w = e.target.closest('.w'); if (vn) return +vn.dataset.v || +vn.dataset.id % 1000; if (w) return S.words[w.dataset.i]?.v || 0;
    let best = 0, near = 45; for (const x of S.words) { const r = x.el.getBoundingClientRect(), d = Math.max(0, r.left - e.clientX, e.clientX - r.right) + 3 * Math.max(0, r.top - e.clientY, e.clientY - r.bottom); if (d < near) { near = d; best = x.v; } } return best;
  }
  $('#text').addEventListener('click', e => {
    if (!aiming() || e.target.closest('nav')) return; e.stopImmediatePropagation(); e.preventDefault(); const v = verseAt(e), L = N.link; if (!v) return;
    if (L.range && !chosen()) { L.first = { b: S.b, c: S.c, v }; glow(v); return drawAim(); }
    const from = L.range ? chosen() : v; addLink({ k: 'verse', a: T.vid(S.b, S.c, Math.min(v, from)), z: T.vid(S.b, S.c, Math.max(v, from)) });
  }, true);
  $('#text').addEventListener('pointerover', e => { if (!aiming() || e.pointerType !== 'mouse') return; const v = verseAt(e); if (v) glow(v, chosen() || v); });
  $('#text').addEventListener('pointerleave', () => { if (aiming()) glow(chosen()); });

  /** Starts a link at the cursor of the note that is open. */
  function startLink(n, at, z) { N.link = { n, id: n.id, at, z }; N.live?.bar(); drawAim(); }
  function unlink(back) { if (!N.link) return; const L = N.link; N.link = null; N.live?.bar(); drawAim(); if (back && !fingers() && N.live?.n === L.n && N.live.area.isConnected) { N.live.area.focus(); N.live.area.setSelectionRange(L.at, L.z); } }
  /** Puts the link where the cursor was, after words that were chosen. */
  function addLink(t) {
    const { n, at, z } = N.link, live = N.live?.n === n && N.live.area.isConnected ? N.live : null, text = live ? live.area.value : n.text, words = wordsFor(t), prev = text[z - 1], next = text[z];
    const put = z > at ? ` (${words})` : (prev && !/[\s(“"'[]/.test(prev) ? ' ' : '') + words + (next === undefined || /[\p{L}\d]/u.test(next) ? ' ' : '');
    N.link = null; if (live) live.write(put, z, z); else { n.text = text.slice(0, z) + put + text.slice(z); same(n); }
    hold(n, t); if (live) { live.bar(); live.tags(); } else again(); drawAim(); if (t.k === 'verse') toast(`Linked ${words.replace(/[[\]]/g, '')}`);
  }

  // ---------- one note
  /** The text with headings, lists, quotations, bold words and links. */
  function written(n) {
    const plain = s => app.linkify(document.createTextNode(s)), open = f => e => { e.preventDefault(); e.stopPropagation(); f(); };
    const linked = s => s.split(BRACKET).map((x, i) => { if (!(i % 2)) return plain(x); const t = named(n, x), g = t && target(t); return g ? h(`a.notelink${t.k === 'verse' ? '' : '.other'}`, { href: '#', title: KINDS[t.k][1], onclick: open(g.open) }, t.k === 'verse' ? x : g.name) : h('a.notelink.none', { href: '#', title: 'There is no note with this name yet. Choose it to write one.', onclick: open(() => app.newNote({ title: x, folder: n.folder })) }, x); });
    const rich = t => t.split(/\*\*(.+?)\*\*/g).map((s, i) => i % 2 ? h('b', linked(s)) : linked(s)), out = []; let box = null, kind = '';
    const inside = (k, make, kid) => { if (kind !== k) { out.push(box = make()); kind = k; } box.append(kid); };
    for (const l of n.text.split('\n')) {
      const m = l.match(/^\s*(?:([-*•])|(\d+)[.)])\s+(.*)/), t = l.match(/^#+\s+(.*)/), q = l.match(/^>\s?(.*)/);
      if (m) inside(m[1] ? 'ul' : 'ol', () => m[1] ? h('ul') : h('ol', { start: +m[2] }), h('li', rich(m[3]))); else if (q) inside('q', () => h('blockquote'), h('p', rich(q[1]))); else { kind = ''; if (l.trim()) out.push(t ? h('h4', rich(t[1])) : h('p', rich(l))); }
    }
    return out;
  }
  /** Where the links in the writing are, for the line under them while you type. */
  const marks = text => { const l = []; for (const m of text.matchAll(BRACKET)) l.push([m.index, m.index + m[0].length]); for (const m of text.matchAll(T.REF_IN_TEXT)) if (T.parseRef(m[0]) && !l.some(([a, z]) => m.index >= a && m.index < z)) l.push([m.index, m.index + m[0].length]); return l.sort((a, b) => a[0] - b[0]); };

  function editor(n, inline) {
    const tags = h('div.row.notetags'), quick = h('div.row'), reading = N.read && !inline;
    const drawTags = () => {
      const chip = (x, off) => { const g = target(x); return g && h('span.tagchip' + (off ? '' : '.found'), { title: off ? '' : 'Written in the note' }, h('button', { onclick: g.open }, icon(KINDS[x.k][0]), h('span', g.name)), off ? iconBtn('close', `Take off the tag ${g.name}`, () => { flip(n, x); drawTags(); }) : null); };
      const l = allTags(n).filter(x => !(n.ref && x.k === 'verse' && x.a === n.ref && x.z === n.ref)); tags.replaceChildren(...l.map(x => chip(x, n.tags.includes(x) && (!x.in || x.own))).filter(Boolean));
      const t = here(), old = t && (n.ref && t.a === n.ref && t.z === n.ref || allTags(n).some(x => sameTag(x, t))); quick.replaceChildren(...(t && !old && !app.notesPage?.open ? [h('button.chip.idea', { onclick: () => { flip(n, t); drawTags(); } }, `+ ${span(t.a, t.z)}`)] : [])); quick.hidden = !quick.children.length;
    };
    const put = t => { if (!n.tags.some(x => sameTag(x, t))) flip(n, t); drawTags(); };
    const tag = linkField(n, 'Add a tag', 'Tag a verse, note, study or book', put);

    // Typing @ or [[ offers verses, notes and documents. In plain writing, the name of a book is finished in faint letters.
    let plain = null, just = false;
    const before = () => area.value.slice(0, area.selectionStart);
    const typed = () => { const t = before(), at = t.match(/(?:^|[\s(])@([^@\n]{0,40})$/), br = t.match(/\[\[([^[\]\n]{0,60})$/), m = br || at; return m && { from: t.length - m[1].length - (br ? 2 : 1), q: m[1], sign: br ? '[[' : '@' }; };
    const shade = () => { const x = atMenu.open && typed(); g.show(x ? faint(x.q, atMenu.row) || (x.q ? null : { add: '', hint: 'John 3:16' }) : plain, atMenu.open); };
    const look = open => {
      const x = area.selectionStart === area.selectionEnd && document.activeElement === area && typed(), next = area.value[area.selectionStart]; plain = null;
      if (x && open) atMenu.set(choices(x.q, n)); else if (!x) atMenu.shut();
      if (!x && document.activeElement === area && area.selectionStart === area.selectionEnd && (!next || next === '\n')) plain = inWriting(before(), S.books, place(), just);
      shade(); if (atMenu.open) atMenu.box.style.top = g.below() + 6 + 'px'; if (N.link?.n === n && document.activeElement === area) { N.link.at = area.selectionStart; N.link.z = area.selectionEnd; }
    };
    /** Writes into the note in a way that Ctrl+Z can undo. On a touch screen it leaves the keyboard down. */
    const write = (s, from, to) => {
      const typing = !fingers() || document.activeElement === area; if (typing) { area.focus(); area.setSelectionRange(from, to); if (document.execCommand(s ? 'insertText' : 'delete', false, s) && area.value.slice(from, from + s.length) === s) return; }
      area.setRangeText(s, from, Math.min(to, area.value.length), 'end'); area.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const finish = () => { if (!plain?.add) return false; const p = plain; just = p.full.endsWith(' '); write(p.full, p.from, area.selectionStart); return true; };
    const keys = e => {
      if (atMenu.key(e)) return; const end = area.selectionStart === area.selectionEnd;
      if ((e.key === 'Tab' && !e.shiftKey || e.key === 'ArrowRight' && end) && plain?.add) { e.preventDefault(); return void finish(); }
      if (e.key === 'Escape' && N.link) { e.stopPropagation(); return unlink(); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') { e.preventDefault(); return wrap('**'); }
      if (e.key !== 'Enter' || e.shiftKey || e.isComposing || !end) return;
      const at = area.selectionStart, from = area.value.lastIndexOf('\n', at - 1) + 1, m = area.value.slice(from, at).match(/^(\s*)([-*•]|(\d+)([.)]))\s+(.*)$/); if (!m) return; // the next line of a list
      e.preventDefault(); if (m[5].trim()) write(`\n${m[1]}${m[3] ? +m[3] + 1 + m[4] : m[2]} `, at, at); else write('', from, at);
    };
    const area = h('textarea.field.notetext', { value: n.text || '', rows: inline ? 4 : 8, placeholder: n.ref ? 'What do you see here?' : 'Write here. Type @ to link a verse or another note.', 'aria-label': n.ref ? `Note on ${T.refName(n.ref)}` : 'Note', oninput: () => { n.text = area.value; same(n); drawTags(); look(true); just = false; }, onkeydown: keys, onkeyup: e => { if (/^(Arrow|Home|End|Page)/.test(e.key) && !atMenu.open) look(); }, onpointerup: () => setTimeout(look), onfocus: () => look(), onblur: () => away(area, () => { atMenu.shut(); plain = null; shade(); }) });
    const atMenu = menu(t => { const x = typed(); if (!x) return; const at = area.selectionStart; if (t.part) return write(x.sign + t.part, x.from, at); write(wordsFor(t) + ' ', x.from, at + (area.value.startsWith(']]', at) ? 2 : 0)); hold(n, t); drawTags(); }, () => shade());
    const g = ghost(h, area, { marks, take: () => atMenu.open ? atMenu.use() : finish() });
    const wrap = mark => { const [a, z] = [area.selectionStart, area.selectionEnd], t = area.value; if (mark === '**') { write(`**${t.slice(a, z) || 'bold'}**`, a, z); if (a === z) area.setSelectionRange(a + 2, a + 6); return; } const s = t.lastIndexOf('\n', a - 1) + 1, old = t.slice(s).match(/^(?:#+|[-*•>]|\d+[.)])\s+/)?.[0] || ''; write(old === mark ? '' : mark, s, s + old.length); const to = Math.max(s, a - old.length + (old === mark ? 0 : mark.length)); area.setSelectionRange(to, to + z - a); };

    // The link button: type what to link, or choose a verse in the Bible.
    const bar = h('div.linkbar', { hidden: true }), linkHere = linkField(n, 'Type a verse or the name of a note', 'John 3:16, or the name of a note', t => { if (!N.link) startLink(n, area.value.length, area.value.length); addLink(t); });
    const drawBar = () => { const on = N.link?.n === n, page = app.notesPage?.open; bar.hidden = !on; linkBtn.setAttribute('aria-pressed', String(on)); if (on) bar.replaceChildren(h('div.row', h('span.quiet', { style: 'flex:1' }, page ? 'Type what to link:' : `${TAP()} a verse in the Bible, or type it:`), page ? h('button.chip', { onclick: () => app.notesPage.beside() }, icon('book'), 'Choose in the Bible') : null, iconBtn('close', 'Close the link box', () => unlink(true))), linkHere.box); };
    const linkBtn = h('button.chip.linkbtn', { title: 'Link a verse or another note', 'aria-pressed': 'false', onpointerdown: e => { if (!fingers()) e.preventDefault(); }, onclick: () => {
      if (N.link?.n === n) return unlink(true); const [a, z] = [area.selectionStart, area.selectionEnd], live = area.dataset.used ? [a, z] : [area.value.length, area.value.length];
      if (inline) { app.openNote(n.id, true); startLink(n, ...live); } else startLink(n, ...live);
      if (!fingers()) setTimeout(() => $('.linkbar:not([hidden]) input')?.focus(), 40); else { document.activeElement?.blur(); if (!app.notesPage?.open) app.reveal('half'); }
    } }, icon('link'), 'Link');
    area.addEventListener('focus', () => { area.dataset.used = 1; });

    const back = pointing({ k: 'note', id: n.id }), name = h('input.field.titlefield', { value: n.title || '', placeholder: n.ref ? title({ ref: n.ref }) : 'Title', 'aria-label': 'Title', oninput: () => { n.title = name.value; same(n); }, onkeydown: e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); area.focus(); } } });
    const tool = (l, t, m) => h('button.chip', { title: t, 'aria-label': t, onpointerdown: e => e.preventDefault(), onclick: () => wrap(m) }, l);
    drawTags(); if (!reading && !inline || !N.live?.area.isConnected) N.live = { n, area, write, bar: drawBar, tags: drawTags }; if (N.link?.n === n) drawBar();
    const nodes = [
      inline ? null : reading ? h('h3.gloss.big', title(n)) : name,
      inline ? null : h('div.row.notewhere', folderPick(n), n.ref ? h('span.quiet', 'On ', h('button.link', { onclick: target({ k: 'verse', a: n.ref, z: n.ref }).open }, T.refName(n.ref))) : null),
      reading ? h('div.prose.longread.written', { title: `${TAP()} to change it`, onclick: e => { if (!e.target.closest('a') && getSelection().isCollapsed) { N.read = false; again(); focus(); } } }, written(n))
        : h('div.notework', h('div.row.notetools', inline ? null : [tool('Heading', 'Make this line a heading', '# '), tool('Bold', 'Make the chosen words bold (Ctrl+B)', '**'), tool('List', 'Make this line part of a list', '- '), tool('Quote', 'Make this line a quotation', '> ')], linkBtn), bar, h('div.menuhost', g.box, atMenu.box)),
      h('div.stack.links', inline ? null : h('div.sub', { style: 'margin:0' }, 'Links and tags'), tags, quick, tag.box), back];
    nodes.freshen = drawTags; return nodes;
  }
  /** The notes that point to a document, or null. */
  const pointing = app.taggedIn = t => { const l = S.notes.filter(n => n.id !== t.id && allTags(n).some(x => x.k === t.k && x.id === t.id)); return l.length ? h('div', h('div.sub', 'Notes that link here'), h('div.taglist', l.map(n => row({ k: 'note', name: title(n), text: snippet(n), open: () => app.openNote(n.id) })))) : null; };

  // ---------- the panel
  VIEWS.notes = async () => {
    if (app.notesPage?.open) return []; // the page shows them, and one note must not be open in two places
    const n = N.open && (byId(N.open) || (N.draft?.id === N.open ? N.draft : null)); if (N.open && !n) N.open = '';
    if (n) {
      const key = `${n.id}.${N.read}`; if (N.kept?.key === key) { N.kept.nodes.freshen(); return N.kept.all; } // reading on in the Bible leaves the note as it is
      const nodes = editor(n), all = [h('div.row', h('button.link', { style: 'flex:1', onclick: () => { N.open = ''; unlink(); again(); } }, '← All notes'), N.read ? h('button.chip', { onclick: () => { N.read = false; again(); focus(); } }, 'Edit') : h('button.chip', { onclick: () => { if (n.text?.trim()) { N.read = true; unlink(); again(); } } }, 'Done'), app.addButton(() => ({ t: 'note', ref: n.ref, title: title(n), text: app.noteText(n) })), iconBtn('wide', 'Open in Notes, the whole page', () => app.notesPage.show(n.id)), iconBtn('trash', 'Delete this note', () => remove(n))), ...nodes];
      N.kept = { key, nodes, all }; return all;
    }
    const out = [h('div.row', h('button.btn', { onclick: () => app.newNote() }, 'New note'), h('span.quiet', { style: 'flex:1' }, `Saved on ${HERE()} as you type.`), iconBtn('wide', 'Open Notes, the whole page', () => app.notesPage.show()))];
    if (S.v) {
      const id = at(), own = verseNote(id), tagged = tagsOn(id);
      out.push(h('section.versenote', h('h3.gloss', `Note on ${T.refName(id)}`), ...editor(own, true), tagged.length ? h('div', h('div.sub', 'This verse is linked in'), h('div.taglist', tagged.map(row))) : null));
    }
    const box = h('div.taglist'), q = h('input.field', { value: N.q, placeholder: 'Find in my notes', 'aria-label': 'Find in my notes', oninput: () => { N.q = q.value; draw(); } }), pick = (key, name, opts) => { const s = h('select.mini', { 'aria-label': name, onchange: () => { N[key] = s.value; draw(); } }, opts.map(([v, t]) => h('option', { value: v, selected: N[key] === v }, t))); return s; };
    const draw = () => {
      const l = S.notes.filter(n => (N.show === 'all' || N.show === 'verse' && n.ref || N.show === 'free' && !n.ref || N.show === 'f:' + n.folder || n.tags.some(t => t.k === 'topic' && t.id === N.show)) && fits(n, N.q)); sorted(l, N.sort);
      box.replaceChildren(...l.map(n => { const names = n.tags.map(t => target(t)?.name).filter(Boolean); return h('button.tagrow.noterow', { onclick: () => app.openNote(n.id) }, icon('note'), h('span', h('b', title(n)), snippet(n) !== title(n) ? h('span', snippet(n)) : null, names.length ? h('em', names.slice(0, 4).join(' · ') + (names.length > 4 ? ` and ${names.length - 4} more` : '')) : null)); }));
      if (!l.length) box.append(empty(S.notes.length ? 'No notes match.' : 'Your notes will be listed here.'));
    };
    const topics = S.topics.filter(t => S.notes.some(n => n.tags.some(x => x.k === 'topic' && x.id === t.id))), files = folders().filter(f => S.notes.some(n => n.folder === f)); if (!['all', 'verse', 'free'].includes(N.show) && !topics.some(t => t.id === N.show) && !files.some(f => 'f:' + f === N.show)) N.show = 'all'; draw();
    out.push(h('div.stack', h('div.row', h('div.sub', { style: 'flex:1;margin:0' }, `All notes (${S.notes.length})`), pick('show', 'Which notes', [['all', 'All'], ['verse', 'On a verse'], ['free', 'Not on a verse'], ...files.map(f => ['f:' + f, f]), ...topics.map(t => [t.id, t.name])]), pick('sort', 'Order', ORDERS)), q, box, S.notes.length ? h('div.row', h('button.link', { onclick: save }, 'Save all notes as a file')) : null));
    return out;
  };
  const ORDERS = [['new', 'Newest first'], ['bible', 'Bible order'], ['name', 'By name']];
  const fits = (n, q) => { q = q.toLowerCase().trim(); if (!q) return true; const hay = `${title(n)} ${n.text} ${n.folder || ''} ${allTags(n).map(t => target(t)?.name).join(' ')}`.toLowerCase(); return q.split(/\s+/).every(w => hay.includes(w)); };
  const firstVerse = n => n.ref || allTags(n).find(t => t.k === 'verse')?.a || 1e9;
  const sorted = (l, by) => l.sort(by === 'new' ? (a, b) => (b.updated || 0) - (a.updated || 0) : by === 'name' ? (a, b) => title(a).localeCompare(title(b), undefined, { numeric: true }) : (a, b) => firstVerse(a) - firstVerse(b));
  function save() {
    const t = '# My Bible notes\n\n' + [...S.notes].sort((a, b) => (a.ref || 1e9) - (b.ref || 1e9)).map(n => `## ${title(n)}\n\n${n.text}\n${n.folder ? `\nFolder: ${n.folder}\n` : ''}${n.tags.length ? `\nTags: ${n.tags.map(t => target(t)?.name).filter(Boolean).join(', ')}\n` : ''}`).join('\n');
    const a = h('a', { href: URL.createObjectURL(new Blob([t], { type: 'text/markdown' })), download: 'Bible notes.md' }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  /** What the page of notes (notespage.js) works with. */
  app.notebook = { N, ORDERS, byId, title, snippet, first, allTags, target, editor, remove, folders, newFolder, renameFolder, dropFolder, putIn, fits, sorted, firstVerse, save, unlink, drawAim, again, focus, fresh, cut, current: () => N.open && (byId(N.open) || (N.draft?.id === N.open ? N.draft : null)) };

  // ---------- tagging from the other side: put this verse or document in a note
  /** The list of notes where one tag can be switched on and off. */
  app.notePicker = (t, name) => {
    const box = h('div.taglist'), q = h('input.field', { placeholder: 'Find a note, or name a new one', 'aria-label': 'Find a note, or name a new one', autocomplete: 'off', oninput: () => draw() });
    const draw = () => {
      const low = q.value.trim().toLowerCase(), l = S.notes.filter(n => n.id !== t.id && (!low || (title(n) + ' ' + n.text).toLowerCase().includes(low))).sort((a, b) => (b.id === N.open) - (a.id === N.open) || (b.updated || 0) - (a.updated || 0)).slice(0, 12);
      box.replaceChildren(...l.map(n => { const on = n.tags.some(x => sameTag(x, t)); return h('button.tagrow', { type: 'button', 'aria-pressed': String(on), onclick: () => { flip(n, t); toast(on ? `Tag taken off “${title(n)}”` : `Tagged in “${title(n)}”`); draw(); again(); } }, icon('note'), h('span', h('b', title(n)), snippet(n) !== title(n) ? h('span', cut(snippet(n), 90)) : null), h('i', on ? 'Tagged' : '')); }),
        h('button.tagrow', { type: 'button', onclick: () => { $('#dialog').close(); app.newNote({ title: q.value.trim(), tags: [t] }); } }, icon('plus'), h('span', h('b', q.value.trim() ? `New note “${q.value.trim()}”` : `New note about ${name}`))));
    };
    draw(); return h('div.stack', q, box);
  };
  app.tagDialog = (t, name) => app.dialog(`Tag ${name}`, h('p', 'Choose the notes that should point here.'), h('div', { style: 'margin-top:12px' }, app.notePicker(t, name)));
  app.tagButton = (t, name) => h('button.chip', { title: 'Tag this in one of your notes', onclick: () => app.tagDialog(t, name) }, icon('tag'), 'Tag');
  notespage(app);
}
