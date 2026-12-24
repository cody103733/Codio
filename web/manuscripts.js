// Where ancient copies differ: plain explanations of the notable places, and a plain list of the small ones.

// The editions named in the notes of STEPBible's Greek text.
const NEW = new Set(['NA28', 'NA27', 'SBL', 'Tyn', 'WH', 'Treg', 'Tregelles']), OLD = new Set(['TR', 'Byz']);
const SIZE = { 3: 'Major', 2: 'Notable', 1: 'Small' };

/** Reads a note such as "λαβὼν (t=labōn) having taken - G2983=V-2AAP-NSM in: TR+Byz ¦ ..." */
export function readVariant(note) {
  return note.split('¦').map(p => {
    const m = p.trim().match(/^(.*?)\s*\((?:\w+)=(.*?)\)\s*(.*?)\s*-\s*[GH]\d+\w*=\S*\s+in:\s*(.+)$/); if (!m) return null;
    const eds = m[4].split('+').map(x => x.replace(/»\d+/, '').trim());
    return { word: m[1], tr: m[2], gloss: m[3].replace(/[<>\[\]]/g, ''), later: eds.every(e => OLD.has(e)), eds };
  }).filter(Boolean);
}
const bare = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L} ]/gu, '');

export default function manuscripts(app) {
  const { h, S, T, data, empty, orig, VIEWS } = app;
  const M = { mode: 'here', size: 3 };
  let ready;
  const load = () => ready ||= data('manuscripts.json').then(l => (l || []).map(([a, z, title, size, [what, who, why, so]]) => ({ a, z, title, size, what, who, why, so }))).catch(e => { ready = null; throw e; });
  const ref = d => { const x = T.unvid(d.a), y = T.unvid(d.z); return x.c === y.c ? T.refName(d.a, y.v > x.v ? y.v : 0) : `${T.refName(d.a)}–${y.c}:${y.v}`; };
  const again = () => app.refresh('manuscripts');
  const card = (d, open) => h('details.card.use', { open }, h('summary', h('b', d.title), h('span.quiet', ` ${ref(d)}`), h(`span.size.s${d.size}`, SIZE[d.size])),
    h('p', d.what), h('h4', 'Which copies have what'), h('p', d.who), h('h4', 'Why it probably happened'), h('p', d.why), h('h4', 'What it changes'), h('p', d.so),
    h('div.row', h('button.chip', { onclick: () => { const p = T.unvid(d.a); app.go(p.b, p.c, p.v); } }, `Open ${T.refName(d.a)}`), app.addButton(() => ({ t: 'guide', title: `${ref(d)}: ${d.title}`, text: [d.what, d.who, d.why, d.so].join('\n') }))));
  /** Every small difference between the printed Greek texts in this chapter, in plain words. */
  function small(only) {
    const out = [];
    for (const [v, ws] of Object.entries(S.orig || {})) {
      if (only && +v !== only) continue;
      const lines = []; let extra = [];
      const flush = () => { const g = extra.map(w => w.g.replace(/[<>\[\]]|\(\d+\w\)/g, '')).join(' ').replace(/\s+/g, ' ').trim().replace(/[.,;]$/, ''); if (extra.length > 14) lines.push(h('li', `Later copies add a longer passage. Word for word: “${g}.”`)); else if (extra.length) lines.push(h('li', 'Later copies add ', orig(extra.map(w => w.t.replace(/[¶\[\]]/g, '')).join(' ').replace(/[.,·;]$/, '')), g ? `, “${g}.”` : '.')); extra = []; };
      for (const w of ws) {
        if (w.e === 1) { extra.push(w); continue; } flush();
        for (const r of w.v ? readVariant(w.v) : []) {
          const same = bare(r.word) === bare(w.t), g = w.g.replace(/[<>\[\]]/g, '').trim(), alike = bare(r.gloss) === bare(g);
          lines.push(h('li', orig(w.t.replace(/[¶.,·;]/g, '')), ` “${g}” is `, orig(r.word), same ? ' (another spelling)' : alike ? ' (the same meaning)' : ` “${r.gloss}”`, r.later ? ' in later copies.' : r.eds.every(e => NEW.has(e)) ? ' in some modern editions.' : ' in some other editions.'));
        }
      }
      flush(); if (lines.length) out.push([+v, lines]);
    }
    return out;
  }
  VIEWS.manuscripts = async () => {
    const all = await load(), a = (S.b * 1000 + S.c) * 1000;
    if (app.noai()) M.mode = 'here';
    const seg = app.noai() ? null : h('div.seg.fill', [['here', 'This chapter'], ['all', 'Whole Bible']].map(([k, n]) => h('button', { 'aria-pressed': String(M.mode === k), onclick: () => { M.mode = k; again(); } }, n)));
    const credit = app.source({ ai: 'The explanations were written by Claude from general knowledge of the evidence and have not been checked by a scholar.' });
    const about = h('details', h('summary', 'How to read this'), h('p', 'No original page of the Bible has survived. We have thousands of handwritten copies, and no two agree in every letter. Most differences are in spelling or word order. The older a copy is, and the more widely a wording is found, the more weight it has.'), h('ul.dated', [['Papyrus 45, 46, 66, 75 …', 'The oldest pieces of the New Testament, about AD 200 to 300'], ['Sinaiticus and Vaticanus', 'The oldest nearly complete Bibles in Greek, about AD 325 to 360'], ['Alexandrinus and Bezae', 'Fifth century. Bezae often goes its own way'], ['Later copies', 'Most of the Greek copies, from about the ninth century on. The King James Version follows their kind of text'], ['Traditional Hebrew', 'Kept by the Jewish scribes called Masoretes. The oldest complete copy is from about AD 1008'], ['Dead Sea Scrolls', 'Hebrew copies about a thousand years older, mostly in pieces'], ['The Greek Old Testament', 'Translated by Jews from about 250 BC on, sometimes from a different Hebrew text']].map(([n, t]) => h('li', h('b', n), h('span.quiet', t)))));
    if (M.mode === 'all') {
      const list = all.filter(d => d.size === M.size);
      return [seg, h('div.row', [3, 2, 1].map(s => h('button.chip', { 'aria-pressed': String(M.size === s), onclick: () => { M.size = s; again(); } }, `${SIZE[s]} (${all.filter(d => d.size === s).length})`))),
        [[1, 39, 'Old Testament'], [40, 66, 'New Testament']].map(([x, y, n]) => { const l = list.filter(d => d.a >= x * 1e6 && d.a < (y + 1) * 1e6); return l.length ? h('div.uses', h('div.sub', n), l.map(d => card(d, false))) : null; }), about, credit];
    }
    const v = T.vid(S.b, S.c, S.v || 0), list = all.filter(d => d.a <= a + 999 && d.z >= a), first = list.find(d => S.v && d.a <= v && d.z >= v), rest = S.b > 39 ? small() : [];
    return [seg, h('h3.gloss', `Where copies of ${app.chapterName([S.b, S.c])} differ`), list.length ? h('div.uses', list.map(d => card(d, d === first || list.length === 1))) : empty(app.noai() ? 'Explanations of the larger differences are hidden, because an AI wrote them. Settings shows them again.' : 'No difference in this chapter is large enough to need an explanation.'),
      rest.length ? h('details', { open: !list.length && rest.length < 6 }, h('summary', `Small differences in ${rest.length} ${rest.length === 1 ? 'verse' : 'verses'}`), h('div.smalls', rest.map(([n, l]) => h('div', h('button.link', { onclick: () => app.go(S.b, S.c, n) }, T.refName({ b: S.b, c: S.c, v: n })), h('ul', l))), h('p.quiet', 'Worked out from the notes in STEPBible’s Greek text, which compares the printed Greek New Testaments. “Later copies” means the text behind the King James Version.'))) : S.b < 40 ? empty('Small differences are listed for the New Testament only.') : null, app.noai() ? null : about, credit];
  };
  app.differAt = async id => (await load()).filter(d => d.a <= id && d.z >= id);
  app.openDiffer = () => { M.mode = 'here'; app.show('manuscripts'); again(); };
}
