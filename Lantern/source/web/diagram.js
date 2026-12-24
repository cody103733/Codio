// Passage diagram: a passage broken into its main point and supporting points. Lines can be dragged, moved in and out, split and joined.
// Only the reference and word positions are kept, never the text, which the ESV's terms require.

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
export const KINDS = ['', 'Reason', 'Purpose', 'Result', 'Condition', 'Time', 'Comparison', 'Contrast', 'Concession', 'Conclusion', 'Description', 'Content', 'And', 'Or', 'Explanation', 'Means', 'Example', 'Question', 'Command', 'Promise'];
// [how a clause begins, its name, whether it can begin without a comma before it, whether it hangs on another clause]
const RULES = [
  [/^(so that|in order that|in order to|lest|that .{1,24}\b(may|might|would)\b)/i, 'Purpose', true, true],
  [/^(because|since)\b/i, 'Reason', true, true],
  [/^for (all|he|she|it|they|we|you|i|god|the|this|these|those|in|by|when|if|as|what|there|whoever|everyone|no|not|now|to|just|christ|even|whom?|since|although|unless|though|through|from|at|his|her|my|your|our|their|a|an|such|then|where|with|sin|is|do|does|did|nothing|one|none|many|scripture)\b/i, 'Reason', false, true],
  [/^(therefore|so then|so|consequently|thus|for this reason|this is why|then)\b/i, 'Conclusion', false, false],
  [/^(but|yet|however|instead|rather|nevertheless|on the contrary)\b/i, 'Contrast', false, false],
  [/^(if|unless|whoever|whether|provided)\b/i, 'Condition', true, true],
  [/^(when|whenever|while|until|before|after|as soon as|now that)\b/i, 'Time', false, true],
  [/^(although|though|even though|even if|despite)\b/i, 'Concession', true, true],
  [/^(just as|as|like|even as|in the same way)\b/i, 'Comparison', false, true],
  [/^((of|in|by|through|from|to|with|for|on) )?(who|whom|whose|which|where)\b/i, 'Description', false, true],
  [/^(that|saying|namely|how)\b/i, 'Content', false, true],
  [/^(by|through) \w+ing\b/i, 'Means', false, true],
  [/^(and|nor)\b/i, 'And', false, false], [/^or\b/i, 'Or', false, false],
];
/** A first diagram from the connecting words and punctuation. words: the passage as separate words. */
export function outline(words) {
  const ends = w => /[.!?][”’"')\]]*$/.test(w), stops = w => /[;:][”’"')\]]*$/.test(w), pause = w => /[,;:.!?—–)][”’"')\]]*$/.test(w);
  const rule = i => { const s = words.slice(i, i + 6).join(' ').replace(/^[“‘"'(\[]+/, ''); return RULES.find(r => r[0].test(s)); };
  const room = i => { let n = 1; while (i + n < words.length && !pause(words[i + n - 1])) n++; return n; };
  const lines = []; let base = 0, opened = false, first = true, depth = 0, kind = '';
  const cut = (i, d, k) => { if (lines.length) lines.at(-1).t = i; lines.push({ f: i, t: words.length, d, k }); depth = d; kind = k; };
  words.forEach((w, i) => {
    const before = words[i - 1], start = !i || ends(before), r = rule(i), long = i - (lines.at(-1)?.f ?? 0);
    if (start) {
      if (first && r?.[1] === 'And') { cut(i, 0, ''); base = 0; }
      else if (r?.[3]) { const reason = r[1] === 'Reason' && /^[“‘]?for\b/i.test(w); base = reason && lines.length ? 1 : 0; opened = !reason; cut(i, opened ? base + 1 : base, r[1]); first = false; return; }
      else { base = 0; cut(i, 0, r && r[1] !== 'And' ? r[1] : ''); }
      opened = false; first = false; return;
    }
    if (long < 3) return;
    const comma = pause(before), hard = stops(before);
    if (r && (comma || r[2]) && (r[3] ? hard || room(i) > 1 : comma && room(i) > 3)) {
      if (!r[3]) { const d = opened && r[1] === 'Conclusion' ? base : hard ? base : r[1] === 'Contrast' ? Math.max(base, depth - (kind === 'Description' ? 1 : 0)) : depth; if (d === base) opened = false; return cut(i, d, r[1]); }
      return cut(i, r[1] === kind ? depth : Math.min(4, depth + (opened && depth > base ? 0 : 1)), r[1]);
    }
    if (hard) { opened = false; return cut(i, base, ''); }
    if (opened && comma && room(i) > 1) { opened = false; cut(i, base, ''); }
  });
  const main = lines.find(l => l.d === 0 && l.k !== 'Contrast') || lines[0]; if (main) main.m = 1;
  return lines;
}
/** The number of lines that move together: a line and the deeper ones under it. */
export const family = (lines, i) => { let n = 1; while (lines[i + n] && lines[i + n].d > lines[i].d) n++; return n; };

export default function diagram(app) {
  const { h, $, $$, S, T, data, empty, icon, iconBtn, toast, VIEWS } = app;
  let sel = -1, splitting = false, full, past = [];
  const current = () => S.diagrams.find(d => d.id === S.set.diagram) || null;
  const refOf = d => { const a = T.unvid(d.a), z = T.unvid(d.z); return a.c === z.c ? T.refName(d.a, z.v > a.v ? z.v : 0) : `${T.refName(d.a)}–${z.c}:${z.v}`; };
  /** The words of a passage in one version, each with its verse. */
  async function wordsOf(d) {
    const out = []; for (let c = Math.floor(d.a / 1000); c <= Math.floor(d.z / 1000); c++) {
      const first = c * 1000 + 1, last = c * 1000 + S.books[Math.floor(c / 1000) - 1].v[c % 1000 - 1];
      for (const [id, t] of await app.passage(Math.max(d.a, first), Math.min(d.z, last), d.ver)) for (const w of t.split(/\s+/).filter(Boolean)) out.push({ w, v: id });
    }
    return out;
  }
  /** The lines of a diagram with their text, for printing and for a study. */
  app.diagramLines = async d => {
    const ws = await wordsOf(d); if (ws.length !== d.count) throw new Error(`The text of ${refOf(d)} (${app.label(d.ver)}) has changed since this diagram was made.`);
    let at = 0; return d.lines.map(l => { const part = ws.slice(l.f, l.t), v = part[0]?.v, show = v !== at || !at; at = part.at(-1)?.v; return { d: l.d, k: l.k, m: l.m, n: l.n, words: part, text: (show ? `${v % 1000} ` : '') + part.map((x, i) => (i && x.v !== part[i - 1].v ? `${x.v % 1000} ` : '') + x.w).join(' ') }; });
  };
  const keep = d => { d.updated = Date.now(); app.save('diagrams'); };
  const change = (d, f) => { past.push([d.id, structuredClone(d.lines)]); if (past.length > 60) past.shift(); f(d.lines); keep(d); again(); };
  const again = () => full?.isConnected && $('#dialog').open ? drawFull() : app.refresh('diagram');
  const drawFull = async () => { full.replaceChildren(...[await editor(current(), true)].flat(3).filter(Boolean)); };
  const fullView = async () => { full = h('div.full'); app.dialog(refOf(current()), full).classList.add('wide'); await drawFull(); };

  async function make(a, z, ver) {
    const d = { id: uid(), a, z, ver, updated: Date.now(), lines: [], count: 0 }, ws = await wordsOf(d);
    if (!ws.length) throw new Error(`${app.label(ver)} does not include this passage.`);
    if (ws.length > 900) throw new Error('This is too long for one diagram. Choose up to about 30 verses.');
    d.count = ws.length; d.lines = outline(ws.map(x => x.w)); S.diagrams.unshift(d); S.set.diagram = d.id; sel = -1; past = []; app.saveSet(); app.save('diagrams'); app.show('diagram'); again();
  }
  /** The section of the chapter that the open verse belongs to. */
  async function section() {
    const parts = (await data('guide.json').catch(() => null))?.[S.b]?.c?.[S.c]?.[1] || [], v = S.v || 1, p = S.end ? [S.v, S.end] : parts.find(x => x[0] <= v && x[1] >= v) || [v, Math.min(v + 7, S.books[S.b - 1].v[S.c - 1])];
    return [T.vid(S.b, S.c, p[0]), T.vid(S.b, S.c, p[1])];
  }
  async function newForm() {
    const [a, z] = await section(), ref = h('input.field', { value: T.refName(a, z > a ? z % 1000 : 0), 'aria-label': 'Passage' });
    const ver = h('select.field', { 'aria-label': 'Version' }, app.versions().map(m => h('option', { value: m.id, selected: m.id === S.shown }, m.abbr)));
    const go = async e => { e.preventDefault(); const r = T.parseRef(ref.value); if (!r) return toast('Type a passage such as Romans 8:1-11.'); const n = S.books[r.b - 1].v[r.c - 1]; try { await make(T.vid(r.b, r.c, r.v || 1), T.vid(r.b, r.c, r.v ? r.end || r.v : n), ver.value); } catch (x) { toast(x.message); } };
    return h('form.row.nowrap', { onsubmit: go }, ref, ver, h('button.btn', 'Make'));
  }

  // ---------- the editor
  async function editor(d, wide) {
    let lines; try { lines = await app.diagramLines(d); } catch (e) { return [h('p.bad', e.message), h('div.row', h('button.btn', { onclick: () => { const { a, z, ver } = d; S.diagrams.splice(S.diagrams.indexOf(d), 1); make(a, z, ver).catch(x => toast(x.message)); } }, 'Make it again'))]; }
    const L = d.lines, act = f => change(d, f), box = h('div.lines' + (splitting ? '.splitting' : ''));
    const shift = (i, by) => act(l => { const n = family(l, i), k = Math.max(-l[i].d, by); for (let j = i; j < i + n; j++) l[j].d = Math.min(8, l[j].d + k); });
    const move = (i, by) => act(l => { const n = family(l, i); if (by < 0) { let t = i - 1; while (t > 0 && l[t].d > l[i].d) t--; const g = l.splice(i, n); l.splice(t, 0, ...g); sel = t; } else { const m = family(l, i + n), g = l.splice(i, n); l.splice(i + m, 0, ...g); sel = i + m; } });
    const split = (i, k) => act(l => { const x = l[i], at = x.f + k; l.splice(i + 1, 0, { f: at, t: x.t, d: x.d, k: '' }); x.t = at; sel = i + 1; splitting = false; });
    const next = i => L[i - 1] && L[i - 1].t === L[i].f;
    const tools = i => { const l = L[i], kind = h('select.mini', { 'aria-label': 'What this line does', onchange: () => act(x => { x[i].k = kind.value; }) }, KINDS.map(k => h('option', { value: k, selected: k === l.k }, k || 'No label')));
      const note = h('input.field', { value: l.n || '', placeholder: 'A note on this line', 'aria-label': 'Note on this line', onchange: () => act(x => { if (note.value.trim()) x[i].n = note.value.trim(); else delete x[i].n; }) });
      return h('div.linetools', { onclick: e => e.stopPropagation() }, h('div.row', h('button.chip', { 'aria-pressed': String(!!l.m), onclick: () => act(x => { const on = !x[i].m; for (const y of x) delete y.m; if (on) x[i].m = 1; }) }, 'Main point'), kind,
        iconBtn('left', 'Move out', () => shift(i, -1), { disabled: !l.d }), iconBtn('right', 'Move in', () => shift(i, 1), { disabled: !i }), iconBtn('up', 'Move up', () => move(i, -1), { disabled: !i }), iconBtn('down', 'Move down', () => move(i, 1), { disabled: i + family(L, i) >= L.length }),
        l.t - l.f > 1 ? h('button.chip', { 'aria-pressed': String(splitting), onclick: () => { splitting = !splitting; again(); } }, 'Split') : null, next(i) ? h('button.chip', { onclick: () => act(x => { x[i - 1].t = x[i].t; x.splice(i, 1); sel = i - 1; }) }, 'Join with the line above') : null), splitting ? h('p.quiet', 'Choose the word that should start the new line.') : null, note); };
    lines.forEach((l, i) => {
      const words = l.words.map((w, k) => [w.v !== (k ? l.words[k - 1].v : lines[i - 1]?.words.at(-1)?.v) ? h('sup', w.v % 1000) : '', i === sel && splitting && k ? h('button.cutword', { onclick: e => { e.stopPropagation(); split(i, k); } }, w.w) : w.w, ' ']);
      const grab = h('span.grab', { title: 'Drag to move. Sideways changes the level', 'aria-hidden': 'true' }, '⠿'), row = h(`div.dline.d${Math.min(l.d, 8)}${l.m ? '.main' : ''}${i === sel ? '.sel' : ''}`, { style: `--d:${l.d}`, tabIndex: 0, onclick: () => { if (getSelection().toString()) return; sel = sel === i ? -1 : i; splitting = false; again(); }, onkeydown: e => { if (e.target !== row) return;
        const k = { ArrowLeft: () => L[i].d && shift(i, -1), ArrowRight: () => i && shift(i, 1), ArrowUp: () => i && move(i, -1), ArrowDown: () => i + family(L, i) < L.length && move(i, 1) }[e.key]; if (k && (e.ctrlKey || e.metaKey)) { e.preventDefault(); sel = i; k(); } else if (e.key === 'Enter') { e.preventDefault(); row.click(); } } },
        grab, h('div.dtext', l.m ? h('span.dkind.star', 'Main point') : null, l.k ? h('span.dkind', l.k) : null, h('span', words), l.n ? h('span.dnote', l.n) : null, i === sel ? tools(i) : null));
      grab.addEventListener('pointerdown', e => drag(e, d, i, box, grab)); box.append(row);
    });
    return [h('div.row', wide ? null : h('button.link', { onclick: () => { S.set.diagram = ''; sel = -1; app.saveSet(); again(); } }, '← All diagrams'), h('span', { style: 'flex:1' }), h('button.btn.plain', { disabled: !past.some(p => p[0] === d.id), onclick: () => { while (past.length) { const [id, l] = past.pop(); if (id === d.id) { d.lines = l; break; } } sel = -1; keep(d); again(); } }, 'Undo'), wide ? null : iconBtn('wide', 'Open in a large window', fullView)),
      wide ? null : h('h3.gloss', refOf(d), ' ', h('span.quiet', app.label(d.ver))), box,
      h('div.row', h('button.chip', { onclick: () => app.output({ title: refOf(d), blocks: [block(d)] }, 'print') }, 'Print'), h('button.chip', { onclick: () => app.output({ title: refOf(d), blocks: [block(d)] }, 'word') }, 'Word'), app.addButton(() => block(d)), h('button.chip', { onclick: () => act(l => l.splice(0, l.length, ...outline(ordered(lines)))) }, 'Start over'), h('button.chip', { onclick: () => { const i = S.diagrams.indexOf(d); S.diagrams.splice(i, 1); S.set.diagram = ''; app.saveSet(); app.save('diagrams'); if (wide) $('#dialog').close(); app.refresh('diagram'); app.undo(`Deleted the diagram of ${refOf(d)}`, () => { S.diagrams.splice(i, 0, d); S.set.diagram = d.id; app.save('diagrams'); app.refresh('diagram'); }); } }, 'Delete')),
      h('p.quiet', 'The first layout is worked out by rule from words such as “for”, “so that” and “but”, so check it against the passage. Drag the dots up or down to move a line, and sideways to change its level. Choose a line for more.')];
  }
  /** The words of the passage in their first order. */
  const ordered = lines => { const d = current(), out = []; d.lines.forEach((l, i) => lines[i].words.forEach((w, k) => { out[l.f + k] = w.w; })); return out; };
  const block = d => ({ t: 'diagram', a: d.a, z: d.z, ver: d.ver, count: d.count, lines: structuredClone(d.lines) });

  /** Moves a line, with the deeper ones under it, while a finger or the mouse holds its handle. */
  function drag(e, d, i, box, grab) {
    if (e.button) return; e.preventDefault(); grab.setPointerCapture(e.pointerId);
    const rows = $$('.dline', box), n = family(d.lines, i), x0 = e.clientX, y0 = e.clientY, step = 24, mark = h('div.dmark'); let to = i, deep = d.lines[i].d, moved = false;
    const at = m => {
      if (!moved && Math.hypot(m.clientX - x0, m.clientY - y0) < 6) return; if (!moved) { moved = true; for (let j = i; j < i + n; j++) rows[j].classList.add('lift'); }
      const r = rows.map(x => x.getBoundingClientRect()); to = r.findIndex(q => m.clientY < q.top + q.height / 2); if (to < 0) to = rows.length; if (to > i && to <= i + n) to = i;
      const above = to === i ? i - 1 : to - 1; deep = Math.max(0, Math.min(8, above < 0 ? 0 : d.lines[above].d + 1, d.lines[i].d + Math.round((m.clientX - x0) / step)));
      mark.style.setProperty('--d', deep); if (to === rows.length) box.append(mark); else box.insertBefore(mark, rows[to]);
      const s = box.closest('.body,.full'), q = s?.getBoundingClientRect(); if (q) s.scrollTop += m.clientY < q.top + 40 ? -12 : m.clientY > q.bottom - 40 ? 12 : 0;
    };
    const done = ok => { grab.onpointermove = grab.onpointerup = grab.onpointercancel = null; mark.remove(); for (const r of rows) r.classList.remove('lift'); if (!ok || !moved) return;
      change(d, l => { const by = deep - l[i].d, g = l.splice(i, n); for (const x of g) x.d = Math.max(0, Math.min(8, x.d + by)); const t = to > i ? to - n : to; l.splice(t, 0, ...g); sel = -1; }); };
    grab.onpointermove = at; grab.onpointerup = () => done(true); grab.onpointercancel = () => done(false);
  }

  VIEWS.diagram = async () => {
    const d = current(); if (d) return editor(d, false);
    return [h('div', h('h3.gloss', 'Passage diagram'), h('p', { style: 'margin-top:8px' }, 'See how a passage is built: its main point, and the reasons, purposes and descriptions that support it. Lantern makes a first layout, and you rearrange it.')), await newForm(),
      S.diagrams.length ? h('div', h('div.sub', 'Your diagrams'), S.diagrams.map(x => h('button.found-row', { onclick: () => { S.set.diagram = x.id; sel = -1; past = []; app.saveSet(); again(); } }, h('b', refOf(x)), h('span.quiet', `${app.label(x.ver)}, ${x.lines.length} lines`)))) : null,
      h('div', h('div.sub', 'Try one'), h('div.row', [['Romans 5:1-5', 45005001, 45005005], ['Ephesians 2:4-10', 49002004, 49002010], ['Psalm 1', 19001001, 19001006], ['Philippians 2:5-11', 50002005, 50002011]].map(([n, a, z]) => h('button.chip', { onclick: () => make(a, z, S.shown).catch(x => toast(x.message)) }, n))))];
  };
  app.newDiagram = async () => { const [a, z] = await section(); try { await make(a, z, S.shown); } catch (e) { toast(e.message); } };
}
