// Spurgeon's sermons, each beside the passage he preached on.

const OLD = 'Original wording', NEW = 'Modern-English edition';

export default function spurgeon(app) {
  const { h, S, T, api, data, empty, VIEWS } = app, KEY = 'spurgeon', W = { mode: 'here', open: '', q: '', book: 0 }, again = () => app.refresh(KEY);
  let index = null;
  const load = async () => index ||= await api('/data/spurgeon.json');
  /** The sermons on a chapter as [verse, last verse, sermon], those in the chosen wording only. */
  const on = (b, c) => (index.at[b]?.[c] || []).map(([a, z, i]) => [a, z, index.sermons[i]]).filter(x => !S.set.oldWords || x[2][6]);
  const here = (l, v) => l.filter(x => x[0] <= v && v <= x[1]).sort((x, y) => (x[1] - x[0]) - (y[1] - y[0]));

  app.spurgeonAt = async id => { if (app.hides(KEY) || app.lacks(KEY) || !await load()) return []; const p = T.unvid(id); return here(on(p.b, p.c), p.v).map(x => x[2][1]); };
  app.openSpurgeon = () => { Object.assign(W, { mode: 'here', open: '' }); app.show(KEY); again(); };

  const passage = s => s[5].map(([a, z]) => T.refName(a, z > a ? z : 0)).join('; ');
  const day = s => s[3].length === 10 ? new Date(s[3] + 'T12:00:00Z').toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }) : '';
  const facts = s => day(s) ? `${day(s)}${s[4][1] ? ', ' + s[4][1] : ''}` : `Printed in ${s[3]}`;
  const open = s => { W.open = s[0]; again(); };
  const row = s => h('button.found-row.two.sermon', { onclick: () => open(s) }, h('b', s[1]), h('span.quiet', [passage(s), facts(s), s[6] ? OLD : ''].filter(Boolean).join(' · ')));
  const switcher = () => h('label.row.small.oldwords', h('input', { type: 'checkbox', checked: !!S.set.oldWords, onchange: e => { S.set.oldWords = e.target.checked; app.saveSet(); again(); app.refresh('verse', KEY); } }), 'Only sermons in the original wording');

  function onVerse() {
    const v = S.v || 1, all = on(S.b, S.c), l = here(all, v), rest = all.filter(x => !l.includes(x)), seen = new Set(l.map(x => x[2])), name = app.chapterName([S.b, S.c]);
    const others = rest.filter(x => !seen.has(x[2]) && seen.add(x[2]));
    return [h('h3.gloss', T.refName({ b: S.b, c: S.c, v })), l.length ? h('div.found', l.map(x => row(x[2]))) : empty(S.set.oldWords ? 'No sermon in the original wording on this verse.' : 'He left no printed sermon on this verse.'),
      others.length ? h('div', h('div.sub', `Elsewhere in ${name}`), h('div.found', others.map(x => row(x[2])))) : null, !all.length ? near() : null, switcher()];
  }
  const near = () => { const cs = Object.keys(index.at[S.b] || {}).filter(c => on(S.b, c).length); return cs.length ? h('div', h('div.sub', `Chapters of ${S.books[S.b - 1].name} with sermons`), h('div.row', cs.map(c => h('button.chip', { onclick: () => app.go(S.b, +c) }, c)))) : null; };

  function find() {
    const list = h('div'), words = s => s.toLowerCase().normalize('NFD').replace(/[^a-z0-9: ]/g, '');
    const draw = () => {
      const q = words(W.q).split(' ').filter(Boolean), pool = index.sermons.filter(s => !S.set.oldWords || s[6]);
      if (!q.length && !W.book) { const n = new Map(); for (const s of pool) for (const b of new Set(s[5].map(x => T.unvid(x[0]).b))) n.set(b, (n.get(b) || 0) + 1); return list.replaceChildren(h('div.sub', 'By book'), h('div.row', [...n].sort((a, b) => a[0] - b[0]).map(([b, k]) => h('button.chip', { onclick: () => { W.book = b; draw(); } }, `${S.books[b - 1].name} `, h('span.quiet', k))))); }
      const l = pool.filter(s => (!W.book || s[5].some(x => T.unvid(x[0]).b === W.book)) && (!q.length || q.length === 1 && s[0] === q[0] || (t => q.every(w => t.includes(w)))(words(`${s[1]} ${passage(s)}`)))); if (W.book) l.sort((a, b) => a[5].find(x => T.unvid(x[0]).b === W.book)[0] - b[5].find(x => T.unvid(x[0]).b === W.book)[0]);
      let n = 0; const box = h('div.found'), more = h('button.btn.plain', { onclick: () => next() }, 'Show more'), next = () => { box.append(...l.slice(n, n += 60).map(row)); more.hidden = n >= l.length; }; next();
      list.replaceChildren(W.book ? h('button.link', { onclick: () => { W.book = 0; draw(); } }, '← All books') : '', h('div.sub', `${W.book ? S.books[W.book - 1].name + ': ' : ''}${l.length.toLocaleString('en-US')} ${l.length === 1 ? 'sermon' : 'sermons'}`), l.length ? box : empty('No sermon has those words in its title or passage.'), more);
    };
    draw(); return [h('input.field', { type: 'search', value: W.q, placeholder: 'A title, a passage or a number', 'aria-label': 'Find a sermon', oninput: e => { W.q = e.target.value; draw(); } }), list, switcher()];
  }

  const selected = el => { const s = getSelection(); return s.rangeCount && !s.isCollapsed && el.contains(s.getRangeAt(0).commonAncestorContainer) ? s.toString().trim() : ''; };
  async function sermon() {
    const s = index.sermons.find(x => x[0] === W.open), t = await data(`spurgeon/${W.open}.json`), first = T.unvid(s[5][0]?.[0] || 0), many = /-/.test(s[0]);
    const cite = `C. H. Spurgeon, “${s[1]}${/[.?!]$/.test(s[1]) ? '' : ','}” sermon no. ${s[0]}, in ${s[2] < 7 ? 'The New Park Street Pulpit' : 'The Metropolitan Tabernacle Pulpit'}, vol. ${s[2]}${s[6] ? '' : ', modern-English edition by Emmett O’Donnell for Spurgeon Gems, www.spurgeongems.org'}.`;
    const body = h('div.prose.read', t.p.map(p => p.startsWith('# ') ? h('h4', p.slice(2)) : p.startsWith('> ') ? h('blockquote', p.slice(2).split('\n').flatMap((l, i) => i ? [h('br'), l] : [l])) : h('p', app.linkify(document.createTextNode(p)))));
    return [h('button.link', { onclick: () => { W.open = ''; again(); } }, W.mode === 'find' ? '← Back to the list' : '← Sermons on this passage'), h('div', h('h3.gloss.big', s[1]), h('p.quiet', `${day(s) ? [s[4][0], day(s)].filter(Boolean).join(', ') : facts(s)}${day(s) && s[4][1] ? ', at ' + (/^(Mentone|Christ Church)$/.test(s[4][1]) ? '' : 'the ') + s[4][1] : ''}. Sermon${many ? 's' : ''} ${s[0].replace('-', '–')}, volume ${s[2]}.`.replace(' at Mentone', ' at Mentone')), h('p.wording', h('span.badge.plain', s[6] ? OLD : NEW))),
      ...t.q.map(([q, r]) => h('blockquote.preachedon', q, h('div', h('button.link', { onclick: () => { const x = T.parseRef(r); if (x) app.go(x.b, x.c, x.v, x.end); } }, r)))),
      h('div.row.small', app.addButton ? app.addButton(() => ({ t: 'quote', source: `C. H. Spurgeon, ${s[1]}`, cite, text: selected(body) || t.p.find(p => !/^[#>] /.test(p)) }), 'Add to study. Select the part you want first, or the opening paragraph is added') : null, app.citeButton(cite), S.b !== first.b || S.c !== first.c ? h('button.link', { onclick: () => app.go(first.b, first.c, first.v) }, 'Go to his passage') : null), body,
      app.source({ text: s[6] ? 'The original wording, from the CC0 collection of sermons by lyteword on GitHub.' : 'Edited in modern English by Emmett O’Donnell for Spurgeon Gems, www.spurgeongems.org, free to share and not for sale. Words such as “thee” and “hath” were changed. Lantern has no free copy of this sermon in its original wording.', cite })];
  }

  VIEWS[KEY] = async () => {
    const hide = h('div.row', h('button.link', { onclick: () => app.hide(KEY, true) }, 'Hide this tool'));
    if (app.lacks(KEY) || !await load()) { index = null; return [...app.offerPack(KEY, () => { again(); app.refresh('verse'); }), hide]; }
    if (W.open) return (await sermon()).filter(Boolean);
    const tabs = h('div.seg.fill', [['here', 'This passage'], ['find', 'Find']].map(([k, t]) => h('button', { 'aria-pressed': String(W.mode === k), onclick: () => { Object.assign(W, { mode: k }); again(); } }, t)));
    const old = index.sermons.filter(s => s[6]).length;
    return [tabs, ...(W.mode === 'here' ? onVerse() : find()).filter(Boolean), app.source({ text: `${index.sermons.length.toLocaleString('en-US')} sermons, printed between 1855 and 1917. ${old} have Spurgeon’s original wording. The others are in the modern-English edition of Spurgeon Gems, and each sermon says which it has.` }), hide];
  };
}
