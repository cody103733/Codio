// The lexicon: a table of every word in the chapter with its translation, the original word, its definition and its origin.

/** Splits an origin into plain text and the words it points to: {G25} is a word, {G25*} a word with its meaning. */
export function originParts(text) {
  return text.split(/\{([GH]\d+\*?)\}/).map((s, i) => i % 2 ? { strong: s.replace('*', ''), full: s.endsWith('*') } : s).filter(s => s !== '');
}
/** Nouns, verbs, adjectives, adverbs and names carry the meaning. The rest are small words such as "the", "and" or "in". */
export const isContent = (morph, hebrew) => (hebrew ? /(^H|^A|\/)([NVAD]|$)/ : /^([NVA]-|ADV|HEB|ARAM)/).test(morph);
/** Every word of a chapter by verse, each with a list of the places it stands in the chapter. */
export function gather(orig, plain) {
  const places = new Map(), verses = Object.keys(orig).map(Number).sort((a, b) => a - b);
  return verses.map(v => ({ v, words: orig[v].map((w, oi) => {
    const strong = plain(w.s), all = places.get(strong) || places.set(strong, []).get(strong), e = { v, oi, w, strong, all };
    all.push(e); return e;
  }) }));
}
const clean = g => g.replace(/[<>\[\]]|\(\d+\w?\)/g, '').replace(/\s*\/\s*/g, ' ').replace(/\s+/g, ' ').trim().replace(/[.,;:]+$/, '');

/** A long text up to a good place to stop. */
const short = (s, max) => { if (s.length <= max) return s; const at = Math.max(s.lastIndexOf(', ', max), s.lastIndexOf('; ', max), s.lastIndexOf(' (', max)); return at > 15 ? s.slice(0, at) : s.slice(0, s.lastIndexOf(' ', max)) + '…'; };
/** A few words of definition for the table, from the full one: "Didaskō was to teach, a skill…" gives "to teach, a skill…". */
export function brief(text, gloss) {
  const m = (text || '').match(/^(?:[^.,;:]{0,40} )?(?:is|was|means|meant) (.+?)(?:\.(?= |$)|$)/), said = m && short(m[1], 62);
  if (!said) return gloss;
  const main = gloss.toLowerCase().split(/[^\p{L}]+/u).filter(x => x.length > 2);
  return !gloss || main.some(x => said.toLowerCase().includes(x)) ? said : `${gloss}; ${said}`;
}
/** An origin for the table: its first sentence, without asides. */
export function firstPart(t) {
  const whole = t.split(/(?<!\bi\.e)\.(?= |$)/i)[0], cut = whole.replace(/ ?\([^()]*\)/g, '').split(';')[0].trim();
  return short(cut.length < 9 || / (and|or|of|from|for|to|a-)$/.test(cut) ? whole : cut, 110).replace(/[,;] *$/, '');
}

export default function lexicon(app) {
  const { h, S, T, data, empty, orig, shard, plainStrong } = app;
  const gloss = s => (S.gloss[s]?.[2] || '').replace(/(?<=\p{L})\/(?=\p{L})/gu, ', ').replace(/^[^:]+: (?=\S)/, '');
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

  /** The English that stands for each original word in the version on screen, and where it begins: "verse index" to words. */
  function englishWords() {
    const out = new Map();
    S.words.forEach((x, i) => { if (x.link?.exact) for (const oi of new Set(x.link.list.map(l => l[1]))) { const k = `${x.v} ${oi}`, e = out.get(k); if (e) e.text += ' ' + x.w; else out.set(k, { text: x.w, i }); } });
    for (const e of out.values()) e.text = e.text.replace(/['’]$/, '');
    return out;
  }
  /** Puts the words of a verse in the order of the English. Words with no English of their own stay after the one before them. */
  function inEnglishOrder(words, english) {
    let last = -1; const at = new Map(words.map(e => [e, last = english.get(`${e.v} ${e.oi}`)?.i ?? last]));
    return [...words].sort((a, b) => at.get(a) - at.get(b));
  }
  /** The row of one word, and the row under it with everything else, made when it is first opened. */
  function rows(e, def, o, english) {
    const { w, v, oi, strong } = e, real = english.get(`${v} ${oi}`)?.text, shown = real || clean(w.g) || gloss(strong), form = w.t.replace(/[¶\[\]\/.,·;׃]/g, ''), size = form.normalize('NFD').replace(/\p{M}/gu, '').length;
    const study = ev => { ev.stopPropagation(); S.set.lexicon = false; app.saveSet(); app.pickOriginal(v, oi); };
    const more = h('tr.more', { hidden: true }), name = h('button.en' + (real ? '' : '.quiet'), { title: real ? 'Show more' : 'Word for word. It has no word of its own in this version', 'aria-expanded': 'false' }, shown);
    const row = h('tr.lex', { 'data-strong': strong, onclick: ev => { if (!ev.target.closest('a,button:not(.en)') && getSelection().isCollapsed) row.open(more.hidden); } },
      h('td', name), h('td', { style: size > 9 ? `--long:${Math.max(12, Math.round(165 / size))}px` : '' }, orig(form), h('span.tr', w.x.replace(/\//g, '')), w.e === 1 ? h('span.quiet', 'later copies') : null),
      h('td', h('button.link', { title: `Full study of Strong’s ${strong}`, onclick: study }, strong.slice(1)), ' ', brief(def?.d, gloss(strong)) || 'not recorded'),
      h('td', o?.t ? originParts(firstPart(o.t)).map(p => typeof p === 'string' ? p : S.gloss[p.strong] ? h('button.link', { title: `${S.gloss[p.strong][0]}, “${gloss(p.strong)}”`, onclick: () => app.studyStrong(p.strong) }, T.roman(S.gloss[p.strong][1], p.strong)) : p.strong) : h('span.quiet', 'not recorded')));
    row.open = show => { if (show && !more.firstChild) more.append(h('td', { colspan: 4 }, details())); more.hidden = !show; name.setAttribute('aria-expanded', String(show)); row.classList.toggle('opened', show); };
    function details() {
      const others = [...new Set(e.all.map(a => english.get(`${a.v} ${a.oi}`)?.text).filter(x => x && x.toLowerCase() !== shown.toLowerCase()))].slice(0, 8).map(x => `“${x}”`).join(', '), verses = [...new Set(e.all.map(a => a.v))];
      const g = S.gloss[strong], lemma = w.l || g?.[0] || w.t, tr = T.roman(g?.[1] || w.x, strong);
      return h('div.lexmore', h('div.lemma', orig(lemma, true), h('span.tr', tr), h('span.quiet', gloss(strong))), app.sayWord(lemma, tr, strong),
        def?.d ? h('div', h('div.sub', 'Definition'), h('p', def.d)) : null, h('div', h('div.sub', 'Origin'), originBody(o, 6)),
        others ? h('div', h('div.sub', 'Also in this chapter'), h('p', others)) : null,
        verses.length > 1 ? h('p.quiet', `In verses ${verses.slice(0, 12).join(', ')}${verses.length > 12 ? ` and ${verses.length - 12} more` : ''}`) : null,
        h('div.row', h('button.chip', { onclick: study }, 'Full word study'), app.addButton(() => ({ t: 'word', strong: strong, lemma, tr, gloss: gloss(strong), ref: T.vid(S.b, S.c, v), text: [def?.d, o?.t ? `Origin: ${plainOrigin(o)}` : ''].filter(Boolean).join('\n'), ai: !!def?.d && !def.n || !!o?.n }))));
    }
    return [row, more];
  }

  let made = null, quiet = 0;
  /** The whole chapter as one table, a group of rows for each verse. It is kept until another chapter or version opens. */
  async function build() {
    const key = [S.shown, S.b, S.c, !!S.set.lexbig].join(' '), first = S.words[0]?.el;
    if (made?.key === key && made.first === first) return made;
    const english = englishWords(), verses = gather(S.orig || {}, plainStrong).map(x => ({ v: x.v, words: inEnglishOrder(x.words, english).filter(e => !S.set.lexbig || isContent(e.w.m, S.b < 40)) })).filter(x => x.words.length);
    const found = new Map(await Promise.all([...new Set(verses.flatMap(x => x.words.map(e => e.strong)))].map(async s => [s, await Promise.all([load('defs', s), load('origins', s)])])));
    const at = new Map(), groups = verses.map(x => h('tbody', { 'data-v': x.v }, h('tr.verse', h('th', { colspan: 4, scope: 'rowgroup' }, `Verse ${x.v}`)), x.words.map(e => { const pair = rows(e, ...found.get(e.strong), english); at.set(`${e.v} ${e.oi}`, pair[0]); return pair; })));
    const head = h('thead', h('tr', [app.label(S.shown), S.b < 40 ? 'Hebrew' : 'Greek', 'Definition', 'Origin'].map(t => h('th', { scope: 'col' }, t))));
    return made = { key, first, at, groups, head, table: groups.length ? h('table.lexicon', head, groups) : null };
  }
  /** Keeps the Bible text and the other panels at the verse at the top of the table while it is scrolled. */
  function follow(panel, m) {
    let wait; panel.body.onscroll = () => {
      if (!m.table.isConnected) { panel.body.onscroll = null; return; }
      clearTimeout(wait); if (performance.now() < quiet) return;
      wait = setTimeout(() => {
        if (!m.table.isConnected) return;
        const line = panel.body.getBoundingClientRect().top + m.head.offsetHeight + 34, g = m.groups.findLast(g => g.getBoundingClientRect().top <= line);
        if (g && +g.dataset.v !== S.v) app.followVerse(+g.dataset.v);
      }, 160);
    };
  }
  app.lexicon = async panel => {
    const m = await build(), next = app.nextOf();
    for (const x of m.at.values()) x.classList.remove('on');
    const tapped = S.word && S.word.oi >= 0 && m.at.get(`${S.word.v} ${S.word.oi}`), group = S.v > 1 && m.groups.find(g => +g.dataset.v >= S.v);
    if (m.auto && m.auto !== tapped) m.auto.open(false);
    m.auto = tapped; if (tapped) { tapped.classList.add('on'); tapped.open(true); }
    if (m.table) requestAnimationFrame(() => {
      if (!m.table.isConnected) return;
      quiet = performance.now() + 400; follow(panel, m);
      const top = panel.body.getBoundingClientRect().top + m.head.offsetHeight - 1;
      if (tapped) panel.body.scrollTop += tapped.getBoundingClientRect().top - top - tapped.closest('tbody').firstChild.offsetHeight;
      else if (group) panel.body.scrollTop += group.getBoundingClientRect().top - top;
    });
    return [h('h3.gloss', `Lexicon for ${app.chapterName([S.b, S.c])}`),
      h('div.row', h('button.chip', { 'aria-pressed': String(!!S.set.lexbig), title: 'Leave out words such as “the”, “and” and “in”', onclick: () => { S.set.lexbig = !S.set.lexbig; app.saveSet(); app.refresh('word'); } }, 'Hide small words'), h('span.quiet', `${matchMedia('(pointer:coarse)').matches ? 'Tap' : 'Click'} a row for more.`)),
      m.table || empty('No original text is recorded for this chapter.'),
      next ? h('p', h('button.btn', { onclick: () => app.step(1) }, `Go on to ${app.chapterName(next)}`)) : null,
      m.table ? h('p.quiet', 'Definitions were written for Lantern by Claude, an AI, or put together from STEPBible’s records of names. Origins come from Strong’s dictionaries (1890) in plainer words, and for about 400 important words were written by Claude. Some older explanations of origins are doubted today, and a word’s origin does not decide what it means in a verse.') : null];
  };
}
