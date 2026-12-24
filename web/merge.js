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

export function merge(mine, theirs) {
  const out = { ...theirs, ...mine };
  if (mine.marks || theirs.marks) out.marks = { ...theirs.marks, ...mine.marks };
  if (mine.topics || theirs.topics) {
    // The same topic may have been made on two computers, so names count too.
    const ids = new Map((mine.topics || []).map(t => [t.name.toLowerCase(), t.id]));
    const came = (theirs.topics || []).map(t => ({ ...t, id: (mine.topics || []).some(x => x.id === t.id) ? t.id : ids.get(t.name.toLowerCase()) || t.id }));
    const moved = new Map((theirs.topics || []).map((t, i) => [t.id, came[i].id])); if (theirs.notes) theirs = { ...theirs, notes: theirs.notes.map(n => n.tags ? { ...n, tags: n.tags.map(x => x.k === 'topic' && moved.has(x.id) ? { ...x, id: moved.get(x.id) } : x) } : n) };
    out.topics = union(mine.topics, came, t => t.id, (a, b) => ({ ...a, about: joinText(a.about, b.about), items: union(a.items, b.items, i => `${i.a}-${i.z}`, x => x) }));
  }
  if (mine.notes || theirs.notes) out.notes = union(fixNotes(mine.notes), fixNotes(theirs.notes), n => n.id, (a, b) => { const x = newer(a, b), y = x === a ? b : a; const folder = x.folder || y.folder; return { ...x, ...folder && { folder }, text: joinText(x.text, y.text), tags: joinTags(x.tags, y.tags) }; });
  // Folders are names. The empty ones are only listed in the settings, so both lists count.
  if (mine.settings && theirs.settings?.folders) { const l = [...mine.settings.folders || []]; for (const f of theirs.settings.folders) if (!l.some(x => x.toLowerCase() === f.toLowerCase())) l.push(f); out.settings = { ...mine.settings, folders: l }; }
  if (mine.studies || theirs.studies) out.studies = union(mine.studies, theirs.studies, s => s.id, newer);
  if (mine.plans || theirs.plans) out.plans = union(mine.plans, theirs.plans, p => p.id, (a, b) => ({ ...a, done: { ...b.done, ...a.done } }));
  if (mine.memory || theirs.memory) out.memory = union(mine.memory, theirs.memory, m => `${m.a}-${m.z}`, (a, b) => (b.last || 0) > (a.last || 0) ? b : a);
  if (mine.diagrams || theirs.diagrams) out.diagrams = union(mine.diagrams, theirs.diagrams, d => d.id, newer);
  for (const k of ['shelf', 'sermons', 'stories']) if (mine[k] || theirs[k]) out[k] = union(mine[k], theirs[k], x => x.id, newer);
  if (mine.shelf && theirs.shelf) for (const b of out.shelf) { const other = [...mine.shelf, ...theirs.shelf].filter(x => x.id === b.id && x !== b); if (other.length) b.notes = union(b.notes, other[0].notes, n => n.id, x => x); }
  if (mine.courses || theirs.courses) out.courses = Object.fromEntries([...new Set([...Object.keys(mine.courses || {}), ...Object.keys(theirs.courses || {})])].map(k => [k, { ...theirs.courses?.[k], ...mine.courses?.[k] }]));
  return out;
}

const LABELS = { notes: ['note', 'notes'], marks: ['highlighted verse', 'highlighted verses'], topics: ['topic', 'topics'], studies: ['study', 'studies'], plans: ['reading plan', 'reading plans'], memory: ['memory verse', 'memory verses'], diagrams: ['diagram', 'diagrams'], shelf: ['printed book', 'printed books'], sermons: ['planned sermon', 'planned sermons'], stories: ['illustration', 'illustrations'] };
export function summary(state) {
  const parts = Object.entries(LABELS).map(([k, [one, many]]) => { const v = state[k], n = !v ? 0 : Array.isArray(v) ? v.length : Object.keys(v).length; return n && `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`; }).filter(Boolean);
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0] || 'settings only';
}
