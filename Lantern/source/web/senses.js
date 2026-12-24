// The meanings of each Greek and Hebrew word, which one each verse has, and the groups of words that share a meaning.

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
/** Which meaning a word has at one place. uses: the letters of senses/, at: the concordance's list of [verse, …], nth: 0 for the first use in the verse. */
export function meaningAt(uses, at, verse, nth) {
  const here = at.flatMap((o, i) => o[0] === verse ? [LETTERS.indexOf(uses[i])] : []);
  return here[nth] ?? (new Set(here).size === 1 ? here[0] : -1);
}
/** How often each meaning is used, and in which verses. */
export function tally(uses, at, count) {
  const out = Array.from({ length: count }, () => ({ n: 0, v: [] }));
  at.forEach((o, i) => { const m = out[LETTERS.indexOf(uses[i])]; if (m) { m.n++; if (m.v.at(-1) !== o[0]) m.v.push(o[0]); } });
  return out;
}

export default function senses(app) {
  const { h, S, T, api, data, empty, orig, hit, VIEWS } = app;
  const G = { at: -1, past: [] }, shard = s => s[0] + Math.floor(+s.slice(1) / 100), again = () => app.refresh('senses');
  const first = s => (s || '').split(', ')[0], big = s => s[0].toUpperCase() + s.slice(1);
  const CREDIT = 'Meanings and groups come from the dictionaries of the United Bible Societies (CC BY-SA 4.0), whose editors sorted the uses by hand.';
  app.openGroup = i => { if (G.at >= 0 && G.at !== i) G.past.push(G.at); G.at = i; app.show('senses'); again(); };

  function verses(ids, w, conc, from) {
    const list = h('div.hits'), more = h('button.btn.plain', 'Show more'); let n = 0;
    const next = async () => {
      const some = ids.slice(n, n += 12); more.hidden = n >= ids.length;
      const got = await api(`/api/verses?v=BSB&ids=${some}`); list.append(...got.map(v => hit(v, conc.o.filter(o => o[0] === v.id && o[1] >= 0).map(o => conc.r[o[1]]?.[0]))));
    };
    more.onclick = next; next(); return h('div', { style: 'margin:8px 0 14px' }, list, h('p', { style: 'margin-top:12px' }, more));
  }
  /** The part of the word study that lists a word's meanings and marks the one used here. */
  app.meanings = async (w, verse) => {
    const [file, conc, groups] = await Promise.all([data(`senses/${shard(w.strong)}.json`), data(`conc/${shard(w.strong)}.json`), data('senses/groups.json')]), e = file?.[w.strong], c = conc?.[w.strong];
    if (!e || !c) return null;
    const nth = w.v ? (S.orig[w.v] || []).slice(0, Math.max(0, w.oi)).filter(x => x.s.replace(/^([HG])0*(\d+).*/, '$1$2') === w.strong).length : 0;
    const now = verse ? meaningAt(e.u, c.o, verse, nth) : -1, count = tally(e.u, c.o, e.m.length), order = e.m.map((_, i) => i).filter(i => count[i].n || i === now || e.m.length < 4).sort((a, b) => (b === now) - (a === now) || count[b].n - count[a].n);
    if (!order.length) return null;
    const row = i => {
      const [short, long, g] = e.m[i], box = h('div'), n = count[i].n;
      const show = h('button.link', { 'aria-expanded': 'false', onclick: () => { const open = !box.children.length; box.replaceChildren(...open ? [verses(count[i].v, w, c)] : []); show.setAttribute('aria-expanded', String(open)); } }, `${n.toLocaleString('en-US')} ${n === 1 ? 'use' : 'uses'}`);
      return h('li' + (i === now ? '.likely' : ''), i === now ? h('div.quiet', 'In this verse') : null, h('b', big(short || long)), short && long ? h('div', big(long) + (/[.!?]$/.test(long) ? '' : '.')) : null, h('div.row', { style: 'gap:12px;margin-top:3px' }, n ? show : null, groups?.[g] ? h('button.link', { title: 'Greek or Hebrew words with a related meaning', onclick: () => app.openGroup(g) }, `Related words: ${groups[g][0]}`) : null), box);
    };
    const list = h('ul.senses.best', order.slice(0, 6).map(row)), rest = order.slice(6);
    return h('div', h('div.sub', e.m.length === 1 ? 'Meaning' : 'Meanings, by how often they are used'), list, rest.length ? h('button.link', { onclick: x => { list.append(...rest.map(row)); x.target.remove(); } }, `${rest.length} more ${rest.length === 1 ? 'meaning' : 'meanings'}`) : null, h('p.quiet', { style: 'margin-top:8px' }, CREDIT));
  };

  // ---------- groups of words
  const lang = g => g[2] === 'H' ? 'Hebrew' : 'Greek';
  async function group(groups, i) {
    const g = groups[i], up = []; for (let u = g[1]; u >= 0; u = groups[u][1]) up.unshift(u);
    const files = Object.fromEntries(await Promise.all([...new Set(g[3].map(x => shard(x[0])))].map(async s => [s, await data(`senses/${s}.json`)]))), below = groups.flatMap((x, k) => x[1] === i ? [k] : []);
    const rows = g[3].filter(([s]) => S.gloss[s]).map(([s, m]) => { const e = files[shard(s)][s], letter = LETTERS[m]; return { s, m: e.m[m], n: [...e.u].filter(x => x === letter).length }; }).sort((a, b) => b.n - a.n);
    return [h('div', h('button.link', { onclick: () => { G.at = G.past.pop() ?? -1; again(); } }, '← Back'), h('p.quiet', { style: 'margin-top:8px' }, [lang(g), ' words', up.map(u => [' › ', h('button.link', { onclick: () => app.openGroup(u) }, groups[u][0])])]), h('h3.gloss.big', g[0])),
      below.length ? h('div', h('div.sub', 'Smaller groups'), h('div.row', below.map(k => h('button.chip', { onclick: () => app.openGroup(k) }, groups[k][0])))) : null,
      rows.length ? h('div', h('div.sub', `${rows.length} ${rows.length === 1 ? 'word' : 'words'}, the most used first`), h('div.found', rows.map(r => h('button.found-row', { onclick: () => app.studyStrong(r.s) }, h('b', orig(S.gloss[r.s][0]), ' ', S.gloss[r.s][1]), h('span.quiet', `${big(r.m[0] || r.m[1])}${r.n ? ` (${r.n.toLocaleString('en-US')})` : ''}`))))) : null,
      h('p.quiet', `${CREDIT} The numbers count the uses with this meaning.`)];
  }
  VIEWS.senses = async () => {
    const groups = await data('senses/groups.json'); S.gloss ||= await data('gloss.json');
    if (!groups) return empty('The groups of words are missing from Lantern’s data folder.');
    if (G.at >= 0) return group(groups, G.at);
    const field = h('input.field', { placeholder: 'An idea, such as love, sea or anger', 'aria-label': 'Find a group of words' }), list = h('div.found');
    const line = k => h('button.found-row', { onclick: () => app.openGroup(k) }, h('b', groups[k][0]), h('span.quiet', `${lang(groups[k])}${groups[k][1] >= 0 ? `, under ${groups[k][0] === groups[groups[k][1]][0] ? '' : groups[groups[k][1]][0]}` : ''}`));
    field.oninput = async () => {
      const q = field.value.trim().toLowerCase(); if (q.length < 2) return list.replaceChildren();
      const eng = (await data('eng.json'))?.[T.stem(q)] || [], named = groups.flatMap((g, k) => g[0].toLowerCase().split(/[^\p{L}]+/u).some(x => x.startsWith(q)) ? [k] : []);
      const behind = new Set(eng.slice(0, 8).map(x => x[0])), near = groups.flatMap((g, k) => !named.includes(k) && g[3].some(([s, m]) => behind.has(s) && m === 0) ? [k] : []);
      if (field.value.trim().toLowerCase() === q) list.replaceChildren(...[...named, ...near].slice(0, 16).map(line), ...named.length + near.length ? [] : [empty('No group was found. Try another word for the same idea.')]);
    };
    const tops = l => groups.flatMap((g, k) => g[2] === l && (l === 'G' ? g[1] < 0 : g[1] >= 0 && groups[g[1]][1] < 0) ? [k] : []), part = (name, l) => h('details', { open: (l === 'H') === S.b < 40 }, h('summary', name), h('div.row', { style: 'margin-top:8px' }, l.map(k => h('button.chip', { onclick: () => app.openGroup(k) }, groups[k][0]))));
    return [h('div', h('h3.gloss', 'Words by meaning'), empty('Greek and Hebrew words sorted by what they mean, so you can see which other words the writers could have used.')), field, list, part('Greek groups', tops('G').sort((a, b) => groups[a][0].localeCompare(groups[b][0]))), part('Hebrew groups', tops('H').sort((a, b) => groups[a][0].localeCompare(groups[b][0]))), h('p.quiet', CREDIT)];
  };
}
