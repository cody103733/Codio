// The Gospels side by side: one event at a time, with the words that only one Gospel has marked.

const NAMES = ['Matthew', 'Mark', 'Luke', 'John'];
export default function gospels(app) {
  const { h, $, S, T, data, empty, orig, iconBtn, VIEWS } = app;
  const G = { ev: null, marks: 'only', greek: false, q: '', all: false };
  let ready;
  const load = () => ready ||= data('gospels.json').then(s => { const out = []; for (const [part, list] of s || []) for (const [title, refs, note] of list) out.push({ i: out.length, part, title, refs, note }); return out; }).catch(e => { ready = null; throw e; });
  const ref = ([a, z]) => { const x = T.unvid(a), y = T.unvid(z); return x.c === y.c ? T.refName(a, y.v > x.v ? y.v : 0) : `${T.refName(a)}–${y.c}:${y.v}`; };
  const again = () => full?.isConnected && $('#dialog').open ? drawFull() : app.refresh('gospels');
  let full;
  const drawFull = async () => { const all = await load(); full.replaceChildren(...[await event(all, G.ev, true)].flat(3).filter(Boolean)); };
  const fullView = async () => { full = h('div.full'); app.dialog('The Gospels side by side', full).classList.add('wide'); await drawFull(); };
  const counts = w => w.l && !w.e && /^(N|V|A)-/.test(w.m) && !/^(G1510|G3004|G2036|G1096|G2192|G846)\b/.test(w.s.replace(/^([HG])0*(\d+).*/, '$1$2'));

  async function event(all, ev, wide) {
    const cols = await Promise.all(ev.refs.map(async (r, i) => {
      if (!r) return null; const [a, z] = r, list = [];
      for (let c = Math.floor(a / 1000); c <= Math.floor(z / 1000); c++) { const p = `${40 + i}/${c % 1000}.json`, [en, gr] = await Promise.all([data('bsb/' + p), data('orig/' + p)]); for (const v of Object.keys(gr || {}).map(Number).sort((x, y) => x - y)) { const id = c * 1000 + v; if (v && id >= a && id <= z) list.push({ id, en: en?.[v] || [], gr: gr[v] }); } }
      return { i, r, list, has: new Set(list.flatMap(v => v.gr.filter(counts).map(w => w.l))) };
    })), on = cols.filter(Boolean), many = on.length > 1 && on.every(c => c.list.length < 60);
    const mark = (c, w) => { if (!many || !w || !counts(w)) return false; const n = on.filter(x => x.has.has(w.l)).length; return G.marks === 'only' ? n === 1 : n === on.length; };
    const text = c => c.list.map(v => [h('sup', v.id % 1000), ...(G.greek
      ? v.gr.filter(w => w.e !== 1).map(w => [mark(c, w) ? h('mark', w.t.replace('¶', '')) : w.t.replace('¶', ''), ' '])
      : v.en.map((k, i) => [i && k[0] && !/[—“‘(]$/.test(v.en[i - 1][1] || v.en[i - 1][0]) ? ' ' : '', k[0] && k[3] >= 0 && mark(c, v.gr[k[3]]) ? h('mark', k[0]) : k[0], k[1] || '']).flat()), ' ']);
    const step = d => { const list = here(all), l = list.includes(ev) ? list : all, i = l.indexOf(ev) + d; if (l[i]) { G.ev = l[i]; again(); } }, seq = here(all).includes(ev) ? here(all) : all, at = seq.indexOf(ev);
    return [h('div.row', wide ? null : h('button.link', { onclick: () => { G.ev = null; again(); } }, '← All events'), h('span', { style: 'flex:1' }), h('button.btn.plain', { disabled: !at, onclick: () => step(-1) }, 'Earlier'), h('button.btn.plain', { disabled: at === seq.length - 1, onclick: () => step(1) }, 'Later'), wide ? null : iconBtn('wide', 'Open in a large window', fullView)),
      h('h3.gloss', ev.title), ev.note ? h('p', ev.note) : null,
      h('div.row', many ? h('div.seg', [['only', 'Only here'], ['all', on.length === 2 ? 'In both' : `In all ${on.length}`]].map(([k, n]) => h('button', { 'aria-pressed': String(G.marks === k), title: 'Which words to mark', onclick: () => { G.marks = k; again(); } }, n))) : null, h('div.seg', [[false, 'English'], [true, 'Greek']].map(([k, n]) => h('button', { 'aria-pressed': String(G.greek === k), onclick: () => { G.greek = k; again(); } }, n)))),
      many ? h('p.quiet', G.marks === 'only' ? 'Marked words are in this account and in none of the others.' : 'Marked words are in every account.') : on.length > 1 ? h('p.quiet', 'These passages are too long to compare word by word.') : null,
      h(`div.gospels${wide ? '.wide' : ''}`, { style: `--n:${on.length}` }, on.map(c => h('section', { 'data-g': c.i }, h('h4', NAMES[c.i], h('button.link', { onclick: () => { const [a, z] = c.r.map(T.unvid); if (wide) $('#dialog').close(); app.go(a.b, a.c, a.v, z.c === a.c && z.v > a.v ? z.v : 0); } }, ref(c.r).replace(/^\S+ /, ''))), h('p' + (G.greek ? '.gr' : ''), { lang: G.greek ? 'grc' : 'en' }, text(c))))),
      h('div.row', app.addButton(() => ({ t: 'guide', title: ev.title, text: ev.note, list: on.map(c => ref(c.r)) }))), foot()];
  }
  const foot = () => app.source({ text: 'Words are compared in Greek, by their dictionary form, and shown from the Berean Standard Bible.', ai: 'The table of events and the notes were written by Claude. The order is one reasonable arrangement among several.', sorted: 'Claude, an AI, put this table of events together. The order is one reasonable arrangement among several.' });
  const here = all => { const c = S.b * 1000 + S.c; return all.filter(e => { const r = e.refs[S.b - 40]; return r && Math.floor(r[0] / 1000) <= c && Math.floor(r[1] / 1000) >= c; }); };
  const chips = e => h('span.quiet', e.refs.map((r, i) => r && ref(r)).filter(Boolean).join(' · '));
  const row = e => h('button.found-row.two', { onclick: () => { G.ev = e; again(); } }, h('b', e.title), chips(e));
  VIEWS.gospels = async () => {
    const all = await load(); if (G.ev) return event(all, G.ev, false);
    const near = S.b > 39 && S.b < 44 && !G.all ? here(all) : null, v = T.vid(S.b, S.c, S.v || 0);
    const q = h('input.field', { value: G.q, placeholder: 'Find an event, such as storm or Peter', 'aria-label': 'Find an event', oninput: () => { G.q = q.value; draw(); } }), list = h('div');
    const draw = () => {
      const t = G.q.trim().toLowerCase(), hits = t ? all.filter(e => (e.title + ' ' + e.note).toLowerCase().includes(t)) : near || all, parts = Map.groupBy(hits, e => e.part);
      list.replaceChildren(...(hits.length ? near && !t ? hits.map(row) : [...parts].map(([p, l]) => h('details', { open: !!t || parts.size === 1 }, h('summary', `${p} (${l.length})`), l.map(row))) : [empty(app.noai() ? 'No event has this in its name.' : 'No event has this in its name or note.')]));
    };
    draw();
    const cur = near && S.v ? near.filter(e => { const r = e.refs[S.b - 40]; return r[0] <= v && r[1] >= v; }).sort((x, y) => (x.refs[S.b - 40][1] - x.refs[S.b - 40][0]) - (y.refs[S.b - 40][1] - y.refs[S.b - 40][0]))[0] : null;
    return [h('h3.gloss', near ? `${app.chapterName([S.b, S.c])} beside the other Gospels` : 'The Gospels side by side'), q, cur ? h('div', h('div.sub', `At ${T.refName(v)}`), row(cur)) : null, near ? h('div', cur ? h('div.sub', 'In this chapter') : null, list) : list,
      S.b > 39 && S.b < 44 ? h('button.link', { onclick: () => { G.all = !G.all; again(); } }, G.all ? 'Only this chapter' : `All ${all.length} events`) : null, foot()];
  };
  app.openGospels = async id => { const all = await load(); G.ev = id ? all.filter(e => { const r = e.refs[Math.floor(id / 1e6) - 40]; return r && r[0] <= id && r[1] >= id; }).sort((x, y) => (x.refs[S.b - 40][1] - x.refs[S.b - 40][0]) - (y.refs[S.b - 40][1] - y.refs[S.b - 40][0]))[0] || null : null; app.show('gospels'); app.refresh('gospels'); };
  app.gospelsAt = async id => id > 4e7 && id < 44e6 ? (await load()).filter(e => { const r = e.refs[Math.floor(id / 1e6) - 40]; return r && r[0] <= id && r[1] >= id && e.refs.filter(Boolean).length > 1; }).slice(-1) : [];
}
