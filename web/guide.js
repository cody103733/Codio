// The passage guide: one page for a chapter, with its background, outline, key words and commentaries together.

export default function guide(app) {
  const { h, S, T, api, data, empty, VIEWS } = app;
  let part = -1, at = ''; // the section of the outline that is open
  /** Text of the guide with its references as links. One without a book means this book, or inside brackets the book named before it. */
  function linked(text) {
    const out = document.createDocumentFragment(); let at = 0, book = '', deep = false;
    for (const m of text.matchAll(/[()]|((?:[123] )?[A-Z][a-z]+(?: of [A-Z][a-z]+)?)? ?\b(\d{1,3}:\d{1,3})(?:-(\d{1,3}:)?(\d{1,3}))?/g)) {
      if (m[0] === '(' || m[0] === ')') { deep = m[0] === '('; book = ''; continue; }
      const named = m[1] && T.parseRef(`${m[1]} 1:1`) ? m[1] : ''; if (named && deep) book = named;
      const r = T.parseRef(`${named || book || S.books[S.b - 1].name} ${m[2]}${m[3] || !m[4] ? '' : '-' + m[4]}`); if (!r) continue;
      const word = m[1] && !named ? m[0].slice(m[1].length).trimStart() : m[0].trimStart(), start = m.index + m[0].length - word.length;
      out.append(text.slice(at, start), app.refLink(r, word)); at = m.index + m[0].length;
    }
    out.append(text.slice(at)); return out;
  }
  /** Where Christians differ on a book: the traditional view with its reasons, then the other one with its own. */
  const views = (book, name) => book.held ? h('div.views', h('div.sub', book.ask || `Who wrote ${name}?`), h('div', h('b', 'The traditional view'), h('p', linked(book.held))), h('div', h('b', 'The other view'), h('p', linked(book.other))), app.source({ text: `Where to check: ${book.see}` })) : null;
  VIEWS.guide = async () => {
    const all = await data('guide.json'), book = all?.[S.b], ch = book?.c[S.c], name = app.chapterName([S.b, S.c]), bk = S.books[S.b - 1];
    if (app.noai()) return people(name);
    if (!ch) return empty('The guide is missing from Lantern’s data folder.');
    const [title, outline, note] = ch, range = ([a, z]) => a === z ? `${a}` : `${a}–${z}`;
    const key = `${S.b}.${S.c}.${S.v}`; if (key !== at) { at = key; part = S.v ? outline.findIndex(([a, z]) => a <= Math.max(1, S.v) && S.v <= z) : -1; }
    const spot = S.b && book.outline.findIndex(([a, z]) => { const n = S.c * 1000 + (S.v || 1); return a <= n && n <= z; });
    const place = n => bk.ch === 1 ? `${n % 1000}` : n % 1000 === 1 ? `${Math.floor(n / 1000)}` : `${Math.floor(n / 1000)}:${n % 1000}`;
    const stretch = ([a, z]) => { const [c, x] = [Math.floor(z / 1000), z % 1000], whole = bk.ch > 1 && x === bk.v[c - 1], s = place(a), e = whole && a % 1000 === 1 ? `${c}` : bk.ch > 1 && Math.floor(a / 1000) === c ? `${x}` : `${bk.ch === 1 ? x : `${c}:${x}`}`; return s === e ? s : `${s}–${e}`; };
    const facts = [['Writer', book.writer], ['Date', book.date], ['Written to', book.to], ['Setting', book.setting]];
    const words = await app.keyWords(8);
    const sect = part >= 0 ? outline[part] : null;
    return [
      h('div', h('p.quiet', name), h('h3.gloss.big', title), app.source({ ai: 'Claude, an AI, wrote the introduction, outline and notes on this page for Lantern from general knowledge. No scholar has checked them. Where Christians differ, the traditional view comes first, and then the other. The commentaries at the end are by people.' }), h('p', { style: 'margin-top:12px' }, note), h('div.row', { style: 'margin-top:10px' }, app.addButton(() => ({ t: 'guide', title: `${name}: ${title}`, text: note, list: outline.map(o => `${T.refName({ b: S.b, c: S.c, v: o[0], end: o[1] > o[0] ? o[1] : 0 })}: ${o[2]}`) })))),
      h('div', h('div.sub', 'Outline'), h('ol.outline', outline.map((o, i) => h('li' + (i === part ? '.on' : ''), h('button', { onclick: () => { part = i; at = `${S.b}.${S.c}.${o[0]}`; app.go(S.b, S.c, o[0]); app.refresh('guide'); } }, h('span', range(o)), o[2]))))),
      h('details', { open: S.c === 1 }, h('summary', `About ${bk.name}`), h('p', book.about), h('dl.facts.wide', facts.map(([k, v]) => [h('dt', k), h('dd', linked(v))])), views(book, bk.name), h('p.quiet', { style: 'margin:12px 0 4px' }, `Main themes: ${book.themes.join(', ')}`),
        h('div.sub', { style: 'margin-top:14px' }, `The parts of ${bk.name}`), h('ol.outline', book.outline.map((o, i) => h('li' + (i === spot ? '.on' : ''), h('button', { onclick: () => app.go(S.b, bk.ch === 1 ? 1 : Math.floor(o[0] / 1000), o[0] % 1000 === 1 ? 0 : o[0] % 1000) }, h('span', stretch(o)), o[2])))),
        h('div', { style: 'margin-top:10px' }, app.addButton(() => ({ t: 'guide', title: `About ${bk.name}`, text: book.about, list: [...facts, ...book.held ? [['The traditional view', book.held], ['The other view', book.other], ['Where to check', book.see]] : []].map(([k, v]) => `${k}: ${v}`) })))),
      words ? h('div', h('div.sub', 'Key words here'), words) : null,
      ...await namesHere(),
      h('div', h('div.sub', `Commentaries on ${sect ? T.refName({ b: S.b, c: S.c, v: sect[0], end: sect[1] > sect[0] ? sect[1] : 0 }) : name}`), empty(sect ? 'All the commentaries in your library that say something about this section.' : 'Choose a part of the outline to see only that section.'), await comments(sect))];
  };
  /** The page without what Claude wrote: the words, names and commentaries of the chapter. */
  async function people(name) {
    const names = await namesHere(), words = await app.keyWords(8);
    return [h('h3.gloss.big', name), empty('The introduction, outline and notes are hidden, because an AI wrote them. Settings shows them again.'), words ? h('div', h('div.sub', 'Key words here'), words) : null, ...names, h('div', h('div.sub', `Commentaries on ${name}`), await comments(null))];
  }
  async function namesHere() {
    const names = await app.namesIn(S.b, S.c);
    return [names.people.length ? h('div', h('div.sub', 'People'), h('div.row', names.people.slice(0, 14).map(([id, p]) => h('button.chip', { title: p.b || '', onclick: () => app.openPerson(id) }, p.n)))) : null,
      names.places.length ? h('div', h('div.sub', 'Places'), h('div.row', names.places.slice(0, 14).map(([p]) => h('button.chip', { onclick: () => app.openPlace(p) }, p.name)), h('button.link', { onclick: () => { Object.assign(app.A, { mode: 'places', place: null, scope: 'chapter', route: -1 }); app.show('atlas'); app.refresh('atlas'); } }, 'See the map'))) : null];
  }
  /** The commentaries on some verses of the open chapter, or on all of it, closed until they are chosen. */
  app.commentsOn = comments;
  async function comments(sect) {
    const works = app.commentaries().filter(m => m.books?.includes(S.b)), order = S.set.shown, rank = m => (order.indexOf(m.id) + 99) % 99;
    works.sort((a, b) => rank(a) - rank(b));
    const got = await Promise.all(works.map(m => api(`/api/commentary/${m.id}/${S.b}/${S.c}`).catch(() => [])));
    const out = works.map((m, i) => {
      const list = got[i].filter(e => !sect || (e[0] === 0 ? sect[0] === 1 : e[0] <= sect[1] && e[1] >= sect[0]) || (/^(mhc|mhcc)$/.test(m.id) && e === got[i].filter(x => x[0] <= sect[0] && x[0] > 0).pop()));
      if (!list.length) return null;
      const size = list.reduce((n, e) => n + e[2].replace(/<[^>]*>/g, '').split(/\s+/).length, 0), body = h('div.prose');
      const [stand, standing] = app.stand(m), d = h('details.vol', h('summary', app.workName(m), ' ', stand, h('span.quiet', size < 250 ? ' short note' : ` about ${Math.max(1, Math.round(size / 230))} min`)), standing, body);
      d.addEventListener('toggle', () => body.append(...app.noteParts(list, m)), { once: true });
      return d;
    }).filter(Boolean);
    return out.length ? h('div.stack', out) : empty('No commentary in your library covers this.');
  }
}
