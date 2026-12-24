// A chart of where words are used: one bar for each book of the Bible, with a table of the same numbers.

const PARTS = [['Law', 1, 5], ['History', 6, 17], ['Poetry', 18, 22], ['Prophets', 23, 39], ['Gospels', 40, 44], ['Letters', 45, 66]];
/** The height of each bar, from 0 to 1. counts: book number -> verses found. sizes: the number of verses in each book. */
export function heights(counts, sizes, share) {
  const v = sizes.map((n, i) => share ? (counts[i + 1] || 0) / n : counts[i + 1] || 0), top = Math.max(...v);
  return { top, bars: v.map(x => top ? x / top : 0) };
}

export default function charts(app) {
  const { h, S, api } = app, C = { for: '', more: [], open: false };
  let share = false;
  /** lists: [[name, {book: verses}]], one row of bars each, all on the same scale. pick(book) is called when a bar is chosen. */
  app.bookChart = (lists, pick, chosen = 0) => {
    const sizes = S.books.map(b => b.v.reduce((a, n) => a + n, 0)), box = h('div.chart'), many = n => `${n.toLocaleString('en-US')} ${n === 1 ? 'verse' : 'verses'}`, percent = x => `${(100 * x).toLocaleString('en-US', { maximumFractionDigits: x < .01 ? 2 : 1 })}%`;
    const draw = () => {
      const all = Math.max(...lists.map(([, c]) => heights(c, sizes, share).top)) || 1, say = (c, b) => `${S.books[b - 1].name}: ${many(c[b] || 0)}, ${percent((c[b] || 0) / sizes[b - 1])} of the book`;
      const rows = lists.map(([name, c]) => {
        const { top, bars } = heights(c, sizes, share), note = h('p.quiet.said'), most = bars.indexOf(1) + 1, rest = () => { note.textContent = chosen ? say(c, chosen) : most ? `Most: ${say(c, most)}` : 'Not found'; };
        const plot = h('div.plot', { role: 'img', 'aria-label': `${name}: verses by book. The table below has the numbers.` }, PARTS.map(([n, a, z]) => h('div.part', { style: `flex:${z - a + 1}` }, h('div.cols', bars.slice(a - 1, z).map((x, i) => h('i' + (chosen === a + i ? '.on' : ''), { 'data-b': a + i }, h('u', { style: `height:${x ? Math.max(2, 100 * x * top / all) : 0}%` })))), h('span', n))));
        const at = e => +e.target.closest?.('[data-b]')?.dataset.b || 0;
        plot.onpointermove = e => { const b = at(e); if (b) note.textContent = say(c, b); }; plot.onpointerleave = rest; plot.onclick = e => { const b = at(e); if (b && c[b] && pick) pick(b); };
        rest(); return h('div', lists.length > 1 ? h('b', name) : null, note, plot);
      });
      const seg = h('div.seg', [[false, 'Verses'], [true, 'Share of each book']].map(([v, n]) => h('button', { 'aria-pressed': String(share === v), onclick: () => { share = v; draw(); } }, n)));
      const books = S.books.map((_, i) => i + 1).filter(b => lists.some(([, c]) => c[b]));
      box.replaceChildren(h('div.row', seg), ...rows, h('details', h('summary', 'Table'), h('table', h('thead', h('tr', h('th', 'Book'), lists.map(([n]) => [h('th', lists.length > 1 ? n : 'Verses'), h('th', 'Share')]))), h('tbody', books.map(b => h('tr', h('td', pick ? h('button.link', { onclick: () => pick(b) }, S.books[b - 1].name) : S.books[b - 1].name), lists.map(([, c]) => [h('td', (c[b] || 0).toLocaleString('en-US')), h('td', percent((c[b] || 0) / sizes[b - 1]))])))))));
    };
    draw(); return box;
  };
  /** The chart for an English search, with room for up to three more words to compare. */
  app.searchChart = async (q, v, books, from, to, pick) => {
    if (C.for !== q) { C.for = q; C.more = []; }
    const got = await Promise.all(C.more.map(async w => [w, (await api(`/api/search?v=${v}&max=1&q=${encodeURIComponent(w)}&from=${from}&to=${to}`)).books])), field = h('input.field', { placeholder: 'Compare with another word', 'aria-label': 'Compare with another word' });
    const add = e => { e.preventDefault(); const w = field.value.trim(); if (w && w !== q && !C.more.includes(w)) { C.more.push(w); C.open = true; app.refresh('search'); } };
    return h('details', { open: C.open, ontoggle: e => { C.open = e.currentTarget.open; } }, h('summary', 'Chart by book'), app.bookChart([[q, books], ...got], pick),
      C.more.length ? h('div.row', C.more.map(w => h('button.chip', { title: 'Take out', onclick: () => { C.more = C.more.filter(x => x !== w); app.refresh('search'); } }, `${w} ×`))) : null, C.more.length < 3 ? h('form.row', { style: 'flex-wrap:nowrap', onsubmit: add }, field, h('button.btn.plain', 'Add')) : null);
  };
  /** Counts verses by book from a list of verse numbers. */
  app.byBook = ids => { const out = {}; for (const v of new Set(ids)) { const b = Math.floor(v / 1e6); out[b] = (out[b] || 0) + 1; } return out; };
}
