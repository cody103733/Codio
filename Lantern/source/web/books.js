// The reader's own books: Word documents that can be read and searched here, and printed books on the shelf with notes by page.

import { HERE } from './phone.js';
import { findISBN, isISBN } from './barcode.js';
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

export default function books(app) {
  const { h, $, S, T, api, empty, iconBtn, toast, dialog, VIEWS } = app;
  const B = { tab: 'docs', doc: '', part: -1, book: '', q: '' }, again = () => app.refresh('books');
  const docs = () => S.lib.filter(m => m.kind === 'book').sort((a, b) => a.name.localeCompare(b.name));
  const keep = b => { b.updated = Date.now(); app.save('shelf'); app.paintTags(); };
  const refOf = n => n.a ? T.refName(n.a, n.z > n.a ? n.z : 0) : '';
  app.openDocument = (id, part = -1) => { Object.assign(B, { tab: 'docs', doc: id, part }); app.show('books'); again(); };

  app.openPrinted = id => { Object.assign(B, { tab: 'shelf', book: id }); app.show('books'); again(); };

  // ---------- documents
  const file = h('input', { type: 'file', multiple: true, hidden: true, accept: '.docx,.md,.txt', onchange: () => add([...file.files]) });
  async function add(files) {
    for (const f of files) {
      toast(`Adding ${f.name}…`);
      try { const r = await api(`/api/library?kind=book&name=${encodeURIComponent(f.name)}`, { method: 'POST', body: f }); S.lib = r.library; Object.assign(B, { tab: 'docs', doc: r.added[0], part: -1 }); toast(`Added “${S.lib.find(m => m.id === r.added[0]).name}”`); }
      catch (e) { toast(e.message); }
    }
    file.value = ''; again();
  }
  const hitRow = x => h('button.hit', { onclick: () => app.openDocument(x.id, x.n) }, h('strong', x.key), h('span.quiet', `${x.book}. `), x.text);
  async function documents() {
    const list = docs(), pick = h('button.btn', { onclick: () => file.click() }, 'Add a document');
    if (!list.length) return [h('div', h('h3.gloss', 'Your own documents'), empty('Add sermons, notes or lessons you wrote in Word. Lantern splits them at their headings, makes their Bible references into links, and shows them beside the verses they mention.')), h('div.row', pick, file), empty(`Word files (.docx), Markdown and plain text work. Pictures are left out. The files stay on ${HERE()}, and the originals are not changed.`)];
    const field = h('input.field', { value: B.q, placeholder: 'Search your documents', 'aria-label': 'Search your documents' }), form = h('form.row', { style: 'flex-wrap:nowrap', onsubmit: e => { e.preventDefault(); B.q = field.value.trim(); again(); } }, field, h('button.btn', 'Search'));
    const out = [form];
    if (B.q) { const got = await api('/api/books?q=' + encodeURIComponent(B.q)); out.push(h('div', h('div.sub', got.length === 200 ? 'The first 200 parts' : `${got.length} ${got.length === 1 ? 'part' : 'parts'}`), got.length ? h('div.hits', got.map(hitRow)) : empty('None of your documents has these words.')), h('p', h('button.link', { onclick: () => { B.q = ''; again(); } }, 'Clear the search'))); }
    out.push(h('div', h('div.sub', 'Documents'), h('div.found', list.map(m => h('button.found-row', { onclick: () => app.openDocument(m.id) }, h('b', m.name), h('span.quiet', `${m.count} ${m.count === 1 ? 'part' : 'parts'}`))))), h('div.row', pick, file), empty('To update a document, add it again with the same file name.'));
    return out;
  }
  async function document_() {
    const meta = S.lib.find(m => m.id === B.doc), { parts } = await api('/api/book/' + encodeURIComponent(B.doc)), to = n => { B.part = n; again(); };
    if (B.part < 0 || !parts[B.part]) {
      const gone = h('button.link', { onclick: async () => { if (!gone.dataset.sure) { gone.dataset.sure = 1; gone.textContent = `Remove “${meta.name}” from Lantern?`; return; } S.lib = await api('/api/library/' + B.doc, { method: 'DELETE' }); B.doc = ''; again(); } }, 'Remove');
      return [h('button.link', { onclick: () => { B.doc = ''; again(); } }, '← My books'), h('div', h('h3.gloss.big', meta.name), empty(`${parts.reduce((n, p) => n + p.words, 0).toLocaleString('en-US')} words`)), h('div.row', app.tagButton({ k: 'doc', id: B.doc }, `“${meta.name}”`)), app.taggedIn({ k: 'doc', id: B.doc }), h('div.found', parts.map((p, i) => h('button.found-row', { onclick: () => to(i) }, h('b', p.name), h('span.quiet', p.words ? `${p.words.toLocaleString('en-US')} words` : '')))), h('div.row', gone)];
    }
    const e = await api(`/api/dict/${B.doc}/${B.part}`), body = h('div.prose.longread', app.safe(e.html));
    const nav = () => h('div.row', h('button.btn.plain', { disabled: !B.part, onclick: () => to(B.part - 1) }, 'Back'), h('button.btn.plain', { disabled: B.part >= parts.length - 1, onclick: () => to(B.part + 1) }, 'Next'));
    return [h('div.row', h('button.link', { onclick: () => to(-1) }, `← ${meta.name}`)), h('h3.gloss.big', e.key), e.html ? body : empty('This heading has no text of its own.'), h('div.row', nav(), app.addButton(() => { const s = getSelection(), some = !s.isCollapsed && body.contains(s.anchorNode) ? s.toString().trim() : ''; return { t: 'quote', source: `${meta.name}, ${e.key}`, text: some || body.innerText.replace(/\n{3,}/g, '\n\n').trim() }; }, 'Add to study. To add only a part, select it first'), app.tagButton({ k: 'doc', id: B.doc, part: B.part, name: e.key }, `“${e.key}”`))];
  }

  // ---------- printed books
  function edit(b, isNew) {
    const f = (k, name, ph = '') => h('label', h('span', name), h('input.field', { value: b[k] || '', placeholder: ph, 'data-k': k })), msg = h('p.quiet');
    const isbn = f('isbn', 'ISBN', '978…'), form = h('form.stack', { onsubmit: e => { e.preventDefault(); for (const i of form.querySelectorAll('[data-k]')) b[i.dataset.k] = i.value.trim(); if (!b.title) { msg.className = 'bad'; msg.textContent = 'Type a title.'; return; } if (isNew) S.shelf.push(b); keep(b); $('#dialog').close(); Object.assign(B, { tab: 'shelf', book: b.id }); app.show('books'); again(); } },
      isbn, h('div.row', h('button.btn.plain', { type: 'button', onclick: () => look() }, 'Look up this number'), h('button.btn.plain', { type: 'button', onclick: () => scan(n => { set('isbn', n); look(); }) }, 'Read the barcode')), msg, f('title', 'Title'), f('author', 'Author'), f('year', 'Year'), f('place', 'Where it is', 'Office, top shelf'), h('div.row', h('button.btn', 'Save')));
    const set = (k, v) => { form.querySelector(`[data-k=${k}]`).value = v; };
    const look = async () => { const n = form.querySelector('[data-k=isbn]').value; msg.className = 'quiet'; if (!isISBN(n)) { msg.className = 'bad'; msg.textContent = 'This is not a book number. Check the digits.'; return; } msg.textContent = 'Asking the Open Library…'; try { const r = await api('/api/isbn/' + n.replace(/[^\dXx]/g, '')); for (const k of ['title', 'author', 'year']) if (r[k]) set(k, r[k]); msg.textContent = 'Found. Check it, then save.'; } catch (e) { msg.className = 'bad'; msg.textContent = e.message[0].toUpperCase() + e.message.slice(1).replace(/\.?$/, '.'); } };
    const box = h('div', form, h('p.quiet', { style: 'margin-top:12px' }, 'Lookup sends only the book’s number to openlibrary.org, a free catalog run by the Internet Archive.')); dialog(isNew ? 'Add a printed book' : 'Edit book', box);
    /** Reads a barcode with the camera when there is one, and from a photo otherwise. */
    function scan(done) {
      const area = h('div.scan'), photo = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true, onchange: async () => {
        const f = photo.files[0]; if (!f) return; const pic = await createImageBitmap(f).catch(() => null); if (!pic) { msg.className = 'bad'; msg.textContent = 'This picture could not be opened.'; return; }
        for (const size of [1000, 1800, 700]) { const n = see(pic, pic.width, pic.height, size); if (n) { area.remove(); return done(n); } }
        msg.className = 'bad'; msg.textContent = 'No barcode was found. Hold the camera straight and closer, or type the number.';
      } });
      form.querySelector('.scan')?.remove(); msg.className = 'quiet'; msg.textContent = ''; msg.before(area); area.append(photo);
      const still = () => photo.click(); if (S.ios || !navigator.mediaDevices?.getUserMedia) return still();
      navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } } }).then(stream => {
        const video = h('video', { autoplay: true, muted: true, playsInline: true }), stop = () => { clearInterval(t); for (const k of stream.getTracks()) k.stop(); area.remove(); };
        video.srcObject = stream; area.append(video, h('div.row', h('button.link', { type: 'button', onclick: stop }, 'Stop the camera'), h('button.link', { type: 'button', onclick: still }, 'Use a picture'))); msg.textContent = 'Hold the barcode in front of the camera.';
        const t = setInterval(() => { if (!area.isConnected || !$('#dialog').open) return stop(); if (!video.videoWidth) return; const n = see(video, video.videoWidth, video.videoHeight, 1000); if (n) { stop(); done(n); } }, 200);
      }, () => { msg.textContent = 'No camera could be used. Choose a picture of the barcode, or type the number.'; area.append(h('button.btn.plain', { type: 'button', onclick: still }, 'Choose a picture')); });
    }
  }
  function see(pic, w, hi, size) { const k = Math.min(1, size / Math.max(w, hi)), c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(hi * k); const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(pic, 0, 0, c.width, c.height); return findISBN(x.getImageData(0, 0, c.width, c.height)); }
  const newBook = () => edit({ id: uid(), isbn: '', title: '', author: '', year: '', place: '', notes: [] }, true);

  function shelf() {
    const list = h('div.found'), field = h('input.field', { placeholder: 'Find a title, author or note', 'aria-label': 'Find on your shelf', oninput: () => draw() });
    const draw = () => { const q = field.value.trim().toLowerCase(), l = S.shelf.filter(b => [b.title, b.author, b.place, ...b.notes.map(n => n.text)].join(' ').toLowerCase().includes(q)).sort((a, b) => a.title.localeCompare(b.title)); list.replaceChildren(...l.map(b => h('button.found-row', { onclick: () => { B.book = b.id; again(); } }, h('b', b.title), h('span.quiet', [b.author, b.place].filter(Boolean).join(', '))))); if (!l.length) list.append(empty('Nothing on your shelf matches.')); };
    if (!S.shelf.length) return [h('div', h('h3.gloss', 'Printed books'), empty('List the books on your shelf by their barcode, and note which page speaks about which verse. Lantern then reminds you of them when you study that verse.')), h('div.row', h('button.btn', { onclick: newBook }, 'Add a book')), empty('Lantern keeps the title and your notes, not the text of the book.')];
    draw(); return [field, list, h('div.row', h('button.btn', { onclick: newBook }, 'Add a book'))];
  }
  function printed(b) {
    const page = h('input.field', { placeholder: 'Page', 'aria-label': 'Page', style: 'width:6em' }), ref = h('input.field', { placeholder: 'John 3:16', 'aria-label': 'Passage', value: S.v ? T.refName({ b: S.b, c: S.c, v: S.v, end: S.end }) : '', style: 'flex:1' }), text = h('textarea.field', { rows: 3, placeholder: 'What the book says there', 'aria-label': 'Note' });
    const put = e => { e.preventDefault(); const r = ref.value.trim() && T.parseRef(ref.value); if (ref.value.trim() && !r) return toast('Type a passage such as John 3:16, or leave it empty.'); if (!text.value.trim() && !page.value.trim()) return toast('Type a page or a note.'); const a = r ? T.vid(r.b, r.c, r.v || 1) : 0; b.notes.push({ id: uid(), page: page.value.trim(), a, z: r ? T.vid(r.b, r.c, r.v ? r.end || r.v : S.books[r.b - 1].v[r.c - 1]) : 0, text: text.value.trim() }); keep(b); again(); };
    const undo = (msg, back) => app.undo(msg, () => { back(); app.save('shelf'); again(); });
    return [h('button.link', { onclick: () => { B.book = ''; again(); } }, '← Printed books'), h('div', h('h3.gloss.big', b.title), h('p.quiet', [b.author, b.year, b.place, b.isbn && `ISBN ${b.isbn}`].filter(Boolean).join(' · '))), h('div.row', app.tagButton({ k: 'shelf', id: b.id }, `“${b.title}”`)), app.taggedIn({ k: 'shelf', id: b.id }),
      b.notes.length ? h('div.stack', b.notes.map(n => h('div.card', h('div.row', h('b', { style: 'flex:1' }, n.page ? `Page ${n.page}` : 'Note'), n.a ? h('button.link', { onclick: () => { const r = T.unvid(n.a); app.go(r.b, r.c, r.v, n.z > n.a ? n.z % 1000 : 0); } }, refOf(n)) : null, iconBtn('trash', 'Delete', () => { const i = b.notes.indexOf(n); b.notes.splice(i, 1); keep(b); again(); undo('Deleted', () => b.notes.splice(i, 0, n)); })), n.text ? h('p', n.text) : null, h('div.row.small', app.addButton(() => ({ t: 'quote', source: [b.author, b.title, n.page && `page ${n.page}`].filter(Boolean).join(', '), text: n.text })))))) : empty('No notes from this book yet.'),
      h('form.stack', { onsubmit: put }, h('div.sub', 'Add a note'), h('div.row', { style: 'flex-wrap:nowrap' }, page, ref), text, h('div.row', h('button.btn', 'Add note'))),
      h('div.row', h('button.link', { onclick: () => edit(b) }, 'Edit'), h('button.link', { onclick: () => { const i = S.shelf.indexOf(b); S.shelf.splice(i, 1); app.save('shelf'); B.book = ''; again(); undo(`Removed “${b.title}”`, () => S.shelf.splice(i, 0, b)); } }, 'Remove from the shelf'))];
  }
  VIEWS.books = async () => {
    const tabs = h('div.seg.fill', [['docs', 'Documents'], ['shelf', 'Printed books']].map(([k, n]) => h('button', { 'aria-pressed': String(B.tab === k), onclick: () => { B.tab = k; B.doc = B.book = ''; again(); } }, n)));
    if (B.tab === 'docs') return [tabs, ...(docs().some(m => m.id === B.doc) ? await document_() : await documents())];
    const b = S.shelf.find(x => x.id === B.book); return [tabs, ...(b ? printed(b) : shelf())];
  };

  /** What the reader's own books say about a verse: [name, open] pairs. */
  app.ownBooksAt = async id => {
    const c = Math.floor(id / 1000), out = docs().length ? (await api(`/api/books?from=${id}&to=${id}`)).map(x => [`${x.book}: ${x.key}`, () => app.openDocument(x.id, x.n)]) : [];
    for (const b of S.shelf) for (const n of b.notes) if (n.a && n.a <= id && n.z >= id) out.push([`${b.title}${n.page ? `, page ${n.page}` : ''}`, () => app.openPrinted(b.id)]);
    return out;
  };
}
