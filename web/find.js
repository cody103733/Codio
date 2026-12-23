// Search by original word and grammar: up to three words, near each other, in any part of the Bible.

const FORMS = {
  'Part of speech': ['noun', 'verb', 'adjective', 'adverb', 'pronoun', 'preposition', 'conjunction', 'particle', 'number word', 'name'],
  'Mood and form': ['imperative', 'indicative', 'subjunctive', 'optative', 'infinitive', 'participle', 'jussive', 'cohortative'],
  'Greek tense': ['present', 'aorist', 'future', 'pluperfect'], 'Hebrew form': ['consecutive imperfect', 'consecutive perfect'], 'Hebrew or Greek': ['perfect', 'imperfect'],
  Voice: ['active', 'middle', 'passive'], 'Hebrew stem': ['qal', 'niphal', 'piel', 'pual', 'hiphil', 'hophal', 'hithpael'],
  'Person and number': ['first person', 'second person', 'third person', 'singular', 'plural', 'dual'], Gender: ['masculine', 'feminine', 'neuter'],
  'Greek case': ['nominative', 'genitive', 'dative', 'accusative', 'vocative'],
};
const NAMED = { imperative: 'command (imperative)' };
const TRY = [
  ['Agapē near God', { terms: [{ words: ['G26'] }, { words: ['G2316'] }], near: 5, scope: '40-66' }],
  ['Every command in Romans', { terms: [{ words: [], grammar: ['imperative'] }], near: 0, scope: '45-45' }],
  ['Steadfast love and truth together', { terms: [{ words: ['H2617'] }, { words: ['H571'] }], near: 4, scope: '1-39' }],
  ['“In Christ” in Paul’s letters', { terms: [{ words: ['G1722'] }, { words: ['G5547'], grammar: ['dative'] }], near: 2, ordered: true, scope: '45-57' }],
  ['Faith with a verb of saving', { terms: [{ words: ['G4102'] }, { words: ['G4982'] }], near: 0, scope: '40-66' }],
];

export default function find(app) {
  const { h, $, S, T, api, data, empty, iconBtn, orig, VIEWS } = app;
  const blank = () => ({ terms: [{ words: [], grammar: [] }], near: 0, ordered: false, scope: '0-66' });
  let mode = 'words', Q = blank(), run = false, book = 0;
  const word = VIEWS.search, again = () => app.refresh('search');
  VIEWS.search = async p => {
    const seg = h('div.seg.fill', [['words', 'English'], ['meaning', 'Meaning'], ['orig', 'Original and grammar']].map(([k, n]) => h('button', { 'aria-pressed': String(mode === k), onclick: () => { mode = k; again(); } }, n)));
    return [seg, ...[mode === 'words' ? await word(p) : mode === 'meaning' ? await VIEWS.meaning() : await original()].flat()];
  };
  app.searchMode = m => { mode = m; };
  const inner = app.search; app.search = q => { mode = 'words'; inner(q); };
  /** Opens the original-word search with one word already chosen. */
  app.findWord = s => { mode = 'orig'; Q = blank(); Q.terms[0].words = [s]; Q.scope = s[0] === 'H' ? '1-39' : '40-66'; run = true; book = 0; app.show('search'); again(); };

  function termBox(t, i) {
    const chips = h('div.row'), field = h('input.field', { placeholder: t.words.length ? 'Add another word' : 'Any word. Type English, Greek or G26', 'aria-label': 'Original word', autocomplete: 'off' }), found = h('div.found');
    const draw = () => chips.replaceChildren(...t.words.map(s => h('button.chip', { title: 'Take out', onclick: () => { t.words = t.words.filter(x => x !== s); again(); } }, orig(S.gloss[s]?.[0] || s), ` ${S.gloss[s]?.[2] || ''} ×`)), ...(t.grammar || []).map(g => h('button.chip', { title: 'Take out', onclick: () => { t.grammar = t.grammar.filter(x => x !== g); again(); } }, `${NAMED[g] || g} ×`)));
    const bare = s => s.normalize('NFD').replace(/[\u0300-\u036f\u0591-\u05c7]/g, '').toLowerCase();
    const look = async () => {
      const q = field.value.trim(); if (!q) return found.replaceChildren();
      const eng = await data('eng.json'); if (field.value.trim() !== q) return;
      const code = q.match(/^([hg])0*(\d+)$/i), out = [], push = s => { if (S.gloss[s] && !out.includes(s) && !t.words.includes(s)) out.push(s); }, b = bare(q);
      if (code) push(code[1].toUpperCase() + code[2]);
      else { const all = Object.entries(S.gloss); for (const [s, g] of all) if (bare(g[0]) === b || bare(g[1]) === b) push(s); for (const [s] of (eng[T.stem(q)] || []).slice(0, 10)) push(s); if (b.length > 2) for (const [s, g] of all) { if (out.length > 14) break; if (bare(g[1]).startsWith(b) || bare(g[0]).startsWith(b)) push(s); } }
      found.replaceChildren(...(out.length ? out.slice(0, 12).map(s => h('button.found-row', { onclick: () => { t.words.push(s); again(); } }, h('b', orig(S.gloss[s][0]), ' ', S.gloss[s][1]), h('span.quiet', `${S.gloss[s][2]} (${s[0] === 'H' ? 'Hebrew' : 'Greek'})`))) : [empty('No original word was found for this.')]));
    };
    field.oninput = look; draw();
    const gram = h('select.field', { 'aria-label': 'Grammar', onchange: () => { t.grammar = [...(t.grammar || []), gram.value]; again(); } }, h('option', { value: '' }, 'Add a grammar form…'), Object.entries(FORMS).map(([g, l]) => h('optgroup', { label: g }, l.filter(x => !t.grammar?.includes(x)).map(x => h('option', { value: x }, NAMED[x] || x)))));
    return h('div.card.term', h('div.row', h('b', { style: 'flex:1' }, t.not ? 'But not' : i ? 'And' : 'Find'), Q.terms.length > 1 ? iconBtn('close', 'Remove', () => { Q.terms.splice(i, 1); if (Q.terms.every(x => x.not)) Q.terms[0].not = false; again(); }) : null), chips, field, found, gram);
  }
  async function original() {
    await data('gloss.json').then(g => { S.gloss ||= g; });
    const wanted = Q.terms.filter(t => !t.not), scopes = [['0-66', 'Whole Bible'], ['1-39', 'Old Testament'], ['40-66', 'New Testament'], ['1-5', 'Law'], ['19-19', 'Psalms'], ['40-43', 'Gospels'], ['45-57', 'Paul’s letters'], [`${S.b}-${S.b}`, S.books[S.b - 1].name]].filter((x, i, l) => l.findIndex(y => y[0] === x[0]) === i);
    if (!scopes.some(s => s[0] === Q.scope)) { const [a, z] = Q.scope.split('-').map(Number); scopes.push([Q.scope, a === z ? S.books[a - 1].name : `${S.books[a - 1].name} to ${S.books[z - 1].name}`]); }
    const near = h('select.field', { 'aria-label': 'How close', onchange: () => { Q.near = +near.value; again(); } }, [[0, 'In the same verse'], [1, 'Side by side'], [2, 'Within 2 words'], [4, 'Within 4 words'], [5, 'Within 5 words'], [10, 'Within 10 words']].map(([v, n]) => h('option', { value: v, selected: v === Q.near }, n)));
    const scope = h('select.field', { 'aria-label': 'Where to search', onchange: () => { Q.scope = scope.value; book = 0; again(); } }, scopes.map(([v, n]) => h('option', { value: v, selected: v === Q.scope }, n)));
    const ready = Q.terms.every(t => t.words.length || t.grammar?.length), go = () => { run = true; book = 0; again(); };
    const out = [h('div.terms', Q.terms.map(termBox)), h('div.row', wanted.length < 3 ? h('button.chip', { onclick: () => { Q.terms.push({ words: [], grammar: [] }); again(); } }, 'And another word') : null, Q.terms.length < 4 && !Q.terms.some(t => t.not) ? h('button.chip', { onclick: () => { Q.terms.push({ words: [], grammar: [], not: true }); again(); } }, 'But not a word') : null),
      h('div.row', { style: 'flex-wrap:nowrap' }, wanted.length > 1 ? near : null, scope), wanted.length > 1 && Q.near ? h('label.row', h('input', { type: 'checkbox', checked: Q.ordered, onchange: e => { Q.ordered = e.target.checked; again(); } }), 'In this order') : null,
      h('div.row', h('button.btn', { disabled: !ready, onclick: go }, 'Search'), h('button.btn.plain', { onclick: () => { Q = blank(); run = false; again(); } }, 'Clear')),
      ready ? null : h('div', h('div.sub', 'Try one'), h('div.row', TRY.map(([n, q]) => h('button.chip', { onclick: () => { Q = { ...blank(), ...structuredClone(q) }; go(); } }, n))))];
    if (run && ready) out.push(await results());
    return out;
  }
  async function results() {
    const [a, z] = Q.scope.split('-').map(Number), r = await api('/api/find', { method: 'POST', body: JSON.stringify({ terms: Q.terms.map(t => ({ words: t.words, grammar: t.grammar || [], not: !!t.not })), near: Q.near, ordered: Q.ordered, from: Math.max(1, a) * 1e6, to: (z + 1) * 1e6 - 1 }) });
    if (!r.verses) return h('div', h('div.sub', 'Results'), empty('No verse matches. Try a wider distance or fewer grammar forms.'));
    const many = (n, w) => `${n.toLocaleString('en-US')} ${w}${n === 1 ? '' : 's'}`, bars = (l, max, f, on) => h('div.bars', l.map(([k, n]) => h('button.bar', { 'aria-pressed': String(on === +k), onclick: () => f(k) }, h('span', S.gloss[k] ? [orig(S.gloss[k][0]), ' ', h('span.quiet', S.gloss[k][2])] : S.books[k - 1].name), h('i', { style: `width:${100 * n / max}%` }), h('b', n))));
    const books = Object.entries(r.books).sort((x, y) => x[0] - y[0]), ws = Object.entries(r.words).sort((x, y) => y[1] - x[1]), items = r.results.filter(x => !book || Math.floor(x.id / 1e6) === book);
    const list = h('div.hits'), more = h('button.btn.plain', 'Show more'); let n = 0;
    const next = async () => {
      const part = items.slice(n, n += 20); more.hidden = n >= items.length;
      const rows = await Promise.all(part.map(async x => { const p = T.unvid(x.id), [bsb, o] = await Promise.all([data(`bsb/${p.b}/${p.c}.json`), data(`orig/${p.b}/${p.c}.json`)]), at = new Set(x.at), ow = o?.[p.v] || [];
        return h('button.hit', { onclick: () => app.go(p.b, p.c, p.v || 1) }, h('strong', T.refName(x.id)), h('span.found-orig', x.at.map(i => ow[i] ? [orig(ow[i].t), ' ', h('em', ow[i].x), '  '] : null)), h('span', (bsb?.[p.v] || []).map((k, i) => [i && k[0] ? ' ' : '', k[2] && at.has(k[3]) && k[0] ? h('mark', k[0]) : k[0], k[1] || '']))); }));
      list.append(...rows);
    };
    more.onclick = next; await next();
    return [h('div', h('div.sub', `${many(r.verses, 'verse')}, ${many(r.uses, 'use')}`), books.length > 1 ? h('details', { open: !!book }, h('summary', 'Chart by book'), app.bookChart([['Verses', r.books]], k => { book = book === +k ? 0 : +k; again(); }, book)) : null, ws.length > 1 ? h('details', { style: 'margin-top:8px' }, h('summary', 'By original word'), bars(ws.slice(0, 40), ws[0][1], k => app.studyStrong(k))) : null, book ? h('p', { style: 'margin-top:8px' }, h('button.chip', { onclick: () => { book = 0; again(); } }, `${S.books[book - 1].name} only ×`)) : null),
      h('div', list, h('p', { style: 'margin-top:12px' }, more), h('p.quiet', { style: 'margin-top:10px' }, `Verses are shown from the Berean Standard Bible, which has word tags for this.${r.verses > r.results.length ? ` The first ${r.results.length.toLocaleString('en-US')} verses are listed.` : ''}`))];
  }
}
