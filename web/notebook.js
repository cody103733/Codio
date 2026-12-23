// The notebook: notes on a verse or on their own, tagged with verses and with other documents.
// It also draws the two marks in the Bible text: a page for a note on that verse, a tag where something else points to it.
// Tags hold references only: {k: 'verse', a, z}, {k: 'note' | 'study' | 'topic' | 'shelf' | 'sermon', id}, {k: 'doc', id, part}.

import { HERE, TAP } from './phone.js';
import { fixNotes, sameTag } from './merge.js';
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const KINDS = { verse: ['lib', 'Passage'], note: ['note', 'Note'], study: ['study', 'Study'], topic: ['tag', 'Topic'], doc: ['doc', 'Document'], shelf: ['book', 'Printed book'], sermon: ['study', 'Sermon'] };

export default function notebook(app) {
  const { h, $, $$, S, T, api, empty, icon, iconBtn, toast, VIEWS } = app;
  const N = { open: '', read: false, q: '', show: 'all', sort: 'new', draft: null }, again = () => app.refresh('notes');
  const byId = id => S.notes.find(n => n.id === id);
  const at = () => S.v ? T.vid(S.b, S.c, S.v) : 0;
  const here = () => S.v ? { k: 'verse', a: at(), z: T.vid(S.b, S.c, S.end || S.v) } : null;
  const span = (a, z) => { const p = T.unvid(a); return p.v === 1 && z - a + 1 === S.books[p.b - 1].v[p.c - 1] && z > a ? app.chapterName([p.b, p.c]) : T.refName(a, z > a ? z : 0); };
  const first = n => (n.text || '').split('\n').map(l => l.replace(/^[#>*\-\s]+/, '').replace(/\*\*/g, '').trim()).find(Boolean) || '';
  const cut = (t, n) => t.length > n ? t.slice(0, n).replace(/\s\S*$/, '') + '…' : t;
  const title = app.noteTitle = n => n.title?.trim() || (n.ref ? `Note on ${T.refName(n.ref)}` : cut(first(n), 60) || 'Untitled note');
  const snippet = n => cut((n.text || '').replace(/^[#>]+\s*/gm, '').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim(), 170);
  app.fixNotes = () => { S.notes = fixNotes(S.notes); };

  // ---------- tags
  const said = new WeakMap(); // the passages written in the text of a note, found once for each text
  function inText(n) {
    const t = n.text || '', old = said.get(n); if (old?.t === t) return old.l;
    const l = []; for (const m of t.matchAll(T.REF_IN_TEXT)) { const r = T.parseRef(m[0]); if (r?.v) { const x = { k: 'verse', a: T.vid(r.b, r.c, r.v), z: T.vid(r.b, r.c, r.end || r.v) }; if (!l.some(y => sameTag(x, y))) l.push(x); } }
    said.set(n, { t, l }); return l;
  }
  const allTags = n => [...n.tags, ...inText(n).filter(x => !n.tags.some(y => sameTag(x, y)))];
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
  const same = n => { n.updated = Date.now(); const i = S.notes.indexOf(n); if (blank(n)) { if (i >= 0) S.notes.splice(i, 1); } else if (i < 0) S.notes.push(n); app.save('notes'); clearTimeout(soon); soon = setTimeout(paint, 250); };
  const make = (more = {}) => ({ id: uid(), text: '', tags: [], made: Date.now(), ...more });
  const verseNote = id => byId('v' + id) || (N.draft?.ref === id ? N.draft : N.draft = make({ id: 'v' + id, ref: id }));
  const focus = () => setTimeout(() => { const t = $('.panel textarea.notetext'); t?.focus(); t?.setSelectionRange(t.value.length, t.value.length); }, 30);
  /** Opens a note to read. A note on a verse that has none yet opens empty. */
  app.openNote = (id, write) => { const n = byId(id); app.notesTab(); if (!n && /^v\d+$/.test(id)) verseNote(+id.slice(1)); N.open = id; N.read = !write && !!n?.text; app.show('notes'); again(); if (write) focus(); };
  app.newNote = (more = {}) => { const n = N.draft = make(more); if (!blank(n)) same(n); N.open = n.id; N.read = false; app.notesTab(); app.show('notes'); again(); focus(); return n; };
  /** Adds a tag to a note, or takes it off. */
  const flip = (n, t) => { const i = n.tags.findIndex(x => sameTag(x, t)); if (i >= 0) n.tags.splice(i, 1); else n.tags.push(t); same(n); };
  const remove = n => { const i = S.notes.indexOf(n); N.open = ''; N.draft = null; if (i >= 0) { S.notes.splice(i, 1); app.save('notes'); paint(); app.undo(`Deleted “${title(n)}”`, () => { S.notes.splice(i, 0, n); app.save('notes'); paint(); again(); }); } again(); };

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
    if (!S.topics.some(x => x.name.toLowerCase() === t.toLowerCase()) && !(l[0]?.tag.k === 'verse')) l.push({ name: `New topic “${t}”`, icon: 'plus', make: () => { const x = { id: uid(), name: t, about: '', items: [] }; S.topics.push(x); app.save('topics'); return { k: 'topic', id: x.id }; } }, { name: `New note “${t}”`, icon: 'plus', make: () => { const n = make({ title: t }); S.notes.push(n); app.save('notes'); return { k: 'note', id: n.id }; } });
    return l;
  };
  /** Shows choices under a field. Arrow keys move, Enter takes one. */
  function menu(anchor, take) {
    const box = h('div.suggest', { role: 'listbox', hidden: true }); let l = [], on = 0;
    const draw = () => box.replaceChildren(...l.map((x, i) => h('button.tagrow', { type: 'button', role: 'option', 'aria-selected': String(i === on), onpointerdown: e => e.preventDefault(), onclick: () => use(i) }, icon(x.icon || KINDS[x.tag.k][0]), h('span', h('b', x.name), x.extra ? h('span', x.extra) : null), x.tag ? h('i', KINDS[x.tag.k][1]) : null)));
    const use = i => { const x = l[i]; if (!x) return; shutMenu(); take(x.make ? x.make() : x.tag); }, shutMenu = () => { box.hidden = true; l = []; };
    return { box, set: list => { l = list; on = 0; box.hidden = !l.length; draw(); }, shut: shutMenu, get open() { return !box.hidden; },
      key: e => { if (box.hidden) return false; if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { on = (on + (e.key === 'ArrowDown' ? 1 : l.length - 1)) % l.length; draw(); box.children[on].scrollIntoView({ block: 'nearest' }); } else if (e.key === 'Enter' || e.key === 'Tab') use(on); else if (e.key === 'Escape') shutMenu(); else return false; e.preventDefault(); e.stopPropagation(); return true; } };
  }

  const away = (field, m) => setTimeout(() => { if (document.activeElement !== field) m.shut(); }, 120);

  // ---------- one note
  /** The text with headings, lists, bold words and links to the passages in it. */
  function written(text) {
    const rich = t => t.split(/\*\*(.+?)\*\*/g).map((s, i) => i % 2 ? h('b', app.linkify(document.createTextNode(s))) : app.linkify(document.createTextNode(s))), out = []; let ul = null;
    for (const l of text.split('\n')) { const m = l.match(/^\s*[-*•]\s+(.*)/), t = l.match(/^#+\s+(.*)/); if (m) { if (!ul) out.push(ul = h('ul')); ul.append(h('li', rich(m[1]))); continue; } ul = null; if (l.trim()) out.push(t ? h('h4', rich(t[1])) : h('p', rich(l))); }
    return out;
  }
  function editor(n, inline) {
    const tags = h('div.row.notetags'), quick = h('div.row');
    const drawTags = () => {
      const chip = (x, off) => { const g = target(x); return g && h('span.tagchip' + (off ? '' : '.found'), { title: off ? '' : 'Written in the note' }, h('button', { onclick: g.open }, icon(KINDS[x.k][0]), h('span', g.name)), off ? iconBtn('close', `Take off the tag ${g.name}`, () => { flip(n, x); drawTags(); }) : null); };
      const l = allTags(n).filter(x => !(n.ref && x.k === 'verse' && x.a === n.ref && x.z === n.ref)); tags.replaceChildren(...l.map(x => chip(x, n.tags.includes(x))).filter(Boolean));
      const t = here(), old = t && (n.ref && t.a === n.ref && t.z === n.ref || allTags(n).some(x => sameTag(x, t))); quick.replaceChildren(...(t && !old ? [h('button.chip.idea', { onclick: () => { flip(n, t); drawTags(); } }, `+ ${span(t.a, t.z)}`)] : [])); quick.hidden = !quick.children.length;
    };
    const put = t => { if (!n.tags.some(x => sameTag(x, t))) flip(n, t); drawTags(); };
    const field = h('input.field', { placeholder: 'Tag a verse, note, study or book', 'aria-label': 'Add a tag', autocomplete: 'off', oninput: () => tagMenu.set(choices(field.value, n)), onfocus: () => tagMenu.set(choices(field.value, n)), onblur: () => away(field, tagMenu), onkeydown: e => tagMenu.key(e) }), tagMenu = menu(field, t => { put(t); field.value = ''; });
    // Typing @ in the note offers the same choices and writes the name there.
    const typed = () => { const m = area.value.slice(0, area.selectionStart).match(/(?:^|\s)@([^@\n]{0,40})$/); return m && { from: area.selectionStart - m[1].length - 1, q: m[1] }; };
    const area = h('textarea.field.notetext', { value: n.text || '', rows: inline ? 5 : 10, placeholder: n.ref ? 'What do you see here?' : 'Write here. Type @ to tag a verse or a document.', 'aria-label': n.ref ? `Note on ${T.refName(n.ref)}` : 'Note', oninput: () => { n.text = area.value; same(n); drawTags(); const t = typed(); if (t) atMenu.set(choices(t.q, n)); else atMenu.shut(); }, onkeydown: e => atMenu.key(e), onblur: () => away(area, atMenu) });
    const atMenu = menu(area, t => { const x = typed(), g = target(t), at = x ? x.from : area.selectionStart; area.setRangeText(g.name + ' ', at, area.selectionStart, 'end'); n.text = area.value; put(t); same(n); drawTags(); area.focus(); });
    const wrap = mark => { const [a, z] = [area.selectionStart, area.selectionEnd], t = area.value; if (mark === '**') area.setRangeText(`**${t.slice(a, z) || 'bold'}**`, a, z, 'end'); else { const s = t.lastIndexOf('\n', a - 1) + 1; area.setRangeText(mark, s, s, 'end'); area.selectionStart = area.selectionEnd = a + mark.length; } n.text = area.value; same(n); area.focus(); };
    drawTags(); const back = pointing({ k: 'note', id: n.id }), name = h('input.field.titlefield', { value: n.title || '', placeholder: n.ref ? title({ ref: n.ref }) : 'Title', 'aria-label': 'Title', oninput: () => { n.title = name.value; same(n); } });
    const tool = (l, t, m) => h('button.chip', { title: t, 'aria-label': t, onpointerdown: e => e.preventDefault(), onclick: () => wrap(m) }, l), reading = N.read && !inline;
    return [
      inline ? null : reading ? h('h3.gloss.big', title(n)) : name,
      n.ref && !inline ? h('p.quiet', { style: 'margin-top:6px' }, 'On ', h('button.link', { onclick: target({ k: 'verse', a: n.ref, z: n.ref }).open }, T.refName(n.ref))) : null,
      reading ? h('div.prose.longread.written', { title: `${TAP()} to change it`, onclick: e => { if (!e.target.closest('a') && getSelection().isCollapsed) { N.read = false; again(); focus(); } } }, written(n.text)) : h('div.menuhost', area, atMenu.box, inline ? null : h('div.row', { style: 'margin-top:8px' }, tool('Heading', 'Make this line a heading', '# '), tool('Bold', 'Make the chosen words bold', '**'), tool('List', 'Make this line part of a list', '- '))),
      h('div.stack', inline ? null : h('div.sub', { style: 'margin:0' }, 'Tags'), tags, quick, h('div.menuhost', field, tagMenu.box)), back];
  }
  /** The notes that point to a document, or null. */
  const pointing = app.taggedIn = t => { const l = S.notes.filter(n => n.id !== t.id && n.tags.some(x => x.k === t.k && x.id === t.id)); return l.length ? h('div', h('div.sub', 'Tagged in'), h('div.taglist', l.map(n => row({ k: 'note', name: title(n), text: snippet(n), open: () => app.openNote(n.id) })))) : null; };

  // ---------- the panel
  VIEWS.notes = async () => {
    const n = N.open && (byId(N.open) || (N.draft?.id === N.open ? N.draft : null)); if (N.open && !n) N.open = '';
    if (n) return [h('div.row', h('button.link', { style: 'flex:1', onclick: () => { N.open = ''; again(); } }, '← All notes'), N.read ? h('button.chip', { onclick: () => { N.read = false; again(); focus(); } }, 'Edit') : h('button.chip', { onclick: () => { N.read = true; again(); }, disabled: !n.text }, 'Done'), app.addButton(() => ({ t: 'note', ref: n.ref, title: title(n), text: n.text })), iconBtn('trash', 'Delete this note', () => remove(n))), ...editor(n)];
    const out = [h('div.row', h('button.btn', { onclick: () => app.newNote() }, 'New note'), h('span.quiet', { style: 'flex:1' }, `Saved on ${HERE()} as you type.`))];
    if (S.v) {
      const id = at(), own = verseNote(id), tagged = tagsOn(id);
      out.push(h('section.versenote', h('h3.gloss', `Note on ${T.refName(id)}`), ...editor(own, true), tagged.length ? h('div', h('div.sub', 'This verse is tagged in'), h('div.taglist', tagged.map(row))) : null));
    }
    const box = h('div.taglist'), q = h('input.field', { value: N.q, placeholder: 'Find in my notes', 'aria-label': 'Find in my notes', oninput: () => { N.q = q.value; draw(); } }), pick = (key, name, opts) => { const s = h('select.mini', { 'aria-label': name, onchange: () => { N[key] = s.value; draw(); } }, opts.map(([v, t]) => h('option', { value: v, selected: N[key] === v }, t))); return s; };
    const draw = () => {
      const low = N.q.toLowerCase().trim(), l = S.notes.filter(n => (N.show === 'all' || N.show === 'verse' && n.ref || N.show === 'free' && !n.ref || n.tags.some(t => t.k === 'topic' && t.id === N.show)) && (!low || `${title(n)} ${n.text} ${allTags(n).map(t => target(t)?.name).join(' ')}`.toLowerCase().includes(low)));
      const place = n => n.ref || allTags(n).find(t => t.k === 'verse')?.a || 1e9; l.sort(N.sort === 'new' ? (a, b) => (b.updated || 0) - (a.updated || 0) : (a, b) => place(a) - place(b));
      box.replaceChildren(...l.map(n => { const names = n.tags.map(t => target(t)?.name).filter(Boolean); return h('button.tagrow.noterow', { onclick: () => app.openNote(n.id) }, icon('note'), h('span', h('b', title(n)), snippet(n) !== title(n) ? h('span', snippet(n)) : null, names.length ? h('em', names.slice(0, 4).join(' · ') + (names.length > 4 ? ` and ${names.length - 4} more` : '')) : null)); }));
      if (!l.length) box.append(empty(S.notes.length ? 'No notes match.' : 'Your notes will be listed here.'));
    };
    const topics = S.topics.filter(t => S.notes.some(n => n.tags.some(x => x.k === 'topic' && x.id === t.id))); if (!['all', 'verse', 'free'].includes(N.show) && !topics.some(t => t.id === N.show)) N.show = 'all'; draw();
    out.push(h('div.stack', h('div.row', h('div.sub', { style: 'flex:1;margin:0' }, `All notes (${S.notes.length})`), pick('show', 'Which notes', [['all', 'All'], ['verse', 'On a verse'], ['free', 'Not on a verse'], ...topics.map(t => [t.id, t.name])]), pick('sort', 'Order', [['new', 'Newest first'], ['bible', 'Bible order']])), q, box, S.notes.length ? h('div.row', h('button.link', { onclick: save }, 'Save all notes as a file')) : null));
    return out;
  };
  function save() {
    const t = '# My Bible notes\n\n' + [...S.notes].sort((a, b) => (a.ref || 1e9) - (b.ref || 1e9)).map(n => `## ${title(n)}\n\n${n.text}\n${n.tags.length ? `\nTags: ${n.tags.map(t => target(t)?.name).filter(Boolean).join(', ')}\n` : ''}`).join('\n');
    const a = h('a', { href: URL.createObjectURL(new Blob([t], { type: 'text/markdown' })), download: 'Bible notes.md' }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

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
}
