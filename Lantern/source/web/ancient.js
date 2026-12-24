// The Greek Old Testament and the Latin Vulgate, each whole, with English beside it. Also how the Greek words match the Hebrew.

import { describe, grammar } from './explain.js';

const CODES = 'GEN EXO LEV NUM DEU JOS JDG RUT 1SA 2SA 1KI 2KI 1CH 2CH EZR NEH EST JOB PSA PRO ECC SNG ISA JER LAM EZK DAN HOS JOL AMO OBA JON MIC NAM HAB ZEP HAG ZEC MAL'.split(' ');
const INSIDE = { NEH: 'EZR', EST: 'ESG', DAN: 'DAG' }; // books that the Greek Bible has inside another one
/** The place in the Greek Bible of a verse of ours. at: the entry of lxx/ for the verse. */
export const greekPlace = (b, c, v, at) => at?.[0] || `${c}:${v}`;

export default function ancient(app) {
  const { h, S, T, data, empty, orig, shard, VIEWS } = app, A = { kind: 'greek', own: null, open: '' }, again = () => app.refresh('ancient');
  const codeOf = b => INSIDE[CODES[b - 1]] || CODES[b - 1], bookOfCode = c => CODES.indexOf(c) + 1 || { ESG: 17, DAG: 27 }[c] || 0;
  const meet = async s => (await data(`meet/${shard(s)}.json`))?.[s];
  const gloss = s => (S.gloss[s]?.[2] || '').replace(/^[^:]+: (?=\S)/, '');
  const often = l => l.filter(x => x[1] >= l[0][1] * .08); // a rare meeting is mostly chance
  const chip = ([s, n]) => S.gloss[s] ? h('button.chip', { title: `${T.roman(S.gloss[s][1], s)}. ${n.toLocaleString('en-US')} times`, onclick: () => app.studyStrong(s) }, orig(S.gloss[s][0]), ` ${gloss(s)} `, h('span.quiet', n.toLocaleString('en-US'))) : null;
  const GREEK = 'Greek text: Brenton’s edition of 1851, mostly from Codex Vaticanus. English: Brenton’s, updated by Adam Boyd. Both public domain.', FORMS = 'The dictionary form of each Greek word was found by computer, from the Greek New Testament (STEPBible) and Swete’s Septuagint (Morpheus, CC BY-SA 4.0). About 4 words in 100, mostly names, have none.';
  const MATCH = 'Counted by computer from words that stand in the same verses of the Greek and the Hebrew. A small number may be chance.';
  const LATIN = 'Latin text: the Clementine Vulgate of 1592, Jerome’s translation as the Catholic Church printed it. English: the Douay-Rheims Bible in Challoner’s revision, made from the Latin. Both public domain.';

  /** For the word study: how a word was used in the Greek Old Testament, and the words that meet it there. */
  app.inGreekOT = async strong => {
    if (app.lacks('ancient')) return null;
    const m = await meet(strong), greek = strong[0] === 'G'; if (!m || !m[1].length && !m[2].length) return null;
    const list = h('div.row'), show = n => list.replaceChildren(...m[2].slice(0, n).map(p => h('button.chip', { onclick: () => app.openGreek(p) }, nameOf(p))), m[2].length > n ? h('button.link', { onclick: () => show(n + 80) }, 'Show more') : '');
    const [index] = greek ? [await data('lxx.json')] : [], nameOf = p => { const [k, at] = p.split(' ');  return `${index.find(x => x[0] === k)[1].replace(/ \(.*|, with.*/, '')} ${at}`; };
    if (greek) show(12);
    return h('div', h('div.sub', greek ? 'In the Greek Old Testament' : 'How the Greek Old Testament translates it'), greek ? h('p', `Used in ${m[0].toLocaleString('en-US')} verse${m[0] === 1 ? '' : 's'}${m[1].length ? '. It usually stands for:' : '.'}`) : null,
      m[1].length ? h('div.row', often(m[1]).slice(0, 6).map(chip)) : null, greek ? h('details', { style: 'margin-top:10px' }, h('summary', 'The verses'), list) : null, app.source({ text: MATCH }));
  };
  /** For the Verse tab: the Vulgate of one verse, with the English made from it. */
  app.latinOf = async (b, c, v) => {
    if (app.lacks('ancient')) return null;
    const at = (await data('latinmap.json'))?.[b]?.[`${c}:${v}`] ?? `${c}:${v}`; if (!at) return null;
    const [x, y] = at.split(':'), t = (await data(`latin/${b}/${x}.json`))?.[y]; return t && [h('p', { lang: 'la' }, t[0]), h('p', t[1], at !== `${c}:${v}` ? h('span.quiet', ` (${at} in the Vulgate)`) : null)];
  };
  app.openGreek = place => { const [code, at] = (place || '').split(' '); A.kind = 'greek'; A.own = code ? { code, c: +at.split(':')[0], v: at.split(':')[1] } : null; app.show('ancient'); again(); };
  app.openLatin = () => { A.kind = 'latin'; A.own = null; app.show('ancient'); again(); };

  /** One Greek word that was tapped. */
  async function card(w) {
    const morph = await data('morph.json'), form = grammar(w[2], morph).map(describe).filter(Boolean).join(' + '), m = w[1] && await meet(w[1]), s = w[1];
    return h('div.wordcard', { role: 'status' }, h('div.lemma', orig(s ? S.gloss[s][0] : w[0].replace(/[,.;·:]/g, '')), s ? h('span.tr', T.roman(S.gloss[s][1], s)) : null, s ? h('span.quiet', gloss(s)) : null), h('p', s ? form || 'Its form is not recorded.' : 'This word, most likely a name, is not linked to the dictionary.'),
      m?.[1].length && !/^(PREP|CONJ|PRT|T-)/.test(w[2]) ? h('div.row', h('span.quiet', 'Stands for:'), often(m[1]).slice(0, 4).map(chip)) : null, s ? h('div.row', { style: 'margin-top:8px' }, h('button.chip', { onclick: () => app.studyStrong(s) }, 'Full word study')) : null);
  }
  function verse(label, original, english, on) {
    const box = h('div.av' + (on ? '.on' : ''), h('b.num', label), h('div', original, h('p.aen', english)));
    return box;
  }
  function greekVerse([v, english, ws], on, name) {
    let open = -1; const spot = h('div'), p = h('p.agr', { lang: 'grc' }, ws.map((w, i) => [h('button.aw', { onclick: async e => { for (const x of p.querySelectorAll('.on')) x.classList.remove('on'); if (open === i) { open = -1; spot.replaceChildren(); return; } open = i; e.target.classList.add('on'); const k = await card(w); if (open === i) spot.replaceChildren(k); } }, w[0]), ' ']));
    return verse(v, [ws.length ? p : h('p.quiet', 'The Greek of this verse is not in the edition used here.'), spot], english, on);
  }
  /** Where the reader is, in this Bible: {code, c, v}. Null when the open book is not in it. */
  async function here() {
    if (A.own) return A.own;
    if (A.kind === 'greek') { if (S.b > 39) return null; const l = await data(`lxx/${S.b}/${S.c}.json`), v = S.v || 1, at = greekPlace(S.b, S.c, v, l?.[v]).split(':'); return { code: codeOf(S.b), c: +at[0], v: S.v ? at[1] : '' }; }
    const key = `${S.c}:${S.v || 1}`, at = ((await data('latinmap.json'))?.[S.b]?.[key] || key).split(':'); return { code: S.b, c: +at[0], v: S.v ? at[1] : '' };
  }
  VIEWS.ancient = async panel => {
    if (app.lacks('ancient')) return app.offerPack('ancient', () => { again(); app.refresh('verse'); app.refresh('word'); });
    const greek = A.kind === 'greek', index = greek ? await data('lxx.json') : (await data('vulgate.json')).map(([b, n, vs]) => [b, n, vs.map((_, i) => i + 1)]), at = await here();
    const seg = h('div.seg.fill', [['greek', 'Greek Old Testament'], ['latin', 'Latin Vulgate']].map(([k, t]) => h('button', { 'aria-pressed': String(A.kind === k), onclick: () => { A.kind = k; A.own = null; again(); } }, t)));
    const open = (code, c) => { A.own = { code, c, v: '' }; again(); };
    const extra = index.filter(([k]) => greek ? !bookOfCode(k) : k > 66), option = ([k, n]) => h('option', { value: k, selected: at?.code === k }, n);
    const book = h('select.field', { 'aria-label': 'Book', onchange: () => { const k = greek ? book.value : +book.value; open(k, index.find(x => x[0] === k)[2][0]); } }, at ? null : h('option', { value: '', selected: true, disabled: true }, 'Choose a book'), h('optgroup', { label: 'Books in our Bibles' }, index.filter(x => !extra.includes(x)).map(option)), h('optgroup', { label: 'Books outside most Protestant Bibles' }, extra.map(option)));
    if (!at) return [h('h3.gloss', 'Greek Old Testament'), seg, h('p', `${S.books[S.b - 1].name} is in the New Testament, which was written in Greek. Its Greek is in the Verse tab. Choose a book here to read the Old Testament in Greek.`), book];
    const [, name, chapters] = index.find(x => x[0] === at.code), i = Math.max(0, chapters.indexOf(at.c)), c = chapters[i], pick = h('select.field', { 'aria-label': 'Chapter', style: 'width:auto', onchange: () => open(at.code, +pick.value) }, chapters.map(x => h('option', { value: x, selected: x === c }, x)));
    const rows = greek ? (await data(`greek/${at.code}/${c}.json`)).map(x => greekVerse(x, x[0] === at.v)) : Object.entries(await data(`latin/${at.code}/${c}.json`)).map(([v, [la, en]]) => verse(v, h('p.agr', { lang: 'la' }, la), en, v === at.v));
    const on = rows.find(r => r.classList.contains('on')); if (on) requestAnimationFrame(() => { if (on.isConnected && on.offsetTop > panel.body.clientHeight * .6) panel.body.scrollTop = on.offsetTop - 90; });
    const away = A.own && h('button.link', { onclick: () => { A.own = null; again(); } }, `Follow the text on the left again`);
    return [h('h3.gloss', `${name === 'Psalms' ? 'Psalm' : name} ${c}`), seg, h('div.row', { style: 'flex-wrap:nowrap' }, book, pick), away || (c !== S.c ? h('p', `${app.chapterName([S.b, S.c])} is chapter ${c} here.`) : null), greek ? h('p.quiet', `${matchMedia('(pointer:coarse)').matches ? 'Tap' : 'Click'} a Greek word for its meaning. Chapters and verses are numbered as in the Greek Bible.`) : h('p.quiet', 'Chapters and verses are numbered as in the Vulgate. Most psalms are one number lower than in our Bibles.'), h('div.avs', rows),
      h('div.row', i ? h('button.btn.plain', { onclick: () => open(at.code, chapters[i - 1]) }, `← ${chapters[i - 1]}`) : null, i < chapters.length - 1 ? h('button.btn.plain', { onclick: () => open(at.code, chapters[i + 1]) }, `Chapter ${chapters[i + 1]} →`) : null), app.source(greek ? { text: `${GREEK} ${FORMS}` } : { text: LATIN })];
  };
}
