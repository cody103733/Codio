// Who's speaking: each speech in the Bible with its speaker and listeners, a search over them, and names shown in the text.

export default function speakers(app) {
  const { h, $$, S, T, api, data, empty, iconBtn, VIEWS } = app;
  const W = { who: '', to: '', q: '', scope: '0-66', open: false };
  let ready, painted = 0;
  const load = () => ready ||= data('speeches.json').then(d => {
    const names = d?.names || [], turns = (d?.turns || []).map(([a, aw, z, zw, who, to], i) => ({ i, a, aw, z, zw, who, to }));
    return { names, turns };
  }).catch(e => { ready = null; throw e; });
  const chapterOf = id => Math.floor(id / 1000), here = () => S.b * 1000 + S.c;
  const inChapter = (t, c) => chapterOf(t.a) <= c && chapterOf(t.z) >= c;
  const big = s => s[0].toUpperCase() + s.slice(1);
  /** "the" before a group or a person without a name. */
  const the = n => /^(a|an|one|two|four|someone|self|his|her|some|brothers|those who)\b/.test(n) || !/^[a-z]/.test(n) && !/^\p{Lu}\S*(ites|ees|ians|ews|eks|ines|eans|ucees)( |$)/u.test(n) ? n : 'the ' + n;
  const join = (ids, names) => { const l = ids.map(i => the(names[i])); return l.length < 3 ? l.join(' and ') : `${l.slice(0, -1).join(', ')} and ${l.at(-1)}`; };
  const toWhom = (t, names) => !t.to.length ? '' : names[t.to[0]] === 'self' ? 'thinking' : `to ${join(t.to, names)}`;
  const title = (t, names) => { const to = toWhom(t, names); return `${big(join(t.who, names))}${to === 'thinking' ? ', thinking' : to ? ' ' + to : ''}`; };
  const refOf = t => { const a = T.unvid(t.a), z = T.unvid(t.z); return a.c === z.c ? T.refName(t.a, z.v > a.v ? z.v : 0) : `${T.refName(t.a)}–${z.c}:${z.v}`; };

  // ---------- names in the text
  /** Puts a small name before each speech in the open chapter, at the quotation mark nearest to where the Hebrew or Greek has it. */
  app.paintSpeakers = async () => {
    const n = ++painted; for (const e of $$('.speaker')) e.remove();
    if (!S.set.speakers) return;
    const { names, turns } = await load().catch(() => ({ turns: [] })); if (n !== painted) return;
    const by = Map.groupBy(S.words, w => w.v), named = new Set(), before = w => w.el.previousSibling || w.el.parentNode.previousSibling, opens = w => { const x = before(w); return x?.nodeType === 3 && /[“‘"]\s*$/.test(x.data); };
    for (const t of turns) {
      if (chapterOf(t.a) !== here()) continue;
      const ws = by.get(t.a % 1000); if (!ws?.length) continue;
      const at = w => w.link?.list.some(l => l[1] >= 0) ? Math.min(...w.link.list.map(l => l[1]).filter(x => x >= 0)) : -1;
      let i = ws.findIndex(w => w.link?.exact && at(w) >= t.aw); if (i < 0) i = t.aw ? ws.length - 1 : 0;
      const quotes = ws.map((w, k) => opens(w) && !named.has(w) ? k : -1).filter(k => k >= 0).sort((x, y) => Math.abs(x - i) - Math.abs(y - i));
      const w = ws[quotes.length ? quotes[0] : i]; if (named.has(w)) continue; named.add(w);
      const mark = h('span.speaker', { 'data-speaker': title(t, names) }), x = before(w); // the style sheet draws the name, so it is never copied as Bible text
      if (quotes.length) x.splitText(x.data.search(/[“‘"][“‘"\s]*$/)).before(mark); else w.el.before(mark);
    }
  };

  // ---------- the panel
  const again = () => app.refresh('speakers');
  async function rows(list, names, words) {
    const box = h('div.hits'), more = h('button.btn.plain', 'Show more'); let n = 0;
    const next = async () => {
      const part = list.slice(n, n += 15); more.hidden = n >= list.length; if (!part.length) return;
      const vs = await api(`/api/verses?v=${app.quoted()}&ids=${part.map(t => { const same = chapterOf(t.a) === chapterOf(t.z); return `${t.a}-${same ? Math.min(t.z, t.a + 3) : t.a}`; })}`);
      box.append(...part.map((t, i) => h('button.hit', { onclick: () => { const p = T.unvid(t.a), z = T.unvid(t.z); app.go(p.b, p.c, p.v, z.c === p.c && z.v > p.v ? z.v : 0); } }, h('strong', title(t, names), h('span.quiet', '  ' + refOf(t))), ...app.marked(vs[i].text, words), t.z - t.a > 3 ? ' …' : '')));
    };
    more.onclick = next; await next();
    return h('div', box, h('p', { style: 'margin-top:12px' }, more));
  }
  const who = (id, value, label, names, set) => { const f = h('input.field', { value, placeholder: 'Anyone', 'aria-label': label, autocomplete: 'off', onchange: () => set(f.value) }); f.setAttribute('list', id); return h('label.pair', h('span', label), f, h('datalist', { id }, names.map(n => h('option', { value: n })))); };
  /** Names that a typed name stands for: the same name, or else every name that contains it. */
  const match = (q, names) => { const s = q.trim().toLowerCase(); if (!s) return null; const same = names.findIndex(n => n.toLowerCase() === s); return new Set(names.flatMap((n, i) => i === same || n.toLowerCase().split(/[^\p{L}]+/u).join(' ').includes(s) ? [i] : [])); };

  VIEWS.speakers = async () => {
    const { names, turns } = await load();
    const count = new Map(); for (const t of turns) for (const x of [...t.who, ...t.to]) count.set(x, (count.get(x) || 0) + 1);
    const sorted = names.map((n, i) => [n, count.get(i) || 0]).filter(x => x[0] !== 'self' && x[0] !== 'one another').sort((a, b) => b[1] - a[1]).map(x => x[0]);
    const show = h('label.check', h('input', { type: 'checkbox', checked: !!S.set.speakers, onchange: e => { S.set.speakers = e.target.checked; app.saveSet(); app.paintSpeakers(); } }), 'Show names in the text');
    const words = h('input.field', { value: W.q, placeholder: 'Any words', 'aria-label': 'Words in the speech', onchange: () => { W.q = words.value; } });
    const scopes = [['0-66', 'Whole Bible'], ['1-39', 'Old Testament'], ['40-66', 'New Testament'], ['40-43', 'Gospels'], [`${S.b}-${S.b}`, S.books[S.b - 1].name]].filter((x, i, l) => l.findIndex(y => y[0] === x[0]) === i);
    if (!scopes.some(s => s[0] === W.scope)) W.scope = '0-66';
    const scope = h('select.field', { 'aria-label': 'Where to search', onchange: () => { W.scope = scope.value; } }, scopes.map(([v, n]) => h('option', { value: v, selected: v === W.scope }, n)));
    const form = h('form.card.term', { onsubmit: e => { e.preventDefault(); for (const f of e.target.querySelectorAll('input')) f.dispatchEvent(new Event('change')); W.open = !!(W.who || W.to || W.q.trim()); again(); } },
      h('b', 'Find what someone said'), who('sp-who', W.who, 'Speaker', sorted, v => { W.who = v; }), who('sp-to', W.to, 'Listener', sorted, v => { W.to = v; }), h('label.pair', h('span', 'Words'), words), h('label.pair', h('span', 'Where'), scope),
      h('div.row', h('button.btn', 'Search'), W.open ? h('button.btn.plain', { type: 'button', onclick: () => { Object.assign(W, { who: '', to: '', q: '', open: false }); again(); } }, 'Clear') : null));
    const credit = app.source({ text: 'Speakers come from Clear Bible’s MACULA data (CC BY) and Glyssen by SIL and Faith Comes By Hearing.', ai: 'The listeners were added by Claude and have not been checked one by one.', sorted: 'Claude, an AI, added who listens. This has not been checked one by one.' });
    if (W.open) return [form, ...await results(names, turns), credit];
    const list = turns.filter(t => inChapter(t, here())), book = new Map();
    for (const t of turns) if (Math.floor(t.a / 1e6) === S.b) for (const x of t.who) book.set(x, (book.get(x) || 0) + 1);
    const top = [...book].sort((a, b) => b[1] - a[1]).slice(0, 8), max = top[0]?.[1];
    return [h('div', h('h3.gloss', `Who speaks in ${app.chapterName([S.b, S.c])}`), show),
      list.length ? h('div.talks', list.map(t => h('button.talk', { onclick: () => { const p = T.unvid(Math.max(t.a, here() * 1000 + 1)), z = T.unvid(t.z); app.go(S.b, S.c, p.v, z.c === S.c && z.v > p.v ? z.v : 0); } }, h('span.quiet', chapterOf(t.a) === here() ? `${t.a % 1000}${chapterOf(t.z) > here() ? ' on' : t.z > t.a ? '–' + t.z % 1000 : ''}` : `to ${t.z % 1000}`), h('span', h('b', big(join(t.who, names))), ` ${toWhom(t, names)}`)))) : empty('No speech is recorded in this chapter. Letters and psalms are not split into speeches.'),
      form, h('div', h('div.sub', 'Try one'), h('div.row', [['Jesus to the Pharisees', 'Jesus', 'Pharisees', '40-43'], ['Jesus to His disciples', 'Jesus', 'disciples', '40-43'], ['What people asked Jesus', '', 'Jesus', '40-43'], ['God to Moses', 'God', 'Moses', '1-39']].map(([n, a, b, s]) => h('button.chip', { onclick: () => { Object.assign(W, { who: a, to: b, q: '', scope: s, open: true }); again(); } }, n)))),
      top.length > 1 ? h('div', h('div.sub', `Most speeches in ${S.books[S.b - 1].name}`), h('div.bars', top.map(([x, n]) => h('button.bar', { onclick: () => { Object.assign(W, { who: names[x], to: '', q: '', scope: `${S.b}-${S.b}`, open: true }); again(); } }, h('span', big(names[x])), h('i', { style: `width:${100 * n / max}%` }), h('b', n))))) : null, credit];
  };
  async function results(names, turns) {
    const a = match(W.who, names), b = match(W.to, names), [from, to] = W.scope.split('-').map(Number), q = W.q.trim();
    let list = turns.filter(t => { const bk = Math.floor(t.a / 1e6); return bk >= from && bk <= to && (!a || t.who.some(x => a.has(x))) && (!b || t.to.some(x => b.has(x))); });
    if (q) { const got = await api(`/api/search?v=${app.quoted()}&max=9000&q=${encodeURIComponent(q)}&from=${from}&to=${to}`), ids = got.results.map(x => x.id); list = list.filter(t => ids.some(i => i >= t.a && i <= t.z)); }
    const said = q ? [q.replace(/"/g, '')].flatMap(x => /"/.test(q) ? [x] : x.split(/\s+/)) : [];
    return [h('div.sub', `${list.length.toLocaleString('en-US')} ${list.length === 1 ? 'speech' : 'speeches'}`), list.length ? await rows(list, names, said) : empty(a && !a.size ? `No speaker is called “${W.who}”.` : b && !b.size ? `No listener is called “${W.to}”.` : 'No speech matches all of this.')];
  }
  /** Who is speaking in one verse, for the Verse tab. */
  app.speakersAt = async id => { const { names, turns } = await load(); return turns.filter(t => t.a <= id && t.z >= id).map(t => title(t, names)); };
  /** How many speeches one person makes. */
  app.speechCount = async name => { const { names, turns } = await load(), i = names.indexOf(name); return i < 0 ? 0 : turns.filter(t => t.who.includes(i)).length; };
  app.findSpeech = o => { Object.assign(W, { who: '', to: '', q: '', scope: '0-66', open: true }, o); app.show('speakers'); again(); };
}
