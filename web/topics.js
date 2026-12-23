// Topics: the reader's own collections of verses, and everything they have highlighted, by color.
import { TAP } from './phone.js';

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6), IDEAS = ['Grace', 'Prayer', 'Faith', 'Hope', 'Promises', 'Wisdom', 'Forgiveness', 'The Holy Spirit'];
const COLORS = ['gold', 'green', 'blue', 'rose', 'violet'];

export default function topics(app) {
  const { h, $, S, T, api, empty, iconBtn, VIEWS } = app;
  let tab = 'notes', open = '', color = '';
  const here = () => ({ a: T.vid(S.b, S.c, S.v), z: T.vid(S.b, S.c, S.end || S.v), t: Date.now() });
  const has = (t, i) => t.items.findIndex(x => x.a === i.a && x.z === i.z);
  const saved = () => { app.save('topics'); app.refresh('notes'); };
  const toggle = (t, i) => { const k = has(t, i); if (k >= 0) t.items.splice(k, 1); else t.items.push(i); saved(); };
  /** Puts the chosen verses in one or more topics. */
  app.openTopic = id => { tab = 'topics'; open = id; app.show('notes'); app.refresh('notes'); };
  app.topicDialog = () => {
    const i = here(), name = T.refName({ b: S.b, c: S.c, v: S.v, end: S.end }), list = h('div.row', { style: 'margin:14px 0' }), field = h('input.field', { placeholder: 'New topic', 'aria-label': 'New topic' });
    const add = n => { n = n.trim(); if (!n) return; let t = S.topics.find(t => t.name.toLowerCase() === n.toLowerCase()); if (!t) S.topics.push(t = { id: uid(), name: n, about: '', items: [] }); if (has(t, i) < 0) toggle(t, i); field.value = ''; draw(); };
    const draw = () => list.replaceChildren(...[...S.topics].sort((a, b) => a.name.localeCompare(b.name)).map(t => h('button.chip', { 'aria-pressed': String(has(t, i) >= 0), onclick: () => { toggle(t, i); draw(); } }, t.name)), ...IDEAS.filter(n => S.topics.length < 6 && !S.topics.some(t => t.name.toLowerCase() === n.toLowerCase())).map(n => h('button.chip.idea', { title: 'Make this topic', onclick: () => add(n) }, '+ ' + n)));
    draw(); app.dialog(`Topics for ${name}`, h('p', 'Choose the topics this passage belongs to. You can find them again under Notes.'), list, h('form.row', { style: 'flex-wrap:nowrap', onsubmit: e => { e.preventDefault(); add(field.value); } }, field, h('button.btn', 'Add'))); field.focus();
  };
  /** Verse rows whose text is loaded a page at a time. */
  function rows(items, extra) {
    const box = h('div.hits'), more = h('button.btn.plain', 'Show more'); let n = 0;
    const next = async () => {
      const part = items.slice(n, n += 25); more.hidden = n >= items.length; if (!part.length) return;
      const got = await api(`/api/verses?v=${app.quoted()}&ids=${part.map(i => i.z > i.a ? `${i.a}-${i.z}` : i.a)}`);
      box.append(...part.map((i, k) => { const e = app.hit({ id: i.a, text: got[k]?.text || '' }); $('strong', e).textContent = T.refName(i.a, i.z > i.a ? i.z : 0); return extra ? h('div.withbtn', e, extra(i)) : e; }));
    };
    more.onclick = next; next(); return h('div', box, h('p', { style: 'margin-top:12px' }, more));
  }
  const send = (items, title) => h('button.chip', { disabled: !items.length, onclick: () => { app.addBlock({ t: 'heading', text: title }); for (const i of items) app.addBlock({ t: 'verse', a: i.a, z: i.z, ver: S.shown }); app.toast(`Added ${items.length} passages to the study`); } }, 'Add all to study');

  const notes = VIEWS.notes;
  VIEWS.notes = async p => {
    const seg = h('div.seg.fill', [['notes', 'Notes'], ['topics', 'Topics'], ['colors', 'Highlights']].map(([k, n]) => h('button', { 'aria-pressed': String(tab === k), onclick: () => { tab = k; open = ''; app.refresh('notes'); } }, n)));
    if (tab === 'topics') return [seg, ...topicView()];
    if (tab === 'colors') return [seg, ...colorView()];
    const i = here(), mine = S.topics.filter(t => t.items.some(x => x.a <= i.a && x.z >= i.a)), out = await notes(p), note = () => S.notes.find(n => n.ref === i.a);
    out.splice(1, 0, h('div.row', mine.map(t => h('button.chip', { onclick: () => { tab = 'topics'; open = t.id; app.refresh('notes'); } }, t.name)), S.v ? h('button.chip', { onclick: app.topicDialog }, mine.length ? 'Change topics' : 'Add a topic') : null, app.addButton(() => ({ t: 'note', ref: i.a, text: note()?.text || '' }))));
    return [seg, ...out];
  };
  function topicView() {
    const t = S.topics.find(t => t.id === open);
    if (!t) return [S.topics.length ? h('div.found', [...S.topics].sort((a, b) => a.name.localeCompare(b.name)).map(t => h('button.found-row', { onclick: () => { open = t.id; app.refresh('notes'); } }, h('b', { style: 'flex:1' }, t.name), h('span.quiet', `${t.items.length} ${t.items.length === 1 ? 'passage' : 'passages'}`)))) : empty(`A topic gathers passages on one theme, such as grace or prayer. ${TAP()} a verse number in the text, then choose Topic.`)];
    const name = h('input.field.titlefield', { value: t.name, 'aria-label': 'Topic name', oninput: () => { if (name.value.trim()) { t.name = name.value.trim(); app.save('topics'); } } }), about = h('textarea.field', { value: t.about || '', rows: 3, placeholder: 'What do these passages say together?', 'aria-label': 'About this topic', oninput: () => { t.about = about.value; app.save('topics'); } });
    const items = [...t.items].sort((a, b) => a.a - b.a);
    return [h('button.link', { onclick: () => { open = ''; app.refresh('notes'); } }, '← All topics'), name, about, h('div.row', send(items, t.name), h('button.chip', { onclick: () => { const i = S.topics.indexOf(t); S.topics.splice(i, 1); open = ''; saved(); app.undo(`Deleted “${t.name}”`, () => { S.topics.splice(i, 0, t); saved(); }); } }, 'Delete topic')),
      items.length ? rows(items, i => iconBtn('close', 'Take out of this topic', () => toggle(t, i))) : empty('No passages yet.')];
  }
  function colorView() {
    const all = Object.entries(S.marks).map(([k, c]) => [+k, c]).sort((a, b) => a[0] - b[0]), names = S.set.colors ||= {}, items = [];
    if (!all.length) return [empty(`${TAP()} a verse number in the text, then choose a color to highlight it.`)];
    if (!color || !all.some(x => x[1] === color)) color = all[0][1];
    for (const [v, c] of all) if (c === color) { const l = items.at(-1); if (l && l.z === v - 1) l.z = v; else items.push({ a: v, z: v }); }
    const field = h('input.field', { value: names[color] || '', placeholder: 'Name this color, such as Promises', 'aria-label': 'Name of this color', oninput: () => { names[color] = field.value.trim(); app.saveSet(); } });
    return [h('div.row', COLORS.filter(c => all.some(x => x[1] === c)).map(c => h('button.chip.color', { 'aria-pressed': String(c === color), onclick: () => { color = c; app.refresh('notes'); } }, h('i', { style: `background:var(--h-${c})` }), `${names[c] || c.replace(/^./, x => x.toUpperCase())} (${all.filter(x => x[1] === c).length})`))), field, h('div.row', send(items, names[color] || 'Highlighted verses')), rows(items)];
  }
}
