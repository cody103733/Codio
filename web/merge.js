// Joins a backup with the work already here. Nothing the reader wrote is lost:
// when both sides changed the same note, both texts are kept.

const byKey = (list, key) => new Map((list || []).map(x => [key(x), x]));
/** One list from two. pick(mine, theirs) settles items that both have. */
function union(mine, theirs, key, pick) {
  const out = byKey(mine, key);
  for (const x of theirs || []) { const k = key(x); out.set(k, out.has(k) ? pick(out.get(k), x) : x); }
  return [...out.values()];
}
const newer = (a, b) => (b.updated || 0) > (a.updated || 0) ? b : a;
export function joinText(a = '', b = '') {
  const x = a.trim(), y = b.trim();
  return !y || x.includes(y) ? a : !x || y.includes(x) ? b : `${a.trimEnd()}\n\n${b.trimStart()}`;
}

/** Notes from before 2026-12-23 were one for each verse, without a name or tags. */
export const fixNotes = list => (list || []).map(n => ({ ...n, id: n.id || 'v' + n.ref, tags: n.tags || [] }));
export const sameTag = (x, y) => x.k === y.k && (x.k === 'verse' ? x.a === y.a && x.z === y.z : x.id === y.id && (x.part ?? -1) === (y.part ?? -1));
const joinTags = (a, b) => [...a, ...b.filter(x => !a.some(y => sameTag(x, y)))];

/** Notebooks with the same name in the same place are one notebook. Gives the joined list and the new id of each of theirs. */
function joinFolders(mine = [], theirs = []) {
  const out = mine.map(f => ({ ...f })), ids = new Map(), low = s => (s || '').trim().toLowerCase(), had = new Set(mine.map(f => f.id));
  const place = (f, way = new Set()) => {
    if (ids.has(f.id)) return ids.get(f.id); if (way.has(f.id)) return ''; way.add(f.id);
    const over = f.up && theirs.find(x => x.id === f.up), up = over ? place(over, way) : '', known = new Set(out.map(x => x.id));
    const same = had.has(f.id) ? f : out.find(x => low(x.name) === low(f.name) && (known.has(x.up) ? x.up : '') === up);
    if (!same) out.push({ ...f, up }); ids.set(f.id, same ? same.id : f.id); return ids.get(f.id);
  };
  for (const f of theirs) place(f); return { out, ids };
}
/** The note as it was changed last, with the other side's words, tags and place added. One put in the trash later than it was written stays there. */
function joinNotes(a, b) {
  const when = n => Math.max(n.updated || 0, n.gone || 0), x = when(b) > when(a) ? b : a, y = x === a ? b : a, out = { ...x, text: joinText(x.text, y.text), tags: joinTags(x.tags, y.tags) };
  if (!x.title?.trim() && y.title?.trim()) out.title = y.title; const folder = a.folder || b.folder; if (folder) out.folder = folder; if (a.pin || b.pin) out.pin = 1; return out;
}

export function merge(mine, theirs) {
  const out = { ...theirs, ...mine };
  if (mine.folders || theirs.folders) { const { out: all, ids } = joinFolders(mine.folders, theirs.folders); out.folders = all; if (theirs.notes) theirs = { ...theirs, notes: theirs.notes.map(n => n.folder && ids.has(n.folder) ? { ...n, folder: ids.get(n.folder) } : n) }; }
  if (mine.marks || theirs.marks) out.marks = { ...theirs.marks, ...mine.marks };
  if (mine.topics || theirs.topics) {
    // The same topic may have been made on two computers, so names count too.
    const ids = new Map((mine.topics || []).map(t => [t.name.toLowerCase(), t.id]));
    const came = (theirs.topics || []).map(t => ({ ...t, id: (mine.topics || []).some(x => x.id === t.id) ? t.id : ids.get(t.name.toLowerCase()) || t.id }));
    const moved = new Map((theirs.topics || []).map((t, i) => [t.id, came[i].id])); if (theirs.notes) theirs = { ...theirs, notes: theirs.notes.map(n => n.tags ? { ...n, tags: n.tags.map(x => x.k === 'topic' && moved.has(x.id) ? { ...x, id: moved.get(x.id) } : x), ...(n.text ? { text: n.text.replace(/\]\(topic:([^()\s]+)\)/g, (all, id) => moved.has(id) ? `](topic:${moved.get(id)})` : all) } : {}) } : n) };
    out.topics = union(mine.topics, came, t => t.id, (a, b) => ({ ...a, about: joinText(a.about, b.about), items: union(a.items, b.items, i => `${i.a}-${i.z}`, x => x) }));
  }
  if (mine.notes || theirs.notes) out.notes = union(fixNotes(mine.notes), fixNotes(theirs.notes), n => n.id, joinNotes);
  if (mine.studies || theirs.studies) out.studies = union(mine.studies, theirs.studies, s => s.id, newer);
  if (mine.plans || theirs.plans) out.plans = union(mine.plans, theirs.plans, p => p.id, (a, b) => ({ ...a, done: { ...b.done, ...a.done } }));
  if (mine.memory || theirs.memory) out.memory = union(mine.memory, theirs.memory, m => `${m.a}-${m.z}`, (a, b) => (b.last || 0) > (a.last || 0) ? b : a);
  if (mine.diagrams || theirs.diagrams) out.diagrams = union(mine.diagrams, theirs.diagrams, d => d.id, newer);
  for (const k of ['shelf', 'sermons', 'stories']) if (mine[k] || theirs[k]) out[k] = union(mine[k], theirs[k], x => x.id, newer);
  if (mine.shelf && theirs.shelf) for (const b of out.shelf) { const other = [...mine.shelf, ...theirs.shelf].filter(x => x.id === b.id && x !== b); if (other.length) b.notes = union(b.notes, other[0].notes, n => n.id, x => x); }
  if (mine.courses || theirs.courses) out.courses = Object.fromEntries([...new Set([...Object.keys(mine.courses || {}), ...Object.keys(theirs.courses || {})])].map(k => [k, { ...theirs.courses?.[k], ...mine.courses?.[k] }]));
  return out;
}

const LABELS = { notes: ['note', 'notes'], folders: ['notebook', 'notebooks'], marks: ['highlighted verse', 'highlighted verses'], topics: ['topic', 'topics'], studies: ['study', 'studies'], plans: ['reading plan', 'reading plans'], memory: ['memory verse', 'memory verses'], diagrams: ['diagram', 'diagrams'], shelf: ['printed book', 'printed books'], sermons: ['planned sermon', 'planned sermons'], stories: ['illustration', 'illustrations'] };
export function summary(state) {
  const parts = Object.entries(LABELS).map(([k, [one, many]]) => { const v = k === 'notes' ? state[k]?.filter(n => !n.gone) : state[k], n = !v ? 0 : Array.isArray(v) ? v.length : Object.keys(v).length; return n && `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`; }).filter(Boolean);
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0] || 'settings only';
}
