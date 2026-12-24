// The heart of the notes: finding, counting, linking and filing them, fast enough for many thousands.
// Nothing here touches the page, so the tests run it as it is. The screens (notespace.js, notebook.js) use app.N.
//
// note = {id, ref?, title, text, tags, made, updated, folder?, pin?, gone?}; S.notes holds the live ones, S.trash those with `gone`.
// folder (a "notebook" on screen) = {id, name, up, n}. Tags and folders that point to something deleted are ignored.
// Always change a note through this file, or call N.touch(note) after changing its title, text or tags.

import { fixNotes, sameTag } from './merge.js';
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const DAY = 864e5, KEEP = 30 * DAY; // how long a note stays in the trash
const cut = (t, n) => t.length > n ? t.slice(0, n).replace(/\s\S*$/, '') + '…' : t;
const flatten = s => s.replace(/\s+/g, ' ').trim();

// ---------- the text without its markup
const HREF = String.raw`(?:https?:|mailto:|\/files\/|note:|topic:|study:|doc:|shelf:|sermon:)(?:[^()\s]|\([^()\s]*\))*`;
const PICTURE = new RegExp(String.raw`!\[([^\]\n]*)\]\(${HREF}\)`, 'g'), LINK = new RegExp(String.raw`\[((?:\\.|[^\]\\\n])+)\]\(${HREF}\)`, 'g');
const PAIRS = [['**', /\*\*(?=\S)(.+?)(?<=\S)\*\*/g], ['~~', /~~(?=\S)(.+?)(?<=\S)~~/g], ['==', /==(?=\S)(.+?)(?<=\S)==/g], ['++', /\+\+(?=\S)(.+?)(?<=\S)\+\+/g], ['*', /(?<![\d*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![\d*])/g]];
const ESCAPED = /\\([\\`*_{}[\]()#+\-.!~=<>|])/g, HIDDEN = /[\ue000-\ue07f]/g;
function strip(t, lists) {
  if (!/[*~=+[\\#>\-_•]/.test(t)) return t;
  const slash = t.includes('\\'); if (slash) t = t.replace(ESCAPED, (_, c) => String.fromCharCode(0xe000 + c.charCodeAt(0)));
  if (/^[ \t]*[#>\-*•_]/m.test(t)) {
    t = t.replace(/^[ \t]*(?:-{3,}|\*{3,}|_{3,})[ \t]*$/gm, '').replace(/^[ \t]*(?:>[ \t]?)+/gm, '').replace(/^[ \t]*#{1,6}[ \t]+/gm, '');
    t = lists ? t.replace(/^[ \t]*[-*•][ \t]+(?:\[([ xX])\][ \t]+)?/gm, (_, x) => x ? x === ' ' ? '☐ ' : '☑ ' : '- ') : t.replace(/^[ \t]*[-*•][ \t]+(?:\[[ xX]\][ \t]+)?/gm, '');
  }
  if (t.includes('](')) t = t.replace(PICTURE, (_, alt) => /\.\w{3,4}$/.test(alt) ? '' : alt).replace(LINK, '$1');
  for (const [mark, re] of PAIRS) if (t.includes(mark)) t = t.replace(re, '$1');
  return slash ? t.replace(HIDDEN, c => String.fromCharCode(c.charCodeAt(0) - 0xe000)) : t;
}
/** The words of a note, without any markup. Line breaks stay. */
export const plainText = t => strip(t || '', false);
/** The same with simple lists ("- ", "1. ", "☐ "), for studies, printing and Word files. */
export const simpleText = t => strip(t || '', true).replace(/\n{3,}/g, '\n\n').trim();

// ---------- comparing words without case and accents
const fold = s => (/[^\x00-\x7f]/.test(s) ? s.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase().replace(/ς/g, 'σ').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-') : s.toLowerCase()).replace(/\s+/g, ' ');
const inWord = c => c < 128 ? c > 47 && c < 58 || c > 96 && c < 123 || c > 64 && c < 91 : /[\p{L}\p{N}]/u.test(String.fromCharCode(c));
/** Where a word or phrase starts in folded text, at the start of a word, or -1. */
function spot(text, w, from = 0) {
  const loose = !inWord(w.charCodeAt(0)) || w.charCodeAt(0) >= 0x2e80; // Chinese and Japanese have no spaces between words
  for (let i = text.indexOf(w, from); i >= 0; i = text.indexOf(w, i + 1)) if (loose || !i || !inWord(text.charCodeAt(i - 1))) return i;
  return -1;
}
/** Folded text with the place of each letter in the original, for marking what was found. */
function foldMap(s) {
  if (!/[^\x00-\x7f]/.test(s)) return { f: s.toLowerCase(), at: i => i };
  let f = ''; const at = []; let i = 0;
  for (const c of s) { const x = fold(c); for (let k = 0; k < x.length; k++) at.push(i); f += x; i += c.length; }
  at.push(s.length); return { f, at: i => at[i] };
}

export default function notecore(app) {
  const { S, T } = app;
  S.notes ||= []; S.trash ||= []; S.folders ||= [];
  const keyOf = t => t.k === 'verse' ? `v:${t.a}-${t.z}` : `${t.k}:${t.id}`;

  // ---------- what one text holds: worked out once and kept while the text stays the same
  const known = new WeakMap(), refs = new Map(); // refs: "John 3:16" to its tag
  function passage(s) {
    let x = refs.get(s); if (x !== undefined) return x;
    const r = T.parseRef(s); x = r?.v ? { k: 'verse', a: T.vid(r.b, r.c, r.v), z: T.vid(r.b, r.c, r.end || r.v) } : null;
    if (refs.size > 20000) refs.clear(); refs.set(s, x); return x;
  }
  const digit = c => c > 47 && c < 58;
  function written(plain) { // the passages in the text; every one holds a colon between digits, so only those places are read
    const out = [], seen = new Set();
    for (let i = plain.indexOf(':'), done = 0; i >= 0; i = plain.indexOf(':', i + 1)) {
      if (i < done || !digit(plain.charCodeAt(i - 1)) || !digit(plain.charCodeAt(i + 1))) continue;
      let from = Math.max(0, i - 26); while (from > 0 && from > i - 60 && /\S/.test(plain[from - 1])) from--;
      const part = plain.slice(from, i + 9);
      for (const m of part.matchAll(T.REF_IN_TEXT)) { const end = from + m.index + m[0].length; if (from + m.index > i || end <= i) continue; const x = passage(m[0]); done = end; if (x && !seen.has(keyOf(x))) { seen.add(keyOf(x)); out.push(x); } }
    }
    return out;
  }
  function linked(text) {
    const out = []; if (!text.includes('](')) return out;
    for (const m of text.matchAll(/\]\((note|topic|study|doc|shelf|sermon):([^()\s#]+)(?:#(-?\d+))?\)/g)) { let id = m[2]; try { id = decodeURIComponent(id); } catch { /* as written */ } const x = { k: m[1], id }; if (m[3] && +m[3] >= 0) x.part = +m[3]; if (!out.some(y => sameTag(x, y))) out.push(x); }
    return out;
  }
  function read(n) {
    const text = n.text || '', d = known.get(n); if (d && d.text === text) return d;
    const plain = plainText(text), x = { text, plain, found: [...written(plain), ...linked(text)], head: null, name: '', fname: '', fold: null }; known.set(n, x); return x;
  }
  const firstLine = p => { for (let i = 0; i < p.length;) { let j = p.indexOf('\n', i); if (j < 0) j = p.length; const l = p.slice(i, j).trim(); if (l) return l; i = j + 1; } return ''; };
  function title(n) {
    const d = read(n), own = n.title || ''; if (d.head === own && d.ref === n.ref) return d.name;
    d.head = own; d.ref = n.ref; d.name = own.trim() || (n.ref ? `Note on ${T.refName(n.ref)}` : cut(firstLine(d.plain), 60) || 'Untitled note'); d.fname = fold(d.name); return d.name;
  }
  const folded = n => { const d = read(n); if (d.fold === null) d.fold = fold(d.plain); return d.fold; };
  const plain = n => read(n).plain;
  function snippet(n, len = 170) {
    let p = plain(n); if (!n.title?.trim() && !n.ref) { const l = firstLine(p); if (l.length <= 60) p = p.slice(p.indexOf(l) + l.length); } // that line is the title already
    return cut(flatten(p.slice(0, len * 4)), len);
  }
  const tagsOf = n => { const own = n.tags || [], keys = new Set(own.map(t => keyOf(t) + '#' + (t.part ?? -1))); return [...own, ...read(n).found.filter(t => !keys.has(keyOf(t) + '#' + (t.part ?? -1)))]; };
  const passages = n => { const out = n.ref ? [{ a: n.ref, z: n.ref }] : []; for (const t of tagsOf(n)) if (t.k === 'verse' && !out.some(x => x.a === t.a && x.z === t.z)) out.push({ a: t.a, z: t.z }); return out; };

  // ---------- the index: which notes touch a chapter or point to a thing
  const recs = new Map(), byChapter = new Map(), byKey = new Map(); // recs: id to {n, ...}, live notes only
  let ready = false, warmed = false, todo = 0, turn = 0, tally = null, tallyC = new Map(), names = null;
  const verses = ch => S.books[Math.floor(ch / 1000) - 1]?.v[ch % 1000 - 1] || 0;
  function chapters(a, z) {
    const out = [], end = Math.floor(Math.max(a, z) / 1000); let c = Math.floor(a / 1000);
    while (c <= end) { const b = S.books[Math.floor(c / 1000) - 1]; if (!b) break; if (c % 1000 > b.v.length) { c = (Math.floor(c / 1000) + 1) * 1000 + 1; continue; } if (c % 1000) out.push(c); c++; }
    return out;
  }
  /** Longer than any one chapter it touches: such a tag is about a section or a book, not about each verse. */
  function wide(a, z) {
    if (Math.floor(a / 1000) === Math.floor(z / 1000)) return false; const l = chapters(a, z); if (l.length < 2) return false;
    let n = verses(l[0]) - a % 1000 + 1 + z % 1000; for (const c of l.slice(1, -1)) n += verses(c); return n > Math.max(...l.map(verses));
  }
  const put = (map, k, r) => { const s = map.get(k); if (s) s.add(r); else map.set(k, new Set([r])); }, off = (map, k, r) => { const s = map.get(k); if (s?.delete(r) && !s.size) map.delete(k); };
  function leave(id) { const r = recs.get(id); if (!r) return; for (const c of r.ch) off(byChapter, c, r); for (const k of r.keys) off(byKey, k, r); recs.delete(id); tally = names = null; tallyC.clear(); }
  /** Puts a note in the index. True when more than its words changed. */
  function enter(n) {
    const spans = passages(n), ch = spans.length === 1 && spans[0].a === spans[0].z ? [Math.floor(spans[0].a / 1000)] : [...new Set(spans.flatMap(s => chapters(s.a, s.z)))];
    const keys = [...new Set(tagsOf(n).filter(t => t.k !== 'verse').map(keyOf))], shape = `${n.folder || ''}|${n.pin ? 1 : ''}|${n.ref || ''}|${spans.map(s => `${s.a}-${s.z}`)}|${keys}`, old = recs.get(n.id);
    if (old && old.n === n && old.shape === shape) return false;
    leave(n.id); const r = { n, spans, ch, keys, shape, books: [...new Set(ch.map(c => Math.floor(c / 1000)))] }; recs.set(n.id, r);
    for (const c of ch) put(byChapter, c, r); for (const k of keys) put(byKey, k, r); tally = names = null; tallyC.clear(); return true;
  }
  /** Everything is indexed after this. Usually warm() did it long before. */
  function ensure() { if (ready) return; for (; todo < S.notes.length; todo++) enter(S.notes[todo]); ready = true; }
  function warm() { // small steps, so the page never stops answering
    const me = ++turn; let k = 0;
    const step = () => {
      if (me !== turn) return; const end = performance.now() + 14;
      if (!ready) { while (todo < S.notes.length && performance.now() < end) enter(S.notes[todo++]); if (todo >= S.notes.length) { ready = true; emit('list', []); } }
      else { while (k < S.notes.length && performance.now() < end) { title(S.notes[k]); folded(S.notes[k++]).indexOf('\u0001'); /* reading it once lets the browser lay it out for fast searching */ } if (k >= S.notes.length) { warmed = true; return; } }
      setTimeout(step, 0);
    };
    setTimeout(step, 0);
  }
  /** Starts over, after S.notes was filled or replaced as a whole. */
  function reset() { recs.clear(); byChapter.clear(); byKey.clear(); tally = names = null; tallyC.clear(); ready = warmed = false; todo = 0; warm(); }

  // ---------- telling the screens
  const subs = new Set(), RANK = { note: 0, list: 1, folders: 2 }; let news = null;
  function emit(kind, ids) {
    if (news) { if (RANK[kind] > RANK[news.kind]) news.kind = kind; for (const i of ids) news.ids.add(i); return; }
    news = { kind, ids: new Set(ids) }; setTimeout(() => { const e = { kind: news.kind, ids: [...news.ids] }; news = null; for (const f of [...subs]) try { f(e); } catch (x) { console.error(x); } }, 0);
  }

  // ---------- looking up
  const live = id => ready ? recs.get(id)?.n : S.notes.find(n => n.id === id), binned = id => S.trash.find(n => n.id === id), get = id => live(id) || binned(id);
  const list = ids => [ids].flat().map(x => typeof x === 'object' ? x : get(x)).filter(Boolean);
  const holds = n => { ensure(); return recs.get(n.id)?.n === n || S.trash.includes(n); };
  /** Notes touching a passage, one entry for each: {note, a, z, own, wide?, all}. a and z are the closest passage, all has every one. */
  function on(a, z = a) {
    ensure(); if (z < a) z = a; const seen = new Set(), out = [];
    for (const c of chapters(a, z)) for (const r of byChapter.get(c) || []) {
      if (seen.has(r)) continue; seen.add(r); const all = []; for (const s of r.spans) if (s.a <= z && s.z >= a) all.push(wide(s.a, s.z) ? { ...s, wide: true } : { ...s });
      if (!all.length) continue; if (all.length > 1) all.sort((x, y) => !!x.wide - !!y.wide || x.z - x.a - (y.z - y.a) || x.a - y.a);
      const own = !!r.n.ref && r.n.ref >= a && r.n.ref <= z, x = own ? all.find(s => s.a === r.n.ref && s.z === s.a) : all[0]; out.push({ note: r.n, ...x, own, all });
    }
    return out.sort((x, y) => y.own - x.own || !!x.wide - !!y.wide || x.a - y.a || x.z - y.z || (y.note.updated || 0) - (x.note.updated || 0));
  }
  const lately = (a, b) => (b.updated || 0) - (a.updated || 0);
  function linksTo(t) {
    ensure(); if (t.k === 'verse') return on(t.a, t.z).map(x => x.note);
    const out = []; for (const r of byKey.get(keyOf(t)) || []) if (!(t.k === 'note' && r.n.id === t.id) && (!(t.part >= 0) || tagsOf(r.n).some(x => x.k === t.k && x.id === t.id && x.part === t.part))) out.push(r.n);
    return out.sort(lately);
  }

  // ---------- notebooks
  const folder = id => S.folders.find(f => f.id === id), parent = f => f.up && folder(f.up) ? f.up : '';
  const chain = id => { const out = []; for (let f = folder(id); f && !out.includes(f); f = folder(parent(f))) out.unshift(f); return out; };
  const under = id => { const out = new Set([id]); for (const x of out) for (const f of S.folders) if (f.up === x) out.add(f.id); return out; };
  function tree() {
    const seen = new Set(), kids = new Map(); for (const f of S.folders) { const k = parent(f); if (kids.has(k)) kids.get(k).push(f); else kids.set(k, [f]); }
    const grow = (l, depth) => l.sort((a, b) => (a.n || 0) - (b.n || 0) || a.name.localeCompare(b.name)).filter(f => !seen.has(f.id) && seen.add(f.id)).map(f => ({ folder: f, kids: grow(kids.get(f.id) || [], depth + 1), depth }));
    const out = grow(kids.get('') || [], 0); for (const f of S.folders) if (!seen.has(f.id)) out.push(...grow([f], 0)); return out; // the last part: folders that name each other as parent
  }
  const saveFolders = (ids = []) => { tally = null; app.save('folders'); emit('folders', ids); };
  function addFolder(name, up = '') {
    name = (name || '').trim() || 'New notebook'; if (up && !folder(up)) up = '';
    const beside = S.folders.filter(f => parent(f) === up), old = beside.find(f => fold(f.name) === fold(name)); if (old) return old;
    const f = { id: uid(), name, up, n: Math.max(0, ...beside.map(f => f.n || 0)) + 1 }; S.folders.push(f); saveFolders(); return f;
  }
  const renameFolder = (id, name) => { const f = folder(id); if (!f || !name?.trim()) return false; f.name = name.trim(); saveFolders(); return true; };
  function moveFolder(id, up = '') {
    const f = folder(id); if (!f || up && !folder(up) || under(id).has(up)) return false;
    f.n = Math.max(0, ...S.folders.filter(x => x !== f && parent(x) === up).map(x => x.n || 0)) + 1; f.up = up; saveFolders(); return true;
  }
  /** Takes a notebook away. What was in it moves up. Returns a function that puts everything back. */
  function removeFolder(id) {
    const f = folder(id); if (!f) return () => {};
    const up = parent(f), i = S.folders.indexOf(f), kids = S.folders.filter(x => x.up === id), inside = [...S.notes, ...S.trash].filter(n => n.folder === id);
    const file = to => { for (const n of inside) if (holds(n)) { if (to) n.folder = to; else delete n.folder; if (!n.gone && ready) enter(n); } if (inside.length) app.saveNotes(inside.filter(holds)); };
    S.folders.splice(i, 1); for (const k of kids) k.up = up; file(up); saveFolders(inside.map(n => n.id)); let back = false;
    return () => { if (back) return; back = true; S.folders.splice(i, 0, f); if (f.up && !folder(f.up)) f.up = ''; for (const k of kids) if (S.folders.includes(k) && (k.up || '') === up) k.up = id; for (let k = inside.length - 1; k >= 0; k--) if ((inside[k].folder || '') !== up) inside.splice(k, 1); file(id); saveFolders(inside.map(n => n.id)); };
  }

  // ---------- counting
  function counts() {
    if (tally && tally.all === S.notes.length && tally.trash === S.trash.length) return tally;
    ensure(); const t = { all: S.notes.length, pinned: 0, unfiled: 0, verse: 0, trash: S.trash.length, folders: new Map(), topics: new Map(), books: new Map() }, up = new Map(S.folders.map(f => [f.id, chain(f.id).map(x => x.id)])), add = (m, k) => m.set(k, (m.get(k) || 0) + 1);
    for (const f of S.folders) t.folders.set(f.id, 0);
    for (const r of recs.values()) { const n = r.n, way = up.get(n.folder); if (n.pin) t.pinned++; if (n.ref) t.verse++; if (way) for (const f of way) add(t.folders, f); else t.unfiled++; for (const k of r.keys) if (k.startsWith('topic:')) add(t.topics, k.slice(6)); for (const b of r.books) add(t.books, b); }
    return tally = t;
  }
  function chaptersOf(b) { ensure(); let m = tallyC.get(b); if (!m) { m = new Map(); for (let c = 1; c <= (S.books[b - 1]?.v.length || 0); c++) { const n = byChapter.get(b * 1000 + c)?.size; if (n) m.set(c, n); } tallyC.set(b, m); } return m; }

  // ---------- searching
  let asked = { q: null };
  /** What was typed, as parts that must all fit: {w} a word or phrase, {not: w}, or {a, z, l} a passage that may also be meant as words. */
  function parse(q) {
    if (asked.q === q) return asked; const parts = [], words = [];
    for (const m of (q || '').replace(/[“”„]/g, '"').matchAll(/(^|(?<=\s))(-?)"([^"]*)"?|\S+/g)) {
      const quote = m[3] !== undefined, s = quote ? m[3] : m[0], no = quote ? m[2] === '-' : /^-[^\s-]/.test(s), w = fold(no && !quote ? s.slice(1) : s).trim().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
      if (w) (quote || no ? parts : words).push(no ? { not: w } : { w, raw: s });
    }
    for (let i = 0; i < words.length;) {
      let took = 0;
      for (let k = Math.min(5, words.length - i); k > 0 && !took; k--) {
        const s = words.slice(i, i + k).map(x => x.raw).join(' '); if (!/^(?:[1-3]|i{1,3}\s)?\s*[a-z][a-z .]*\.?\s*\d/i.test(s) || /[:.]$/.test(s)) continue;
        const r = T.parseRef(s.replace(/[,;]$/, '')); if (!r) continue; const all = !r.v;
        parts.push({ a: T.vid(r.b, r.c, r.v || 1), z: T.vid(r.b, r.c, all ? verses(r.b * 1000 + r.c) : r.end || r.v), l: words.slice(i, i + k).map(x => x.w) }); took = k;
      }
      if (!took) parts.push({ w: words[i].w }); i += took || 1;
    }
    return asked = { q, parts };
  }
  /** Things of the reader's whose name has a word, so that a note tagged with them is found too. */
  function named(w) {
    names ||= [['topic', S.topics, t => t.name], ['study', S.studies, s => s.title], ['shelf', S.shelf, b => b.title], ['sermon', S.sermons, s => s.title], ['doc', S.lib, m => m.name]].flatMap(([k, l, name]) => (l || []).filter(x => byKey.has(`${k}:${x.id}`)).map(x => ({ k: `${k}:${x.id}`, x, name })));
    const out = new Set(); for (const x of names) if (spot(fold(x.name(x.x) || ''), w) >= 0) for (const r of byKey.get(x.k) || []) out.add(r.n); return out;
  }
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }); let titled = [];
  const byTitle = () => { const now = new Set(S.notes); titled = titled.filter(n => now.delete(n)); titled.push(...now); return titled.sort((a, b) => collator.compare(title(a), title(b))); }; // nearly in order already, so this is quick
  function query({ view = 'all', folder: f, topic, book, chapter, q = '', sort } = {}) {
    ensure(); const { parts } = parse(q), trash = view === 'trash', inside = f ? under(f) : null, ch = book && chapter ? book * 1000 + +chapter : 0, tk = topic && `topic:${topic}`;
    sort ||= parts.length ? 'best' : view === 'recent' ? 'updated' : trash ? 'gone' : 'updated';
    let l = trash ? S.trash : sort === 'title' ? byTitle() : ch ? [...byChapter.get(ch) || []].map(r => r.n) : tk ? [...byKey.get(tk) || []].map(r => r.n) : S.notes; const has = new Set(S.folders.map(x => x.id));
    l = l.filter(n => {
      if (view === 'pinned' && !n.pin || view === 'verse' && !n.ref || view === 'unfiled' && has.has(n.folder) || inside && !inside.has(n.folder)) return false;
      if (!book && !tk) return true; const r = trash ? null : recs.get(n.id), books = r?.books || passages(n).flatMap(s => chapters(s.a, s.z)).map(c => Math.floor(c / 1000));
      return (!book || books.includes(+book)) && (!ch || (r ? r.ch.includes(ch) : passages(n).some(s => chapters(s.a, s.z).includes(ch)))) && (!tk || (r ? r.keys.includes(tk) : tagsOf(n).some(t => keyOf(t) === tk)));
    });
    if (view === 'recent') l = l.sort(lately).slice(0, 100);
    if (parts.length) {
      const rank = new Map(), tests = parts.map(p => p.not ? { no: p.not } : p.w ? { w: [p.w], by: named(p.w) } : { w: p.l, at: new Map(on(p.a, p.z).map(x => [x.note, x.own ? 3 : 2])), a: p.a, z: p.z });
      l = l.filter(n => {
        const d = read(n); title(n); let best = 0, top = true;
        for (const t of tests) {
          if (t.no) { if (spot(d.fname, t.no) >= 0 || spot(folded(n), t.no) >= 0) return false; continue; }
          if (t.w.every(w => spot(d.fname, w) >= 0)) continue; top = false;
          const at = t.at && (t.at.get(n) || trash && passages(n).some(s => s.a <= t.z && s.z >= t.a) && 2); if (at) { best = Math.max(best, at); continue; }
          if (t.by?.has(n)) { best = Math.max(best, 1); continue; }
          if (!t.w.every(w => spot(d.fname, w) >= 0 || spot(folded(n), w) >= 0)) return false;
        }
        const first = tests.find(t => t.w); if (sort === 'best') rank.set(n, top && first ? d.fname === first.w.join(' ') ? 6 : d.fname.startsWith(first.w[0]) ? 5 : 4 : best); return true;
      });
      if (sort === 'best') return l.sort((a, b) => rank.get(b) - rank.get(a) || lately(a, b));
    }
    if (sort === 'title') return trash || view === 'recent' ? [...l].sort((a, b) => collator.compare(title(a), title(b))) : l;
    if (sort === 'bible') { const low = ch ? ch * 1000 : book ? book * 1e6 : 0, high = ch ? low + 999 : book ? low + 999999 : 1e9, place = new Map(l.map(n => { const s = passages(n).filter(s => s.z >= low && s.a <= high); return [n, n.ref >= low && n.ref <= high ? n.ref : s.length ? Math.max(low, (low ? s.reduce((x, y) => y.a < x.a ? y : x) : s[0]).a) : 1e9]; })); return l.sort((a, b) => place.get(a) - place.get(b) || lately(a, b)); }
    return l.sort(sort === 'made' ? (a, b) => (b.made || 0) - (a.made || 0) : sort === 'gone' ? (a, b) => (b.gone || 0) - (a.gone || 0) : lately);
  }
  /** Where the words of a search stand in a text: [[from, to], ...]. For marking titles too. */
  function marks(text, q) {
    const words = [...new Set(parse(q).parts.flatMap(p => p.w ? [p.w] : p.l || []))], m = foldMap(text), out = [];
    for (const w of words) for (let i = spot(m.f, w); i >= 0; i = spot(m.f, w, i + w.length)) out.push([m.at(i), m.at(i + w.length)]);
    out.sort((a, b) => a[0] - b[0] || b[1] - a[1]); const l = []; for (const x of out) { const p = l.at(-1); if (p && x[0] <= p[1]) p[1] = Math.max(p[1], x[1]); else l.push(x); } return l;
  }
  function hits(n, q, len = 170) {
    const p = flatten(plain(n)), all = marks(p, q); if (!all.length) return { text: snippet(n, len), marks: [] };
    const first = (all.length > 1 && all.reduce((x, y, i) => { let k = i; while (k < all.length && all[k][1] <= y[0] + len * .7) k++; return k - i > x[1] ? [y, k - i] : x; }, [all[0], 0])[0]) || all[0]; // the place where the most words stand together
    let from = Math.max(0, first[0] - Math.floor(len / 4)); if (from) { const s = p.indexOf(' ', from); from = s >= 0 && s < first[0] ? s + 1 : first[0]; }
    let to = Math.min(p.length, Math.max(from + len, first[1])); if (to < p.length) { const s = p.lastIndexOf(' ', to); if (s >= first[1]) to = s; }
    const add = from ? 1 : 0; return { text: (from ? '…' : '') + p.slice(from, to) + (to < p.length ? '…' : ''), marks: all.filter(m => m[0] >= from && m[1] <= to).map(m => [m[0] - from + add, m[1] - from + add]) };
  }

  // ---------- writing
  const drafts = new Map(); // empty notes that a screen has open; they are kept only once something is written
  const blank = n => !n.text?.trim() && !n.title?.trim() && !n.tags?.length;
  const make = (more = {}) => ({ id: uid(), title: '', text: '', tags: [], made: Date.now(), ...more });
  function verseNote(id) { const old = live('v' + id) || drafts.get(id); if (old) return old; const n = make({ id: 'v' + id, ref: id }); drafts.set(id, n); return n; }
  /** A verse has one note. An older one in the trash gives up its id to the new one. */
  function clear(id) { const o = binned(id); if (!o) return []; o.id = uid(); return [o]; }
  function touch(n) {
    ensure(); n.updated = Date.now(); if (n.gone) { app.saveNotes([n]); tally = null; return emit('note', [n.id]); }
    const old = live(n.id), stored = old === n;
    if (blank(n)) { if (n.ref && n.id === 'v' + n.ref) drafts.set(n.ref, n); if (!stored) return; S.notes.splice(S.notes.indexOf(n), 1); leave(n.id); app.saveNotes([], [n.id]); return emit('list', [n.id]); }
    let more = []; if (!stored) { if (old) S.notes[S.notes.indexOf(old)] = n; else { more = clear(n.id); S.notes.push(n); } if (n.ref) drafts.delete(n.ref); }
    const name = known.get(n)?.name, changed = enter(n), now = title(n); app.saveNotes([n, ...more]); emit(changed || !stored || name !== now ? 'list' : 'note', [n.id, ...more.map(x => x.id)]);
  }
  /** After filing, pinning or tagging: saves without making the notes look newly written. */
  function put2(l) { if (!l.length) return l; ensure(); for (const n of l) if (!n.gone) enter(n); tally = null; app.saveNotes(l); emit('list', l.map(n => n.id)); return l; }
  const flip = (n, t) => { n.tags ||= []; const i = n.tags.findIndex(x => sameTag(x, t)); if (i >= 0) n.tags.splice(i, 1); else n.tags.push(t); touch(n); return i < 0; };
  const change = (ids, f) => put2(list(ids).filter(n => holds(n) && f(n) !== false));
  const addTag = (ids, t) => change(ids, n => { n.tags ||= []; if (n.tags.some(x => sameTag(x, t))) return false; n.tags.push({ ...t }); });
  function dropTag(ids, t) { const l = change(ids, n => { const i = (n.tags || []).findIndex(x => sameTag(x, t)); if (i < 0) return false; n.tags.splice(i, 1); }); for (const n of l) if (!n.gone && blank(n)) touch(n); return l; }
  const move = (ids, to) => change(ids, n => { if ((n.folder || '') === (to || '')) return false; if (to) n.folder = to; else delete n.folder; });
  const pin = (ids, on = true) => change(ids, n => { if (!!n.pin === !!on) return false; if (on) n.pin = 1; else delete n.pin; });
  function duplicate(id) {
    const o = get(id); if (!o) return null; const { ref, gone, pin, ...rest } = o, n = { ...structuredClone(rest), id: uid(), title: `${title(o)} (copy)`, made: Date.now() };
    if (ref && !n.tags.some(t => t.k === 'verse' && t.a === ref && t.z === ref)) n.tags.unshift({ k: 'verse', a: ref, z: ref }); touch(n); return n;
  }
  function trash(ids) {
    ensure(); const l = [...new Set(list(ids))].filter(n => !n.gone && live(n.id) === n), out = new Set(l); if (!l.length) return l;
    const now = Date.now(); for (const n of l) { n.gone = now; leave(n.id); } S.notes = S.notes.filter(n => !out.has(n)); S.trash.push(...l); app.saveNotes(l); emit('list', l.map(n => n.id)); return l;
  }
  function restore(ids) {
    ensure(); const l = [...new Set(list(ids))].filter(n => n.gone && S.trash.includes(n)), out = new Set(l), left = []; if (!l.length) return l;
    S.trash = S.trash.filter(n => !out.has(n));
    for (const n of l) {
      delete n.gone;
      if (n.ref) { const own = 'v' + n.ref; if (live(own)) { const a = n.ref; n.title = title(n); delete n.ref; if (n.id === own) n.id = uid(); n.tags = n.tags || []; if (!n.tags.some(t => t.k === 'verse' && t.a === a && t.z === a)) n.tags.unshift({ k: 'verse', a, z: a }); } else if (n.id !== own) { left.push(n.id); n.id = own; } drafts.delete(+own.slice(1)); }
      S.notes.push(n); enter(n);
    }
    tally = null; app.saveNotes(l, left); emit('list', [...l.map(n => n.id), ...left]); return l;
  }
  function erase(ids) {
    ensure(); const l = list(ids).filter(holds), out = new Set(l), gone = l.map(n => n.id); if (!l.length) return;
    S.notes = S.notes.filter(n => !out.has(n)); S.trash = S.trash.filter(n => !out.has(n)); for (const n of l) if (!n.gone) leave(n.id); tally = null; app.saveNotes([], gone); emit('list', gone);
  }
  const emptyTrash = () => erase([...S.trash]);

  // ---------- files
  function exportText(l) {
    const name = t => t.k === 'verse' ? T.refName(t.a, t.z > t.a ? t.z : 0) : t.k === 'note' ? get(t.id) && title(get(t.id)) : t.k === 'doc' ? S.lib?.find(x => x.id === t.id)?.name : ((x => x && (x.name || x.title))((t.k === 'topic' ? S.topics : t.k === 'study' ? S.studies : t.k === 'shelf' ? S.shelf : S.sermons)?.find(x => x.id === t.id)));
    const one = (n, lead) => { const tags = [...new Set((n.tags || []).map(name).filter(Boolean))], where = path(n.folder).join(' / '); return `${lead} ${title(n)}\n\n${(n.text || '').replace(/(?<!!)\[((?:\\.|[^\]\\\n])+)\]\((?:note|topic|study|doc|shelf|sermon):[^()\s]*\)/g, '$1').trim()}\n${where ? `\nNotebook: ${where}\n` : ''}${tags.length ? `\nTags: ${tags.join(', ')}\n` : ''}`; };
    return l.length === 1 ? one(l[0], '#') : '# My Bible notes\n\n' + l.map(n => one(n, '##')).join('\n');
  }
  /** Text files as notes. path is the place of the file in the folder that was chosen, such as "Sermons/2024/Hope.md". */
  function importFiles(files, into = '') {
    ensure(); const out = []; let topics = false;
    for (const f of files) {
      let text = (f.text || '').replace(/^\ufeff/, '').replace(/\r\n?/g, '\n'), name = '', at = into; const tags = [];
      const top = text.match(/^---\n((?:[\w -]+:.*\n|[ \t]+.*\n|- .*\n|\n)*)---[ \t]*(?:\n|$)/); // what other note apps write above a note
      if (top && /^(title|tags|aliases|created|updated|modified|date|cssclass\w*)[ \t]*:/mi.test(top[1])) {
        text = text.slice(top[0].length); name = top[1].match(/^title:[ \t]*(.+)$/m)?.[1].trim().replace(/^(["'])(.*)\1$/, '$2') || '';
        const l = top[1].match(/^tags:[ \t]*(.*(?:\n[ \t]*- .*)*)/m); for (const w of (l?.[1] || '').split(/[\n,[\]]/).map(s => s.replace(/^\s*-\s+/, '').replace(/["'#]/g, '').trim()).filter(Boolean)) { let t = (S.topics ||= []).find(t => fold(t.name) === fold(w)); if (!t) { S.topics.push(t = { id: uid(), name: w, about: '', items: [] }); topics = true; } if (!tags.some(x => x.id === t.id)) tags.push({ k: 'topic', id: t.id }); }
      }
      const head = text.match(/^\s*#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*(?:\n|$)/); if (head) { name ||= plainText(head[1]); if (name === plainText(head[1])) text = text.slice(head[0].length); }
      name ||= f.name.replace(/^.*[\\/]/, '').replace(/\.(md|markdown|txt|text)$/i, ''); if (!text.trim() && !head && !tags.length) continue; // an empty file
      const way = (f.path || '').split(/[\\/]+/).filter(x => x && x !== '.'); if (way.at(-1) === f.name.replace(/^.*[\\/]/, '')) way.pop(); for (const d of way) at = addFolder(d, at).id;
      const n = make({ title: name.trim(), text: text.replace(/^\n+/, '').trimEnd(), tags, updated: Date.now() }); if (at) n.folder = at; S.notes.push(n); enter(n); out.push(n);
    }
    if (topics) app.save('topics'); if (out.length) { app.saveNotes(out); emit('list', out.map(n => n.id)); } return out;
  }
  const path = id => chain(id).map(f => f.name);

  app.noteTitle = title;
  /** After loading: sorts the notes into live ones and trash, and empties what has been in the trash for 30 days. */
  app.fixNotes = () => {
    const seen = new Set(), again = [], late = [], end = Date.now() - KEEP, all = fixNotes([...S.notes, ...S.trash.filter(n => !S.notes.includes(n))]);
    for (const n of all) { if (seen.has(n.id)) { n.id = uid(); again.push(n); } seen.add(n.id); }
    S.notes = all.filter(n => !n.gone); S.trash = all.filter(n => n.gone && (n.gone > end || !late.push(n.id))); S.folders ||= []; reset();
    if (again.length || late.length) app.saveNotes(again, late);
  };
  app.N = {
    get, title, plain, snippet, tagsOf, passages, on, linksTo, counts, chapters: chaptersOf, query, hits, marks, make, verseNote, touch, flip, addTag, dropTag, move, pin, duplicate, trash, restore, erase, emptyTrash,
    tree, folder, addFolder, renameFolder, moveFolder, removeFolder, path, simple: n => simpleText(n.text), exportText, importFiles, reset,
    subscribe: f => { subs.add(f); return () => subs.delete(f); },
    /** False while the notes are still being read after the start. Asking anything finishes that first. */
    get ready() { return ready; }, get warm() { return warmed; },
  };
}
