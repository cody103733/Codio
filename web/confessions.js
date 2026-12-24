// Creeds, confessions and catechisms: what each one cites a verse for, and all of them to read.

/** The traditions, by name. The reader chooses which comes first. */
const GROUPS = ['Baptist', 'Dutch Reformed', 'Lutheran', 'Presbyterian'], ALL = 'All';
const TITLE = { [ALL]: 'Creeds of the early church' };

export default function confessions(app) {
  const { h, S, T, data, empty, VIEWS } = app, W = { mode: 'here', doc: '', page: 0, at: '' }, again = () => app.refresh('confessions'), KEY = 'confessions';
  const load = () => data('confessions.json'), text = id => data(`confessions/${id}.json`);
  const order = () => [...(GROUPS.includes(S.set.tradition) ? [S.set.tradition] : []), ...GROUPS.filter(g => g !== S.set.tradition)];

  /** Where the documents cite a verse: [[doc, unit, paragraph, [parts], whole chapter?]], the reader's own tradition first. */
  async function cited(id) {
    const index = await load(), { b, c, v } = T.unvid(id), out = new Map();
    for (const [a, z, d, u, p, i] of index?.at[b]?.[c] || []) if (a === 0 || a <= v && v <= z) { const k = `${d}/${u}/${p}/${a === 0}`, x = out.get(k); if (x) x[3].push(i); else out.set(k, [index.docs[d], u, p, [i], a === 0]); }
    const rank = order(); return [...out.values()].sort((x, y) => rank.indexOf(x[0].group) - rank.indexOf(y[0].group) || x[4] - y[4]);
  }
  app.confessionsAt = async id => app.hides(KEY) ? [] : [...new Set((await cited(id)).filter(x => !x[4]).map(x => x[0].short))];
  app.openConfessions = () => { W.mode = 'here'; app.show(KEY); again(); };

  const ref = ([a, z]) => { const r = T.unvid(a); return a % 1000 ? app.refLink({ b: r.b, c: r.c, v: r.v, end: z > a ? z % 1000 : 0 }, T.refName(a, z > a ? z : 0)) : app.refLink({ b: r.b, c: r.c }, app.chapterName([r.b, r.c])); };
  const refs = l => l.flatMap((x, i) => i ? ['; ', ref(x)] : [ref(x)]);
  const plain = para => para.map(x => x[0]).join('').trim();
  const selected = el => { const s = getSelection(); return s.rangeCount && !s.isCollapsed && el.contains(s.getRangeAt(0).commonAncestorContainer) ? s.toString().trim() : ''; };
  const place = (doc, u) => `${doc.name}${u.n ? `, ${u.q ? 'question ' : ''}${u.n}` : ''}`, cite = (doc, u) => `${place(doc, u)}, in ${doc.cite}`;
  const add = (doc, u, body, all) => app.addButton ? app.addButton(() => ({ t: 'quote', source: place(doc, u), cite: cite(doc, u), text: selected(body) || all() }), 'Add to study. To add only a part, select it first') : null;

  // ---------- on this verse
  /** One place that cites the verse. Long paragraphs are cut to the sentences around it. */
  async function card([doc, n, p, parts]) {
    const u = (await text(doc.id)).units[n], para = u.p[p], marks = new Set(parts), long = plain(para).length > 700 && para.length > 1, near = i => !long || [i - 1, i, i + 1].some(j => marks.has(j)), kids = [];
    let gap = false;
    para.forEach((x, i) => { if (near(i)) { kids.push(marks.has(i) ? h('mark.cited', x[0].trimEnd()) : x[0], marks.has(i) ? x[0].slice(x[0].trimEnd().length) : ''); gap = false; } else if (!gap) { kids.push(i ? ' … ' : '… '); gap = true; } });
    const body = h('div.prose', u.q ? h('p.ask', u.q) : null, h('p', kids)), also = parts.flatMap(i => para[i][1] || []);
    return h('article.vol.father.creed', h('header', h('h3', h('button', { title: `Read ${doc.name} here`, onclick: () => read(doc.id, n) }, doc.short), ' ', h('small', u.q ? `question ${u.n}` : u.n))),
      h('div.fbody', u.h && !u.q ? h('p.quiet', u.h) : null, body, also.length > 1 ? h('p.quiet', 'Cited together: ', refs(also)) : null, h('div.row.small', h('button.link', { onclick: () => read(doc.id, n) }, 'Read it in full'), add(doc, u, body, () => [u.q, plain(para)].filter(Boolean).join('\n\n')), app.citeButton(() => cite(doc, u)))));
  }
  const first = () => S.set.tradition || S.set.tradition === '' ? null : h('div.pickfirst', h('p', 'Which tradition should come first?'), h('div.row', GROUPS.map(g => h('button.chip', { onclick: () => { S.set.tradition = g; app.saveSet(); again(); } }, g)), h('button.link', { onclick: () => { S.set.tradition = ''; app.saveSet(); again(); } }, 'No preference')));
  async function here() {
    const v = S.v || 1, all = await cited(T.vid(S.b, S.c, v)), own = all.filter(x => !x[4]), chapter = all.filter(x => x[4]), index = await load();
    const head = h('h3.gloss', T.refName({ b: S.b, c: S.c, v })), here = [...new Set((index.at[S.b]?.[S.c] || []).filter(x => x[0]).flatMap(x => Array.from({ length: x[1] - x[0] + 1 }, (_, i) => x[0] + i)))].sort((a, b) => a - b).filter(x => x !== v);
    const others = here.length ? h('div', h('div.sub', 'Other verses in this chapter that they cite'), h('div.row', here.map(x => h('button.chip', { title: `Verse ${x}`, onclick: () => app.go(S.b, S.c, x) }, x)))) : null;
    const groups = await Promise.all(order().map(async g => {
      const l = own.filter(x => x[0].group === g); if (!l.length) return null;
      const box = h('details.tradition', { open: own.length < 7 || g === own[0][0].group }, h('summary', h('b', g), h('span.quiet', ' ' + [...new Set(l.map(x => x[0].short))].join(', ')))), fill = async () => { if (box.children.length < 2) box.append(...await Promise.all(l.map(card))); };
      if (box.open) await fill(); else box.addEventListener('toggle', fill, { once: true });
      return box;
    }));
    const whole = chapter.length ? h('p.quiet', 'The whole chapter is cited in ', (await Promise.all(chapter.map(async ([d, n]) => h('button.link', { onclick: () => read(d.id, n) }, `${d.short} ${(await text(d.id)).units[n].n}`)))).flatMap((x, i) => i ? [', ', x] : [x]), '.') : null;
    return [first(), head, own.length ? h('div.traditions', groups.filter(Boolean)) : empty('None of these documents cites this verse as a proof.'), whole, others];
  }

  // ---------- reading
  const read = (id, n) => { Object.assign(W, { mode: 'read', doc: id, at: n }); app.show(KEY); again(); };
  function unit(doc, u, i, alone) {
    const notes = [], sup = l => { const k = notes.length, n = k < 26 ? String.fromCharCode(97 + k) : String.fromCharCode(97 + Math.floor(k / 26) - 1) + String.fromCharCode(97 + k % 26); notes.push([n, l]); return h('sup', n); };
    const body = h('div.prose', u.p.map(para => para[0][2] ? h('p.ask', para[0][0]) : h('p', para.flatMap(([t, l]) => l?.length ? [t.trimEnd(), sup(l), t.slice(t.trimEnd().length)] : [t]))));
    return h('section.unit', { 'data-u': i }, u.q ? h('h4', `${u.n}. ${u.q}`) : alone ? null : h('h4', u.n), body, notes.length ? h('p.quiet.proofs', notes.flatMap(([n, l], k) => [k ? '  ' : '', h('sup', n), ' ', ...refs(l)])) : null, h('div.row.small', add(doc, u, body, () => [u.q, ...u.p.map(plain)].filter(Boolean).join('\n\n')), app.citeButton(() => cite(doc, u))));
  }
  async function shelf() {
    const index = await load(), list = g => index.docs.filter(d => d.group === g).map(d => h('button.found-row.two', { onclick: () => { Object.assign(W, { doc: d.id, at: 0 }); again(); } }, h('b', d.name), h('span.quiet', [d.year, d.about].filter(Boolean).join('. '))));
    return [...[...order(), ALL].map(g => h('div', h('div.sub', TITLE[g] || g), h('div.found', list(g)))), app.source({ ai: 'Claude, an AI, wrote the lines about each document. The documents themselves are the old printings.' })];
  }
  async function reading() {
    const index = await load(), doc = index.docs.find(d => d.id === W.doc); if (!doc) return shelf();
    const { units: us, pages: ps } = await text(doc.id), n = Math.max(0, ps.findIndex(x => x[1] <= W.at && W.at <= x[2])), [title, from, to] = ps[n], turn = k => { W.at = ps[k][1]; again(); };
    const pick = ps.length > 1 ? h('select.field', { 'aria-label': 'Part', onchange: () => turn(+pick.value) }, ps.map((x, i) => h('option', { value: i, selected: i === n }, x[0]))) : null;
    const nav = () => ps.length > 1 ? h('div.row.turn', h('button.btn.plain', { disabled: !n, onclick: () => turn(n - 1) }, 'Previous'), h('button.btn.plain', { disabled: n === ps.length - 1, onclick: () => turn(n + 1) }, 'Next')) : null;
    const l = us.slice(from, to + 1).map((u, i) => unit(doc, u, from + i, from === to)), at = l[W.at - from]; if (W.at > from) { at.classList.add('found'); requestAnimationFrame(() => at.scrollIntoView({ block: 'start' })); }
    return [h('button.link', { onclick: () => { W.doc = ''; again(); } }, '← All documents'), h('div', h('h3.gloss.big', doc.name), h('p.quiet', doc.year)), doc.about ? h('p', doc.about) : null, pick, ps.length > 1 && from === to ? h('h4', title) : null, h('div.units', l), nav(), app.source({ ai: 'Claude, an AI, wrote the line about this document.', text: `${doc.cite}${doc.note ? ' ' + doc.note : ''}` })];
  }

  VIEWS[KEY] = async () => {
    if (!await load()) return [h('h3.gloss', 'Creeds and confessions'), empty('These texts are missing from this copy of Lantern. Install the latest version to get them.')];
    const tabs = h('div.seg.fill', [['here', 'This verse'], ['read', 'Read']].map(([k, t]) => h('button', { 'aria-pressed': String(W.mode === k), onclick: () => { Object.assign(W, { mode: k, doc: '' }); again(); } }, t)));
    if (W.mode === 'read') return [tabs, ...await reading()].filter(Boolean);
    return [tabs, ...(await here()).filter(Boolean), app.source({ text: 'The marked words are the ones the document cites this verse for. Old printings in the public domain, with their own proof texts. A proof shows what the writers leaned on, not everything a verse means.' }),
      h('div.row', S.set.tradition !== undefined ? h('label.quiet.first', 'First: ', tradition()) : null, h('button.link', { onclick: () => app.hide(KEY, true) }, 'Hide this tool'))];
  };
  const tradition = () => { const s = h('select.mini', { 'aria-label': 'Tradition to show first', onchange: () => { S.set.tradition = s.value; app.saveSet(); again(); } }, h('option', { value: '', selected: !S.set.tradition }, 'No preference'), GROUPS.map(g => h('option', { value: g, selected: g === S.set.tradition }, g))); return s; };
  app.traditionChoice = tradition;
}
