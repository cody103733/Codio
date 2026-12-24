// What the notes page and the study panel share: opening a tag, finding something to link, one note on the screen,
// and the two marks in the Bible text: a page for a note on that verse, a tag where something else points to it.
// The notes themselves, their notebooks and the search are in notecore.js. The page is in notespace.js.
// Tags hold references only: {k: 'verse', a, z}, {k: 'note' | 'study' | 'topic' | 'shelf' | 'sermon', id}, {k: 'doc', id, part}.

import { sameTag } from './merge.js';
import { createEditor } from './editor.js';
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const KINDS = { verse: ['lib', 'Passage'], note: ['note', 'Note'], study: ['study', 'Study'], topic: ['tag', 'Topic'], doc: ['doc', 'Document'], shelf: ['book', 'Printed book'], sermon: ['study', 'Sermon'] };

export default function notebook(app) {
  const { h, $, $$, S, T, api, empty, icon, iconBtn, toast, VIEWS, N } = app;
  const P = { open: '', q: '', pane: null, focus: false, draft: null }, again = () => app.refresh('notes');
  const at = () => S.v ? T.vid(S.b, S.c, S.v) : 0;
  const here = () => S.v ? { k: 'verse', a: at(), z: T.vid(S.b, S.c, S.end || S.v) } : null;
  const span = app.spanName = (a, z) => { const p = T.unvid(a); return p.v === 1 && z - a + 1 === S.books[p.b - 1].v[p.c - 1] && z > a ? app.chapterName([p.b, p.c]) : T.refName(a, z > a ? z : 0); };
  const cut = (t, n) => t.length > n ? t.slice(0, n).replace(/\s\S*$/, '') + '…' : t;
  const title = n => N.title(n);
  const names = n => N.tagsOf(n).map(t => target(t)?.name).filter(Boolean);

  // ---------- tags
  const passage = r => ({ k: 'verse', a: T.vid(r.b, r.c, r.v || 1), z: T.vid(r.b, r.c, r.v ? r.end || r.v : S.books[r.b - 1].v[r.c - 1]) });
  /** The name of what a tag points to and how to open it, or null when it was deleted. */
  function target(t) {
    if (t.k === 'verse') { const p = T.unvid(t.a); return { name: span(t.a, t.z), open: () => app.go(p.b, p.c, p.v, t.z > t.a ? t.z % 1000 : 0) }; }
    if (t.k === 'note') { const n = N.get(t.id); return n && !n.gone ? { name: title(n), open: () => app.openNote(n.id) } : null; }
    if (t.k === 'study') { const s = S.studies.find(s => s.id === t.id); return s && { name: s.title || 'Untitled study', open: () => app.openStudy(s.id) }; }
    if (t.k === 'topic') { const x = S.topics.find(x => x.id === t.id); return x && { name: x.name, open: () => app.openTopic(x.id) }; }
    if (t.k === 'doc') { const m = S.lib.find(m => m.id === t.id); return m && { name: t.name ? `${m.name}: ${t.name}` : m.name, open: () => app.openDocument(m.id, t.part ?? -1) }; }
    if (t.k === 'shelf') { const b = S.shelf.find(b => b.id === t.id); return b && { name: b.title, open: () => app.openPrinted(b.id) }; }
    if (t.k === 'sermon') { const s = S.sermons.find(s => s.id === t.id); return s && { name: s.title || 'Planned sermon', open: () => app.show('sermons') }; }
    return null;
  }
  app.tagTarget = target; app.tagOf = href => tagOf(href); app.tagIcon = t => KINDS[t.k][0];
  const hrefOf = t => `${t.k}:${t.id}${t.k === 'doc' && (t.part ?? -1) >= 0 ? '#' + t.part : ''}`;
  const tagOf = href => { const m = href.match(/^(note|study|topic|doc|shelf|sermon):([^#]+)(?:#(\d+))?$/); return m && { k: m[1], id: m[2], ...(m[3] ? { part: +m[3] } : {}) }; };

  // ---------- where a verse is tagged
  let docs = { at: '', list: [] }; // what the reader's own documents cite in the open chapter
  /** Everything of the reader's that points to a verse, apart from the note on the verse itself. */
  function tagsOn(id) {
    const out = [], add = (k, name, text, open, a) => out.push({ k, name, text, open, a }), seen = new Set();
    for (const x of N.on(id)) if (!x.wide && x.note.ref !== id && !seen.has(x.note.id)) { seen.add(x.note.id); const n = x.note; out.push({ k: 'note', get name() { return title(n); }, get text() { return N.snippet(n, 170); }, open: () => app.openNote(n.id), a: x.a }); }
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
    for (const e of $$('#text .vn')) {
      const v = +e.dataset.v, id = T.vid(S.b, S.c, v), list = tagsOn(id), starts = list.some(x => x.a === id || v === 1 && x.a < id), n = N.get('v' + id), own = n && !n.gone, name = T.refName(id);
      let box = e.nextElementSibling?.classList.contains('vmk') ? e.nextElementSibling : null; const want = `${own ? 1 : 0}.${starts ? list.length : 0}`;
      if (want === '0.0') { box?.remove(); continue; }
      if (!box) e.after(box = h('span.vmk')); if (box.dataset.is === want) continue; box.dataset.is = want;
      const said = `${name} is tagged ${list.length === 1 ? 'once' : list.length + ' times'}`;
      box.replaceChildren(...[own && h('button.mk.own', { title: `Your note on ${name}`, 'aria-label': `Your note on ${name}`, 'data-id': id }, icon('note')),
        starts && h('button.mk.tagged', { title: said, 'aria-label': said, 'aria-haspopup': 'dialog', 'data-id': id, 'data-n': list.length > 1 ? list.length : '' }, icon('tag'))].filter(Boolean));
    }
  }
  app.paintTags = async () => {
    paint(); const key = `${S.b}.${S.c}.${S.lib.filter(m => m.kind === 'book').map(m => m.id + m.count)}`; if (docs.at === key) return;
    docs = { at: key, list: [] }; if (!S.lib.some(m => m.kind === 'book')) return;
    const from = T.vid(S.b, S.c, 1), list = await api(`/api/books?from=${from}&to=${T.vid(S.b, S.c, S.books[S.b - 1].v[S.c - 1])}`).catch(() => []);
    if (docs.at === key) { docs.list = list; paint(); }
  };
  let soon = 0;
  N.subscribe(() => { clearTimeout(soon); soon = setTimeout(paint, 250); });
  $('#text').addEventListener('click', e => {
    const b = e.target.closest('.mk'); if (!b) return;
    e.stopImmediatePropagation(); const id = +b.dataset.id; if (b.matches('.own')) app.openNote('v' + id); else list(b, id);
  }, true);

  /** Every notebook, each before the ones inside it. */
  app.allFolders = () => { const out = [], walk = l => { for (const x of l) { out.push(x); walk(x.kids); } }; walk(N.tree()); return out; };

  // ---------- small windows: menus, lists to pick from, and the passage card
  const pop = h('div', { id: 'pop', hidden: true }); document.body.append(pop); let from = null, onShut = null;
  /** Shows something small beside an element. It closes on Escape or a click elsewhere. */
  app.popup = (anchor, label, kids, { cls = '', focus = true, shut: end } = {}) => {
    if (!pop.hidden && from === anchor) { app.shutPopup(true); return null; }
    app.shutPopup(); from = anchor; onShut = end; pop.className = cls; pop.setAttribute('role', cls === 'menu' ? 'menu' : 'dialog'); pop.setAttribute('aria-label', label); pop.replaceChildren(...[kids].flat(3).filter(Boolean)); pop.hidden = false; pop.scrollTop = 0; app.placePopup();
    if (focus) (pop.querySelector('input:not([type=checkbox])') || pop.querySelector('button'))?.focus({ focusVisible: false, preventScroll: true });
    return pop;
  };
  app.placePopup = () => {
    if (pop.hidden || !from) return; const r = from.getBoundingClientRect?.() || from, vv = globalThis.visualViewport, H = vv ? vv.offsetTop + vv.height : innerHeight, box = pop.getBoundingClientRect();
    const below = H - r.bottom - 14, above = r.top - 14; pop.style.maxHeight = Math.max(160, Math.min(460, Math.max(below, above))) + 'px'; const b = pop.getBoundingClientRect();
    pop.style.left = Math.max(8, Math.min(innerWidth - box.width - 8, r.left)) + 'px'; pop.style.top = Math.max(8, b.height <= below || below >= above ? Math.min(r.bottom + 6, H - b.height - 8) : r.top - b.height - 6) + 'px';
  };
  app.shutPopup = back => { if (pop.hidden) return; pop.hidden = true; const end = onShut; onShut = null; if (back && from?.isConnected) from.focus?.({ preventScroll: true }); from = null; end?.(); };
  document.addEventListener('pointerdown', e => { if (!pop.hidden && !pop.contains(e.target) && !(from?.contains?.(e.target))) app.shutPopup(); }, true);
  document.addEventListener('keydown', e => {
    if (pop.hidden) return; if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); return app.shutPopup(true); }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && pop.contains(document.activeElement)) { const l = $$('button:not(:disabled),input', pop), i = l.indexOf(document.activeElement); e.preventDefault(); e.stopPropagation(); l[(i + (e.key === 'ArrowDown' ? 1 : l.length - 1)) % l.length]?.focus(); }
  }, true);
  addEventListener('resize', () => app.placePopup()); $('#reader').addEventListener('scroll', () => app.shutPopup(), { passive: true });
  /** A menu of [{name, icon, act, off, bad, on}], with null for a line between groups. */
  app.menu = (anchor, label, items) => app.popup(anchor, label, items.filter((x, i, l) => x || i && l[i - 1]).map(x => x ? h('button.mrow' + (x.bad ? '.bad' : ''), { role: x.on === undefined ? 'menuitem' : 'menuitemradio', 'aria-checked': x.on === undefined ? null : String(x.on), disabled: x.off, onclick: () => { app.shutPopup(); x.act(); } }, x.icon ? icon(x.icon) : h('i'), h('span', x.name, x.extra ? h('small', x.extra) : null), x.on ? icon('check') : null) : h('hr')), { cls: 'menu' });
  /** Lets the reader pick a notebook, or make one. take receives its id, or '' for none. */
  app.pickFolder = (anchor, now, take, { none = 'No notebook', skip } = {}) => {
    const rows = h('div'), q = h('input.field', { placeholder: 'Find or name a notebook', 'aria-label': 'Find or name a notebook', autocomplete: 'off', oninput: () => draw(), onkeydown: e => { if (e.key === 'Enter') { e.preventDefault(); $('button', rows)?.click(); } } });
    const use = id => { app.shutPopup(true); take(id); };
    const draw = () => {
      const low = q.value.trim().toLowerCase(), l = app.allFolders().filter(x => x.folder.id !== skip && (!low || x.folder.name.toLowerCase().includes(low)));
      const exact = l.some(x => x.folder.name.toLowerCase() === low); l.sort((a, b) => low ? (b.folder.name.toLowerCase() === low) - (a.folder.name.toLowerCase() === low) : 0);
      rows.replaceChildren(...[!low && none && h('button.mrow', { onclick: () => use('') }, icon('close'), h('span', none), now === '' ? icon('check') : null), ...l.slice(0, 200).map(({ folder: f, depth }) => h('button.mrow', { style: low ? '' : `padding-left:${10 + depth * 16}px`, onclick: () => use(f.id) }, icon('folder'), h('span', f.name, low && f.up ? h('small', N.path(f.up).join(' › ')) : null), now === f.id ? icon('check') : null)),
        low && !exact && h('button.mrow', { onclick: () => use(N.addFolder(q.value.trim(), '').id) }, icon('plus'), h('span', `New notebook “${q.value.trim()}”`))].filter(Boolean)); app.placePopup();
    };
    draw(); return app.popup(anchor, 'Choose a notebook', [q, rows], { cls: 'picker' });
  };
  /** The verses behind a passage, with what can be done with them in the note that is open. */
  function card(t, anchor, pane) {
    const p = T.unvid(t.a), name = span(t.a, t.z), text = h('div.vtext', h('p.quiet', 'Opening…')), last = Math.min(t.z, t.a + 11);
    let ver = app.quoted(); if (/^ESV/i.test(ver) || /^ESV/i.test(app.label(ver))) ver = 'BSB'; let vs = []; // the publisher does not let the ESV be stored in notes
    const put = h('button.btn.plain', { disabled: true, onclick: () => { app.shutPopup(); pane.ed.insert(vs.map(([, x]) => x.trim()).join(' ').replace(/[\\*_[\]~=+`]/g, '\\$&').replace(/^/, '> ') + `\n> ${T.refName(vs[0][0], vs.length > 1 ? vs.at(-1)[0] : 0)} (${app.label(ver)})\n\n`); } }, 'Insert the text');
    const inText = pane && N.plain(pane.note).includes(name);
    app.popup(anchor, name, [h('header', h('b', name), h('span.quiet', app.label(ver)), iconBtn('close', 'Close', () => app.shutPopup(true))), text,
      h('div.row', h('button.btn', { onclick: () => { app.shutPopup(); target(t).open(); } }, 'Open in the Bible'), pane ? put : null, pane && !inText ? h('button.btn.plain', { onclick: () => { app.shutPopup(); pane.ed.insert(name + ' '); } }, 'Write it in the note') : null)], { cls: 'passage', focus: false });
    app.passage(t.a, last, ver).catch(() => []).then(async l => {
      if (!l.length && ver !== 'BSB') { ver = 'BSB'; l = await app.passage(t.a, last, ver).catch(() => []); const s = $('header .quiet', pop); if (s) s.textContent = app.label(ver); }
      vs = l; put.disabled = !l.length; text.replaceChildren(...(l.length ? [h('p', l.map(([id, x], i) => [l.length > 1 ? h('sup', id % 1000) : null, x + (i < l.length - 1 ? ' ' : '')]), t.z > last ? h('span.quiet', ` The first 12 verses of ${t.z % 1000 - p.v + 1}.`) : null)] : [h('p.quiet', 'This passage could not be opened.')])); app.placePopup();
    });
  }
  app.passageCard = card;
  function list(b, id) {
    const all = tagsOn(id);
    app.popup(b, `Where ${T.refName(id)} is tagged`, [h('header', h('b', `${T.refName(id)} is tagged in`), iconBtn('close', 'Close', () => app.shutPopup(true))), h('div.taglist', all.slice(0, 60).map(row)), all.length > 60 ? h('p.quiet', `And ${all.length - 60} more.`) : null, h('div.row', h('button.link', { onclick: () => { app.shutPopup(); const p = T.unvid(id); S.v = p.v; S.end = 0; app.topicDialog(); } }, 'Tag this verse in another note'), all.filter(x => x.k === 'note').length > 1 ? h('button.link', { onclick: () => { app.shutPopup(); app.openNotes({ view: 'all', q: T.refName(id) }); } }, 'See them in Notes') : null)], { cls: 'tags', focus: false });
    $('.tagrow', pop)?.focus({ focusVisible: false });
  }
  const row = x => h('button.tagrow', { onclick: () => { app.shutPopup(); x.open(); } }, icon(KINDS[x.k][0]), h('span', h('b', x.name), x.text && x.text !== x.name ? h('span', cut(x.text, 130)) : null));
  const noteRow = app.noteRow = n => { const text = N.snippet(n, 150), tags = names(n); return h('button.tagrow.noterow', { onclick: () => app.openNote(n.id) }, icon('note'), h('span', h('b', title(n)), text && text !== title(n) ? h('span', text) : null, tags.length ? h('em', tags.slice(0, 4).join(' · ') + (tags.length > 4 ? ` and ${tags.length - 4} more` : '')) : null)); };

  // ---------- finding something to tag
  /** Passages, notes and documents that fit what was typed: [{tag, name, extra}]. */
  function find(q, skip, only) {
    q = q.trim(); const low = q.toLowerCase(), out = [], ok = k => !only || only === k, fits = t => !low || low.split(/\s+/).every(w => (t || '').toLowerCase().includes(w)), add = (tag, name, extra = '') => out.push({ tag, name, extra });
    const r = q && /\d/.test(q) && ok('verse') ? T.parseRef(q) : null; if (r) { const t = passage(r); add(t, span(t.a, t.z)); }
    if (!q && here() && ok('verse')) add(here(), span(here().a, here().z));
    const most = only ? 12 : q ? 5 : 3, lately = (a, b) => (b.updated || 0) - (a.updated || 0);
    if (ok('note')) for (const n of N.query(q ? { q } : { sort: 'updated' }).slice(0, most + 1).filter(n => n !== skip && n.id !== skip?.id).slice(0, most)) add({ k: 'note', id: n.id }, title(n), n.title || n.ref ? N.snippet(n, 60) : '');
    if (ok('topic')) for (const t of S.topics.filter(t => fits(t.name)).slice(0, most)) add({ k: 'topic', id: t.id }, t.name);
    if (ok('study')) for (const s of S.studies.filter(s => fits(s.title)).sort(lately).slice(0, most)) add({ k: 'study', id: s.id }, s.title || 'Untitled study');
    if (ok('doc')) for (const m of S.lib.filter(m => m.kind === 'book' && fits(m.name)).slice(0, most)) add({ k: 'doc', id: m.id }, m.name);
    if (ok('shelf')) for (const b of S.shelf.filter(b => fits(`${b.title} ${b.author}`)).slice(0, most)) add({ k: 'shelf', id: b.id }, b.title, b.author);
    if (q && ok('sermon')) for (const s of S.sermons.filter(s => fits(s.title)).slice(0, most)) add({ k: 'sermon', id: s.id }, s.title);
    return out;
  }
  app.newTopic = name => { name = name.trim(); let x = S.topics.find(x => x.name.toLowerCase() === name.toLowerCase()); if (!x && name) { S.topics.push(x = { id: uid(), name, about: '', items: [] }); app.save('topics'); } return x; };
  const choices = app.tagChoices = (q, skip, only) => {
    const l = find(q, skip, only), t = q.trim(), ok = k => !only || only === k; if (!t || l[0]?.tag.k === 'verse') return l;
    if (ok('topic') && !S.topics.some(x => x.name.toLowerCase() === t.toLowerCase())) l.push({ name: `New topic “${t}”`, icon: 'plus', make: () => ({ k: 'topic', id: app.newTopic(t).id }) });
    if (ok('note')) l.push({ name: `New note “${t}”`, icon: 'plus', make: () => { const n = N.make({ title: t }); N.touch(n); return { k: 'note', id: n.id }; } });
    return l;
  };
  /** Shows choices under a field. Arrow keys move, Enter takes one. */
  function menu(take) {
    const box = h('div.suggest', { role: 'listbox', hidden: true }); let l = [], on = 0;
    const draw = () => box.replaceChildren(...l.map((x, i) => h('button.tagrow', { type: 'button', role: 'option', 'aria-selected': String(i === on), onpointerdown: e => e.preventDefault(), onclick: () => use(i) }, icon(x.icon || KINDS[x.tag.k][0]), h('span', h('b', x.name), x.extra ? h('span', x.extra) : null), x.tag ? h('i', KINDS[x.tag.k][1]) : null)));
    const use = i => { const x = l[i]; if (!x) return; shut(); take(x.make ? x.make() : x.tag); }, shut = () => { box.hidden = true; l = []; };
    return { box, set: list => { l = list; on = 0; box.hidden = !l.length; draw(); if (l.length) box.scrollIntoView({ block: 'nearest' }); }, shut,
      key: e => { if (box.hidden) return false; if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { on = (on + (e.key === 'ArrowDown' ? 1 : l.length - 1)) % l.length; draw(); box.children[on].scrollIntoView({ block: 'nearest' }); } else if (e.key === 'Enter' || e.key === 'Tab') use(on); else if (e.key === 'Escape') shut(); else return false; e.preventDefault(); e.stopPropagation(); return true; } };
  }
  /** A field that finds a passage, note, topic, study or book, and gives its tag to take. */
  app.tagField = (take, skip, ph = 'Add a passage, note, topic, study or book') => {
    const m = menu(t => { take(t); field.value = ''; }), field = h('input.field', { placeholder: ph, 'aria-label': 'Add a passage or link', autocomplete: 'off', oninput: () => m.set(choices(field.value, skip)), onfocus: () => m.set(choices(field.value, skip)), onblur: () => setTimeout(() => { if (document.activeElement !== field) m.shut(); }, 120), onkeydown: e => m.key(e) });
    return h('div.menuhost', field, m.box);
  };

  // ---------- one note, on the page or in the panel
  /** Turns the passages written in a text into places to click. */
  const refs = text => { const out = []; for (const m of text.matchAll(T.REF_IN_TEXT)) { const r = T.parseRef(m[0]); if (r?.v) out.push({ from: m.index, to: m.index + m[0].length, a: T.vid(r.b, r.c, r.v), z: T.vid(r.b, r.c, r.end || r.v) }); } return out; };
  /** Large photos are made smaller, and an iPhone's own kind of photo becomes a JPEG, so every computer can show them. */
  async function lighter(file) {
    const known = /^image\/(png|jpeg|webp|gif)$/.test(file.type); if (known && (file.size < 1.5e6 || file.type === 'image/gif')) return file;
    try {
      const src = URL.createObjectURL(file), i = new Image(); i.src = src; await i.decode().finally(() => URL.revokeObjectURL(src));
      const k = Math.min(1, 2200 / Math.max(i.naturalWidth, i.naturalHeight)), c = h('canvas', { width: Math.round(i.naturalWidth * k), height: Math.round(i.naturalHeight * k) }), x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(i, 0, 0, c.width, c.height);
      const small = await new Promise(ok => c.toBlob(ok, 'image/jpeg', .87)); return small && (!known || small.size < file.size) ? small : file;
    } catch { return file; }
  }
  const pictures = async file => (await api('/api/files', { method: 'POST', body: await lighter(file) })).url;
  const live = new Set(); app.flushNotes = () => { for (const p of live) p.flush(); };
  const clock = t => new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const when = app.noteDay = t => { const d = new Date(t), now = new Date(), days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 864e5); return !t ? '' : days <= 0 ? clock(t) : days === 1 ? 'Yesterday' : days < 7 ? d.toLocaleDateString('en-US', { weekday: 'long' }) : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) }); };
  const wordsIn = n => { const c = N.plain(n).split(/\s+/).filter(Boolean).length; return `${c.toLocaleString('en-US')} ${c === 1 ? 'word' : 'words'}`; };
  /** The parts of a note that can be changed. small is the short form for the verse being read. */
  app.notePane = (n, { small = false, page = false } = {}) => {
    const pane = { note: n }, tags = h('div.row.notetags'), quick = h('div.row'), backs = h('div'), status = h('span.quiet.nstat'), tools = h('div.notetools'), host = h('div.noteedit');
    const isOwn = x => n.ref && x.k === 'verse' && x.a === n.ref && x.z === n.ref;
const said = () => { const w = when(n.updated); status.textContent = `${N.get(n.id) ? `Saved ${w === 'Yesterday' ? 'yesterday' : w}` : 'Saved as you type'} · ${wordsIn(n)}`; };
    const nbook = h('button.nbook', { title: 'Move to a notebook', onclick: () => app.pickFolder(nbook, n.folder || '', id => { if (N.get(n.id)) N.move([n.id], id); else if (id) n.folder = id; else delete n.folder; book(); }) }), book = () => nbook.replaceChildren(icon('folder'), h('span', n.folder ? N.path(n.folder).join(' › ') : 'No notebook'), icon('down'));
    const flip = t => { N.flip(n, t); pane.redraw(); };
    const chip = (x, off) => { const g = target(x); return g && h('span.tagchip' + (off ? '' : '.found'), { title: off ? null : 'Written in the note' }, h('button', { onclick: e => x.k === 'verse' ? card(x, e.currentTarget, pane) : g.open() }, icon(KINDS[x.k][0]), h('span', g.name)), off ? iconBtn('close', `Take off the link to ${g.name}`, () => flip(x)) : null); };
    pane.redraw = () => {
      const all = N.tagsOf(n); tags.replaceChildren(...all.filter(x => !isOwn(x)).slice(0, 80).map(x => chip(x, n.tags.some(y => sameTag(x, y)))).filter(Boolean));
      const t = page ? null : here(), old = t && (isOwn(t) || all.some(x => sameTag(x, t))); quick.replaceChildren(...(t && !old ? [h('button.chip.idea', { onclick: () => flip(t) }, `+ ${span(t.a, t.z)}`)] : [])); quick.hidden = !quick.children.length;
      const l = N.linksTo({ k: 'note', id: n.id }); backs.replaceChildren(...(l.length ? [h('div.sub', 'Notes that link here'), h('div.taglist', l.slice(0, 40).map(noteRow))] : [])); book(); said();
    };
    let slow = 0; const later = () => { clearTimeout(slow); slow = setTimeout(pane.redraw, 300); };
    const items = (q, only) => choices(q, n, only).map(x => ({ name: x.name, extra: x.extra, icon: x.icon || KINDS[x.tag.k][0], kind: x.tag ? KINDS[x.tag.k][1] : '', take: () => {
      const t = x.make ? x.make() : x.tag, name = target(t)?.name || x.name;
      if (t.k === 'verse') { if (!refs(name).some(r => r.a === t.a && r.z === t.z) && !n.tags.some(y => sameTag(y, t))) { N.flip(n, t); later(); } return { text: name }; }
      return { text: only === 'topic' ? '#' + name : name, href: hrefOf(t) };
    } }));
    const name = h('input.field.titlefield', { value: n.title || '', placeholder: n.ref ? `Note on ${T.refName(n.ref)}` : 'Title', 'aria-label': 'Title', oninput: () => { n.title = name.value; N.touch(n); said(); }, onkeydown: e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); pane.ed.focus(); } } });
    pane.ed = createEditor(host, {
      text: n.text || '', compact: small, toolbar: small ? null : tools, label: n.ref ? `Note on ${T.refName(n.ref)}` : 'Note', placeholder: n.ref ? 'What do you see here?' : 'Write here. Type @ to link a verse or a note, or # to add a topic.', icon,
      onChange: t => { if (pane.dead && n.text === t) return; n.text = t; N.touch(n); said(); later(); },
      triggers: { '@': q => items(q), '#': q => items(q, 'topic') }, refs, upload: pictures,
      onRef: (r, el) => card({ k: 'verse', a: r.a, z: r.z }, el, pane),
      onLink: (href, el) => { const t = tagOf(href); if (!t) { if (/^https?:|^mailto:/i.test(href)) window.open(href, '_blank', 'noreferrer'); return; } const g = target(t); if (g) g.open(); else toast('This was deleted.'); },
    });
    pane.focus = end => n.title || n.ref || n.text ? pane.ed.focus(end !== false) : name.focus();
    pane.flush = () => pane.ed.flush(); pane.destroy = () => { if (pane.dead) return; pane.ed.destroy(); pane.dead = true; live.delete(pane); clearTimeout(slow); };
    pane.redraw();
    const links = h('div.notelinks', small ? null : h('div.sub', 'Passages and links'), tags, quick, app.tagField(t => { if (!N.tagsOf(n).some(x => sameTag(x, t))) flip(t); }, n));
    pane.el = h('div.notepane' + (small ? '.small' : page ? '.page' : ''), small ? null : [tools, name, h('div.nmeta', nbook, n.ref ? h('button.link', { onclick: e => card({ k: 'verse', a: n.ref, z: n.ref }, e.currentTarget, pane) }, `On ${T.refName(n.ref)}`) : null, status)], host, links, small ? null : backs);
    pane.nbook = nbook; live.add(pane); return pane;
  };

  // ---------- the panel
  const drop = () => { P.pane?.destroy(); P.pane = null; };
  app.shutPanelNote = () => { drop(); P.draft = null; };
  const verseNote = id => N.get('v' + id) && !N.get('v' + id).gone ? N.get('v' + id) : P.draft?.ref === id ? P.draft : P.draft = N.verseNote(id);
  const opened = id => { const n = N.get(id); return n && !n.gone ? n : P.draft?.id === id ? P.draft : /^v\d+$/.test(id) ? verseNote(+id.slice(1)) : null; };
  const inPanel = (id, write) => { app.notesTab(); P.open = id; P.focus = !!write; app.show('notes'); again(); };
  app.panelNote = inPanel;
  /** Opens a note where the reader is: on the notes page, or in the panel. A note on a verse that has none yet opens empty. */
  app.openNote = (id, write) => app.notesOpen?.() ? app.openNotes({ note: id, write }) : inPanel(id, write);
  app.newNote = (more = {}) => { const n = N.make(more); if (n.text?.trim() || n.title?.trim() || n.tags.length) N.touch(n); if (app.notesOpen?.()) { app.openNotes({ draft: n }); return n; } P.draft = n; inPanel(n.id, true); return n; };
  const remove = n => { drop(); P.open = ''; P.draft = null; if (N.get(n.id)) { N.trash([n.id]); app.undo(`Moved “${cut(title(n), 40)}” to the trash`, () => { N.restore([n.id]); again(); }); } again(); };
  N.subscribe(e => { if (P.pane && e.kind === 'note' && e.ids?.includes(P.pane.note.id) && !P.pane.el.contains(document.activeElement)) P.pane.redraw(); });

  VIEWS.notes = async p => {
    if (app.notesOpen?.()) return [];
    const n = P.open && opened(P.open); if (P.open && !n) P.open = '';
    if (n) {
      const top = P.pane?.note === n ? p?.body?.scrollTop : 0; if (P.pane?.note !== n) { drop(); P.pane = app.notePane(n); } else P.pane.redraw();
      const pane = P.pane; if (P.focus) { P.focus = false; setTimeout(() => pane.focus(), 30); } else if (top) queueMicrotask(() => requestAnimationFrame(() => { p.body.scrollTop = top; }));
      return [h('div.row.nohead', h('button.link', { style: 'flex:1', onclick: () => { drop(); P.open = ''; again(); } }, '← Notes'), app.addButton(() => { pane.flush(); return { t: 'note', ref: n.ref, title: title(n), text: n.text }; }), iconBtn('wide', 'Open on the notes page', () => { pane.flush(); app.openNotes({ note: n.id }); }), iconBtn('trash', 'Move this note to the trash', () => remove(n))), pane.el];
    }
    drop(); const out = [h('div.row', h('button.btn', { onclick: () => app.newNote() }, 'New note'), h('button.btn.plain.withicon', { onclick: () => app.openNotes({}) }, icon('wide'), 'All notes'))];
    if (S.v) {
      const id = at(), own = verseNote(id), tagged = tagsOn(id); P.pane = app.notePane(own, { small: true });
      out.push(h('section.versenote', h('div.row', h('h3.gloss', { style: 'flex:1' }, `Note on ${T.refName(id)}`), iconBtn('wide', 'Open this note', () => { P.pane.flush(); drop(); inPanel(own.id, true); })), P.pane.el, tagged.length ? h('div', h('div.sub', 'This verse is tagged in'), h('div.taglist', tagged.slice(0, 30).map(row)), tagged.length > 30 ? h('button.link', { onclick: () => app.openNotes({ view: 'all', q: T.refName(id) }) }, `See all ${tagged.length}`) : null) : null));
    }
    const box = h('div.taglist'), sub = h('div.sub', { style: 'margin:0' }), more = h('button.link'), q = h('input.field', { type: 'search', value: P.q, placeholder: 'Find in my notes', 'aria-label': 'Find in my notes', oninput: () => { P.q = q.value; draw(); } });
    const draw = () => {
      const s = P.q.trim(), chapter = N.query({ view: 'all', book: S.b, chapter: S.c, sort: 'bible' }), l = s ? N.query({ q: s }) : chapter.length ? chapter : N.query({ sort: 'updated' }), some = l.slice(0, 25);
      sub.textContent = s ? `${l.length.toLocaleString('en-US')} ${l.length === 1 ? 'note' : 'notes'}` : chapter.length ? `Your notes on ${app.chapterName([S.b, S.c])}` : 'Latest notes'; box.replaceChildren(...some.map(noteRow));
      if (!l.length) box.append(empty(S.notes.length ? 'No notes match.' : 'Your notes will be listed here.'));
      more.hidden = !S.notes.length; more.textContent = s && l.length > some.length ? `See all ${l.length.toLocaleString('en-US')} on the notes page` : `See all ${S.notes.length.toLocaleString('en-US')} notes`; more.onclick = () => app.openNotes(s ? { view: 'all', q: s } : { view: 'all' });
    };
    draw(); out.push(h('div.stack', q, sub, box, more)); return out;
  };

  // ---------- tagging from the other side: put this verse or document in a note
  /** The notes that point to a document, or null. */
  app.taggedIn = t => { const l = N.linksTo(t).filter(n => n.id !== t.id); return l.length ? h('div', h('div.sub', 'Tagged in'), h('div.taglist', l.slice(0, 40).map(n => row({ k: 'note', name: title(n), text: N.snippet(n, 130), open: () => app.openNote(n.id) }))), l.length > 40 && t.k === 'topic' ? h('button.link', { onclick: () => app.openNotes({ topic: t.id }) }, `See all ${l.length}`) : null) : null; };
  /** The list of notes where one tag can be switched on and off. */
  app.notePicker = (t, name) => {
    const box = h('div.taglist'), q = h('input.field', { placeholder: 'Find a note, or name a new one', 'aria-label': 'Find a note, or name a new one', autocomplete: 'off', oninput: () => draw() });
    const draw = () => {
      const s = q.value.trim(), all = N.query(s ? { q: s } : { sort: 'updated' }).slice(0, 14), cur = N.get(P.open), l = (cur && !cur.gone && !s ? [cur, ...all.filter(n => n !== cur)] : all).filter(n => n.id !== t.id).slice(0, 12);
      box.replaceChildren(...l.map(n => { const on = n.tags.some(x => sameTag(x, t)); return h('button.tagrow', { type: 'button', 'aria-pressed': String(on), onclick: () => { N.flip(n, t); toast(on ? `Link taken off “${title(n)}”` : `Linked in “${title(n)}”`); draw(); again(); } }, icon('note'), h('span', h('b', title(n)), N.snippet(n, 90) !== title(n) ? h('span', N.snippet(n, 90)) : null), h('i', on ? 'Tagged' : '')); }),
        h('button.tagrow', { type: 'button', onclick: () => { $('#dialog').close(); app.newNote({ title: s, tags: [t] }); } }, icon('plus'), h('span', h('b', s ? `New note “${s}”` : `New note about ${name}`))));
    };
    draw(); return h('div.stack', q, box);
  };
  app.tagDialog = (t, name) => app.dialog(`Tag ${name}`, h('p', 'Choose the notes that should point here.'), h('div', { style: 'margin-top:12px' }, app.notePicker(t, name)));
  app.tagButton = (t, name) => h('button.chip', { title: 'Tag this in one of your notes', onclick: () => app.tagDialog(t, name) }, icon('tag'), 'Tag');
}
