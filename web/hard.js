// Hard passages: verses that seem to disagree with each other. John W. Haley's answer from 1875 comes first, in his own words,
// and then, where Christians or scholars see it another way, what others say (written by Claude and marked).
// hard.json lists the cases: {src, list: [{i, t: [one side, the other], k: kind, s: section, p: page, a: [[from, to], ...], b: [...]}]}.
// hard/N.json holds the texts of 40 cases: {i: {x: [paragraph, ...], o: [paragraph, ...]}}. tools/hard.py makes both.

const KIND = { d: 'What the Bible teaches', e: 'Right and wrong', h: 'History, places and numbers' }, PER = 40;

export default function hard(app) {
  const { h, S, T, data, empty, VIEWS } = app, W = { mode: 'here', kind: '', q: '', open: -1 }, again = () => app.refresh('hard');
  const load = () => data('hard.json'), text = async i => (await data(`hard/${Math.floor(i / PER)}.json`))?.[i];
  const on = (e, a, z) => [...e.a, ...e.b].some(r => r[0] <= z && r[1] >= a);
  const name = e => e.t.filter(Boolean).join(' / ');
  /** Names of the cases about a verse, for the Verse tab. */
  app.hardAt = async id => app.hides('hard') ? [] : ((await load())?.list || []).filter(e => on(e, id, id)).map(name);
  app.openHard = () => { Object.assign(W, { mode: 'here', open: -1 }); app.show('hard'); again(); };
  /** The cases about some verses, closed, for the guided study. */
  app.hardIn = async (a, z) => { const x = await load(); return (x?.list || []).filter(e => on(e, a, z)).map(e => card(x, e, false)); };

  const span = ([a, z]) => z > a ? Math.floor(a / 1000) === Math.floor(z / 1000) ? T.refName(a, z) : `${T.refName(a)}–${T.unvid(z).c}:${T.unvid(z).v}` : T.refName(a);
  const link = ([a, z]) => { const p = T.unvid(a), y = T.unvid(z); return h('button.link', { onclick: () => app.go(p.b, p.c, p.v, y.c === p.c && y.v > p.v ? y.v : 0) }, span([a, z])); };
  const cite = (x, e) => `${x.src.cite} (${x.src.year}), ${e.p}.`;

  /** The verses of one side, from the version being read when its text is on this device. */
  async function side(title, refs) {
    const show = refs.slice(0, 4), got = show.length ? await app.api(`/api/verses?v=${app.quoted()}&ids=${show.map(([a, z]) => Math.floor(a / 1000) === Math.floor(z / 1000) ? `${a}-${Math.min(z, a + 3)}` : a)}`) : [];
    return h('section', title ? h('h4', title) : null, show.map((r, i) => h('p', got[i]?.text || '', ' ', link(r))), refs.length > 4 ? h('p.quiet', 'Also ', refs.slice(4).flatMap((r, i) => [i ? ', ' : '', link(r)])) : null);
  }
  const paras = l => l.map(p => h('p', app.linkify(document.createTextNode(p))));
  function card(x, e, open) {
    const body = h('div.hardbody'), d = h('details.card.use', { open }, h('summary', h('b', e.t[0]), e.t[1] ? [' ', h('span.or', 'or'), ' ', h('b', e.t[1])] : null), body); let done = false;
    const fill = async () => {
      if (done) return; done = true; body.replaceChildren(empty('Loading…'));
      try {
        const t = await text(e.i) || { x: [] }, prose = h('div.prose', paras(t.x));
        body.replaceChildren(h('div.pair2', await side(e.t[0], e.a), e.b.length ? await side(e.t[1], e.b) : ''), h('div.answer', h('div.sub', 'The traditional answer'), prose, app.source({ text: `John W. Haley, 1875, ${e.p}`, cite: cite(x, e) })),
          ...t.o?.length ? [h('div.answer', h('div.sub', 'Where others see it differently'), h('div.prose', paras(t.o)), app.source({ ai: 'Claude wrote this from general knowledge. No scholar has checked it.' }))] : [],
          h('div.row', app.addButton(() => ({ t: 'quote', source: `John W. Haley on ${name(e)}`, cite: cite(x, e), text: picked(prose) || t.x.join('\n\n') }), 'Add to study. To add only a part, select it first')));
      } catch (err) { done = false; body.replaceChildren(h('p.bad', err.message)); }
    };
    d.addEventListener('toggle', () => { if (d.open) fill(); }); if (open) fill(); return d;
  }
  const picked = el => { const s = getSelection(); return s.rangeCount && !s.isCollapsed && el.contains(s.getRangeAt(0).commonAncestorContainer) ? s.toString().trim() : ''; };

  VIEWS.hard = async () => {
    const x = await load(); if (!x) return [h('h3.gloss', 'Hard passages'), empty('These texts are missing from this copy of Lantern. Install the latest version to get them.')];
    const seg = h('div.seg.fill', [['here', 'This chapter'], ['all', 'Whole Bible']].map(([k, n]) => h('button', { 'aria-pressed': String(W.mode === k), onclick: () => { W.mode = k; again(); } }, n)));
    const foot = [h('details', h('summary', 'About this book'), h('p', x.src.about)), app.source({ text: `${x.src.cite} (${x.src.year}). Public domain. The verses are shown from the ${app.label(app.quoted())}; Haley quoted the King James Version.` })];
    if (W.mode === 'here') {
      const c = T.vid(S.b, S.c, 0), v = S.v ? c + S.v : 0, l = x.list.filter(e => on(e, c, c + 999)), first = v ? l.filter(e => on(e, v, v)) : [], rest = l.filter(e => !first.includes(e));
      return [seg, h('h3.gloss', `Hard passages in ${app.chapterName([S.b, S.c])}`), first.length ? h('div.uses', h('div.sub', `On ${T.refName(v)}`), first.map(e => card(x, e, first.length === 1))) : null,
        rest.length ? h('div.uses', first.length ? h('div.sub', 'In the rest of the chapter') : null, rest.map(e => card(x, e, !first.length && rest.length === 1))) : first.length ? null : empty('Haley answers no question about this chapter. Whole Bible lists every one.'), ...foot];
    }
    const field = h('input.field', { value: W.q, placeholder: 'A word or a passage, such as Judas or Matthew 27', 'aria-label': 'Find a hard passage', oninput: () => { W.q = field.value; n = 30; draw(); } }), list = h('div.uses'), kinds = h('div.row'), more = h('button.btn.plain', { onclick: () => { n += 30; draw(); } }, 'Show more'); let n = 30;
    const draw = () => {
      kinds.replaceChildren(...[['', 'All'], ...Object.entries(KIND)].map(([k, t]) => h('button.chip', { 'aria-pressed': String(W.kind === k), onclick: () => { W.kind = k; n = 30; draw(); } }, `${t} (${x.list.filter(e => !k || e.k === k).length})`)));
      const q = W.q.trim().toLowerCase(), r = /\d/.test(q) ? T.parseRef(q) : null, a = r && T.vid(r.b, r.c, r.v || 0), z = r && (r.v ? T.vid(r.b, r.c, r.end || r.v) : a + 999);
      const got = x.list.filter(e => (!W.kind || e.k === W.kind) && (!q || (r ? on(e, a, z) : q.split(/\s+/).every(w => `${name(e)} ${e.s}`.toLowerCase().includes(w)))));
      let at = ''; list.replaceChildren(...got.slice(0, n).flatMap(e => { const head = e.s !== at && !q ? h('div.sub', at = e.s) : null; return [head, card(x, e, false)].filter(Boolean); }), ...got.length ? [] : [empty('Nothing fits. Try another word, or a passage.')]); more.hidden = n >= got.length;
    };
    draw(); return [seg, field, kinds, list, h('p', more), ...foot];
  };
}
