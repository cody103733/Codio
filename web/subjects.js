// Subject pages: everything Lantern has on one person, place or theme, gathered on one page.

const LISTS = new Set(['nave', 'torrey']), NAMES = new Set(['hitchcock']);
const flat = s => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/’/g, "'").replace(/\s*\(.*?\)/g, '').replace(/^the /, '').replace(/[-\s]+/g, ' ').trim();
/** The names that a dictionary heading such as "ABIA; ABIAH" or "AFFECTIONS, THE" stands for. */
export const headings = key => key.split(/;|\bOR\b/i).map(s => flat(s.replace(/,\s*(the|a|an)\s*$/i, ''))).filter(Boolean);

export default function subjects(app) {
  const { h, $, S, T, api, data, empty, orig, hit, VIEWS } = app;
  const U = { page: null, past: [] };
  const again = () => app.refresh('subjects');
  let ready;
  const load = () => ready ||= Promise.all([data('subjects.json'), app.atlas()]).then(([themes, a]) => ({ themes: themes || [], ...a })).catch(e => { ready = null; throw e; });
  const vid = r => T.refName(r[0], r[1] > r[0] ? T.unvid(r[1]).v : 0);
  const open = page => { if (U.page && JSON.stringify(U.page) !== JSON.stringify(page)) U.past.push(U.page); U.page = page; app.show('subjects'); again(); };

  /** Everything with this name: themes first, then people and places, the most often named first. */
  function named({ themes, people, places }, name) {
    const q = flat(name), out = [];
    for (const t of themes) if ([t.n, ...t.a].some(n => flat(n) === q)) out.push({ k: 'theme', id: t.n, name: t.n, about: 'theme', n: 1e6 + (flat(t.n) === q ? 1 : 0) });
    for (const [id, p] of Object.entries(people)) if ([p.n, ...(p.a || [])].some(n => flat(n) === q)) out.push({ k: 'person', id, name: p.n, about: p.b || p.r || 'person', n: (p.v || []).length });
    for (const p of places) if (flat(p.name) === q) out.push({ k: 'place', id: p.id, name: p.name, about: p.kind === 'settlement' ? 'town' : p.kind === 'special' ? 'place' : p.kind, n: p.v.length });
    return out.sort((a, b) => b.n - a.n);
  }
  /** Opens the page for a name, or for one person or place when its id is given. */
  app.openSubject = async (name, k, id) => { if (k) return open({ k, id, name }); const [first] = named(await load(), name); open(first ? { k: first.k, id: first.id, name: first.name } : { k: 'entry', name }); };
  app.hasSubject = async name => { const l = named(await load(), name); return l[0]?.name || ''; };

  // ---------- parts of a page
  const chip = (name, act, title = '') => h('button.chip', { title, onclick: act }, name);
  const part = (name, ...kids) => { kids = kids.flat(3).filter(Boolean); return kids.length ? h('div', h('div.sub', name), kids) : null; };
  function verses(ids, size = 8) {
    const list = h('div.hits'), more = h('button.btn.plain', 'Show more'); let n = 0;
    const next = async () => { const some = ids.slice(n, n += size); more.hidden = n >= ids.length; if (!some.length) return; const got = await api(`/api/verses?v=${app.quoted()}&ids=${some.map(i => Array.isArray(i) && i[1] > i[0] ? `${i[0]}-${Math.min(i[1], i[0] + 5)}` : Array.isArray(i) ? i[0] : i)}`); list.append(...some.map((i, k) => { const e = hit({ id: Array.isArray(i) ? i[0] : i, text: got[k].text + (Array.isArray(i) && i[1] > i[0] + 5 ? ' …' : '') }); if (Array.isArray(i)) $('strong', e).textContent = vid(i); return e; })); };
    more.onclick = next; next(); return h('div', list, h('p', { style: 'margin-top:12px' }, more));
  }
  /** Articles whose heading is one of these names. Their text loads when opened. */
  async function articles(names) {
    const want = new Set(names.map(flat)), found = (await Promise.all(names.slice(0, 5).map(n => api('/api/dict?q=' + encodeURIComponent(n.replace(/’/g, "'")))))).flat(), seen = new Set();
    const mine = found.filter(d => headings(d.key).some(x => want.has(x)) && !seen.has(d.id + d.n) && seen.add(d.id + d.n)).sort((a, b) => (b.id === 'opendict') - (a.id === 'opendict')); // the newest first
    const box = (d, title) => { const body = h('div.prose'), e = h('details.vol', h('summary', title, h('span.quiet', ` ${d.key.toLowerCase().replace(/(^|[\s(-])\p{L}/gu, c => c.toUpperCase())}`)), body); e.addEventListener('toggle', async () => { try { const a = await api(`/api/dict/${d.id}/${d.n}`); body.replaceChildren(...app.safe(a.html), h('p', app.citeButton(() => app.cite({ id: d.id, name: d.book }, a.key, true)))); } catch (x) { body.replaceChildren(h('p.bad', x.message)); } }, { once: true }); return e; };
    const name = d => app.workName({ id: d.id, name: d.book });
    const means = await Promise.all(mine.filter(d => NAMES.has(d.id)).slice(0, 1).map(d => api(`/api/dict/${d.id}/${d.n}`)));
    return { means: means[0]?.html.replace(/<[^>]*>/g, '').trim(), read: mine.filter(d => !LISTS.has(d.id) && !NAMES.has(d.id)).map(d => box(d, name(d))), lists: mine.filter(d => LISTS.has(d.id)).map(d => box(d, name(d))) };
  }
  const words = list => h('div.bars', list.filter(s => S.gloss?.[s]).map(s => h('button.bar', { onclick: () => app.studyStrong(s) }, h('span', orig(S.gloss[s][0]), ' ', h('span.quiet', S.gloss[s][2].split(':')[0])), h('b', s[0] === 'H' ? 'Hebrew' : 'Greek'))));
  function mine(names) {
    const has = t => names.some(n => new RegExp(`(?<!\\p{L})${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\p{L})`, 'iu').test(t || '')), notes = S.notes.filter(n => has(`${n.title || ''} ${n.text}`)).slice(0, 8), topics = S.topics.filter(t => has(t.name));
    return [topics.length ? h('div.row', topics.map(t => chip(t.name, () => app.openTopic(t.id)))) : null, notes.map(n => h('button.hit', { onclick: () => app.openNote(n.id) }, h('strong', app.noteTitle(n)), app.noteText(n).slice(0, 160)))];
  }

  // ---------- the pages
  async function page(all, p) {
    const same = named(all, p.name).filter(x => x.k !== p.k || x.id !== p.id), out = [], here = x => () => open({ k: x.k, id: x.id, name: x.name });
    const theme = p.k === 'theme' && all.themes.find(t => t.n === p.id), man = p.k === 'person' && all.people[p.id], place = p.k === 'place' && all.places[p.id];
    const names = theme ? [theme.n, ...theme.a] : man ? [man.n, ...(man.a || [])] : [p.name], art = await articles(names);
    const kind = theme ? theme.g : man ? man.x === 'g' ? 'People' : 'Person' : place ? 'Place' : 'Subject', text = theme ? theme.t : man ? man.d || man.b : place ? place.text : '';
    out.push(h('div', h('div.row', h('button.link', { onclick: () => { U.page = U.past.pop() || null; again(); } }, '← Back'), U.past.length ? h('button.link', { onclick: () => { U.page = null; U.past = []; again(); } }, 'All subjects') : null),
      h('p.quiet', { style: 'margin-top:8px' }, kind), h('h3.gloss.big', p.name), art.means && !theme ? h('p.quiet', `The name has been taken to mean “${art.means.replace(/;.*/, '').replace(/[.,]$/, '')}.”`) : null, text ? h('p', { style: 'margin-top:8px' }, app.linkify(document.createTextNode(text))) : null,
      h('div.row', { style: 'margin-top:12px' }, man ? chip('Family and dates', () => app.openPerson(p.id)) : null, place ? chip('Show on the map', () => app.openPlace(place)) : null,
        theme ? chip('Save as my topic', () => { if (S.topics.some(t => t.name === theme.n)) return app.toast('You already have this topic'); S.topics.push({ id: Date.now().toString(36), name: theme.n, about: '', items: theme.v.map(([a, z]) => ({ a, z, t: Date.now() })) }); app.save('topics'); app.toast(`Saved “${theme.n}” under Notes, Topics`); }) : null,
        app.addButton(() => ({ t: 'guide', title: p.name, text, list: theme ? theme.v.map(vid) : [] })))));
    if (same.length) out.push(part('Others with this name', h('div.found', same.slice(0, 12).map(x => h('button.found-row', { onclick: here(x) }, h('b', x.name), h('span.quiet', x.about))))));
    if (theme) out.push(part('Key passages', verses(theme.v)), part('The words behind it', words(theme.w)));
    if (man) {
      const said = same.some(x => x.k === 'person' && x.n > (man.v || []).length) ? 0 : await app.speechCount(man.n);
      out.push(part('Family', [['Parents', man.p], ['Married to', man.m], ['Brothers and sisters', man.i], ['Children', man.k]].map(([n, l]) => { l = (l || []).filter(x => all.people[x[0]]); return l.length ? h('div.kinrow', h('span.quiet', n), h('div', l.slice(0, 14).map(x => h('button.kin', { onclick: () => open({ k: 'person', id: x[0], name: x[1] }) }, x[1])))) : null; })));
      if (said) out.push(part('In their own words', h('button.found-row', { onclick: () => app.findSpeech({ who: man.n }) }, h('b', `${said} ${said === 1 ? 'speech' : 'speeches'}`), h('span.quiet', 'Read everything they say'))));
    }
    const code = (man ? man.s?.[0] || p.id : place ? place.strong[0] || '' : '').replace(/^([HG])0*(\d+).*/, '$1$2');
    if ((man || place) && S.gloss?.[code]) out.push(part('The name', words([code])));
    out.push(art.read.length ? part('Dictionary articles', h('div.stack', art.read)) : null, art.lists.length ? part('Verses by topic', h('div.stack', art.lists)) : null);
    const v = man ? man.v : place ? place.v : null;
    if (v?.length) out.push(part(`Named in ${v.length.toLocaleString('en-US')} ${v.length === 1 ? 'verse' : 'verses'}`, verses(v)));
    if (theme) out.push(part('Related', h('div.row', theme.r.map(n => chip(n, () => open({ k: 'theme', id: n, name: n }))))));
    out.push(part('In your notes', mine(names)));
    if (!theme && !man && !place && !art.read.length && !art.lists.length) out.push(empty(`Lantern has no page or article on “${p.name}.”`));
    out.push(h('div.row', chip(`Search the Bible for “${p.name.toLowerCase() === flat(p.name) || theme ? p.name.toLowerCase() : p.name}”`, () => app.search(p.name))));
    out.push(app.source({ ai: !theme && text ? 'STEPBible’s descriptions of people and places were written by Claude, an AI.' : theme ? 'The introduction and the choice of passages were written for Lantern by Claude and have not been checked by a scholar.' : '', sorted: theme ? 'Claude, an AI, chose the passages for this subject.' : '', text: art.read.length ? 'The Open Bible Dictionary is from 2023. The other dictionaries are more than a hundred years old, so some of their history and archaeology is out of date.' : '' }));
    return out;
  }
  function finder(all) {
    const field = h('input.field', { placeholder: 'A person, place or theme', 'aria-label': 'Find a person, place or theme' }), list = h('div.found'); let run = 0;
    const look = async () => {
      const me = ++run, q = flat(field.value); if (!q) return list.replaceChildren();
      const starts = n => flat(n).startsWith(q), rows = [];
      for (const t of all.themes) if ([t.n, ...t.a].some(starts)) rows.push([t.n, t.g, 1e5, () => open({ k: 'theme', id: t.n, name: t.n })]);
      for (const [id, p] of Object.entries(all.people)) if ([p.n, ...(p.a || [])].some(starts)) rows.push([p.n, p.b || p.r || 'person', (p.v || []).length, () => open({ k: 'person', id, name: p.n })]);
      for (const p of all.places) if (starts(p.name)) rows.push([p.name, 'place', p.v.length, () => open({ k: 'place', id: p.id, name: p.name })]);
      const exact = r => +(flat(r[0]) === q); rows.sort((a, b) => exact(b) - exact(a) || b[2] - a[2]);
      const known = new Set(rows.map(r => flat(r[0]))), more = (await api('/api/dict?q=' + encodeURIComponent(q))).filter(d => headings(d.key).some(starts)).map(d => headings(d.key).find(starts)).filter(n => !known.has(n) && known.add(n)).slice(0, 8);
      if (me !== run) return;
      const row = ([n, about, , act]) => h('button.found-row', { onclick: act }, h('b', n), h('span.quiet', about)), entry = n => { const name = n.replace(/(^|\s)\p{L}/gu, c => c.toUpperCase()); return row([name, 'dictionary article', 0, () => open({ k: 'entry', name })]); };
      list.replaceChildren(...rows.slice(0, 12).map(row), ...more.map(entry)); if (!list.children.length) list.append(empty('Nothing starts with these letters.'));
    };
    field.oninput = () => look().catch(e => list.replaceChildren(h('p.bad', e.message)));
    return h('div', field, list);
  }
  VIEWS.subjects = async () => {
    const all = await load(); if (U.page) return [finder(all), ...await page(all, U.page)];
    const c = S.b * 1000 + S.c, inHere = all.themes.filter(t => t.v.some(([a]) => Math.floor(a / 1000) === c)), { people, places } = await app.namesIn(S.b, S.c), groups = Map.groupBy(all.themes, t => t.g);
    const near = [...inHere.map(t => chip(t.n, () => open({ k: 'theme', id: t.n, name: t.n }))), ...people.slice(0, 8).map(([id, p]) => chip(p.n, () => open({ k: 'person', id, name: p.n }), p.b || '')), ...places.slice(0, 6).map(([p]) => chip(p.name, () => open({ k: 'place', id: p.id, name: p.name })))];
    return [h('div', h('h3.gloss', 'Subjects'), empty('One page for each person, place and theme, with the passages, words, articles and speeches that belong to it.')), finder(all),
      part(`In ${app.chapterName([S.b, S.c])}`, near.length ? h('div.row', near) : null),
      ...[...groups].map(([g, l]) => part(g, h('div.row', l.sort((a, b) => a.n.localeCompare(b.n)).map(t => chip(t.n, () => open({ k: 'theme', id: t.n, name: t.n }))))))];
  };
}
