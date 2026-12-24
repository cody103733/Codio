// The faint letters that finish a link while it is typed: "Rom" shows "ans chapter:verse", and "John 3" shows ":verse".
// complete() works out what could follow, without touching the page, so it can be tested alone. ghost() draws it.

import { findBook } from './text.js';

/** Which book to offer first when several begin with the letters typed. The others follow in Bible order. */
const OFTEN = [43, 45, 19, 40, 1, 42, 44, 41, 58, 49, 50, 66, 23, 20, 59, 48, 51, 2, 46, 47, 62, 60, 24, 27];
/** Beginnings of book names that are everyday words. In running text they are left alone. */
const WORDS = new Set(['son', 'song', 'act', 'mar', 'pro', 'num', 'lam', 'hag', 'est', 'ex', 'am']);
export const bookName = b => b.n === 19 ? 'Psalm' : b.name;
const tidy = s => s.trim().replace(/^([1-3])\s*/, '$1 ').replace(/\s+/g, ' ');

/**
 * What could follow q, the start of a passage. here is the passage open in the Bible: {b, c, v, end}.
 * Returns null when q does not begin like one, or {books, full, hint, bad}:
 * books that fit when only a name was typed, full with the open passage when it fits,
 * hint for the shape of what is missing, bad when there is no such chapter or verse.
 */
export function complete(q, books, here) {
  const m = q.match(/^\s*((?:[1-3]\s?)?[a-z][a-z ]*?)?(\s*)(?:(\d+)(?:([:.])(\d*)(?:([-–])(\d*))?)?)?$/i); if (!m || !m[1] && !m[3]) return null;
  const at = b => here?.v && here.b === b.n, place = b => `${bookName(b)} ${b.ch > 1 ? here.c + ':' : ''}${here.v}${here.end ? '–' + here.end : ''}`;
  if (!m[3] || !m[1] && !m[4] && /^[1-3]$/.test(m[3])) {
    const low = tidy(m[1] ? m[1] : m[3] + ' x').toLowerCase().replace(/ x$/, m[1] ? ' x' : ' ').replace(/^psalms$/, 'psalm');
    let list = books.filter(b => bookName(b).toLowerCase().startsWith(low));
    if (!list.length) { const b = books[findBook(low) - 1]; if (!b) return null; list = [b]; }
    const rank = b => bookName(b).toLowerCase() === low ? -2 : at(b) ? -1 : (OFTEN.indexOf(b.n) + 1 || 99);
    list.sort((a, b) => rank(a) - rank(b) || a.n - b.n); const b = list[0], whole = bookName(b).toLowerCase() === low;
    return { books: list.slice(0, 3), full: at(b) ? place(b) : '', hint: at(b) ? '' : (whole && m[2] ? '' : ' ') + shape(b), bad: '' };
  }
  const b = m[1] && books[findBook(tidy(m[1])) - 1]; if (!b) return null;
  const out = (more = {}) => ({ books: [], full: '', hint: '', bad: '', ...more }), one = b.ch === 1 && !m[4], c = one ? 1 : +m[3], v = one ? m[3] : m[5];
  if (c < 1 || c > b.ch) return out({ bad: `${b.name} has ${b.ch} chapter${b.ch === 1 ? '' : 's'}` });
  if (v && +v > b.v[c - 1]) return out({ bad: `${b.ch > 1 ? `${bookName(b)} ${c}` : b.name} has ${b.v[c - 1]} verses` });
  const same = at(b) && here.c === c;
  if (!v) return same ? out({ full: place(b) }) : out({ hint: m[4] ? 'verse' : ':verse' });
  if (m[6] && !m[7]) return same && here.v === +v && here.end ? out({ full: place(b) }) : out({ hint: 'last verse' });
  return !m[6] && same && here.v === +v && here.end ? out({ full: place(b) }) : out();
}
export const shape = b => b.ch === 1 ? 'verse' : 'chapter:verse';

/** The same for running text, where a book name can also be an ordinary word. before is the text up to the cursor. just: a book name was finished here a moment ago. */
export function inWriting(before, books, here, just = false) {
  const m = before.match(/(?:^|[\s(“"'])((?:[1-3]\s)?[A-Z][a-z]{2,}(?: of [A-Z][a-z]+)?(?:\s\d{1,3}(?::\d{0,3}(?:[-–]\d{0,3})?)?|\s)?)$/); if (!m) return null;
  const q = m[1], digits = /\s\d/.test(q), low = q.trim().toLowerCase(); if (!digits && WORDS.has(low)) return null;
  const c = complete(q, books, here); if (!c) return null; const from = before.length - q.length;
  if (digits) return c.full ? { from, q, add: tail(q, c.full), hint: '', full: c.full } : c.hint || c.bad ? { from, q, add: '', hint: c.hint || `  ${c.bad}`, full: '' } : null;
  const b = c.books[0], name = bookName(b); if (!name.toLowerCase().startsWith(low)) return null;
  if (/\s$/.test(q)) return just && name.toLowerCase() === low ? { from, q, add: c.full ? tail(q, c.full) : '', hint: c.full ? '' : shape(b), full: c.full } : null;
  if (name.toLowerCase() === low) return null;
  return c.full ? { from, q, add: tail(q, c.full), hint: '', full: c.full } : { from, q, add: name.slice(q.length), hint: ' ' + shape(b), full: name + ' ' };
}
const dash = s => s.replace(/-/g, '–').toLowerCase();
/** The letters of full that come after q, or '' when q was typed another way, such as "Jn 3". */
export const tail = (q, full) => { q = q.replace(/^\s+/, ''); if (dash(full).startsWith(dash(q))) return full.slice(q.length); const m = q.match(/\d+[:.]?\d*$/); return m && dash(full).includes(` ${dash(m[0])}`) ? full.slice(dash(full).indexOf(` ${dash(m[0])}`) + 1 + m[0].length) : ''; };

/**
 * Puts a text box on top of a copy of itself. The copy makes the box as tall as its text, underlines the links in it,
 * and holds the faint letters right after the cursor. marks(text) gives the places to underline: [[from, to], ...].
 */
export function ghost(h, field, { marks = () => [], take = () => {} } = {}) {
  const lines = field.tagName === 'TEXTAREA', copy = h('div.mirror', { 'aria-hidden': 'true' }), box = h(`div.ghost${lines ? '.tall' : ''}`, field, copy); let now = null, spot = null, listed = false;
  const parts = (t, from, list) => { const out = []; let at = 0; for (const [a, z] of list) { const x = Math.max(a - from, at), y = Math.min(z - from, t.length); if (y <= x) continue; out.push(t.slice(at, x), h('u', t.slice(x, y))); at = y; } out.push(t.slice(at)); return out; };
  function draw() {
    const t = field.value, at = field.selectionStart ?? t.length, list = lines ? marks(t) : [];
    spot = h('span.spot', now && (now.add || now.hint) ? h('span.faint', { onpointerdown: e => { e.preventDefault(); if (now?.add) take(); } }, now.add ? h('span', now.add) : null, now.hint ? h('i', now.hint) : null) : null);
    copy.replaceChildren(...parts(t.slice(0, at), 0, list), spot, ...parts(t.slice(at), at, list), '\u200b'); if (!lines) copy.scrollLeft = field.scrollLeft;
    const f = spot.firstChild; if (!f) return;
    // Where the line has no room for all of it, the shape goes first. Letters that would still lie on others go in a small box under the line, unless a list there says the same.
    const next = t[at], edge = copy.getBoundingClientRect().right - 2, over = () => f.getBoundingClientRect().right - edge; if (now.add && now.hint && over() > 0) f.lastChild.remove();
    if ((!next || next === '\n') && over() <= 0) return; if (listed) return f.remove(); f.classList.add('under'); if (over() > 0) f.style.marginLeft = -over() - 6 + 'px';
  }
  draw();
  return { box, draw, /** listed: a list of choices is open under the line. */ show(g, list = false) { now = g; listed = list; draw(); }, get now() { return now; }, /** Where the cursor is, below its line, inside the box. */ below: () => spot.offsetTop + spot.offsetHeight };
}
