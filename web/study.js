// The study builder: verses, word studies, notes and quotations gathered into a lesson or sermon, then printed or sent to Word.
// Verses are kept as references only. Their text is fetched when it is shown, which the ESV's terms require.

import { HERE } from './phone.js';
import { simpleText } from './notecore.js';
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const START = {
  blank: ['Blank page', []],
  sermon: ['Sermon', ['The passage', 'Main point', 'Introduction', 'First point', 'Second point', 'Third point', 'Application', 'Conclusion']],
  lesson: ['Lesson', ['The passage', 'Aim of the lesson', 'Background', 'What the text says', 'What it means', 'Questions to discuss', 'Something to do this week']],
  word: ['Word study', ['The word', 'What it meant at the time', 'Where it is used', 'What this shows']],
};
const ESV_LONG = 'Scripture quotations marked (ESV) are from the ESV® Bible (The Holy Bible, English Standard Version®), © 2001 by Crossway, a publishing ministry of Good News Publishers. Used by permission. All rights reserved. The ESV text may not be quoted in any publication made available to the public by a Creative Commons license. The ESV may not be translated into any other language.';

export default function study(app) {
  const { h, $, S, T, api, empty, icon, iconBtn, toast, orig, VIEWS } = app;
  const current = () => S.studies.find(s => s.id === S.set.study) || S.studies[0];
  const touch = s => { s.updated = Date.now(); app.save('studies'); app.paintTags(); };
  let after = null; // the block that new parts follow
  /** Adds parts after the chosen block, or at the end, and moves on to the last one added. */
  const insert = (s, ...blocks) => { const i = s.blocks.indexOf(after); s.blocks.splice(i < 0 ? s.blocks.length : i + 1, 0, ...blocks); if (i >= 0) after = blocks.at(-1); touch(s); return s.blocks.indexOf(blocks[0]); };
  const create = (title, kind = 'blank') => { const s = { id: uid(), title, kind, updated: Date.now(), blocks: START[kind][1].flatMap(text => [{ t: 'heading', text }, { t: 'text', text: '' }]) }; S.studies.unshift(s); after = s.blocks[0] || null; S.set.study = s.id; app.saveSet(); app.save('studies'); return s; };
  /** Makes a study for a sermon, with its passage under the first heading. */
  app.newStudy = (title, kind, first) => { const s = create(title, kind); if (first) { s.blocks.splice(1, 0, first); after = first; touch(s); } return s; };
  /** Puts a block in the open study, and makes a study first when there is none. */
  app.addBlock = block => { if (block.t === 'note') block = { ...block, text: simpleText(block.text), plain: 1 }; const s = current() || create('My first study'); insert(s, block); toast(`Added to “${s.title}”`); app.refresh('study'); };
  app.addButton = (make, title = 'Add this to the study you have open') => h('button.chip', { title, onmousedown: e => e.preventDefault(), onclick: () => app.addBlock(make()) }, 'Add to study');
  app.openStudy = id => { if (id !== S.set.study) after = null; S.set.study = id; app.saveSet(); app.show('study'); app.refresh('study'); };

  // ---------- the text of verses
  /** The verses of one ESV chapter as plain text, from the publisher's HTML. */
  function plainESV(html) {
    const d = new DOMParser().parseFromString(html, 'text/html'), out = {}; let v = 0;
    for (const x of d.querySelectorAll('.footnotes,sup,h2,h3,h4,small,.copyright,.mp3link,script,style')) x.remove();
    const walk = n => {
      if (n.nodeType === 3) { if (v) out[v] = (out[v] || '') + n.data; return; }
      if (n.nodeType !== 1) return;
      if (n.classList.contains('verse-num') || n.classList.contains('chapter-num')) { const id = (n.id || '').match(/v\d{5}(\d{3})/), m = n.textContent.match(/(\d+)\D*$/); v = id ? +id[1] : n.classList.contains('chapter-num') ? 1 : m ? +m[1] : v; return; }
      if (/^(P|BR|TR|DIV)$/.test(n.tagName) || n.classList.contains('line')) out[v] &&= out[v] + ' ';
      for (const k of n.childNodes) walk(k);
    };
    walk(d.body); for (const k in out) out[k] = out[k].replace(/\s+/g, ' ').trim(); return out;
  }
  /** The text of a passage, with small verse numbers when it is longer than a verse: [[verse, text], ...]. */
  app.passage = async (a, z, ver) => {
    const p = T.unvid(a), last = z || a;
    if (ver === 'ESV') { const { html } = await api(`/api/esv/${p.b}/${p.c}`), t = plainESV(html); return Object.entries(t).map(([v, x]) => [T.vid(p.b, p.c, +v), x]).filter(([v]) => v >= a && v <= last); }
    const ids = []; for (let v = a; v <= last; v++) ids.push(v);
    return (await api(`/api/verses?v=${ver}&ids=${ids}`)).filter(x => x.text).map(x => [x.id, x.text]);
  };
  const refOf = b => T.refName(b.a, b.z && b.z !== b.a ? b.z : 0);
  app.verseBlock = () => ({ t: 'verse', a: T.vid(S.b, S.c, S.v), z: T.vid(S.b, S.c, S.end || S.v), ver: S.shown });
  /** What Crossway allows in one work: up to 500 verses, and less than half of any one book. */
  function tooMuch(s) {
    const by = new Map(), set = new Set(); for (const b of s.blocks) if ((b.t === 'verse' || b.t === 'diagram') && b.ver === 'ESV') for (let v = b.a; v <= b.z; v++) set.add(v);
    for (const v of set) { const k = T.unvid(v).b; by.set(k, (by.get(k) || 0) + 1); }
    if (set.size > 500) return `This study quotes ${set.size} ESV verses. The publisher allows 500 without written permission.`;
    for (const [b, n] of by) if (n * 2 > S.books[b - 1].v.reduce((x, y) => x + y)) return `This study quotes more than half of ${S.books[b - 1].name} from the ESV. The publisher allows up to half of a book without written permission.`;
    return '';
  }

  // ---------- the editor
  VIEWS.study = () => {
    const s = current();
    if (!s) return [h('div', h('h3.gloss', 'Study builder'), h('p', { style: 'margin-top:8px' }, 'Collect verses, word studies, commentary and your own notes in one place, then print them or open them in Word.')), h('div.sub', 'Start with'), starts(), empty('Or choose “Add to study” anywhere in Lantern.')];
    const which = h('select.field', { 'aria-label': 'Choose a study', onchange: () => which.value === '+' ? newDialog() : app.openStudy(which.value) }, S.studies.map(x => h('option', { value: x.id, selected: x === s }, x.title || 'Untitled')), h('option', { value: '+' }, 'New study…'));
    const title = h('input.field.titlefield', { value: s.title, 'aria-label': 'Title', placeholder: 'Title', oninput: () => { s.title = title.value; touch(s); which.selectedOptions[0].textContent = s.title || 'Untitled'; } });
    const list = h('div.blocks'), draw = focus => { list.replaceChildren(...s.blocks.map((b, i) => blockView(s, b, i, draw)), s.blocks.length ? '' : empty('Nothing here yet. Add a part below, or choose “Add to study” beside a verse, word, note or commentary.')); if (focus !== undefined) $('textarea,input', list.children[focus])?.focus(); };
    draw(); const put = b => draw(insert(s, b));
    const ref = h('input.field', { placeholder: 'John 3:16-18', 'aria-label': 'Passage to add' });
    const addVerse = e => { e.preventDefault(); const r = T.parseRef(ref.value); if (!r) return toast('Type a passage such as John 3:16-18.'); const n = S.books[r.b - 1].v[r.c - 1]; put({ t: 'verse', a: T.vid(r.b, r.c, r.v || 1), z: T.vid(r.b, r.c, r.v ? r.end || r.v : n), ver: S.shown }); ref.value = ''; };
    return [h('div.row', { style: 'flex-wrap:nowrap' }, which, h('button.btn', { onclick: () => output(s, 'print') }, 'Print'), h('button.btn', { onclick: () => output(s, 'word') }, 'Word'), h('button.btn', { onclick: () => app.preach(s) }, 'Preach')), title, h('div.row', app.tagButton({ k: 'study', id: s.id }, `“${s.title || 'Untitled'}”`)), app.taggedIn({ k: 'study', id: s.id }), list,
      h('div', h('div.sub', 'Add a part'), h('p.quiet', { style: 'margin-bottom:8px' }, 'New parts go after the one you chose last, which has a gold edge.'), h('div.row', h('button.chip', { onclick: () => put({ t: 'heading', text: '' }) }, 'Heading'), h('button.chip', { onclick: () => put({ t: 'text', text: '' }) }, 'Text'), S.v ? h('button.chip', { onclick: () => put(app.verseBlock()) }, T.refName({ b: S.b, c: S.c, v: S.v, end: S.end })) : null, h('button.chip', { onclick: () => noteDialog(put) }, 'One of my notes')), h('form.row', { style: 'flex-wrap:nowrap;margin-top:10px', onsubmit: addVerse }, ref, h('button.btn.plain', 'Add passage'))),
      h('div.row', empty(`Saved on ${HERE()} as you type.`), h('button.link', { onclick: () => { const c = { ...structuredClone(s), id: uid(), title: s.title + ' (copy)', updated: Date.now() }; S.studies.unshift(c); app.save('studies'); app.openStudy(c.id); } }, 'Make a copy'), h('button.link', { onclick: () => { const i = S.studies.indexOf(s); S.studies.splice(i, 1); app.save('studies'); app.refresh('study'); undo(`Deleted “${s.title}”`, () => { S.studies.splice(i, 0, s); app.save('studies'); app.openStudy(s.id); }); } }, 'Delete this study'))];
  };
  const undo = app.undo = (msg, back) => { toast(msg); $('#toast').append(' ', h('button.link', { onclick: () => { back(); toast('Put back'); } }, 'Undo')); };
  const starts = after => h('div.row', Object.entries(START).map(([k, [n]]) => h('button.btn.plain', { onclick: () => { const s = create(k === 'blank' ? 'Untitled study' : `${n} on ${app.chapterName([S.b, S.c])}`, k); after?.(); app.openStudy(s.id); } }, n)));
  const newDialog = () => { app.refresh('study'); app.dialog('New study', h('p', 'A sermon, lesson or word study starts with headings you can change or delete.'), h('div', { style: 'margin-top:14px' }, starts(() => $('#dialog').close()))); };
  const noteDialog = put => app.dialog('Add one of my notes', S.notes.length ? h('div.hits', app.N.query({ sort: 'updated' }).slice(0, 200).map(n => h('button.hit', { onclick: () => { put({ t: 'note', ref: n.ref, title: app.noteTitle(n), text: app.N.simple(n), plain: 1 }); $('#dialog').close(); } }, h('strong', app.noteTitle(n)), app.N.snippet(n, 220)))) : empty('You have no notes yet. Write one in the Notes tab.'));

  const grow = (b, s, key, ph, rows = 2) => { const a = h('textarea.field', { value: b[key] || '', rows, placeholder: ph, 'aria-label': ph, oninput: () => { b[key] = a.value; touch(s); } }); return a; };
  const NAMES = { heading: 'Heading', text: 'Text', verse: 'Passage', word: 'Word', note: 'Note', quote: 'Commentary', guide: 'Guide', place: 'Place', person: 'Person', diagram: 'Diagram' };
  function blockView(s, b, i, draw) {
    const move = d => { s.blocks.splice(i, 1); s.blocks.splice(i + d, 0, b); touch(s); draw(); };
    const bodyOf = {
      heading: () => { const f = h('input.field', { value: b.text, placeholder: 'Heading', 'aria-label': 'Heading', style: 'font-weight:700', oninput: () => { b.text = f.value; touch(s); } }); return f; },
      text: () => grow(b, s, 'text', 'Write here'),
      verse: () => { const p = h('div.vtext', empty('Loading…')); fillVerse(p, b);
        const vs = app.versions().map(v => h('option', { value: v.id, selected: v.id === b.ver }, v.abbr)), sel = h('select.mini', { 'aria-label': 'Version', onchange: () => { b.ver = sel.value; touch(s); fillVerse(p, b); } }, vs); return [h('div.row', h('button.link', { onclick: () => { const r = T.unvid(b.a); app.go(r.b, r.c, r.v, b.z > b.a ? b.z % 1000 : 0); } }, refOf(b)), sel), p]; },
      word: () => [h('p', orig(b.lemma), ` ${b.tr}, “${b.gloss}”${b.ref ? `, in ${T.refName(b.ref)}` : ''}`), grow(b, s, 'text', 'About this word')],
      note: () => [h('p.quiet', b.title || T.refName(b.ref)), grow(b, s, 'text', 'Note')],
      quote: () => [h('p.quiet', b.source), grow(b, s, 'text', 'Quotation')],
      guide: () => [h('b', b.title), grow(b, s, 'text', 'Text'), b.list?.length ? h('ul', b.list.map(x => h('li', x))) : null],
      place: () => [h('b', b.name), grow(b, s, 'text', 'About this place')], person: () => [h('b', b.name), grow(b, s, 'text', 'About this person')],
      diagram: () => { const p = h('div.lines.still', empty('Loading…')); app.diagramLines(b).then(l => p.replaceChildren(...l.map(x => h(`div.dline${x.m ? '.main' : ''}`, { style: `--d:${x.d}` }, h('div.dtext', x.k ? h('span.dkind', x.k) : null, x.text, x.n ? h('span.dnote', x.n) : null)))), e => p.replaceChildren(h('span.bad', e.message))); return [h('p.quiet', `${refOf(b)} (${app.label(b.ver)})`), p]; },
    }[b.t];
    const el = h('section.block' + (b === after ? '.at' : ''), { 'data-t': b.t, onfocusin: () => mark(), onclick: () => mark() }, h('header', h('span', NAMES[b.t] || 'Part'), iconBtn('up', 'Move up', () => move(-1), { disabled: !i }), iconBtn('down', 'Move down', () => move(1), { disabled: i === s.blocks.length - 1 }), iconBtn('trash', 'Remove', () => { s.blocks.splice(i, 1); touch(s); draw(); undo('Removed', () => { s.blocks.splice(i, 0, b); touch(s); app.refresh('study'); }); })), bodyOf ? bodyOf() : null), mark = () => { if (!s.blocks.includes(b)) return; after = b; for (const x of el.parentNode?.children || []) x.classList.toggle('at', x === el); };
    return el;
  }
  const numbered = vs => vs.length > 1 ? vs.map(([v, t]) => [h('sup', v % 1000), t + ' ']) : vs.map(x => x[1]);
  async function fillVerse(p, b) { try { const vs = await app.passage(b.a, b.z, b.ver); p.replaceChildren(...(vs.length ? numbered(vs).flat() : [empty(`${app.label(b.ver)} does not include this passage.`)])); } catch (e) { p.replaceChildren(h('span.bad', e.message)); } }

  // ---------- paper and Word
  app.output = output;
  async function output(s, how) {
    const no = tooMuch(s); if (no) return app.dialog('Too much of the ESV', h('p', no), h('p', { style: 'margin-top:10px' }, 'Change some passages to another version, or ask Crossway for permission, and try again.'));
    toast('Preparing…'); const paras = [{ style: 'Title', runs: [{ t: s.title || 'Untitled' }] }], add = (style, ...runs) => paras.push({ style, runs: runs.filter(Boolean) }), lines = (style, text) => { for (const l of (text || '').split(/\n+/)) if (l.trim()) add(/^[-*•]\s/.test(l) ? 'Bullet' : style, { t: l.replace(/^[-*•]\s+/, '') }); }, used = new Set(), cited = new Set(), lang = t => /[\u0590-\u05ff]/.test(t) ? 'he' : 'grc'; let ai = false;
    try {
      for (const b of s.blocks) {
        if (b.t === 'heading') { if (b.text.trim()) add('Heading1', { t: b.text }); }
        else if (b.t === 'text') lines('', b.text);
        else if (b.t === 'verse') { const vs = await app.passage(b.a, b.z, b.ver); used.add(b.ver); add('Quote', ...(vs.length > 1 ? vs.flatMap(([v, t]) => [{ t: v % 1000 + ' ', soft: true }, { t: t + ' ' }]) : [{ t: (vs[0]?.[1] || '') + ' ' }]), { t: `${refOf(b)} (${app.label(b.ver)})`, b: true }); }
        else if (b.t === 'diagram') { used.add(b.ver); for (const l of await app.diagramLines(b)) { paras.push({ style: '', indent: l.d, runs: [l.k ? { t: l.k + ': ', i: true } : null, { t: l.text, b: !!l.m }, l.n ? { t: `  (${l.n})`, i: true } : null].filter(Boolean) }); } add('Small', { t: `${refOf(b)} (${app.label(b.ver)})` }); }
        else if (b.t === 'word') { add('Heading2', { t: b.lemma, lang: lang(b.lemma) }, { t: ` ${b.tr}, “${b.gloss}”` }); if (b.ref) add('Small', { t: `As used in ${T.refName(b.ref)}` }); lines('', b.text); ai ||= !!b.ai; }
        else if (b.t === 'note') { add('Heading2', { t: b.title || `Note on ${T.refName(b.ref)}` }); lines('', b.plain ? b.text : simpleText(b.text)); }
        else if (b.t === 'quote') { lines('Quote', b.text); add('Small', { t: b.source }); if (b.cite) cited.add(b.cite.replace(/, on [^,]*\.$/, '.').replace(/^“[^”]*” in /, '')); }
        else if (b.t === 'guide') { add('Heading2', { t: b.title }); lines('', b.text); for (const x of b.list || []) add('Bullet', { t: x }); ai ||= !b.own; }
        else { add('Heading2', { t: b.name || '' }); lines('', b.text); }
      }
    } catch (e) { return toast(e.message); }
    if (cited.size) { add('Heading2', { t: 'Works quoted' }); for (const c of [...cited].sort()) add('Small', { t: c }); }
    for (const v of used) { const m = app.versions().find(x => x.id === v); add('Small', { t: v === 'ESV' ? ESV_LONG : v === 'BSB' ? 'Scripture marked (BSB) is from the Berean Standard Bible, which is in the public domain.' : m?.own ? `Scripture marked (${m.abbr}) is from ${m.name}. ${m.license || 'Copyright belongs to its publisher.'}` : `Scripture marked (${m?.abbr || v}) is from the ${m?.name || v}, in the public domain.` }); }
    if (ai) add('Small', { t: 'Some background and word definitions were written by Claude, an AI, for the Lantern app.' });
    if (how === 'word') {
      try {
        const r = await fetch('/api/docx', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: s.title || 'Untitled', paras }) }); if (!r.ok) throw new Error('The Word file could not be made.');
        const a = h('a', { href: URL.createObjectURL(await r.blob()), download: (s.title || 'Untitled').replace(/[\\/:*?"<>|]+/g, ' ').trim() + '.docx' }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 9000); if (!S.ios) toast('Saved to your Downloads folder');
      } catch (e) { toast(e.message); }
      return;
    }
    const tag = { Title: 'h1', Heading1: 'h2', Heading2: 'h3', Quote: 'blockquote', Bullet: 'p.bullet', Small: 'p.fine' };
    $('#paper')?.remove(); document.body.append(h('div#paper'.replace('#paper', ''), { id: 'paper' }, paras.map(p => h(tag[p.style] || 'p', p.indent ? { style: `margin-left:${p.indent * 20}pt` } : null, p.runs.map(r => r.soft ? h('sup', r.t) : r.i ? h('i', r.t) : r.b ? h('b', r.t) : r.lang ? h('span', { lang: r.lang, dir: 'auto' }, r.t) : r.t)))));
    $('#toast').classList.remove('on'); const name = document.title; document.title = s.title || 'Study'; addEventListener('afterprint', () => { document.title = name; }, { once: true }); print();
  }
}
