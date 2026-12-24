// The writing area of the notes: what you see is what you get, on ProseMirror (vendor/prosemirror.js, built by tools/editor).
// A note is kept as plain text with a few marks (a small part of Markdown), so this file also reads and writes that text.
// parse and serialize need no page and are tested by test/editor.test.mjs. Note text never goes through innerHTML.

import { Schema, Fragment, Slice, FromDOM, DOMSerializer, EditorState, Plugin, PluginKey, Selection, TextSelection, EditorView, Decoration, DecorationSet, liftTarget, history, undo, redo, undoDepth, redoDepth, keymap,
  baseKeymap, toggleMark, setBlockType, wrapIn, chainCommands, inputRules, InputRule, undoInputRule, wrapInList, splitListItem, liftListItem, sinkListItem, dropCursor, gapCursor } from './vendor/prosemirror.js';

const INSIDE = /^(?:note|topic|study|doc|shelf|sermon):[^\s()<>"]+$/, FILE = /^\/files\/[\w-]+\.(?:png|jpe?g|webp|gif)$/i;
/** The address when a note may link to it, or ''. */
export const safeHref = s => { s = String(s || '').trim(); return INSIDE.test(s) || /^https?:\/\/[^\s/]/i.test(s) || /^mailto:[^\s@]+@[^\s@]+$/i.test(s) ? s : ''; };
const inside = s => INSIDE.test(s);

// ---------- what a note can hold
const tick = done => ['span', { class: 'tick', contenteditable: 'false', role: 'checkbox', 'aria-checked': String(done), 'aria-label': 'Done' }];
const task = e => { const box = e.querySelector(':scope > input[type=checkbox], :scope > p > input[type=checkbox], :scope > label > input[type=checkbox]'); return e.dataset.done ? e.dataset.done === 'true' : box ? box.checked || box.hasAttribute('checked') : null; };
const plainMark = (name, tags, styles = []) => ({ parseDOM: [...tags.map(tag => ({ tag })), ...styles.map(([style, off]) => ({ style, ...(off ? { clearMark: m => m.type.name === name } : {}) }))] });
export const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { content: 'inline*', group: 'block', parseDOM: [{ tag: 'p' }], toDOM: () => ['p', 0] },
    heading: { content: 'text*', group: 'block', defining: true, attrs: { level: { default: 1 } }, parseDOM: [1, 2, 3, 4, 5, 6].map(n => ({ tag: 'h' + n, attrs: { level: Math.min(3, n) } })), toDOM: n => ['h' + n.attrs.level, 0] },
    bullet_list: { content: 'list_item+', group: 'block', parseDOM: [{ tag: 'ul' }], toDOM: () => ['ul', 0] },
    ordered_list: { content: 'list_item+', group: 'block', attrs: { start: { default: 1 } }, parseDOM: [{ tag: 'ol', getAttrs: e => ({ start: e.hasAttribute('start') ? Math.min(999, Math.max(0, +e.getAttribute('start') || 0)) : 1 }) }], toDOM: n => ['ol', n.attrs.start === 1 ? {} : { start: n.attrs.start }, 0] },
    // done is null for a plain item, true or false for one on a checklist
    list_item: { content: 'paragraph block*', defining: true, attrs: { done: { default: null } }, parseDOM: [{ tag: 'li', getAttrs: e => ({ done: task(e) }) }], toDOM: n => n.attrs.done === null ? ['li', 0] : ['li', { class: 'task', 'data-done': String(n.attrs.done) }, tick(n.attrs.done), ['div', 0]] },
    blockquote: { content: 'block+', group: 'block', defining: true, parseDOM: [{ tag: 'blockquote' }], toDOM: () => ['blockquote', 0] },
    horizontal_rule: { group: 'block', parseDOM: [{ tag: 'hr' }], toDOM: () => ['hr'] },
    image: { group: 'block', attrs: { src: {}, alt: { default: '' } }, draggable: true, parseDOM: [{ tag: 'img[src]', getAttrs: e => FILE.test(e.getAttribute('src')) && { src: e.getAttribute('src'), alt: e.getAttribute('alt') || '' } }], toDOM: n => ['img', { src: n.attrs.src, alt: n.attrs.alt, loading: 'lazy' }] },
    text: { group: 'inline' },
    hard_break: { inline: true, group: 'inline', selectable: false, linebreakReplacement: true, parseDOM: [{ tag: 'br' }], toDOM: () => ['br'], leafText: () => '\n' },
  },
  marks: {
    link: { attrs: { href: {} }, inclusive: false, parseDOM: [{ tag: 'a[href],a[data-href]', getAttrs: e => { const href = safeHref(e.dataset.href || e.getAttribute('href')); return href ? { href } : false; } }],
      toDOM: m => inside(m.attrs.href) ? ['a', { 'data-href': m.attrs.href, class: 'own' }, 0] : ['a', { href: m.attrs.href, rel: 'noopener noreferrer', target: '_blank' }, 0] },
    strong: { ...plainMark('strong', ['strong', 'b'], [['font-weight=400', 1], ['font-weight=normal', 1], ['font-weight=bold'], ['font-weight=600'], ['font-weight=700'], ['font-weight=800']]), toDOM: () => ['strong', 0] },
    em: { ...plainMark('em', ['em', 'i'], [['font-style=normal', 1], ['font-style=italic']]), toDOM: () => ['em', 0] },
    underline: { ...plainMark('underline', ['u', 'ins'], [['text-decoration=underline'], ['text-decoration-line=underline']]), toDOM: () => ['u', 0] },
    strike: { ...plainMark('strike', ['s', 'del', 'strike'], [['text-decoration=line-through'], ['text-decoration-line=line-through']]), toDOM: () => ['s', 0] },
    highlight: { ...plainMark('highlight', ['mark']), toDOM: () => ['mark', 0] },
  },
});
const { paragraph, heading, bullet_list: bullets, ordered_list: numbers, list_item: item, blockquote: quote, horizontal_rule: rule, image, hard_break: lineBreak } = schema.nodes, M = schema.marks;

// ---------- reading and writing one block of words
// Both sides work on {t, r}: the bare text, and for each mark the stretches [from, to] it covers.
const KINDS = ['strong', 'em', 'strike', 'highlight', 'underline'], DELIM = { strike: '~~', highlight: '==', underline: '++' }, STRICT = { em: 1, underline: 1 };
const LINK = /\[((?:\\[^]|[^\[\]\\])*)\]\(([^\s()]+)(?:\s+"[^"\n]*")?\)/y;
const gap = c => !c || /\s/.test(c), punct = c => /[\p{P}\p{S}]/u.test(c), digit = c => c >= '0' && c <= '9';
// Marks begin before a word and end after one, so that "2 * 3" and "C++, D++" stay what they are.
const opens = (k, p, n) => !gap(n) && (!STRICT[k] || !punct(n) || gap(p) || punct(p)), closes = (k, p, n) => !gap(p) && (!STRICT[k] || !punct(p) || gap(n) || punct(n));
function pieces(s, href, out) {
  let buf = ''; const put = () => { if (buf) out.push({ s: buf }); buf = ''; };
  for (let i = 0; i < s.length;) {
    const c = s[i];
    if (c === '\\') { let n = 1; while (s[i + n] === '\\') n++; i += n; if (s[i] ? '*~=+[]'.includes(s[i]) : href) { buf += '\\'.repeat(n >> 1); if (n % 2 && s[i]) buf += s[i++]; } else buf += '\\'.repeat(n); continue; }
    if (c === '*' || c === '~' || c === '=' || c === '+') { let n = 1; while (s[i + n] === c) n++; i += n; if (c === '*' ? n < 4 : n === 2) { put(); out.push({ d: c, n }); } else buf += c.repeat(n); continue; }
    if (c === '[' && !href) { LINK.lastIndex = i; const m = LINK.exec(s), to = m && m[1] && safeHref(m[2]); if (to) { put(); out.push({ a: to }); pieces(m[1], to, out); out.push({ z: to }); i += m[0].length; continue; } }
    buf += c; i++;
  }
  put(); return out;
}
function read(s) {
  const l = pieces(s, '', []), ev = l.filter(x => x.d), r = { link: [] }; let t = '', prev = '', at = 0;
  for (const x of l) { if (x.s) { at += x.s.length; prev = x.s.at(-1); } else if (x.d) { x.p = prev; x.at = at; } }
  let next = ''; for (let i = l.length; i--;) { const x = l[i]; if (x.s) next = x.s[0]; else if (x.d) x.q = next; }
  for (const k of KINDS) {
    r[k] = []; const mine = ev.filter(x => k === 'strong' ? x.d === '*' && x.n > 1 : k === 'em' ? x.d === '*' && x.n % 2 : x.d === DELIM[k][0]); let from = null;
    for (const x of mine) {
      if (k === 'em' && x.n === 1 && digit(x.p) && digit(x.q)) continue;
      if (from && x.at > from.at && closes(k, x.p, x.q)) { (from.on ||= new Set()).add(k); (x.off ||= new Set()).add(k); from = null; } else if (opens(k, x.p, x.q)) from = x;
    }
  }
  const open = {}, end = k => { const f = open[k]; if (t.length > f) r[k].push([f, t.length]); };
  for (const x of l) {
    if (x.s) t += x.s; else if (x.a) open.link = t.length; else if (x.z) { if (t.length > open.link) r.link.push([open.link, t.length, x.z]); }
    else {
      x.off?.forEach(end); const has = k => x.on?.has(k) || x.off?.has(k);
      const left = x.d === '*' ? '*'.repeat(x.n - (has('strong') ? 2 : 0) - (has('em') ? 1 : 0)) : has(KINDS.find(k => DELIM[k]?.[0] === x.d)) ? '' : x.d.repeat(x.n);
      t += left; x.on?.forEach(k => { open[k] = t.length; });
    }
  }
  return { t, r };
}
const loud = s => s.replace(/(\\*)([*~=+\[\]])/g, (_, b, c) => '\\'.repeat(b.length * 2 + 1) + c);
function write({ t, r }) {
  const all = { link: r.link }; // marks are moved off the spaces at their ends, where they would not be read again
  for (const k of KINDS) all[k] = r[k].map(([a, z]) => { const bad = i => k === 'em' && digit(t[i - 1]) && digit(t[i]); while (a < z && (!opens(k, t[a - 1], t[a]) || bad(a))) a++; while (z > a && (!closes(k, t[z - 1], t[z]) || bad(z))) z--; return [a, z]; }).filter(([a, z]) => z > a);
  const cuts = new Map(), cut = i => cuts.get(i) || cuts.set(i, { k: new Set() }).get(i);
  for (const k of KINDS) for (const [a, z] of all[k]) for (const i of [a, z]) { const s = cut(i).k; if (s.has(k)) s.delete(k); else s.add(k); }
  for (const [a, z, href] of all.link) { cut(a).a = 1; cut(z).z = href; }
  const spots = [...cuts.keys()].sort((a, b) => a - b), want = JSON.stringify([t, all.link, ...KINDS.map(k => all[k])]); let out = '';
  for (const hard of [false, true]) {
    let at = 0, label = false; out = ''; const text = (s, more) => { s = hard || label ? loud(s) : s; return more && (hard || label) ? s.replace(/\\+$/, b => b + b) : s; };
    for (const i of spots) {
      const c = cuts.get(i); out += text(t.slice(at, i), true); at = i;
      if (c.z) { out += `](${c.z.replace(/[()\s]/g, x => '%' + x.charCodeAt(0).toString(16))})`; label = false; }
      out += '*'.repeat((c.k.has('strong') ? 2 : 0) + (c.k.has('em') ? 1 : 0)) + ['strike', 'highlight', 'underline'].map(k => c.k.has(k) ? DELIM[k] : '').join('');
      if (c.a) { out += '['; label = true; }
    }
    out += text(t.slice(at)); const got = read(out);
    if (JSON.stringify([got.t, got.r.link, ...KINDS.map(k => got.r[k])]) === want) break;
  }
  return out;
}
/** Words with marks as ProseMirror's nodes. */
function words(s) {
  const { t, r } = read(s), cuts = new Set([0, t.length]), all = Object.entries(r).flatMap(([k, l]) => l.map(([a, z, href]) => { cuts.add(a); cuts.add(z); return { a, z, m: M[k].create(href ? { href } : null) }; }));
  const spots = [...cuts].sort((a, b) => a - b), out = [], on = new Set(); all.sort((x, y) => x.a - y.a); let n = 0;
  for (let i = 0; i + 1 < spots.length; i++) {
    const a = spots[i]; for (const x of on) if (x.z <= a) on.delete(x); while (all[n]?.a <= a) on.add(all[n++]);
    const marks = [...on].reduce((l, x) => x.m.addToSet(l), []);
    t.slice(a, spots[i + 1]).split('\n').forEach((x, j) => { if (j) out.push(lineBreak.create(null, null, marks)); if (x) out.push(schema.text(x, marks)); });
  }
  return Fragment.fromArray(out);
}
function unwords(node) {
  let t = ''; const r = { link: [] }; for (const k of KINDS) r[k] = [];
  node.forEach(n => {
    const s = n.isText ? n.text : '\n', a = t.length; t += s;
    for (const m of n.marks) { const l = r[m.type.name], last = l.at(-1); if (last && last[1] === a && last[2] === m.attrs.href) last[1] = t.length; else l.push(m.attrs.href ? [a, t.length, m.attrs.href] : [a, t.length]); }
  });
  return write({ t, r });
}

// ---------- reading and writing the whole note
const HEAD = /^\s*(#{1,6}) (.*)$/, RULE = /^\s*(?:-{3,}|\*{3,})\s*$/, QUOTE = /^\s*>(?: |$)/, DOT = /^([ \t]*)([-*])(?: |\t)/, NUM = /^([ \t]*)(\d{1,3})\.(?: |\t)/, PIC = /^\s*!\[((?:\\[^]|[^\[\]\\])*)\]\(([^\s()]+)\)\s*$/, BOX = /^\[([ xX])\](?: |$)/;
const picture = l => { const m = l.match(PIC); return m && FILE.test(m[2]) ? m : null; };
const special = l => HEAD.test(l) || RULE.test(l) || QUOTE.test(l) || DOT.test(l) || NUM.test(l) || !!picture(l);
const width = s => s.replace(/\t/g, '    ').length, indent = l => width(l.match(/^[ \t]*/)[0]);
const strip = (l, n) => { let w = 0, i = 0; while (i < l.length && w < n && (l[i] === ' ' || l[i] === '\t')) w += l[i++] === '\t' ? 4 : 1; return l.slice(i); };
// A line that only looks like a heading or a list has a backslash before its sign: writing adds one, reading takes one off.
const SIGN = /^(\s*(?:\d{1,3}(?=\\*\.))?)(\\*)(.*)$/s;
const guard = l => { const [, a, b, c] = l.match(SIGN); return special(a + c) ? `${a}\\${b}${c}` : l; }, unguard = l => { const [, a, b, c] = l.match(SIGN); return b && special(a + c) ? a + b.slice(1) + c : l; };
const guardBox = l => /^\\*\[[ xX]\](?: |$)/.test(l) ? '\\' + l : l, unguardBox = l => /^\\+\[[ xX]\](?: |$)/.test(l) ? l.slice(1) : l;

function blocks(lines, depth, first) {
  const out = []; let i = 0, buf = null;
  const flush = more => { // the lines between two other blocks; one empty line on each side only divides them
    let l = buf; buf = null; if (!l) return; if (out.length && l[0] === '') l = l.slice(1); if (more && l.at(-1) === '' && (l.length > 1 || !first || out.length)) l = l.slice(0, -1);
    if (l.length) for (const p of l.join('\n').split('\n\n')) out.push(paragraph.create(null, words(p)));
  };
  if (first) buf = [lines[i++]];
  while (i < lines.length) {
    const l = lines[i]; let m;
    if (depth > 24 || !special(l)) { (buf ||= []).push(unguard(l)); i++; continue; }
    flush(true); // the rule comes before the list, or "***" would be an item
    if (RULE.test(l)) { out.push(rule.create()); i++; }
    else if ((m = l.match(HEAD))) { out.push(heading.create({ level: Math.min(3, m[1].length) }, words(m[2]))); i++; }
    else if ((m = picture(l))) { out.push(image.create({ src: m[2], alt: m[1].replace(/\\([\[\]\\])/g, '$1') })); i++; }
    else if (QUOTE.test(l)) { const q = []; while (i < lines.length && QUOTE.test(lines[i])) q.push(lines[i++].replace(/^\s*> ?/, '')); out.push(quote.create(null, blocks(q, depth + 1))); }
    else {
      const sort = DOT.test(l) ? DOT : NUM, base = indent(l), items = [], start = sort === NUM ? +l.match(NUM)[2] : 1; let want = start, ones = true;
      while (i < lines.length && (m = lines[i].match(sort)) && !RULE.test(lines[i]) && (!items.length || Math.abs(indent(lines[i]) - base) < 2)) {
        if (sort === NUM && items.length) { const n = +m[2]; if (n !== want && !(ones && n === 1 && start === 1)) break; if (n !== 1) ones = false; }
        want++; let text = lines[i].slice(m[0].length), done = null; const w = width(m[1]) + m[0].trim().length + 1, b = sort === DOT && text.match(BOX); if (b) { done = b[1] !== ' '; text = text.slice(b[0].length); } else if (sort === DOT) text = unguardBox(text);
        const own = [text]; i++;
        while (i < lines.length) {
          let j = i; while (j < lines.length && !lines[j].trim()) j++;
          const by = j < lines.length ? indent(lines[j]) : 0; if (by < 2 || by < base + 2 && (DOT.test(lines[j]) || NUM.test(lines[j]))) break; while (i <= j) own.push(strip(lines[i++], w));
        }
        items.push(item.create({ done }, blocks(own, depth + 1, true)));
      }
      out.push(sort === DOT ? bullets.create(null, items) : numbers.create({ start }, items));
    }
  }
  flush(false); return out;
}
/** The text of a note as a document. */
export function parse(text) { const l = blocks(String(text ?? '').replace(/\r\n?/g, '\n').split('\n'), 0); return schema.nodes.doc.create(null, l.length ? l : paragraph.create()); }

const kept = new WeakMap(); // the text of each block, which never changes
const say = n => { let s = kept.get(n); if (s === undefined) kept.set(n, s = sayNew(n)); return s; };
const pad = (s, by) => s.replace(/\n(?=[^\n])/g, '\n' + by), isList = n => n.type === bullets || n.type === numbers;
const join = node => { const l = []; node.forEach(n => l.push(say(n))); return l.join('\n\n'); };
function sayNew(n) {
  if (n.type === paragraph) return unwords(n).split('\n').map(guard).join('\n');
  if (n.type === heading) return '#'.repeat(n.attrs.level) + ' ' + unwords(n);
  if (n.type === rule) return '---';
  if (n.type === image) return `![${n.attrs.alt.replace(/\s+/g, ' ').replace(/[\[\]\\]/g, '\\$&')}](${n.attrs.src})`;
  if (n.type === quote) return join(n).split('\n').map(l => l ? '> ' + l : '>').join('\n');
  const l = []; n.forEach((x, _, i) => {
    const sign = n.type === numbers ? `${Math.min(999, n.attrs.start + i)}. ` : '- ', done = n.type === bullets ? x.attrs.done : null;
    let s = ''; x.forEach((y, _, j) => { s += j ? (j === 1 && isList(y) ? '\n' : '\n\n') + say(y) : unwords(y).replace(/\n+$/, '').split('\n').map((t, k) => k ? guard(t) : t).join('\n'); }); // the first line of an item is words only
    s = s.replace(/\n+$/, ''); if (n.type === bullets && done === null) s = guardBox(s);
    l.push(sign + (done === null ? '' : done ? '[x] ' : '[ ] ') + pad(s, ' '.repeat(sign.length)));
  });
  return l.join('\n');
}
/** The document as the text that is kept. */
export const serialize = doc => join(doc);
/** The words alone, for programs that take no marks. */
const bare = node => {
  const one = (n, by) => n.isTextblock ? n.textBetween(0, n.content.size, '\n', '\n') : n.type === rule ? '---' : n.type === image ? n.attrs.alt : many(n, by);
  const many = (n, by) => { const l = []; n.forEach((x, _, i) => l.push(x.type === item ? pad((n.type === numbers ? `${n.attrs.start + i}. ` : x.attrs.done === null ? '- ' : x.attrs.done ? '[x] ' : '[ ] ') + one(x), '  ') : one(x))); return l.join(isList(n) || n.type === item ? '\n' : '\n\n'); };
  return many(node);
};

/** A note to look at or print, without the editor. Put it in an element with the class edview. */
export function renderText(text) {
  const box = DOMSerializer.fromSchema(schema).serializeFragment(parse(text).content);
  for (const e of box.querySelectorAll('.tick')) e.setAttribute('aria-disabled', 'true'); return box;
}

// ---------- commands
/** Runs commands one after another as a single step to undo. */
const chain = (...cmds) => (state, dispatch) => {
  let s = state, any = false; const tr = state.tr;
  for (const c of cmds) any = c(s, t => { t.steps.forEach(x => tr.step(x)); s = s.apply(t); tr.setSelection(Selection.fromJSON(tr.doc, s.selection.toJSON())); }) || any;
  if (any && dispatch) dispatch(tr.scrollIntoView()); return any;
};
/** Cuts the chosen lines out of a paragraph with line breaks, so that a change of style applies to them alone. */
function lines(state, dispatch) {
  const { from, to } = state.selection, cuts = [];
  state.doc.nodesBetween(from, to, (n, pos) => {
    if (n.type !== paragraph) return; let before = -1, after = -1;
    n.forEach((c, o) => { if (c.type !== lineBreak) return; const p = pos + 1 + o; if (p < from) before = p; else if (p < to) cuts.push(p); else if (after < 0) after = p; });
    if (before >= 0) cuts.push(before); if (after >= 0) cuts.push(after);
  });
  if (!cuts.length) return false;
  const tr = state.tr; let a = from, z = to;
  for (const p of cuts.sort((x, y) => y - x)) { const n = tr.mapping.maps.length, side = p >= to ? -1 : 1; tr.delete(p, p + 1).split(p); for (const m of tr.mapping.maps.slice(n)) { a = m.map(a, side); z = m.map(z, side); } }
  dispatch?.(tr.setSelection(TextSelection.between(tr.doc.resolve(a), tr.doc.resolve(z)))); return true;
}
const up = ($p, test) => { for (let d = $p.depth; d > 0; d--) if (test($p.node(d))) return { node: $p.node(d), pos: $p.before(d), depth: d }; return null; };
const inList = s => up(s.selection.$from, isList), inItem = s => up(s.selection.$from, n => n.type === item);
const kindOf = (list, s) => !list ? '' : list.node.type === numbers ? 'numbers' : inItem(s).node.attrs.done === null ? 'bullets' : 'checklist';
const setKind = kind => (state, dispatch) => { // the kind of the items that are chosen
  const list = inList(state); if (!list) return false; const tr = state.tr, type = kind === 'numbers' ? numbers : bullets, { from, to } = state.selection;
  if (list.node.type !== type) tr.setNodeMarkup(list.pos, type, type === numbers ? { start: 1 } : null);
  const at = list.pos + 1; list.node.forEach((x, o) => { const a = at + o, on = a < to && a + x.nodeSize > from, done = kind !== 'checklist' ? null : x.attrs.done ?? false; if ((on || kind === 'numbers') && done !== x.attrs.done) tr.setNodeMarkup(a, null, { done }); });
  if (!tr.docChanged) return false; dispatch?.(tr); return true;
};
/** Joins a new list to the one of its kind right before or after it. */
const glue = (state, dispatch) => {
  const l = inList(state); if (!l) return false; const tr = state.tr, end = l.pos + l.node.nodeSize, $a = state.doc.resolve(l.pos), $z = state.doc.resolve(end);
  const fits = n => n?.type === l.node.type && (n.lastChild.attrs.done === null) === (l.node.firstChild.attrs.done === null);
  if (fits($z.nodeAfter)) tr.join(end); if (fits($a.nodeBefore)) tr.join(l.pos); if (!tr.docChanged) return false; dispatch?.(tr); return true;
};
const outOfList = chain(...Array(25).fill((s, d) => !!inItem(s) && liftListItem(item)(s, d)));
const list = kind => (state, dispatch) => {
  const l = inList(state); if (l) return kindOf(l, state) === kind ? liftListItem(item)(state, dispatch) : setKind(kind)(state, dispatch);
  return chain(lines, setBlockType(paragraph), wrapInList(kind === 'numbers' ? numbers : bullets), setKind(kind), glue)(state, dispatch);
};
const style = level => (state, dispatch) => chain(level ? outOfList : () => false, lines, level ? setBlockType(heading, { level }) : setBlockType(paragraph))(state, dispatch);
const quoted = (state, dispatch) => {
  const { $from, $to } = state.selection, range = $from.blockRange($to, n => n.type === quote), to = range && liftTarget(range);
  if (range) { if (to === null) return false; dispatch?.(state.tr.lift(range, to).scrollIntoView()); return true; }
  if (!inItem(state)) return wrapIn(quote)(state, dispatch);
  const all = $from.blockRange($to, n => n.type === schema.nodes.doc); if (!all) return false; dispatch?.(state.tr.wrap(all, [{ type: quote }]).scrollIntoView()); return true;
};
/** Puts in a line or a picture and leaves an empty line after it to write on. */
const putBlock = (tr, node, from, to = from) => {
  tr.replaceRangeWith(from, to, node); const last = tr.doc.lastChild; if (last.type === node.type) tr.insert(tr.doc.content.size, paragraph.create());
  let at = -1; tr.doc.nodesBetween(Math.max(0, tr.mapping.map(from, -1) - 2), Math.min(tr.doc.content.size, tr.mapping.map(to) + 2), (n, p) => { if (n.type === node.type && at < 0) at = p + n.nodeSize; });
  return at < 0 ? tr : tr.setSelection(Selection.near(tr.doc.resolve(at), 1));
};
const line = (state, dispatch) => { dispatch?.(putBlock(state.tr, rule.create(), state.selection.from, state.selection.to).scrollIntoView()); return true; };
const newLine = (state, dispatch) => { if (state.selection.$from.parent.type !== paragraph) return false; dispatch?.(state.tr.replaceSelectionWith(lineBreak.create(), true).scrollIntoView()); return true; };
const enterItem = (state, dispatch) => { const i = inItem(state); return !!i && splitListItem(item, i.node.attrs.done === null ? undefined : { done: false })(state, dispatch); };
const back = (state, dispatch, view) => { // Backspace at the start of a block first takes off its style
  const { $from, empty } = state.selection; if (!empty || $from.parentOffset) return false;
  if ($from.parent.type === heading) return setBlockType(paragraph)(state, dispatch);
  if ($from.depth > 1 && $from.node(-1).type === item && $from.index(-1) === 0) return liftListItem(item)(state, dispatch);
  if ($from.depth > 1 && $from.node(-1).type === quote && $from.index(-1) === 0) return quoted(state, dispatch); return false;
};
const flipTask = (state, dispatch) => { const i = inItem(state); if (!i || i.node.attrs.done === null) return false; dispatch?.(state.tr.setNodeMarkup(i.pos, null, { done: !i.node.attrs.done })); return true; };
const DO = { text: style(0), h1: style(1), h2: style(2), h3: style(3), bold: toggleMark(M.strong), italic: toggleMark(M.em), underline: toggleMark(M.underline), strike: toggleMark(M.strike), highlight: toggleMark(M.highlight),
  bullets: list('bullets'), numbers: list('numbers'), checklist: list('checklist'), quote: quoted, rule: line, undo, redo };

// ---------- typing "# ", "- ", "**bold**" and the like
const start = (re, cmd) => new InputRule(re, (state, m, from, to) => { // the sign goes and the command runs, as one step
  if (state.selection.$from.parent.type !== paragraph) return null; let out = null; const run = typeof cmd === 'function' ? cmd(m, state) : null; if (!run) return null;
  return chain((s, d) => { d(s.tr.delete(from, to)); return true; }, run)(state, t => { out = t; }) ? out : null;
});
const inline = (re, type) => new InputRule(re, (state, m, from, to) => { // the last sign is not in the text yet
  const at = from + m[0].length - m[1].length, side = (m[1].length - m[2].length) / 2, a = at + side, z = a + m[2].length; if (z > to || state.doc.rangeHasMark(at, to, M.link)) return null;
  const tr = state.tr; if (z < to) tr.delete(z, to); return tr.delete(at, a).addMark(at, z - side, type.create()).removeStoredMark(type);
});
const rules = inputRules({ rules: [
  start(/^(#{1,3}) $/, m => DO['h' + m[1].length]),
  start(/^[-*•] $/, (m, s) => inItem(s) ? null : list('bullets')),
  start(/^(\d{1,3})\. $/, (m, s) => { // goes on with the list above when the number fits, or begins with that number
    if (inItem(s)) return null; const n = +m[1], $a = s.selection.$from, before = s.doc.resolve($a.before()).nodeBefore, fits = before?.type === numbers && before.attrs.start + before.childCount === n;
    return chain(wrapInList(numbers, { start: n }), ...(fits ? [glue] : []));
  }),
  start(/^\[([ xX]?)\] $/, (m, s) => { const i = inItem(s), done = /x/i.test(m[1]); return i ? s.selection.$from.index(-1) === 0 && inList(s).node.type === bullets && ((st, d) => { d(st.tr.setNodeMarkup(inItem(st).pos, null, { done })); return true; }) : chain(list('checklist'), ...(done ? [flipTask] : [])); }),
  start(/^> $/, () => quoted), start(/^(?:---|\*\*\*)$/, (m, s) => inItem(s) ? null : line),
  inline(/(?:^|[^*])(\*\*([^\s*](?:[^*]*[^\s*])?)\*\*)$/, M.strong), inline(/(?:^|[^*\p{L}\p{N}])(\*([^\s*](?:[^*]*[^\s*])?)\*)$/u, M.em), inline(/(?:^|[^~])(~~([^\s~](?:[^~]*[^\s~])?)~~)$/, M.strike),
  inline(/(?:^|[^=])(==([^\s=](?:[^=]*[^\s=])?)==)$/, M.highlight), inline(/(?:^|[^+\p{L}\p{N}])(\+\+([^\s+](?:[^+]*[^\s+])?)\+\+)$/u, M.underline),
] });
const keys = pick => keymap({
  'Mod-b': DO.bold, 'Mod-i': DO.italic, 'Mod-u': DO.underline, 'Mod-Shift-x': DO.strike, 'Mod-Shift-h': DO.highlight, 'Mod-k': () => (pick('link'), true), 'Mod-z': undo, 'Mod-y': redo, 'Shift-Mod-z': redo,
  'Mod-Shift-7': DO.numbers, 'Mod-Shift-8': DO.bullets, 'Mod-Shift-9': DO.checklist, 'Mod-Alt-0': DO.text, 'Mod-Alt-1': DO.h1, 'Mod-Alt-2': DO.h2, 'Mod-Alt-3': DO.h3,
  Tab: (s, d) => !!inItem(s) && (sinkListItem(item)(s, d) || true), 'Shift-Tab': (s, d) => !!inItem(s) && (liftListItem(item)(s, d) || true),
  Enter: enterItem, 'Shift-Enter': newLine, 'Mod-Enter': (s, d) => flipTask(s, d) || pick('open'), 'Alt-Enter': () => pick('open'), Backspace: chainCommands(undoInputRule, back),
});

// ---------- passages and web addresses in the text, marked while you type
const WEB = /\bhttps?:\/\/[^\s<>"“”]+[^\s<>"“”.,;:!?)\]}'’*~=]/gi;
function finder(refs) {
  let lines = new Map(); // what each line holds: a note in one long block is not read again for every letter
  const inLine = t => {
    let l = lines.get(t); if (l) return l; l = []; if (t.includes('://')) for (const m of t.matchAll(WEB)) l.push([m.index, m.index + m[0].length, { class: 'web', 'data-href': m[0] }]);
    if (refs && /\d/.test(t)) for (const r of refs(t)) l.push([r.from, r.to, { class: 'ref', 'data-a': r.a, 'data-z': r.z }]); l.sort((a, b) => a[0] - b[0]); if (lines.size > 9000) lines = new Map(); lines.set(t, l); return l;
  };
  const seen = new WeakMap(), look = n => {
    let l = seen.get(n); if (l) return l; l = []; const t = n.textBetween(0, n.content.size, '\n', '\n'), taken = []; let at = 0;
    n.forEach(c => { if (M.link.isInSet(c.marks)) taken.push([at, at + c.nodeSize]); at += c.nodeSize; });
    const add = (from, to, a) => { while (taken[0]?.[1] <= from) taken.shift(); if (!(taken[0]?.[0] < to) && !(l.at(-1)?.[1] > from)) l.push([from, to, a]); };
    let from = 0; for (const s of t.split('\n')) { for (const [f, z, a] of inLine(s)) add(from + f, from + z, a); from += s.length + 1; }
    seen.set(n, l); return l;
  };
  const marksIn = (doc, a, z) => { const out = [], over = []; doc.nodesBetween(a, z, (n, pos) => { if (!n.isTextblock) return; over.push([pos + 1, pos + 1 + n.content.size]); for (const [f, t, x] of look(n)) out.push(Decoration.inline(pos + 1 + f, pos + 1 + t, x, x)); return false; }); return { out, over }; };
  return new Plugin({
    state: { init: (_, s) => DecorationSet.create(s.doc, marksIn(s.doc, 0, s.doc.content.size).out),
      apply(tr, set) {
        if (!tr.docChanged) return set; set = set.map(tr.mapping, tr.doc); let a = Infinity, z = -1;
        tr.mapping.maps.forEach((m, i) => m.forEach((_f, _t, f, t) => { const rest = tr.mapping.slice(i + 1); a = Math.min(a, rest.map(f, -1)); z = Math.max(z, rest.map(t, 1)); }));
        for (const s of tr.steps) if (s.mark) { a = Math.min(a, s.from); z = Math.max(z, s.to); } if (z < 0) return set;
        const { out, over } = marksIn(tr.doc, Math.max(0, a - 1), Math.min(tr.doc.content.size, z + 1)); // whole blocks that changed, and no others
        const name = (f, t, x) => `${f} ${t} ${x['data-a'] || ''} ${x['data-z'] || x['data-href']}`, want = new Map(out.map(d => [name(d.from, d.to, d.spec), d])), off = over.flatMap(([f, t]) => set.find(f, t)).filter(d => !want.delete(name(d.from, d.to, d.spec)));
        if (off.length) set = set.remove(off); return want.size ? set.add(tr.doc, [...want.values()]) : set;
      } },
    props: { decorations(s) { return this.getState(s); } },
  });
}

// ---------- pasting
/** Turns what Word, Google Docs and web pages put on the clipboard into plain headings, lists and paragraphs. */
function tidy(html) {
  const d = new DOMParser().parseFromString(html, 'text/html'), b = d.body, own = b.querySelector('[data-pm-slice]'); if (own) return html;
  for (const e of b.querySelectorAll('style,script,title,meta,link,template,noscript')) e.remove();
  for (const e of b.querySelectorAll('b[id^=docs-internal-guid]')) e.replaceWith(...e.childNodes);
  for (const e of b.querySelectorAll('a,a *')) e.style?.removeProperty('text-decoration'), e.style?.removeProperty('text-decoration-line');
  for (const e of b.querySelectorAll('h1,h2,h3,h4,h5,h6,h1 *,h2 *,h3 *,h4 *,h5 *,h6 *')) { e.style?.removeProperty('font-weight'); if (/^(B|STRONG)$/.test(e.tagName)) e.replaceWith(...e.childNodes); }
  let run = [], last = null; // Word writes lists as paragraphs with a sign in front
  for (const p of [...b.querySelectorAll('p,h1,h2,h3,h4,h5,h6')]) {
    const css = p.getAttribute('style') || '', m = css.match(/mso-list:\s*l\d+\s+level(\d+)/i); if (!m) { run = []; continue; }
    const mark = [...p.querySelectorAll('span')].find(s => /mso-list:\s*Ignore/i.test(s.getAttribute('style') || '')), sign = mark?.textContent.trim() || ''; mark?.remove();
    const level = Math.min(9, +m[1]), tag = /^(\d+|[a-z]{1,4})[.)]/i.test(sign) ? 'ol' : 'ul', li = d.createElement('li'), inner = d.createElement('p'); inner.append(...p.childNodes); li.append(inner);
    if (last && last.nextElementSibling !== p) run = []; while (run.length > level) run.pop(); let l = run.at(-1);
    if (!l) { l = d.createElement(tag); p.before(l); last = l; run = [l]; } else if (run.length < level && l.lastElementChild) { const n = d.createElement(tag); l.lastElementChild.append(n); run.push(l = n); }
    l.append(li); p.remove();
  }
  for (const tr of b.querySelectorAll('tr')) { const p = d.createElement('p'); [...tr.cells].forEach((c, i) => { if (i) p.append(' | '); p.append(c.textContent.replace(/\s+/g, ' ').trim()); }); tr.replaceWith(p); }
  for (const t of b.querySelectorAll('table')) t.replaceWith(...t.querySelectorAll('p'));
  const w = d.createTreeWalker(b, 4); for (let n; (n = w.nextNode());) if (n.data.includes('\u00a0')) n.data = n.data.replace(/\u00a0/g, ' ');
  return b.innerHTML; // read again by ProseMirror in a page of its own, which keeps only what the schema knows
}
const sliceOf = doc => { const c = doc.content, edge = n => n.type === paragraph ? 1 : 0; return new Slice(c, edge(c.firstChild), edge(c.lastChild)); };
const pictures = l => [...l || []].filter(f => /^image\/(?!svg)/.test(f.type));

// ---------- the parts around the text
const h = (tag, attrs = {}, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (v === true) e.setAttribute(k, ''); else if (v !== null && v !== undefined && v !== false) e.setAttribute(k, v); e.append(...kids.flat().filter(k => k !== null && k !== undefined && k !== false)); return e; };
const draw = d => { const N = 'http://www.w3.org/2000/svg', s = document.createElementNS(N, 'svg'), p = document.createElementNS(N, 'path'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); p.setAttribute('d', d); s.append(p); return s; };
const mac = typeof navigator !== 'undefined' && /Mac|iP(hone|ad|od)/.test(navigator.platform || ''), key = s => mac ? s.replace('Ctrl+', '⌘').replace('Shift+', '⇧') : s;
const TOOLS = [
  ['bold', 'Bold', 'M7.5 5h5.3a3.5 3.5 0 0 1 0 7H7.5zM7.5 12h6.2a3.5 3.5 0 0 1 0 7H7.5z', 'Ctrl+B'], ['italic', 'Italic', 'M10.5 5h7M6.5 19h7M14 5l-4 14', 'Ctrl+I'], ['underline', 'Underline', 'M7.5 4.5v6.7a4.5 4.5 0 0 0 9 0V4.5M6.5 19.5h11', 'Ctrl+U'],
  ['strike', 'Strike through', 'M5 12h14M16 8c0-2-1.7-3.2-4-3.2S8 6 8 8c0 1.8 1.4 2.7 3 3.2M8 16c0 2 1.7 3.2 4 3.2s4-1.2 4-3.2c0-.6-.1-1-.3-1.4', 'Ctrl+Shift+X'], ['highlight', 'Highlight', 'M9 14.5 17 5l3 2.6-8 9.4H9zM9 14.5 6.5 19H10l2-2M4 21h16', 'Ctrl+Shift+H'], 0,
  ['bullets', 'Bullets', 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01', 'Ctrl+Shift+8'], ['numbers', 'Numbered list', 'M10 6h10M10 12h10M10 18h10M4 4.8 5.3 4v4.5M3.8 14.2c.2-1.4 2.6-1.4 2.6 0 0 1-2.6 2-2.6 3.3h2.7', 'Ctrl+Shift+7'], ['checklist', 'Checklist', 'M11.5 7H20M11.5 17H20M3.5 7l1.8 1.8L8.5 5M4 14.5h4.5V19H4z', 'Ctrl+Shift+9'],
  ['quote', 'Quote', 'M5 5v14M10 7.5h9M10 12h9M10 16.5h6'], 0, ['link', 'Link', 'M10 14a4 4 0 0 0 5.7 0l3-3A4 4 0 0 0 13 5.3l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1', 'Ctrl+K'], ['picture', 'Picture', 'M4 5h16v14H4zM4 16l4.5-4.5 4 4 2.5-2.5 5 4.5M15.5 9h.01'], ['rule', 'Dividing line', 'M4 12h16M8 7h8M8 17h8'], 0,
  ['undo', 'Undo', 'M9 6 5 10l4 4M5 10h9a5 5 0 0 1 0 10h-3', 'Ctrl+Z'], ['redo', 'Redo', 'M15 6l4 4-4 4M19 10h-9a5 5 0 0 0 0 10h3', mac ? 'Shift+Ctrl+Z' : 'Ctrl+Y'],
];
/** Keeps a small window beside a place in the text, inside the part of the screen that a keyboard leaves free. */
function place(box, r) {
  const v = window.visualViewport, top = v?.offsetTop || 0, left = v?.offsetLeft || 0, w = v?.width || innerWidth, high = v?.height || innerHeight;
  box.style.maxWidth = w - 16 + 'px'; box.style.maxHeight = ''; const below = top + high - r.bottom - 14, above = r.top - top - 14, tall = box.scrollHeight + 2, under = below >= Math.min(tall, 180) || below >= above;
  box.style.maxHeight = Math.max(88, Math.min(320, under ? below : above)) + 'px'; const b = box.getBoundingClientRect();
  box.style.left = Math.max(left + 8, Math.min(left + w - b.width - 8, r.left)) + 'px'; box.style.top = Math.max(top + 8, Math.min(top + high - b.height - 8, under ? r.bottom + 6 : r.top - b.height - 6)) + 'px';
}
let serial = 0;

/**
 * The editor. See the notes at the top; every option but the host may be left out.
 * {text, label, placeholder, onChange(text), triggers: {'@': q => [{name, extra, icon, kind, take: () => ({text, href})}]}, onLink(href, el), onRef({a, z}, el),
 *  refs: text => [{from, to, a, z}], upload: file => Promise<url>, toolbar: element, icon: name => svg, compact}
 */
export function createEditor(host, { text = '', label = 'Note', placeholder = '', onChange, triggers = {}, onLink, onRef, refs, upload, toolbar = null, icon, compact = false } = {}) {
  const el = h('div', { class: 'ed' + (compact ? ' compact' : '') }), layer = () => el.closest('dialog,[popover]') || document.body, id = 'edmenu' + ++serial;
  let raw = '', base = '', timer = 0, dirty = false, dead = false, used = false;

  // ---------- telling others about changes
  const now = () => { const s = serialize(view.state.doc); return s === base ? raw : s; };
  const flush = () => { clearTimeout(timer); timer = 0; if (!dirty) return; dirty = false; const s = now(); if (s !== sent) onChange?.(sent = s); };
  let sent = '';

  // ---------- "@" and "#" open a list of things to link to
  const signs = Object.keys(triggers).map(c => c.replace(/[\\\]^-]/g, '\\$&')).join(''), ASK = signs && new RegExp(`(?:^|[\\s(\\[“"‘—–-])([${signs}])([^\\s${signs}][^${signs}\\n]{0,40})?$`), menu = h('div', { class: 'edmenu', role: 'listbox', id, 'aria-label': 'Things to link to' }); menu.hidden = true;
  let ask = null, found = [], on = 0; // ask = {pos, sign, q}
  menu.addEventListener('mousedown', e => e.preventDefault());
  const shut = () => { ask = null; found = []; menu.hidden = true; view.dom.removeAttribute('aria-activedescendant'); view.dom.removeAttribute('aria-controls'); };
  const spot = () => { if (ask && !menu.hidden) { const a = view.coordsAtPos(Math.min(ask.pos, view.state.doc.content.size)), z = view.coordsAtPos(view.state.selection.from); place(menu, { left: a.left, top: a.top, bottom: Math.max(a.bottom, z.bottom) }); } };
  const show = () => {
    menu.replaceChildren(...found.map((x, i) => h('button', { type: 'button', role: 'option', id: `${id}-${i}`, tabindex: '-1', 'aria-selected': String(i === on), onclick: () => take(i) }, x.icon && icon ? icon(x.icon) : null, h('span', {}, h('b', {}, x.name), x.extra ? h('span', {}, x.extra) : null), x.kind ? h('i', {}, x.kind) : null)));
    if (!menu.isConnected || menu.parentNode !== layer()) layer().append(menu); menu.hidden = false; spot(); menu.children[on]?.scrollIntoView({ block: 'nearest' }); view.dom.setAttribute('aria-controls', id); view.dom.setAttribute('aria-activedescendant', `${id}-${on}`);
  };
  function take(i) {
    const x = found[i], a = ask; if (!x || !a) return; const to = view.state.selection.from; shut(); const got = x.take(); if (!got || dead) return;
    const t = String(got.text ?? '').replace(/\s+/g, ' ').trim(), href = safeHref(got.href), tr = view.state.tr, keep = view.state.selection.$from.marks().filter(m => m.type !== M.link); if (!t) return;
    const next = view.state.doc.textBetween(to, Math.min(view.state.doc.content.size, to + 1), '\n', '\n');
    tr.replaceWith(a.pos, to, [schema.text(t, href ? M.link.create({ href }).addToSet(keep) : keep), ...(/^\s/.test(next) && next !== '\n' ? [] : [schema.text(' ', keep)])]);
    view.dispatch(tr.setSelection(TextSelection.create(tr.doc, a.pos + t.length + 1)).setStoredMarks(keep).scrollIntoView()); view.focus();
  }
  const asking = new Plugin({
    state: { init: () => null, apply(tr, was, _o, s) { // opens only by typing, not by moving into a word
      if (!ASK || !s.selection.empty || !s.selection.$from.parent.isTextblock) return null; const $p = s.selection.$from, m = $p.parent.textBetween(Math.max(0, $p.parentOffset - 44), $p.parentOffset, '\n', '\n').match(ASK); if (!m) return null;
      const pos = $p.pos - (m[2] || '').length - 1, old = was && tr.mapping.map(was.pos) === pos ? was : null; if (tr.getMeta('shut')) return { pos, off: true };
      if (!old && !(tr.docChanged && !tr.getMeta('history$') && !tr.getMeta('paste') && tr.doc.content.size > tr.before.content.size)) return null;
      return { pos, sign: m[1], q: m[2] || '', off: old?.off };
    } },
    view: () => ({ update(v, before) {
      const a = asking.getState(v.state), b = asking.getState(before); if (a === b) return; if (!a || a.off || v.composing && !a.q) return shut();
      if (ask && ask.q === a.q && ask.pos === a.pos && ask.sign === a.sign) return; found = (triggers[a.sign](a.q) || []).slice(0, 40); on = 0; ask = a; if (found.length) show(); else { menu.hidden = true; view.dom.removeAttribute('aria-activedescendant'); }
    } }),
    props: { handleKeyDown(v, e) {
      if (menu.hidden || !found.length || e.isComposing) return false; const go = n => { on = (on + n + found.length) % found.length; show(); };
      if (e.key === 'ArrowDown') go(1); else if (e.key === 'ArrowUp') go(-1); else if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey && !e.ctrlKey && !e.metaKey) take(on); else if (e.key === 'Escape') { shut(); v.dispatch(v.state.tr.setMeta('shut', true)); } else return false;
      e.stopPropagation(); return true;
    }, handleDOMEvents: { blur() { setTimeout(() => { if (!dead && !menu.contains(document.activeElement) && !view.hasFocus()) shut(); }, 120); return false; } } },
  });

  // ---------- pictures
  const loading = new PluginKey('pictures'), waiting = new Plugin({ key: loading, state: { init: () => DecorationSet.empty, apply(tr, set) {
    set = set.map(tr.mapping, tr.doc); const m = tr.getMeta(loading); if (m?.add) set = set.add(tr.doc, [Decoration.widget(m.at, m.add, { side: 1, id: m.add })]); if (m?.drop) set = set.remove(set.find(null, null, s => s.id === m.drop)); return set;
  } }, props: { decorations(s) { return this.getState(s); } } });
  async function addPictures(files, at = view.state.selection.from) {
    if (!upload || !files.length) return; const note = h('span', { class: 'edwait', role: 'status', contenteditable: 'false' }, files.length > 1 ? 'Adding the pictures…' : 'Adding the picture…'), find = () => !dead && loading.getState(view.state).find(null, null, s => s.id === note)[0]?.from;
    view.dispatch(view.state.tr.setMeta(loading, { add: note, at })); let bad = '';
    for (const f of files) {
      try { const src = await upload(f), pos = find(); if (pos === undefined || pos === false) return; if (!FILE.test(src)) throw new Error('The picture could not be added.'); view.dispatch(putBlock(view.state.tr, image.create({ src, alt: (f.name || '').replace(/\.\w+$/, '').replace(/^image$/i, '') }), pos).scrollIntoView()); }
      catch (e) { bad = e?.message || 'The picture could not be added.'; }
    }
    const drop = () => { if (find() !== undefined && !dead) view.dispatch(view.state.tr.setMeta(loading, { drop: note })); }; if (!bad) return drop(); note.textContent = bad; note.classList.add('bad'); setTimeout(drop, 6000);
  }
  const chooser = h('input', { type: 'file', accept: 'image/*', multiple: true, tabindex: '-1', 'aria-hidden': 'true', onchange: () => { const l = pictures(chooser.files); chooser.value = ''; addPictures(l); } }); chooser.hidden = true;

  // ---------- links
  /** The whole link at the cursor or at the start of what is chosen. */
  const around = s => {
    const { $from, from, empty } = s.selection, runs = []; let at = $from.start(); if (!$from.parent.isTextblock) return null;
    $from.parent.forEach(n => { const href = M.link.isInSet(n.marks)?.attrs.href, last = runs.at(-1); if (href && last?.href === href && last.to === at) last.to += n.nodeSize; else if (href) runs.push({ from: at, to: at + n.nodeSize, href }); at += n.nodeSize; });
    return runs.find(r => (empty ? from > r.from : from >= r.from) && from < r.to) || null;
  };
  const linkBox = h('form', { class: 'edlink', 'aria-label': 'Link' }); linkBox.hidden = true; let shutLink = () => {};
  function editLink() {
    const s = view.state, was = around(s), from = was?.from ?? s.selection.from, to = was?.to ?? s.selection.to, $f = s.doc.resolve(from); if (!$f.parent.isTextblock || !$f.sameParent(s.doc.resolve(to))) return false;
    const own = was && inside(was.href), field = h('input', { type: 'text', inputmode: 'url', autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false', placeholder: 'Web address', 'aria-label': 'Web address' }), warn = h('p', { class: 'edwarn', role: 'alert' }); warn.hidden = true; if (was && !own) field.value = was.href;
    const doc = s.doc, set = href => { shutLink(); if (view.state.doc !== doc) return view.focus(); const tr = view.state.tr.removeMark(from, to, M.link); if (href) { if (from === to) tr.insertText(field.value.trim(), from); const end = from === to ? from + field.value.trim().length : to; tr.addMark(from, end, M.link.create({ href })).setSelection(TextSelection.create(tr.doc, end)).removeStoredMark(M.link); } view.dispatch(tr); view.focus(); };
    linkBox.replaceChildren(...[own ? h('p', {}, 'This links to something in Lantern.') : field, h('div', {}, !own && h('button', { type: 'submit', class: 'go' }, 'Save'), was && h('button', { type: 'button', onclick: () => set('') }, 'Remove link'), h('button', { type: 'button', onclick: () => { shutLink(); view.focus(); } }, 'Cancel')), warn, !was && triggers['@'] ? h('p', { class: 'hint' }, 'To link to one of your notes, type @ in the text.') : null].filter(Boolean));
    linkBox.onsubmit = e => { e.preventDefault(); let v = field.value.trim(); if (!v) return was ? set('') : shutLink(); if (!/^[a-z][\w+.-]*:/i.test(v)) v = /^[^\s@/]+@[^\s@/]+\.\w+$/.test(v) ? 'mailto:' + v : /^[^\s/]+\.[^\s]+$/.test(v) ? 'https://' + v : v; v = v.replace(/[()]/g, x => x === '(' ? '%28' : '%29'); if (safeHref(v)) set(safeHref(v)); else { warn.textContent = 'This is not a web address. It should look like www.example.com.'; warn.hidden = false; } };
    linkBox.onkeydown = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); shutLink(); view.focus(); } };
    layer().append(linkBox); linkBox.hidden = false; const here = () => { const a = view.coordsAtPos(from), z = view.coordsAtPos(to); place(linkBox, { left: a.left, top: a.top, bottom: z.bottom }); }; here(); if (!own) { field.focus(); field.select(); }
    const away = e => { if (!linkBox.contains(e.target)) shutLink(); }; document.addEventListener('pointerdown', away, true); shutLink = () => { document.removeEventListener('pointerdown', away, true); linkBox.hidden = true; linkBox.remove(); shutLink = () => {}; }; return true;
  }
  const follow = e => { if (e.dataset.a) onRef?.({ a: +e.dataset.a, z: +e.dataset.z }, e); else { const href = safeHref(e.dataset.href || e.getAttribute('href')); if (href) onLink?.(href, e); } };
  const pick = what => {
    if (what === 'link') return editLink(); if (what === 'picture') { if (!upload) return false; chooser.click(); return true; }
    const n = view.domAtPos(view.state.selection.from), e = (n.node.nodeType === 3 ? n.node.parentElement : n.node.childNodes[n.offset]?.nodeType === 1 ? n.node.childNodes[n.offset] : n.node)?.closest?.('a,.ref,.web'); if (!e || !view.dom.contains(e)) return false; follow(e); return true;
  };

  // ---------- the bar with buttons
  const buttons = new Map(); let select = null; const bar = toolbar && h('div', { class: 'edbar' + (compact ? ' compact' : ''), role: 'toolbar', 'aria-label': 'Style of the text' });
  if (bar) {
    bar.append(select = h('select', { class: 'edstyle', 'aria-label': 'Text style', title: 'Text style', onchange: () => { exec(select.value); view.focus(); } }, ...[['text', 'Text'], ['h1', 'Heading 1'], ['h2', 'Heading 2'], ['h3', 'Heading 3']].map(([v, n]) => h('option', { value: v }, n))));
    for (const t of TOOLS) { if (!t) { bar.append(h('i', { 'aria-hidden': 'true' })); continue; } const [name, title, path, hot] = t; if (name === 'picture' && !upload) continue; const b = h('button', { type: 'button', tabindex: '-1', title: hot ? `${title} (${key(hot)})` : title, 'aria-label': title, onmousedown: e => e.preventDefault(), onclick: () => { exec(name); if (name !== 'link' && name !== 'picture') view.focus(); } }, draw(path)); buttons.set(name, b); bar.append(b); }
    buttons.get('bold').tabIndex = 0; // one stop for the Tab key; arrows move along
    bar.addEventListener('keydown', e => { const l = [...buttons.values()].filter(b => !b.disabled), i = l.indexOf(document.activeElement); if (i < 0) return; const to = { ArrowRight: i + 1, ArrowLeft: i - 1 + l.length, Home: 0, End: l.length - 1 }[e.key]; if (to === undefined) return; e.preventDefault(); const b = l[to % l.length]; for (const x of l) x.tabIndex = x === b ? 0 : -1; b.focus(); });
    toolbar.append(bar);
  }
  const state = () => {
    if (!bar) return; const s = view.state, { from, to, $from, empty } = s.selection, m = s.storedMarks || $from.marks(), l = kindOf(inList(s), s);
    const is = { quote: !!up($from, n => n.type === quote), link: !!around(s), bullets: l === 'bullets', numbers: l === 'numbers', checklist: l === 'checklist' };
    for (const [k, t] of [['bold', M.strong], ['italic', M.em], ['underline', M.underline], ['strike', M.strike], ['highlight', M.highlight]]) is[k] = empty ? !!t.isInSet(m) : s.doc.rangeHasMark(from, to, t);
    for (const [k, v] of Object.entries(is)) { const b = buttons.get(k); if (b.getAttribute('aria-pressed') !== String(v)) b.setAttribute('aria-pressed', v); }
    buttons.get('undo').disabled = !undoDepth(s); buttons.get('redo').disabled = !redoDepth(s); const v = $from.parent.type === heading ? 'h' + $from.parent.attrs.level : 'text'; if (select.value !== v) select.value = v;
  };
  const exec = name => name === 'link' || name === 'picture' ? pick(name) : !!DO[name]?.(view.state, view.dispatch, view);

  // ---------- the text itself
  const hint = new Plugin({ props: { decorations(s) { const d = s.doc, p = d.firstChild; return placeholder && d.childCount === 1 && p.type === paragraph && !p.content.size ? DecorationSet.create(d, [Decoration.node(0, p.nodeSize, { class: 'blank', 'data-hint': placeholder })]) : null; } } });
  const plugins = [asking, rules, keys(pick), keymap(baseKeymap), history(), finder(refs), waiting, hint, dropCursor({ color: 'var(--teal)', width: 2 }), gapCursor()];
  const fresh = (t, at) => { raw = sent = String(t ?? ''); const doc = parse(raw); base = serialize(doc); dirty = false; clearTimeout(timer); const s = EditorState.create({ doc, plugins }); return at === undefined ? s : s.apply(s.tr.setSelection(Selection.near(s.doc.resolve(Math.min(at, s.doc.content.size))))); };
  const files = d => upload ? pictures(d?.files) : [];
  const view = new EditorView(el, {
    state: fresh(text), attributes: { class: 'edpage', role: 'textbox', 'aria-multiline': 'true', 'aria-label': label, spellcheck: 'true', autocapitalize: 'sentences', ...(placeholder ? { 'aria-placeholder': placeholder } : {}) },
    dispatchTransaction(tr) { const s = view.state.apply(tr); view.updateState(s); if (tr.docChanged) { dirty = true; clearTimeout(timer); timer = setTimeout(flush, 150); } state(); },
    transformPastedHTML: tidy, clipboardTextSerializer: s => bare(s.content.childCount === 1 && s.content.firstChild.isInline ? paragraph.create(null, s.content) : s.content.firstChild?.type === item ? bullets.create(null, s.content) : { forEach: f => s.content.forEach(f) }),
    clipboardTextParser: (t, _c, plain) => plain ? sliceOf(schema.nodes.doc.create(null, t.replace(/\r\n?/g, '\n').split('\n\n').map(p => paragraph.create(null, p.split('\n').flatMap((l, i) => [...(i ? [lineBreak.create()] : []), ...(l ? [schema.text(l)] : [])]))))) : sliceOf(parse(t.replace(/\r\n?/g, '\n').replace(/\n+$/, ''))),
    handlePaste(v, e) {
      const d = e.clipboardData, l = files(d), html = d?.getData('text/html') || ''; if (l.length && !(html && new DOMParser().parseFromString(html, 'text/html').body.textContent.trim())) { addPictures(l); return true; }
      const t = d?.getData('text/plain').trim() || '', { empty, $from, $to, from, to } = v.state.selection; if (!empty && $from.sameParent($to) && $from.parent.isTextblock && !/\s/.test(t) && /^https?:/i.test(t) && safeHref(t)) { v.dispatch(v.state.tr.addMark(from, to, M.link.create({ href: t.replace(/\(/g, '%28').replace(/\)/g, '%29') }))); return true; } return false;
    },
    handleDrop(v, e) { if (!e.dataTransfer?.files.length) return false; const l = files(e.dataTransfer), at = v.posAtCoords({ left: e.clientX, top: e.clientY }); if (l.length) addPictures(l, at?.pos ?? v.state.doc.content.size); e.preventDefault(); return true; },
    handleDOMEvents: {
      focus: () => { used = true; return false; },
      mousedown(v, e) {
        if (e.target.closest?.('.tick')) { e.preventDefault(); return true; } // so that the keyboard of a phone stays away
        const last = v.dom.lastElementChild, end = v.state.doc.lastChild; if (e.target !== v.dom || e.button || !last || e.clientY <= last.getBoundingClientRect().bottom || end.type === paragraph) return false;
        e.preventDefault(); const tr = v.state.tr.insert(v.state.doc.content.size, paragraph.create()); v.dispatch(tr.setSelection(Selection.atEnd(tr.doc))); v.focus(); return true;
      },
      click(v, e) {
        const box = e.target.closest?.('.tick'); if (box) { const $p = v.state.doc.resolve(v.posAtDOM(box.nextSibling, 0)), i = up($p, n => n.type === item); if (i) v.dispatch(v.state.tr.setNodeMarkup(i.pos, null, { done: !i.node.attrs.done })); e.preventDefault(); return true; }
        const a = e.target.closest?.('a,.ref,.web'); if (!a) return false; e.preventDefault(); if (e.button || e.shiftKey || !v.state.selection.empty && v.hasFocus()) return false; follow(a); return true;
      },
      auxclick(_v, e) { if (e.target.closest?.('a')) e.preventDefault(); return false; },
    },
  });
  if (upload) el.append(chooser); host.append(el); state();
  const move = () => { spot(); }; addEventListener('scroll', move, true); addEventListener('resize', move); window.visualViewport?.addEventListener('resize', move); window.visualViewport?.addEventListener('scroll', move);

  return {
    el, view, exec, flush,
    focus(atEnd) { if (atEnd) view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)).scrollIntoView()); view.focus(); },
    getText: now,
    /** Shows another text. Nothing is reported, changes not yet reported are dropped (call flush first to keep them) and undo starts anew. */
    setText(t) { shut(); shutLink(); const at = String(t ?? '') === now() ? view.state.selection.from : undefined; if (at === undefined) used = view.hasFocus(); view.updateState(fresh(t, at)); state(); },
    /** Puts text with marks at the cursor, or at the end when the reader has not been in the text yet. */
    insert(markdown) {
      let s = view.state; if (!used) s = s.apply(s.tr.setSelection(Selection.atEnd(s.doc))); const tr = view.state.tr.setSelection(Selection.fromJSON(view.state.doc, s.selection.toJSON())); used = true;
      view.dispatch(tr.replaceSelection(sliceOf(parse(markdown))).scrollIntoView());
    },
    destroy() { if (dead) return; flush(); shut(); shutLink(); dead = true; menu.remove(); bar?.remove(); removeEventListener('scroll', move, true); removeEventListener('resize', move); window.visualViewport?.removeEventListener('resize', move); window.visualViewport?.removeEventListener('scroll', move); view.destroy(); el.remove(); },
  };
}
