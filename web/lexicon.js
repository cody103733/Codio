// The lexicon: every word of a verse or chapter with its translation, the original word, its definition and its origin.

/** Splits an origin into plain text and the words it points to: {G25} is a word, {G25*} a word with its meaning. */
export function originParts(text) {
  return text.split(/\{([GH]\d+\*?)\}/).map((s, i) => i % 2 ? { strong: s.replace('*', ''), full: s.endsWith('*') } : s).filter(s => s !== '');
}
/** Nouns, verbs, adjectives, adverbs and names carry the meaning. The rest are small words such as "the", "and" or "in". */
export const isContent = (morph, hebrew) => (hebrew ? /(^H|^A|\/)([NVAD]|$)/ : /^([NVA]-|ADV|HEB|ARAM)/).test(morph);
/** Puts the words of some verses in reading order, each one once, with every place it stands. */
export function gather(verses, orig, plain) {
  const list = new Map();
  for (const v of verses) (orig[v] || []).forEach((w, oi) => {
    const strong = plain(w.s), e = list.get(strong) || list.set(strong, { strong, at: [] }).get(strong);
    e.at.push({ v, oi, w });
  });
  return [...list.values()];
}
// Letters and vowels only, without the marks for chanting or the Greek accents.
const bare = s => s.normalize('NFD').replace(/[\u0300-\u0344\u0591-\u05af\u05bd]/g, '').toLowerCase();
const clean = g => g.replace(/[<>\[\]]|\(\d+\w?\)/g, '').replace(/\s*\/\s*/g, ' ').replace(/\s+/g, ' ').trim().replace(/[.,;:]+$/, '');

export default function lexicon(app) {
  const { h, S, T, data, empty, orig, shard, plainStrong } = app;
  const gloss = s => (S.gloss[s]?.[2] || '').replace(/^[^:]+: (?=\S)/, '');
  const load = (kind, s) => data(`${kind}/${shard(s)}.json`).then(x => x?.[s], () => null);

  /** The text of an origin, with the words it names as buttons. */
  const originLine = o => originParts(o.t).map(p => typeof p === 'string' ? p : S.gloss[p.strong]
    ? [h('button.link.root', { title: 'Study this word', onclick: () => app.studyStrong(p.strong) }, orig(S.gloss[p.strong][0])), h('span.quiet', p.full ? ` (${T.roman(S.gloss[p.strong][1], p.strong)}, “${gloss(p.strong)}”)` : ` (${T.roman(S.gloss[p.strong][1], p.strong)})`)] : p.strong);
  const plainOrigin = o => originParts(o.t).map(p => typeof p === 'string' ? p : `${S.gloss[p.strong]?.[0] || p.strong}${p.full ? ` (“${gloss(p.strong)}”)` : ''}`).join('');
  const originBody = (o, kids = 12) => o ? [o.t ? h('p', originLine(o)) : h('p.quiet', 'Its origin is not recorded.'), o.e ? h('p', h('span.quiet', 'English words from the same source: '), o.e, '.') : null,
    o.k?.length ? h('div.row.kids', h('span.quiet', 'Built from it:'), o.k.filter(k => S.gloss[k]).slice(0, kids).map(k => h('button.chip', { title: S.gloss[k][1], onclick: () => app.studyStrong(k) }, orig(S.gloss[k][0]), ` ${gloss(k)}`))) : null] : h('p.quiet', 'Its origin is not recorded.');
  const credit = o => o?.n ? 'Origin written for Lantern by Claude, an AI.' : o?.t ? 'Origin from Strong’s dictionaries (1890), put in plainer words. Some of these older explanations are doubted today.' : '';

  /** The origin of one word, for the word study. */
  app.origin = async strong => { const o = await load('origins', strong); return h('div.origin', h('div.sub', 'Where the word comes from'), originBody(o), credit(o) ? h('p.quiet', credit(o)) : null); };
  app.wordModes = () => h('div.seg.fill', [[false, 'One word'], [true, 'Lexicon']].map(([on, name]) => h('button', { 'aria-pressed': String(!!S.set.lexicon === on), onclick: () => { S.set.lexicon = on; app.saveSet(); app.refresh('word'); } }, name)));

  /** The English that stands for one original word in the version on screen, or its own basic meaning. */
  function english(at) {
    const hit = S.words.filter(x => x.v === at.v && x.link?.exact && x.link.list.some(l => l[1] === at.oi)).map(x => x.w).join(' ').replace(/['’]$/, '');
    return hit ? { text: hit } : { text: clean(at.w.g), literal: true };
  }
  /** Puts the entries in the order of the English on screen. Words with no English of their own stay after the one before them. */
  function inEnglishOrder(list) {
    const place = new Map(); S.words.forEach((x, i) => { if (x.link?.exact) for (const l of x.link.list) if (!place.has(`${x.v} ${l[1]}`)) place.set(`${x.v} ${l[1]}`, i); });
    let last = -1; const at = new Map(list.map(e => [e, last = place.get(`${e.at[0].v} ${e.at[0].oi}`) ?? last]));
    return [...list].sort((a, b) => at.get(a) - at.get(b));
  }
  function entry(e, def, o) {
    const seen = new Map(); for (const a of e.at) { const x = english(a), k = x.text.toLowerCase(); if (x.text && (!seen.has(k) || seen.get(k).literal && !x.literal)) seen.set(k, x); }
    const all = [...seen.values()], real = all.filter(x => !x.literal), shown = (real.length ? real : all).slice(0, 6), first = e.at[0], g = S.gloss[e.strong], lemma = first.w.l || g?.[0] || first.w.t, tr = T.roman(g?.[1] || first.w.x, e.strong);
    const translation = shown.map(x => `“${x.text}”`).join(', ') || `“${gloss(e.strong)}”`, verses = [...new Set(e.at.map(a => a.v))];
    const form = first.w.t.replace(/[¶\[\]\/.,·;׃]/g, '');
    const open = () => { S.set.lexicon = false; app.saveSet(); app.pickOriginal(first.v, first.oi); };
    const on = S.word?.strong === e.strong && e.at.some(a => a.v === S.word.v);
    return h('article.lex' + (on ? '.on' : ''), { 'data-strong': e.strong, 'data-v': verses.join(' ') },
      h('dl', h('dt', 'Translation'), h('dd.en', translation, real.length ? null : h('span.quiet', ' word for word')),
        h('dt', 'Word'), h('dd', h('div.lemma', orig(lemma, true), h('span.tr', tr), h('span.quiet', e.strong)), app.sayWord(lemma, tr, e.strong), form && bare(form) !== bare(lemma) ? h('div.quiet', 'Written here as ', orig(form)) : null, e.at.every(a => a.w.e === 1) ? h('div.quiet', 'Only in later copies.') : null),
        h('dt', 'Definition'), h('dd', def?.d || gloss(e.strong) || 'No definition is recorded.'),
        h('dt', 'Word origin'), h('dd', originBody(o, 6))),
      h('div.row', h('button.chip', { onclick: open }, 'Full word study'), app.addButton(() => ({ t: 'word', strong: e.strong, lemma, tr, gloss: gloss(e.strong), ref: T.vid(S.b, S.c, first.v), text: [def?.d, o?.t ? `Origin: ${plainOrigin(o)}` : ''].filter(Boolean).join('\n'), ai: !!def?.d && !def.n || !!o?.n })),
        verses.length > 1 || S.set.lexall ? h('span.quiet', `${verses.length === 1 ? 'Verse' : 'Verses'} ${verses.slice(0, 8).join(', ')}${verses.length > 8 ? ` and ${verses.length - 8} more` : ''}`) : null));
  }

  app.lexicon = async panel => {
    const whole = !!S.set.lexall, from = S.v || 1, to = Math.max(from, S.end || 0), all = Object.keys(S.orig || {}).map(Number).sort((a, b) => a - b);
    const verses = whole ? all : all.filter(v => v >= from && v <= to), set = (k, v) => { S.set[k] = v; app.saveSet(); app.refresh('word'); };
    let list = inEnglishOrder(gather(verses, S.orig || {}, plainStrong)); const total = list.length;
    if (S.set.lexbig) list = list.filter(e => e.at.some(a => isContent(a.w.m, S.b < 40)));
    const shards = await Promise.all(list.map(e => Promise.all([load('defs', e.strong), load('origins', e.strong)])));
    const place = whole ? app.chapterName([S.b, S.c]) : T.refName({ b: S.b, c: S.c, v: from, end: to > from ? to : 0 });
    const items = list.map((e, i) => entry(e, ...shards[i]));
    // Goes to the word that was tapped, or in a whole chapter to the verse being read.
    const target = items.find(x => x.classList.contains('on')) || whole && S.v > 1 && items.find(x => x.dataset.v.split(' ').includes(String(S.v)));
    if (target) setTimeout(() => { if (target.isConnected) panel.body.scrollTop += target.getBoundingClientRect().top - panel.body.getBoundingClientRect().top - 12; }, 30);
    return [h('h3.gloss', `Lexicon for ${place}`),
      h('div.row', [[false, to > from ? 'These verses' : 'This verse'], [true, 'Whole chapter']].map(([on, name]) => h('button.chip', { 'aria-pressed': String(whole === on), onclick: () => set('lexall', on) }, name)), h('button.chip', { 'aria-pressed': String(!!S.set.lexbig), title: 'Leave out words such as “the”, “and” and “in”', onclick: () => set('lexbig', !S.set.lexbig) }, 'Hide small words')),
      items.length ? h('p.quiet', `${list.length} ${S.set.lexbig ? `of ${total} ` : ''}different ${total === 1 ? 'word' : 'words'}, in the order of the English. Each is listed once.`) : empty(total ? 'Only small words here.' : 'No original text is recorded for this verse. It may be missing from the oldest manuscripts.'),
      h('div.lexlist', items),
      items.length ? h('p.quiet', 'Definitions were written for Lantern by Claude, an AI, or put together from STEPBible’s records of names. Origins come from Strong’s dictionaries (1890) in plainer words, and for about 400 important words were written by Claude. Some older explanations of origins are doubted today, and a word’s origin does not decide what it means in a verse.') : null];
  };
}
