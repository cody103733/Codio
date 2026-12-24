// The Old Testament in the New: each quotation and allusion beside its source, with the Greek Old Testament.

export default function quotes(app) {
  const { h, $, S, T, api, data, empty, orig, VIEWS } = app;
  const Q = { mode: 'here', book: 0, only: false };
  let ready;
  const load = () => ready ||= data('quotes.json').then(l => (l || []).map(([a, z, src, q, note, marks]) => ({ a, z, src, q, note, marks }))).catch(e => { ready = null; throw e; });
  const chapterOf = id => Math.floor(id / 1000), bookOf = id => Math.floor(id / 1e6);
  const ref = (a, z) => { const x = T.unvid(a), y = T.unvid(z); return x.c === y.c ? T.refName(a, y.v > x.v ? y.v : 0) : `${T.refName(a)}–${y.c}:${y.v}`; };
  const link = (a, z) => h('button.link', { onclick: () => { const p = T.unvid(a), y = T.unvid(z); app.go(p.b, p.c, p.v, y.c === p.c && y.v > p.v ? y.v : 0); } }, ref(a, z));
  /** The parts of a passage by chapter: [[id, value], ...]. */
  async function part(kind, a, z) {
    const out = []; for (let c = chapterOf(a); c <= chapterOf(z); c++) for (const [v, x] of Object.entries(await data(`${kind}/${Math.floor(c / 1000)}/${c % 1000}.json`) || {})) { const id = c * 1000 + +v; if (+v && id >= a && id <= z) out.push([id, x]); }
    return out.sort((x, y) => x[0] - y[0]);
  }
  const wordsOf = (list, on) => list.flatMap((t, i) => [i ? ' ' : '', on.has(i) ? h('mark', t) : t]);
  const greekNT = async (a, z, marks = {}) => h('p', { lang: 'grc' }, orig2((await part('orig', a, z)).flatMap(([id, ws]) => { const on = new Set(marks[id] || []); return [...wordsOf(ws.map(w => w.e === 1 ? '' : w.t.replace('¶', '')), on), ' ']; })));
  const orig2 = kids => h('span.gr', kids);
  /** The Greek Old Testament of a passage, with the English made from it. */
  const greekOT = app.greekOT = async (a, z, marks = {}) => {
    const l = await part('lxx', a, z); if (!l.length) return null;
    const place = l.length === 1 && l[0][1][0];
    return [h('p', l.some(x => x[1][1]) ? h('span.gr', { lang: 'grc' }, l.flatMap(([id, x]) => [...wordsOf(x[1].split(' '), new Set(marks[id] || [])), ' '])) : h('span.quiet', 'The Greek of this verse is not in the edition used here.')), h('p', l.map(x => x[1][2]).join(' ')), place ? h('p.quiet', `Numbered ${place} in the Greek.`) : null];
  };
  const english = async (a, z) => { const l = await app.passage(a, z, app.quoted()); return h('p', l.map(x => x[1]).join(' ') || h('span.quiet', 'Not in this version')); };
  /** A longer passage is shown by its first verses. */
  const cut = (a, z) => chapterOf(a) !== chapterOf(z) ? [a, chapterOf(a) * 1000 + S.books[bookOf(a) - 1].v[chapterOf(a) % 1000 - 1]] : [a, Math.min(z, a + 7)];

  function card(u, open) {
    const body = h('div.pairs'), d = h('details.card.use', { open }, h('summary', h('b', ref(u.a, u.z)), h('span.quiet', u.q ? ' quotes ' : ' recalls '), h('b', u.src.map(s => ref(s[0], s[1])).join('; '))), u.note ? h('p.usenote', u.note) : null, body);
    const fill = async () => {
      if (body.children.length) return; body.append(empty('Loading…'));
      try {
        const [a, z] = cut(u.a, u.z), box = (name, ...kids) => h('section', h('h4', name), ...kids), out = [h('div.pairhead', 'New Testament ', link(u.a, u.z)), h('div.pair2', box(app.label(app.quoted()), await english(a, z)), box('Greek', await greekNT(a, z, u.marks)))];
        for (const [x, y, m] of u.src) { const [p, q] = cut(x, y), g = await greekOT(p, q, m); out.push(h('div.pairhead', 'Old Testament ', link(x, y)), h('div.pair2', box(`${app.label(app.quoted())}, from the Hebrew`, await english(p, q)), g ? box('Greek Old Testament', ...g) : box('Greek Old Testament', empty('No Greek for this passage.')))); }
        out.push(h('div.row', app.addButton(() => ({ t: 'text', text: `${ref(u.a, u.z)} ${u.q ? 'quotes' : 'recalls'} ${u.src.map(s => ref(s[0], s[1])).join('; ')}.${u.note ? ' ' + u.note : ''}` }))));
        body.replaceChildren(...out);
      } catch (e) { body.replaceChildren(h('p.bad', e.message)); }
    };
    d.addEventListener('toggle', () => { if (d.open) fill(); }); if (open) fill();
    return d;
  }
  const again = () => app.refresh('quotes');
  const touches = (x, a, z) => x[0] <= z && x[1] >= a;
  VIEWS.quotes = async () => {
    const all = await load(), nt = S.b > 39, a = (S.b * 1000 + S.c) * 1000, v = T.vid(S.b, S.c, S.v || 1), kind = Q.only ? all.filter(u => u.q) : all;
    const seg = h('div.row', { style: 'flex-wrap:nowrap' }, h('div.seg.fill', [['here', 'This chapter'], ['all', 'Whole Bible']].map(([k, n]) => h('button', { 'aria-pressed': String(Q.mode === k), onclick: () => { Q.mode = k; again(); } }, n))));
    const only = h('label.check', h('input', { type: 'checkbox', checked: Q.only, onchange: e => { Q.only = e.target.checked; again(); } }), 'Only clear quotations');
    const credit = app.source({ ai: 'The list and the notes were written by Claude.', sorted: 'Claude, an AI, put the list of passages together.', text: 'Marked words are the same in both Greek texts. The Greek Old Testament (Septuagint) and its English are Brenton’s edition, updated by Adam Boyd. It is one form of the text; other old copies can differ.' });
    if (Q.mode === 'here') {
      const list = kind.filter(u => nt ? touches([u.a, u.z], a, a + 999) : u.src.some(s => touches(s, a, a + 999)));
      const near = u => nt ? touches([u.a, u.z], v, v) : u.src.some(s => touches(s, v, v)), first = S.v ? list.filter(near) : [], open = first.length === 1 ? first[0] : null;
      return [seg, h('div', h('h3.gloss', nt ? `The Old Testament in ${app.chapterName([S.b, S.c])}` : `${app.chapterName([S.b, S.c])} in the New Testament`), only),
        first.length ? h('div.uses', h('div.sub', `In ${T.refName(v)}`), first.map(u => card(u, u === open))) : null,
        list.length > first.length ? h('div.uses', first.length ? h('div.sub', 'In the rest of the chapter') : null, list.filter(u => !first.includes(u)).map(u => card(u, list.length === 1))) : !list.length ? empty(nt ? 'No quotation or clear allusion is listed for this chapter.' : 'The New Testament is not listed as quoting this chapter.') : null, credit];
    }
    const by = new Map(); for (const u of kind) for (const b of new Set(u.src.map(s => bookOf(s[0])))) by.set(b, (by.get(b) || 0) + 1);
    const top = [...by].sort((x, y) => y[1] - x[1]), max = top[0]?.[1] || 1, list = Q.book ? kind.filter(u => u.src.some(s => bookOf(s[0]) === Q.book)).sort((x, y) => Math.min(...x.src.filter(s => bookOf(s[0]) === Q.book).map(s => s[0])) - Math.min(...y.src.filter(s => bookOf(s[0]) === Q.book).map(s => s[0]))) : [];
    return [seg, only, Q.book ? h('button.chip', { style: 'justify-self:start', onclick: () => { Q.book = 0; again(); } }, `${S.books[Q.book - 1].name} ×`) : null,
      Q.book ? h('div.uses', h('div.sub', `${list.length} places in the New Testament`), list.map(u => card(u, false))) : h('div', h('div.sub', 'Old Testament books, by how often the New Testament uses them'), h('div.bars', top.map(([b, n]) => h('button.bar', { onclick: () => { Q.book = b; again(); } }, h('span', S.books[b - 1].name), h('i', { style: `width:${100 * n / max}%` }), h('b', n))))), credit];
  };
  /** Short lines for the Verse tab. */
  app.quotesAt = async id => (await load()).filter(u => id > 4e7 ? touches([u.a, u.z], id, id) : u.src.some(s => touches(s, id, id))).map(u => id > 4e7 ? `${u.q ? 'Quotes' : 'Recalls'} ${u.src.map(s => ref(s[0], s[1])).join('; ')}` : `${u.q ? 'Quoted' : 'Recalled'} in ${ref(u.a, u.z)}`);
  app.openQuotes = () => { Q.mode = 'here'; app.show('quotes'); again(); };
}
