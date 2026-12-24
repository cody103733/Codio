// Sentence grammar: each sentence as clauses within clauses, the job of every part, and what the connecting words do.

const PART = { s: 'Subject', v: 'Verb', vc: 'Linking verb', o: 'Object', o2: 'Second object', io: 'To or for whom', p: 'What is said of it', adv: 'How, when, where or why', pp: 'How, when, where or why', aux: 'Call or aside' };
const CLAUSE = { s: 'the subject', o: 'what is said, known or done', o2: 'more about the object', p: 'what is said of it', adv: 'tells how, when or why', pp: 'tells how, when or why', io: 'to or for whom', aux: 'an aside' };
/** Connecting words by Strong's number: [English, what they do]. Written by Claude. */
const JOIN = {
  G1063: ['for', 'gives the reason, or explains what was just said'], G3767: ['therefore, then', 'draws a conclusion, or takes the story on'], G686: ['so then', 'draws a conclusion'], G1352: ['for this reason', 'draws a conclusion'], G5620: ['so that', 'gives the result'],
  G2443: ['so that', 'gives the purpose, or what is asked for'], G3704: ['so that', 'gives the purpose'], G3754: ['that, because', 'gives what is said or known, or the reason'], G1360: ['because', 'gives the reason'], G1893: ['since', 'gives the reason'], G1894: ['since', 'gives the reason'],
  G1487: ['if', 'sets a condition'], G1437: ['if', 'sets a condition that may or may not come true'], G3752: ['whenever', 'gives the time, without fixing it'], G3753: ['when', 'gives the time'], G2193: ['until, while', 'gives how long'], G891: ['until', 'gives how long'], G4250: ['before', 'gives the time'], G3699: ['where', 'gives the place'],
  G5613: ['as, like', 'compares, or gives the time'], G2531: ['just as', 'compares, or appeals to a model'], G5618: ['just as', 'compares'], G5615: ['as if', 'compares'], G3779: ['in this way', 'answers a comparison, or sums up'], G235: ['but', 'sets a strong contrast with what came before'], G4133: ['however', 'sets a limit or a contrast'], G1161: ['and, but', 'moves on to a new point, often with a light contrast'], G2532: ['and', 'adds another point'],
  G3303: ['on the one hand', 'prepares for a contrast'], G2228: ['or, than', 'gives a choice or a comparison'], G3777: ['neither, nor', 'adds to a denial'], G3761: ['and not, not even', 'adds to a denial'], G3381: ['lest', 'gives what is to be avoided'], G3379: ['lest', 'gives what is to be avoided'], G2539: ['although', 'grants a point that might speak against it'],
  H3588: ['for, that, when', 'gives the reason, or what is said or known'], H834: ['which, that', 'tells more about the word before it'], H4616: ['so that', 'gives the purpose'], H6435: ['lest', 'gives what is to be avoided'], H518: ['if', 'sets a condition'], H3863: ['if only', 'sets a condition that is not so, or a wish'], H3651: ['so', 'answers a comparison, or draws a conclusion'], H3282: ['because', 'gives the reason'], H6118: ['because', 'gives the reason'], H5704: ['until', 'gives how long'], H1571: ['also, even', 'adds another point, with weight'], H637: ['also, even', 'adds another point, with weight'], H389: ['only, surely', 'sets a limit, or stresses'], H7535: ['only', 'sets a limit'], H2009: ['look', 'points to something new'], H2005: ['look', 'points to something new'], H176: ['or', 'gives a choice'], W: ['and, but, then', 'joins this to what came before. The setting shows how'],
};
const ADVERB = /^(G3303|G3779|H3651|H1571|H637|H2009|H2005|H389|H7535)$/;
const REL = new Set(['G3739', 'G3748', 'G3745', 'H834']), LOOSE = new Set(['W', 'G2532', 'G1161', 'G3303', 'G5037']);
const isWord = x => Array.isArray(x), isClause = x => !isWord(x) && 'c' in x;
/** All words of a part or clause, in order. */
export const wordsIn = x => isWord(x) ? [x] : x.k.flatMap(wordsIn);
/** The connecting words of one clause: those near its start that are not in a clause of their own. */
export function joiners(clause) {
  const own = clause.k.flatMap(x => isWord(x) ? [x] : isClause(x) ? [] : wordsIn(x)).slice(0, 5), found = own.filter(w => JOIN[w[2]] && !ADVERB.test(w[2]) || own.indexOf(w) < 2 && JOIN[w[2]]);
  const strong = found.filter(w => !LOOSE.has(w[2])); return (strong.length ? strong : found).sort((a, b) => ADVERB.test(a[2]) - ADVERB.test(b[2])).slice(0, 1);
}
/** A sentence as lines: {depth, items, clause, before}, each clause on its own line and the rest of an interrupted one after it. */
export function lines(sentence) {
  const out = [];
  const walk = (node, depth, before) => {
    let now = null, last = before, started = false;
    const put = (x, role) => { if (!now) { now = { depth, clause: node, before: started ? null : before, again: started, items: [] }; started = true; out.push(now); } now.items.push([x, role]); };
    const inner = (kids, role) => { for (const x of kids) if (isWord(x)) { put(x, role); last = x; } else if (isClause(x)) { now = null; walk(x, depth + 1, last); now = null; } else inner(x.k, x.r || role); };
    inner(node.k, '');
  };
  const flat = isClause(sentence) && !sentence.c && sentence.k.length && sentence.k.every(isClause); // clauses side by side
  if (flat) for (const x of sentence.k) walk(x, 0, null); else walk(sentence, 0, null);
  return out;
}
const say = w => w[3].replace(/[\[\]]/g, '') || '';
const places = (s, c) => [...new Set(wordsIn(s).map(w => typeof w[0] === 'string' ? w[0] : `${c}:${w[0]}`))];

export default function sentence(app) {
  const { h, S, T, data, empty, orig, plainStrong, VIEWS } = app, G = { whole: false }, again = () => app.refresh('sentence');
  const plain = t => t.normalize('NFD').replace(/[^\p{L}]/gu, '').toLowerCase();
  /** Finds a word of the sentence in the text that the rest of Lantern uses. */
  function place(w) {
    const list = typeof w[0] === 'number' && S.orig?.[w[0]]; if (!list) return -1;
    const same = list.map((x, i) => [x, i]).filter(([x]) => plainStrong(x.s) === w[2]); return (same.find(([x]) => plain(x.t) === plain(w[1])) || same[0] || [0, -1])[1];
  }
  const study = w => { const i = place(w); if (i >= 0) app.pickOriginal(w[0], i); else if (S.gloss[w[2]]) app.studyStrong(w[2]); };
  const formOf = w => { const i = S.b > 39 ? place(w) : -1; return i >= 0 ? S.orig[w[0]][i].m : ''; };
  /** What a clause does in its sentence, in a few words. */
  function job(l) {
    if (l.again) return 'the sentence goes on';
    const [j] = joiners(l.clause), own = l.clause.k.flatMap(x => isClause(x) ? [] : wordsIn(x)), rel = own.slice(0, 3).some(w => REL.has(w[2]));
    if (rel && l.before) return `tells more about “${say(l.before)}”`;
    const verb = own.find(w => /^V-/.test(formOf(w))), form = verb && formOf(verb), main = !l.depth;
    if (j && !app.noai()) return `“${say(j) || JOIN[j[2]][0]}” ${JOIN[j[2]][1]}`;
    if (main) return '';
    if (form && /^V-\w+P-/.test(form)) return l.clause.c === 's' || l.clause.c === 'o' ? CLAUSE[l.clause.c] : own[0]?.[2] === 'G3588' || own[1]?.[2] === 'G3588' ? 'names someone or something by what they do' : 'goes with the verb above, or tells more about a person or thing';
    return CLAUSE[l.clause.c] || (l.before ? 'tells more' : '');
  }
  const text = s => lines(s).map(l => `${'    '.repeat(l.depth)}${l.items.map(([w]) => say(w)).filter(Boolean).join(' ')}`).join('\n');

  function draw(s) {
    const refs = places(s, S.c), from = refs[0], to = refs.at(-1), name = `${S.b === 19 ? 'Psalm' : S.books[S.b - 1].name} ${from}${to === from ? '' : `–${to.split(':')[0] === from.split(':')[0] ? to.split(':')[1] : to}`}`; let verse = 0;
    const rows = lines(s).map(l => {
      const why = job(l), join = joiners(l.clause)[0], parts = [];
      for (const [w, role] of l.items) { const p = parts.at(-1); if (p && p.role === role && S.set.parts) p.words.push(w); else if (p && !S.set.parts) p.words.push(w); else parts.push({ role: S.set.parts ? role : '', words: [w] }); }
      const word = w => { const mark = w[0] !== verse ? h('sup', String(verse = w[0]).split(':').pop()) : null; return [mark, h(`button.gw${w === join ? '.join' : ''}${/^V-/.test(formOf(w)) ? '.verb' : ''}`, { title: w[1], onclick: () => study(w) }, h('span.en', say(w) || '·'), S.set.parts ? h('span.or', orig(w[1])) : null), w[4] ? h('span.who', { title: 'Who is meant' }, `(${w[4]})`) : null, ' ']; };
      return h('div.gl', { style: `--in:${Math.min(l.depth, 7)}` }, why ? h('div.job', why) : null, h('div.gparts', parts.map(p => h(`span.gp${p.role ? '.r-' + p.role : ''}`, h('span.gws', p.words.map(word)), p.role ? h('span.role', PART[p.role]) : null))));
    });
    return h('section.gs', h('div.row', h('b', { style: 'flex:1' }, name), app.addButton(() => ({ t: 'text', text: `${name}\n${text(s)}` }))), rows);
  }

  VIEWS.sentence = async () => {
    if (app.lacks('grammar')) return app.offerPack('grammar', () => { again(); });
    const v = S.v || 1, all = await data(`grammar/${S.b}/${S.c}.json`) || [], here = `${S.c}:${v}`, list = G.whole ? all : all.filter(s => places(s, S.c).includes(here));
    const seg = h('div.seg.fill', [[false, `Verse ${v}`], [true, 'Whole chapter']].map(([k, t]) => h('button', { 'aria-pressed': String(G.whole === k), onclick: () => { G.whole = k; again(); } }, t)));
    const step = d => { let n = v + d; while (n > 0 && n <= S.books[S.b - 1].v[S.c - 1]) { const at = `${S.c}:${n}`; if (all.some(s => !list.includes(s) && places(s, S.c).includes(at))) return n; n += d; } return 0; }, prev = G.whole ? 0 : step(-1), next = G.whole ? 0 : step(1);
    return [h('h3.gloss', `Sentence grammar of ${G.whole ? app.chapterName([S.b, S.c]) : T.refName({ b: S.b, c: S.c, v })}`), seg,
      h('label.check', h('input', { type: 'checkbox', checked: !!S.set.parts, onchange: e => { S.set.parts = e.target.checked; app.saveSet(); again(); } }), `Name every part, and show the ${S.b < 40 ? 'Hebrew' : 'Greek'}`),
      list.length ? h('div.gss', list.map(draw)) : empty('This verse is not in the text used for the grammar.'),
      prev || next ? h('div.row', prev ? h('button.btn.plain', { onclick: () => app.go(S.b, S.c, prev) }, '← Sentence before') : null, next ? h('button.btn.plain', { onclick: () => app.go(S.b, S.c, next) }, 'Next sentence →') : null) : null,
      empty(`The English follows the ${S.b < 40 ? 'Hebrew' : 'Greek'} word for word and in its order. A line that is set in depends on the line above it. A name in brackets is who a word points to.`),
      app.source({ text: `Grammar and word-for-word English: MACULA ${S.b < 40 ? 'Hebrew, with the syntax of the Groves Center' : 'Greek, on Nestle’s text of 1904'}, © Biblica (CC BY 4.0). Scholars sometimes divide a sentence in other ways.`, ai: 'What each connecting word does was written by Claude, an AI.' })];
  };
  app.openSentence = () => { G.whole = false; app.show('sentence'); again(); };
}
