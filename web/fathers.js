// Early church writers: what Christians of the first eight centuries wrote about a verse, in old English translations.

import { HERE } from './phone.js';

export default function fathers(app) {
  const { h, S, T, api, empty, VIEWS } = app, W = { mode: 'here', writer: -1, open: -1 }, again = () => app.refresh('fathers'), SIZE = '15 MB';
  let index = null, chapters = new Map();
  /** The list of writers, or null when this device does not have the texts yet. */
  const load = async () => index ||= await api('/data/fathers.json');
  const chapter = async (b, c) => { const k = `${b}/${c}`; if (!chapters.has(k)) { if (chapters.size > 30) chapters.clear(); chapters.set(k, await api(`/data/fathers/${k}.json`) || []); } return chapters.get(k); };
  const on = (l, v) => l.filter(x => x[0] <= v && v <= x[1]).sort((a, b) => (b[0] === v) - (a[0] === v)); // those that begin at this verse come first

  app.fathersAt = async id => { if (!await load()) return []; const p = T.unvid(id), l = on(await chapter(p.b, p.c), p.v); return [...new Set(l.map(x => index.writers[x[2]].name))]; };
  app.openFathers = () => { Object.assign(W, { mode: 'here', writer: -1 }); app.show('fathers'); again(); };

  function getThem() {
    const said = h('p', { role: 'status' }), b = h('button.btn', { onclick: async () => {
      b.disabled = true; b.textContent = 'Getting the texts…'; said.className = 'quiet'; said.textContent = 'This can take a minute. You can go on reading.';
      try { await api('/api/extra/fathers', { method: 'POST' }); app.toast('The early church writers are ready'); again(); app.refresh('verse'); } catch (e) { said.className = 'bad'; said.textContent = `${e.message}.`; b.disabled = false; b.textContent = 'Try again'; }
    } }, `Add the texts (${SIZE})`);
    return [h('h3.gloss', 'Early church writers'), h('p', 'See what Augustine, Chrysostom and more than forty other early Christians wrote about a verse. The texts are large, so they are not part of the app itself.'), h('div', b), said, empty(`You need the internet once. After that they stay on ${HERE()}.`)];
  }
  function text(x, v) {
    const [a, z, w, work, by, t] = x, who = index.writers[w], body = h('div.prose' + (t.length > 900 ? '.clip' : ''), t.split('\n').map(p => h('p', p))), last = z === 999 ? S.books[S.b - 1].v[S.c - 1] : z;
    const tools = h('div.row.small', t.length > 900 ? h('button.link', { onclick: e => { const c = body.classList.toggle('clip'); e.target.textContent = c ? 'Read all' : 'Show less'; } }, 'Read all') : null, app.addButton ? app.addButton(() => ({ t: 'quote', source: `${who.name}, ${work} (${index.by[by]})`, text: selected(body) || t.replace(/\n/g, '\n\n') }), 'Add to study. To add only a part, select it first') : null);
    return h('article.vol.father', h('header', h('h3', h('button', { title: `About ${who.name}`, onclick: () => { Object.assign(W, { mode: 'who', open: w }); again(); } }, who.name), ' ', h('small', who.years))), h('div.fbody', body, h('p.quiet', { title: index.by[by] }, `${work}${last > a && v !== null ? `, on verses ${a}–${last}` : ''}`), tools));
  }
  const selected = el => { const s = getSelection(); return s.rangeCount && !s.isCollapsed && el.contains(s.getRangeAt(0).commonAncestorContainer) ? s.toString().trim() : ''; };

  async function here() {
    const v = S.v || 1, all = await chapter(S.b, S.c), names = [...new Set(all.map(x => x[2]))].map(w => [w, all.filter(x => x[2] === w).length]).sort((a, b) => b[1] - a[1]);
    if (W.writer >= 0 && !names.some(n => n[0] === W.writer)) W.writer = -1;
    const pick = h('select.field', { 'aria-label': 'Writer', onchange: () => { W.writer = +pick.value; again(); } }, h('option', { value: -1 }, 'All writers on this verse'), h('optgroup', { label: `On all of ${app.chapterName([S.b, S.c])}` }, names.map(([w, n]) => h('option', { value: w, selected: w === W.writer }, `${index.writers[w].name} (${n})`))));
    if (!all.length) return [empty(`These writers left nothing on ${app.chapterName([S.b, S.c])} in this collection.`), near()];
    if (W.writer >= 0) { const l = all.filter(x => x[2] === W.writer); return [pick, ...group(l)]; }
    const l = on(all, v), verses = [...new Set(all.map(x => x[0]))].sort((a, b) => a - b);
    return [h('h3.gloss', T.refName({ b: S.b, c: S.c, v })), pick, ...(l.length ? [h('div', l.map(x => text(x, v)))] : [empty('None of these writers speaks about this verse here.')]),
      h('div', h('div.sub', 'Other verses in this chapter'), h('div.row', verses.filter(x => x !== v).map(x => h('button.chip', { title: `Verse ${x}`, onclick: () => app.go(S.b, S.c, x) }, x))))];
  }
  const group = l => [...Map.groupBy(l, x => x[0])].map(([a, xs]) => h('div', h('div.sub', h('button.link', { onclick: () => app.go(S.b, S.c, a) }, `Verse ${a}`)), xs.map(x => text(x, a))));
  const near = () => { const next = [...Array(S.books[S.b - 1].ch).keys()].map(i => i + 1).filter(c => index.writers.some(w => w.at[S.b]?.includes(c))); return next.length ? h('div', h('div.sub', `Chapters of ${S.books[S.b - 1].name} with texts`), h('div.row', next.map(c => h('button.chip', { onclick: () => app.go(S.b, c) }, c)))) : null; };

  function writers() {
    const w = index.writers[W.open];
    if (!w) return [h('p.quiet', 'From the oldest to the latest.'), h('div.found', index.writers.map((w, i) => h('button.found-row.two', { onclick: () => { W.open = i; again(); } }, h('b', w.name), h('span.quiet', `${w.years}. ${w.n.toLocaleString('en-US')} ${w.n === 1 ? 'text' : 'texts'}`))))];
    const read = (b, c) => { Object.assign(W, { mode: 'here', writer: W.open }); app.go(b, c).then(again); };
    return [h('button.link', { onclick: () => { W.open = -1; again(); } }, '← All writers'), h('div', h('h3.gloss.big', w.name), h('p.quiet', w.years)), h('p', w.who), h('div', h('div.sub', 'Read what is here'), Object.entries(w.at).map(([b, cs]) => cs.length > 12 ? h('details', h('summary', `${S.books[b - 1].name}, ${cs.length} chapters`), h('div.row', cs.map(c => h('button.chip', { onclick: () => read(+b, c) }, c)))) : h('div.fbook', h('b', S.books[b - 1].name), h('div.row', cs.map(c => h('button.chip', { onclick: () => read(+b, c) }, c))))))];
  }
  VIEWS.fathers = async () => {
    if (!await load()) { index = null; return getThem(); }
    const tabs = h('div.seg.fill', [['here', 'This verse'], ['who', 'The writers']].map(([k, t]) => h('button', { 'aria-pressed': String(W.mode === k), onclick: () => { Object.assign(W, { mode: k, open: -1 }); again(); } }, t)));
    return [tabs, ...(W.mode === 'here' ? await here() : writers()).filter(Boolean), empty('English translations printed between 1838 and 1921, now free to use, from the collection of the Historical Christian Faith project. The early writers did not always agree with each other, and some words sound old. The lines about each writer were written by Claude, an AI.')];
  };
}
