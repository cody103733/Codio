import * as T from './text.js';
import { explain, grammar, describe, contextSense, century } from './explain.js';
import backup from './backup.js';
import lexicon from './lexicon.js';
import guide from './guide.js';
import atlas from './atlas.js';
import notecore from './notecore.js';
import study from './study.js';
import notebook from './notebook.js';
import topics from './topics.js';
import plans from './plans.js';
import find from './find.js';
import speakers from './speakers.js';
import quotes from './quotes.js';
import diagram from './diagram.js';
import manuscripts from './manuscripts.js';
import gospels from './gospels.js';
import subjects from './subjects.js';
import senses from './senses.js';
import charts from './charts.js';
import books from './books.js';
import sermons from './sermons.js';
import preach from './preach.js';
import courses from './courses.js';
import say from './say.js';
import meaning from './meaning.js';
import fathers from './fathers.js';
import confessions from './confessions.js';
import spurgeon from './spurgeon.js';
import packs from './packs.js';
import sources from './sources.js';
import sentence from './sentence.js';
import ancient from './ancient.js';
import home from './home.js';
import notespace from './notespace.js';
import listen from './listen.js';
import phone, { HERE, TAP, native, narrow, two } from './phone.js';

const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
/** h('p.quiet', {onclick}, 'text', node) builds an element; strings are always set as text. */
function h(spec, ...kids) {
  const [tag, ...cls] = spec.split('.');
  const e = document.createElement(tag || 'div');
  if (cls.length) e.className = cls.join(' ');
  for (const k of kids.flat(3)) {
    if (k === null || k === undefined || k === false) continue;
    if (k instanceof Node) e.append(k);
    else if (typeof k === 'object') for (const [a, v] of Object.entries(k)) {
      if (v === undefined || v === null || v === false) continue;
      if (a.startsWith('on')) e.addEventListener(a.slice(2), v);
      else if (a === 'style') e.style.cssText = v;
      else if (a in e && a !== 'list') e[a] = v;
      else e.setAttribute(a, v);
    }
    else e.append(String(k));
  }
  return e;
}
const icon = n => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), u = document.createElementNS('http://www.w3.org/2000/svg', 'use'); u.setAttribute('href', '#i-' + n); s.append(u); return s; };
const iconBtn = (n, title, onclick, extra = {}) => h('button.icon', { title, 'aria-label': title, onclick, ...extra }, icon(n));

// ---------- talking to the program
async function api(path, opt) {
  let r;
  for (let n = 0; !r; n++) try { r = await fetch(path, opt); } catch { if (S.ios && n < 5) await new Promise(ok => setTimeout(ok, 300)); else throw Object.assign(new Error(S.ios ? 'Lantern did not answer. Close the app and open it again.' : 'Lantern is no longer running. Close this window and open Lantern again.'), { code: 'gone' }); }
  const b = await r.json().catch(() => null);
  if (!r.ok) throw Object.assign(new Error(b?.error || 'Something went wrong.'), { code: b?.code });
  return b;
}
const cache = new Map();
function data(path) {
  if (!cache.has(path)) {
    if (cache.size > 240) cache.delete(cache.keys().next().value);
    const p = api('/data/' + path); p.catch(() => cache.delete(path)); cache.set(path, p);
  }
  return cache.get(path);
}
const shard = s => s[0] + Math.floor(+s.slice(1) / 100);
const plainStrong = s => s.replace(/^([HG])0*(\d+).*/, '$1$2');

const S = { b: 43, c: 3, v: 0, end: 0, words: [], word: null, set: {}, marks: {}, notes: [], trash: [], folders: [], topics: [], studies: [], plans: [], memory: [], diagrams: [], shelf: [], sermons: [], stories: [], courses: {}, past: [], future: [], footnotes: {} };
const DEFAULTS = { version: 'ESV', theme: '', size: 20, csize: 16, red: false, shown: ['openstudy', 'mhcc', 'jfb', 'calvincommentaries', 'rwp'], tabs: ['word', 'comment'], split: null, a: 420, bw: 410 };
/** What is kept on this computer, by name. */
const KEPT = { settings: () => ({ ...S.set, place: [S.b, S.c, S.v] }), notes: () => [...S.notes, ...S.trash], folders: () => S.folders, marks: () => S.marks, topics: () => S.topics, studies: () => S.studies, plans: () => S.plans, memory: () => S.memory, diagrams: () => S.diagrams, shelf: () => S.shelf, sermons: () => S.sermons, stories: () => S.stories, courses: () => S.courses };
const saving = {};
function save(key) {
  if (key === 'notes') app.N.reset(); // someone changed the whole list; single notes go through saveNotes
  clearTimeout(saving[key]?.t);
  const run = async () => {
    clearTimeout(saving[key]?.t); delete saving[key];
    try { await api('/api/state/' + key, { method: 'PUT', body: JSON.stringify(KEPT[key]()) }); }
    catch (e) { toast('Not saved. ' + e.message); }
  };
  saving[key] = { run, t: setTimeout(run, 350) };
}
const saveSet = () => save('settings'), saveNow = () => { app.flushNotes?.(); return Promise.all([...Object.values(saving).map(x => x.run()), sendNotes()]); };
const dropSaves = () => { for (const k of Object.keys(saving)) { clearTimeout(saving[k].t); delete saving[k]; } clearTimeout(notesT); unsaved.clear(); sent.clear(); };

/** Notes that still have to reach the disk: id to the note, or to null when it is gone for good. Only these are sent, never the whole list. */
const unsaved = new Map(); let notesT = 0, sending = null, sent = new Map(), failed = 0;
function saveNotes(changed = [], gone = []) {
  for (const id of gone) unsaved.set(id, null); for (const n of changed) unsaved.set(n.id, n);
  if (unsaved.size) { clearTimeout(notesT); notesT = setTimeout(sendNotes, 300); }
}
/** Cuts [id, note or null] pairs into requests of about max bytes. */
function noteBodies(entries, max) {
  const out = [], enc = new TextEncoder(); let put = [], del = [], size = 0;
  const close = () => { if (put.length || del.length) out.push({ body: `{"put":[${put}],"del":${JSON.stringify(del)}}`, size }); put = []; del = []; size = 0; };
  for (const [id, n] of entries) { const s = JSON.stringify(n || id), l = (max > 1e6 ? s.length : enc.encode(s).length) + 1; if (size && size + l > max) close(); if (n) put.push(s); else del.push(id); size += l; }
  close(); return out;
}
/** Sends what is unsaved, one request at a time. What fails stays unsaved and is tried again. */
function sendNotes() {
  clearTimeout(notesT); if (sending) return sending.then(() => failed ? null : sendNotes()); if (!unsaved.size) return Promise.resolve();
  sent = new Map(unsaved); unsaved.clear();
  return sending = (async () => {
    try {
      await null; const all = [...sent]; for (let i = 0; i < all.length; i += 500) { const part = all.slice(i, i + 500); for (const { body } of noteBodies(part, 4e6)) await api('/api/notes', { method: 'PUT', body }); for (const [id] of part) sent.delete(id); }
      if (failed) toast('Your notes are saved again.'); failed = 0;
    } catch (e) {
      for (const [id, n] of sent) if (!unsaved.has(id)) unsaved.set(id, n); // a newer change wins
      if (failed++ % 5 === 0) toast('Not saved. ' + e.message);
      clearTimeout(notesT); notesT = setTimeout(sendNotes, Math.min(30000, 1000 * 2 ** failed));
    } finally { sent = new Map(); sending = null; }
  })();
}
addEventListener('pagehide', () => { app.flushNotes?.(); for (const k of Object.keys(saving)) fetch('/api/state/' + k, { method: 'PUT', body: JSON.stringify(KEPT[k]()), keepalive: true }).catch(() => {});
  let room = 60000; // a closing page may send 64 KB for certain; the rest goes as an ordinary request
  for (const { body, size } of noteBodies([...sent, ...unsaved], 50000)) { const keepalive = size < room; if (keepalive) room -= size + 40; fetch('/api/notes', { method: 'PUT', body, keepalive }).catch(() => {}); }
});
addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') { app.flushNotes?.(); sendNotes(); } });

let toastT;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 3800); }

// ---------- works
const NICE = { openstudy: ['Open Study Notes', 'Tyndale’s study notes on the whole Bible, 2023, revised 2026'], silnotes: ['Open Translator’s Notes', 'Detailed help for translators from SIL, 2024: what each phrase means and how versions put it. 36 books'], biblica: ['Biblica Study Notes', 'Short summaries of each section by Biblica, 2023'], opendict: ['Open Bible Dictionary', 'Tyndale’s Bible dictionary and articles, 2023, revised 2026'], mhc: ['Matthew Henry, Complete', 'Verse-by-verse devotional exposition, 1706–1714'], mhcc: ['Matthew Henry, Concise', 'The same work, shortened'], jfb: ['Jamieson, Fausset & Brown', 'Compact critical notes on the whole Bible, 1871'], barnes: ['Albert Barnes', 'Detailed notes on the New Testament, 1832–1851'], calvincommentaries: ['John Calvin', 'Commentaries on most books, 1540–1565'], clarke: ['Adam Clarke', 'Scholarly notes from an early Methodist, 1810–1826'], wesley: ['John Wesley', 'Explanatory notes, 1755–1766'], geneva: ['Geneva Bible notes', 'Study notes of the Reformers, 1599'], scofield: ['Scofield Reference Notes', 'Dispensational study notes, 1917'], rwp: ['Robertson’s Word Pictures', 'Greek word notes on the New Testament. Free for non-commercial use'], pnt: ['The People’s New Testament', 'Plain notes by B. W. Johnson, 1891'], easton: ['Easton’s Bible Dictionary', '1897'], smith: ['Smith’s Bible Dictionary', '1863'], isbe: ['International Standard Bible Encyclopedia', '1915'], nave: ['Nave’s Topical Bible', 'Verses gathered by topic, 1896'], torrey: ['Torrey’s Topical Textbook', '1897'], hitchcock: ['Hitchcock’s Bible Names', 'Meanings of names, 1869'] };
const workName = m => m.user ? m.name : NICE[m.id]?.[0] || m.name;
// Bibles: the ESV comes from its publisher's server, four more are built in, and the reader can add others.
const BUILT_IN = [['ESV', 'English Standard Version'], ['BSB', 'Berean Standard Bible'], ['KJV', 'King James Version, 1769'], ['ASV', 'American Standard Version, 1901'], ['YLT', 'Young’s Literal Translation, 1898']].map(([id, name]) => ({ id, abbr: id, name }));
const added = () => S.lib.filter(m => m.kind === 'bible').map(m => ({ ...m, ...S.set.names?.[m.id], own: true }));
const bible = id => BUILT_IN.find(x => x.id === id) || added().find(x => x.id === id);
const label = id => bible(id)?.abbr || id;
/** An ESV the reader added can use the ESV's own word tags. */
const isESV = id => { const m = bible(id); return id === 'ESV' || !!m && (/^ESV/i.test(m.abbr) || /English Standard V/i.test(m.name)); };
/** The version for quoted verses: the one being read when its whole text is on this computer. */
const quoted = () => S.shown && S.shown !== 'ESV' ? S.shown : 'BSB';
const commentaries = () => S.lib.filter(m => m.kind === 'commentary');

// ---------- opening a passage
let turn = 0;
async function go(b, c, v = 0, end = 0, opt = {}) {
  const bk = S.books[b - 1];
  if (!bk) return;
  app.home(false);
  c = Math.min(Math.max(1, c), bk.ch);
  if (!opt.quiet && (b !== S.b || c !== S.c || v !== S.v)) { S.past.push([S.b, S.c, S.v]); if (S.past.length > 100) S.past.shift(); S.future = []; }
  const same = b === S.b && c === S.c && S.loaded === `${S.set.version}.${b}.${c}`;
  S.b = b; S.c = c; S.v = v; S.end = end;
  hideTip();
  if (!same) { S.word = null; await load(); } else markVerse();
  bar(); saveSet();
  if (v) jump(v, !opt.still); else if (!same) $('#reader').scrollTop = 0;
  refresh('verse'); if (!same) refresh('chapter');
}
function jump(v, flash) {
  const e = $(`.vn[data-v="${v}"]`);
  if (!e) return;
  e.scrollIntoView({ block: 'center' });
  if (flash) for (const w of S.words) if (w.v === v) { w.el.classList.remove('flash'); void w.el.offsetWidth; w.el.classList.add('flash'); }
}

async function load() {
  const t = ++turn, { b, c } = S, key = `${S.set.version}.${b}.${c}`;
  S.loaded = ''; S.footnotes = {};
  $('#text').setAttribute('aria-busy', 'true');
  let shown = S.set.version, err = null;
  try {
    const wantESV = shown === 'ESV';
    if (!bible(shown)) shown = S.set.version = 'BSB';
    const plain = shown === 'ESV' || shown === 'BSB' ? null : bible(shown).own ? api(`/api/bible/${shown}/${b}/${c}`) : data(`${shown}/${b}/${c}.json`);
    const [orig, tags, bsb, gloss, esv, text, english] = await Promise.all([data(`orig/${b}/${c}.json`), data(`tags/${b}/${c}.json`), data(`bsb/${b}/${c}.json`), data('gloss.json'),
      wantESV ? (S.hasKey ? api(`/api/esv/${b}/${c}`).catch(e => { err = e; return null; }) : null) : null, plain, plain && !isESV(shown) ? data('eng.json') : null]);
    if (t !== turn) return;
    if (wantESV && !esv) shown = 'BSB';
    Object.assign(S, { orig: orig || {}, tags: tags || {}, bsb: bsb || {}, gloss, words: [], shown });
    const out = $('#text');
    out.replaceChildren(h('h2.chapter-title', b === 19 ? `Psalm ${c}` : S.books[b - 1].ch > 1 ? `${S.books[b - 1].name} ${c}` : S.books[b - 1].name), text ? renderPlain(text) : shown === 'ESV' ? renderESV(esv.html) : renderBSB());
    out.append(h('nav.pages', prevOf() ? h('a.link', { href: '#', onclick: e => { e.preventDefault(); step(-1); } }, '← ' + chapterName(prevOf())) : h('span'), nextOf() ? h('a.link', { href: '#', onclick: e => { e.preventDefault(); step(1); } }, chapterName(nextOf()) + ' →') : null));
    if (isESV(shown)) linkESV(); else if (text) linkByMatching(english); else linkBSB();
    S.loaded = err ? '' : key;
    credit(); notice(err); bar(); paintMarks(); markVerse(); app.paintSpeakers();
  } catch (e) { if (t === turn) $('#text').replaceChildren(h('p.bad', e.message)); }
  finally { if (t === turn) $('#text').removeAttribute('aria-busy'); }
}
const prevOf = (b = S.b, c = S.c) => c > 1 ? [b, c - 1] : b > 1 ? [b - 1, S.books[b - 2].ch] : null;
const nextOf = (b = S.b, c = S.c) => c < S.books[b - 1].ch ? [b, c + 1] : b < 66 ? [b + 1, 1] : null;
const chapterName = ([b, c]) => S.books[b - 1].ch > 1 ? T.refName({ b, c, v: 0 }) : S.books[b - 1].name;
function step(d) { const p = d < 0 ? prevOf() : nextOf(); if (p) go(p[0], p[1]); }

/** Adds text to parent as clickable words. ctx keeps the current verse across nodes. */
function putWords(parent, text, ctx, extra) {
  text = text.replace(/\u00a0/g, ' ');
  if (ctx.last && ctx.glue && /^['’]\p{L}*/u.test(text)) { const m = text.match(/^['’]\p{L}*/u)[0]; ctx.last.el.append(m); ctx.last.w += m; text = text.slice(m.length); }
  let at = 0;
  for (const w of T.splitWords(text)) {
    const between = text.slice(at, w.start);
    if (between) parent.append(between);
    const el = h('span.w', { textContent: w.w });
    el.dataset.i = S.words.length;
    const rec = { v: ctx.v, w: w.w, num: w.num, el, joined: (at ? between : ctx.glue ? between : ' ') === '-', link: null, ...extra };
    S.words.push(rec); parent.append(el); ctx.last = rec; at = w.end;
  }
  if (at < text.length) parent.append(text.slice(at));
  if (text) ctx.glue = /[\p{L}]$/u.test(text);
}
const verseMark = (v, label) => h('span.vn', { role: 'button', tabIndex: 0, title: 'Select this verse', 'data-v': v }, label);

/** Rebuilds the ESV server's HTML from known parts only, so nothing unexpected reaches the page. */
function renderESV(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html'), out = document.createDocumentFragment(), ctx = { v: 0, glue: false, last: null }, bodies = [];
  for (const f of doc.querySelectorAll('.footnotes')) {
    for (const p of f.querySelectorAll('p')) {
      let cur = null;
      for (const n of p.childNodes) {
        if (n.nodeType === 1 && n.classList.contains('footnote')) { cur = { text: '', ref: '' }; bodies.push(cur); }
        else if (cur && n.nodeType === 1 && n.classList.contains('footnote-ref')) cur.ref = n.textContent.trim();
        else if (cur) cur.text += n.textContent;
      }
    }
    f.remove();
  }
  let fn = 0;
  const walk = (n, to) => {
    if (n.nodeType === 3) { if (n.data.trim() || to.childNodes.length) ctx.plain ? to.append(n.data.replace(/\u00a0/g, ' ')) : putWords(to, n.data, ctx); return; }
    if (n.nodeType !== 1) return;
    const tag = n.tagName, c = n.classList, kids = e => { for (const k of n.childNodes) walk(k, e); return e; };
    if (/^(SCRIPT|STYLE|SMALL|OBJECT|IFRAME|AUDIO)$/.test(tag) || c.contains('copyright') || c.contains('mp3link') || (tag === 'H2')) return;
    if (c.contains('verse-num') || c.contains('chapter-num')) {
      const id = (n.id || '').match(/v(\d{2})(\d{3})(\d{3})/), num = n.textContent.match(/(\d+)\D*$/);
      ctx.v = id ? +id[3] : c.contains('chapter-num') ? 1 : num ? +num[1] : ctx.v; ctx.glue = false;
      to.append(verseMark(ctx.v, String(ctx.v))); return;
    }
    if (tag === 'SUP' || c.contains('fn')) {
      const b = bodies[fn++]; if (!b) return;
      const a = h('span.fn', { tabIndex: 0, 'data-note': b.text.trim() }, String(fn));
      (S.footnotes[ctx.v] ||= []).push(b.text.trim()); to.append(a); return;
    }
    if (tag === 'H3' || (tag === 'H4' && !c.contains('psalm-title'))) { ctx.plain = true; to.append(kids(h(tag.toLowerCase()))); ctx.plain = false; ctx.glue = false; return; }
    if (tag === 'H4') { ctx.v = 0; to.append(kids(h('h4.title'))); ctx.glue = false; return; }
    if (tag === 'P') { to.append(kids(h('p'))); ctx.glue = false; return; }
    if (tag === 'BR') { ctx.glue = false; if (!to.classList?.contains('line') && !to.lastChild?.classList?.contains('line')) to.append(h('br')); return; }
    if (tag === 'SPAN' && c.contains('line')) { to.append(kids(h('span.line' + (c.contains('indent') || c.contains('indent-line') ? '.in' : '')))); ctx.glue = false; return; }
    if (c.contains('woc')) { to.append(kids(h('span.woc'))); return; }
    if (c.contains('divine-name') || c.contains('small-caps')) { to.append(kids(h('span.sc'))); return; }
    if (tag === 'I' || tag === 'EM') { to.append(kids(h('em'))); return; }
    if (tag === 'TABLE' || tag === 'TR') { to.append(kids(h('div'))); return; }
    kids(to);
  };
  for (const n of doc.body.childNodes) walk(n, out);
  return out;
}
function linkESV() {
  const by = Map.groupBy(S.words, w => w.v);
  for (const [v, words] of by) {
    const tags = S.tags[v] || [], orig = S.orig[v] || [], bsb = [...(S.bsb[v] || [])];
    if (!tags.length) continue;
    const hints = tags.map(t => {
      const set = new Set(), add = s => { for (const x of T.stems(s)) set.add(x); };
      for (const [code, oi] of t[1]) {
        if (S.gloss[code]) add(S.gloss[code][2]);
        if (orig[oi]) { add(orig[oi].g.replace(/<[^>]*>/g, '')); add(contextSense(orig[oi].c)); }
        for (const k of bsb) if (k[2] === code && (k[3] === oi || oi < 0)) add(k[0]);
      }
      return set;
    });
    T.align(words, tags, hints).forEach((a, i) => { if (a) words[i].link = { list: tags[a.tag][1], exact: a.exact, group: `${v}.${a.tag}` }; });
  }
}
function renderBSB() {
  const out = document.createDocumentFragment(), ctx = { v: 0, glue: false, last: null };
  for (const v of Object.keys(S.bsb).map(Number).sort((a, b) => a - b)) {
    ctx.v = v; const p = v ? h('p') : h('h4.title');
    if (v) p.append(verseMark(v, String(v)));
    S.bsb[v].forEach((k, i) => {
      if (k[0]) { if (i && !/[—“‘(]$/.test(p.textContent)) p.append(' '); ctx.glue = false; putWords(p, k[0], ctx, { link: k[2] ? { list: [[k[2], k[3]]], exact: true, group: `${v}.${i}` } : null }); }
      p.append(k[1] || '');
    });
    out.append(p);
  }
  return out;
}
function renderPlain(text) {
  if (S.b === 19 && text[1] && !text[0] && S.bsb[0]) { const t = T.splitTitle(text[1], S.bsb[0].map(k => k[0]).join(' ')); if (t) text = { ...text, 0: t[0], 1: t[1] }; }
  const out = document.createDocumentFragment(), ctx = { v: 0, glue: false, last: null }, vs = Object.keys(text).map(Number).sort((a, b) => a - b);
  if (!vs.length) out.append(h('p.quiet', `${bible(S.shown).name} does not include this chapter.`));
  for (const v of vs) {
    ctx.v = v; ctx.glue = false; const p = v ? h('p') : h('h4.title');
    if (v) p.append(verseMark(v, String(v)));
    putWords(p, text[v], ctx); out.append(p);
  }
  return out;
}
/** For translations without word tags: compares each verse with the Berean Standard Bible, which has them. */
function linkByMatching(english) {
  for (const [v, words] of Map.groupBy(S.words, w => w.v)) {
    const tokens = T.tokens(S.bsb[v] || [], S.orig[v] || [], S.gloss, contextSense);
    T.match(words, tokens, english).forEach((a, i) => { if (a) words[i].link = { list: [[tokens[a.tag].strong, tokens[a.tag].oi]], exact: a.exact, guess: a.guess, matched: true, group: `${v}.${a.tag}` }; });
  }
}
function linkBSB() {
  for (const words of Map.groupBy(S.words, w => w.link?.group).values()) {
    if (words[0].link && words.some(w => !T.isSmall(w.w))) for (const w of words) if (T.isSmall(w.w)) w.link = { ...w.link, exact: true };
  }
}

function notice(err) {
  const n = $('#notice');
  if (S.set.version !== 'ESV' || S.shown === 'ESV') return n.replaceChildren();
  if (!S.hasKey) n.replaceChildren(h('p', 'You are reading the Berean Standard Bible. The ESV’s publisher asks each reader to use their own free key.'), h('button.btn', { onclick: keyDialog }, 'Turn on the ESV'));
  else n.replaceChildren(h('p', `${err?.message || 'The ESV could not be loaded.'} Showing the Berean Standard Bible for now.`), h('button.btn', { onclick: () => err?.code === 'key' ? keyDialog() : load().then(() => refresh('verse')) }, err?.code === 'key' ? 'Check my key' : 'Try again'));
}
function credit() {
  const link = (u, t) => h('a', { href: u, target: '_blank', rel: 'noreferrer' }, t);
  const m = bible(S.shown);
  if (m && !isESV(S.shown) && S.shown !== 'BSB') return $('#credit').replaceChildren(m.own ? `${m.name}. ${m.license ? m.license.replace(/([^.])$/, '$1.') : 'Copyright belongs to its publisher.'} Added by you.` : `${m.name}. Public domain.`, ' Hebrew and Greek: ', link('https://www.stepbible.org', 'STEPBible.org'), ' (CC BY). Words are matched to them through the ', link('https://berean.bible', 'Berean Standard Bible'), '.');
  $('#credit').replaceChildren(...(isESV(S.shown)
    ? ['Scripture quotations are from the ESV® Bible (The Holy Bible, English Standard Version®), © 2001 by Crossway, a publishing ministry of Good News Publishers. Used by permission. All rights reserved. The ESV text may not be quoted in any publication made available to the public by a Creative Commons license. The ESV may not be translated into any other language. ', link('https://www.esv.org', 'www.esv.org'), '. Word tags: ', link('https://www.stepbible.org', 'Tyndale House, STEPBible.org'), ' (CC BY-NC).']
    : ['The Holy Bible, Berean Standard Bible, BSB, is in the public domain. ', link('https://berean.bible', 'berean.bible'), '. Hebrew and Greek: ', link('https://www.stepbible.org', 'STEPBible.org'), ' (CC BY).']));
}

// ---------- bar
function bar() {
  $('#place').textContent = chapterName([S.b, S.c]) + (S.v ? `:${S.v}${S.end ? '–' + S.end : ''}` : '');
  document.title = `${$('#place').textContent} · Lantern`;
  $('#back').disabled = !S.past.length; $('#forward').disabled = !S.future.length;
  $('#prev').disabled = !prevOf(); $('#next').disabled = !nextOf();
  const cur = S.shown || S.set.version, opt = m => h('option', { value: m.id, selected: m.id === cur }, `${m.abbr} · ${m.name}`), own = added();
  $('#version span').textContent = label(cur);
  $('#version select').replaceChildren(h('optgroup', { label: 'Included' }, BUILT_IN.map(opt)), own.length ? h('optgroup', { label: 'Added by you' }, own.map(opt)) : '', h('option', { value: '+' }, 'Add a Bible…'));
}
async function setVersion(v) {
  if (v === '+') { bar(); return libraryDialog(); }
  if (v === 'ESV' && !S.hasKey) { bar(); return keyDialog(); }
  if (S.set.version === v && S.shown === v) return;
  S.set.version = v; S.word = null; bar(); await load(); if (S.v) jump(S.v); saveSet(); refresh('verse');
}
function travel(from, to) { const p = from.pop(); if (!p) return; to.push([S.b, S.c, S.v]); go(p[0], p[1], p[2], 0, { quiet: true, still: true }); }

// ---------- words
function pick(i) {
  const w = S.words[i];
  if (!w) return;
  if (!w.link) { setVerse(w.v); toast('No original word is linked here. The Verse tab shows the whole line.'); return show('verse'); }
  const group = S.words.filter(x => x.link?.group === w.link.group), exact = group.filter(x => x.link.exact);
  S.word = { strong: w.link.list[0][0], oi: w.link.list[0][1], list: w.link.list, v: w.v, clicked: w.w, exact: w.link.exact, guess: w.link.guess, matched: w.link.matched, english: (exact.length ? exact : group).map(x => x.w).join(' ').replace(/['’]$/, ''), group: w.link.group, version: S.shown };
  setVerse(w.v, 'word'); lightWords(); show('word'); refresh('word');
}
function lightWords() {
  const s = S.word?.strong;
  for (const w of S.words) {
    const on = !!(S.word?.group && w.link?.group === S.word.group && (w.link.exact || w.w === S.word.clicked));
    w.el.classList.toggle('on', on);
    w.el.classList.toggle('same', !on && !!s && !!w.link?.exact && w.link.list.some(l => l[0] === s) && !(T.isSmall(w.w) && S.words.some(x => x !== w && x.link?.group === w.link.group && !T.isSmall(x.w))));
  }
}
function studyStrong(strong, extra = {}) { S.word = { strong, list: [[strong, -1]], oi: -1, v: 0, ...extra }; lightWords(); show('word'); refresh('word'); }
/** Opens one original word of the verse, finding the English words that stand for it. */
function pickOriginal(v, oi) {
  const w = S.orig[v]?.[oi], code = plainStrong(w.s);
  const hit = S.words.findIndex(x => x.v === v && x.link?.exact && x.link.list.some(l => l[1] === oi));
  if (hit >= 0) { pick(hit); const l = S.word.list.find(l => l[1] === oi); S.word.strong = l[0]; S.word.oi = oi; lightWords(); refresh('word'); }
  else { S.word = { strong: code, oi, list: [[code, oi]], v, english: '', version: S.shown }; lightWords(); show('word'); refresh('word'); }
}
/** Opens a verse of this chapter. The panel it was chosen in can be left as it is. */
function setVerse(v, from) { if (v === S.v && !S.end) return; S.v = v; S.end = 0; bar(); markVerse(!from); saveSet(); refresh('verse', from); }
/** Moves the text to a verse that another panel has scrolled to. */
function followVerse(v, from) { setVerse(v, from); $(`.vn[data-v="${v}"]`)?.scrollIntoView({ block: 'center' }); }
function markVerse(showBar) {
  for (const w of S.words) w.el.classList.toggle('seln', !!showBar && !!S.v && w.v >= S.v && w.v <= (S.end || S.v));
  if (showBar) verseBar(); else $('#versebar').hidden = true;
}

// ---------- verse bar, highlights, copying
const COLORS = ['gold', 'green', 'blue', 'rose', 'violet'];
const range = () => { const r = []; for (let v = S.v; v <= (S.end || S.v); v++) r.push(T.vid(S.b, S.c, v)); return r; };
function verseBar() {
  const box = $('#versebar'); if (!S.v) { box.hidden = true; return; }
  const cur = S.marks[T.vid(S.b, S.c, S.v)];
  box.replaceChildren(h('span', T.refName({ b: S.b, c: S.c, v: S.v, end: S.end })), h('span', { style: 'width:8px' }),
    ...COLORS.map(c => h('button.sw', { title: `Highlight ${c}`, 'aria-label': `Highlight ${c}`, 'aria-pressed': String(cur === c), style: `background:var(--h-${c})`, onclick: () => { for (const k of range()) if (cur === c) delete S.marks[k]; else S.marks[k] = c; save('marks'); paintMarks(); verseBar(); } })),
    h('span', { style: 'width:4px' }),
    h('button.t', { onclick: () => app.openNote('v' + T.vid(S.b, S.c, S.v), true) }, 'Note'),
    h('button.t', { title: 'Tag these verses in a note or a topic', onclick: () => app.topicDialog() }, 'Tag'),
    h('button.t', { title: 'Add these verses to your study', onclick: () => app.addBlock(app.verseBlock()) }, 'Study'),
    h('button.t', { title: 'Read aloud from here', onclick: () => app.listen(S.v) }, 'Listen'),
    h('button.t', { title: 'Learn these verses by heart', onclick: () => app.learn() }, 'Learn'),
    h('button.t', { onclick: copyVerses }, 'Copy'),
    h('button.t', { onclick: () => show('verse') }, 'Interlinear'),
    iconBtn('close', 'Close', () => { S.end = 0; markVerse(); }));
  const r = $('#reader').getBoundingClientRect(); box.hidden = false; box.style.maxWidth = Math.max(300, r.width - 16) + 'px'; box.style.left = Math.max(box.offsetWidth / 2 + 8, r.left + r.width / 2) + 'px';
}
function verseText(v) { // read from the page so punctuation is kept
  const first = S.words.find(w => w.v === v); if (!first) return '';
  const start = $(`.vn[data-v="${v}"]`), stop = $(`.vn[data-v="${v + 1}"]`) || $('nav.pages');
  const r = document.createRange(); r.setStartAfter(start || first.el); r.setEndBefore(stop);
  const d = r.cloneContents(); for (const x of d.querySelectorAll('.fn,h3,h4,.vn,.vmk')) x.remove();
  for (const x of d.querySelectorAll('p,.line,br')) x.append(' ');
  return d.textContent.replace(/\s+/g, ' ').trim();
}
async function copy(text, said = 'Copied') {
  try { await (native ? native.postMessage({ copy: text }) : navigator.clipboard.writeText(text)); toast(said); } catch { toast('Copying was blocked by the browser.'); }
}
function copyVerses() {
  const vs = []; for (let v = S.v; v <= (S.end || S.v); v++) vs.push(verseText(v));
  const text = `${vs.join(' ')} (${T.refName({ b: S.b, c: S.c, v: S.v, end: S.end })} ${label(S.shown)})`;
  copy(text);
}
function paintMarks() {
  for (const w of S.words) { const c = S.marks[T.vid(S.b, S.c, w.v)]; w.el.className = w.el.className.replace(/\bhl-\w+/g, '').trim(); if (c) w.el.classList.add('hl-' + c); }
  app.paintTags();
}

// ---------- panels
const TABS = { word: 'Word', verse: 'Verse', comment: 'Commentary', guide: 'Guide', notes: 'Notes' };
const TOOLS = { lexicon: 'Lexicon', sentence: 'Sentence grammar', ancient: 'Greek and Latin Bibles', fathers: 'Early church writers', confessions: 'Creeds and confessions', spurgeon: 'Spurgeon’s sermons', xref: 'Linked passages', search: 'Search', subjects: 'Subjects from A to Z', senses: 'Words by meaning', atlas: 'People and places', speakers: 'Who’s speaking', quotes: 'Old Testament in the New', diagram: 'Passage diagram', manuscripts: 'Manuscript differences', gospels: 'Gospels side by side', study: 'Study builder', sermons: 'Sermons and teaching', books: 'My books', courses: 'Courses', plans: 'Reading and memory' };
const FOLLOWS = { lexicon: ['verse', 'word', 'lexicon'], word: ['word', 'verse'], verse: ['verse'], comment: ['verse'], fathers: ['verse', 'fathers'], confessions: ['verse', 'confessions'], spurgeon: ['verse', 'spurgeon'], sentence: ['verse', 'sentence'], ancient: ['verse', 'ancient'], xref: ['verse'], notes: ['verse', 'notes'], search: ['search'], guide: ['verse', 'guide'], atlas: ['atlas', 'chapter'], subjects: ['subjects'], senses: ['senses'], study: ['study'], sermons: ['sermons', 'chapter'], books: ['books'], courses: ['courses'], plans: ['plans'], speakers: ['speakers', 'chapter'], quotes: ['verse', 'quotes'], diagram: ['diagram'], manuscripts: ['verse', 'manuscripts'], gospels: ['gospels', 'verse'] };
const panels = [];
function drawPanels() {
  const both = two(S);
  panels[0] ||= { root: $('#panel-a'), n: 0 }; panels[1] ||= { root: $('#panel-b'), n: 0 };
  $('#panel-b').hidden = $('.grip[data-side=b]').hidden = !both;
  document.documentElement.style.setProperty('--a', S.set.a + 'px'); document.documentElement.style.setProperty('--b', S.set.bw + 'px');
  panels.forEach((p, i) => {
    if (i && !both) return;
    const tab = S.set.tabs[i];
    p.root.replaceChildren(h('div.tabs', { role: 'tablist' }, Object.entries(TABS).map(([k, n]) => h('button.tab', { role: 'tab', 'aria-selected': String(k === tab), onclick: () => setTab(i, k) }, n)), toolMenu(i, tab),
      i ? iconBtn('close', 'Close this panel', () => { S.set.split = false; saveSet(); drawPanels(); }) : both || innerWidth < 980 ? null : iconBtn('split', 'Open a second panel', () => { S.set.split = true; if (S.set.tabs[1] === S.set.tabs[0]) S.set.tabs[1] = S.set.tabs[0] === 'comment' ? 'word' : 'comment'; saveSet(); drawPanels(); })),
      p.body = h('div.body', { role: 'tabpanel' }));
    fill(p, tab);
  });
}
/** The tab that opens the list of tools. It shows the name of the one in use. */
function toolMenu(i, tab) {
  const s = h('select', { 'aria-label': 'More tools', onchange: () => setTab(i, s.value) }, h('option', { value: '', disabled: true, hidden: true, selected: !TOOLS[tab] }, 'Tools'), Object.entries(TOOLS).filter(([k]) => VIEWS[k] && (k === tab || !hides(k))).map(([k, n]) => h('option', { value: k, selected: k === tab }, n)));
  return h('label.tab.tools', { 'aria-selected': String(!!TOOLS[tab]) }, { lexicon: 'Lexicon', fathers: 'Writers', confessions: 'Confessions', spurgeon: 'Spurgeon', sentence: 'Grammar', ancient: 'Greek, Latin', xref: 'Links', search: 'Search', atlas: 'Places', subjects: 'Subjects', senses: 'Meanings', study: 'Study', sermons: 'Sermons', books: 'My books', courses: 'Courses', plans: 'Reading', speakers: 'Speakers', quotes: 'OT in NT', diagram: 'Diagram', manuscripts: 'Copies', gospels: 'Gospels' }[tab] || 'Tools', icon('down'), s);
}
/** Tools the reader does not want to see. They leave the Tools menu, the home page and the Verse tab, and Settings brings them back. */
const hides = k => (S.set.hidden || []).includes(k);
function hide(k, on) {
  S.set.hidden = (S.set.hidden || []).filter(x => x !== k).concat(on ? k : []); if (on) S.set.tabs = S.set.tabs.map((t, i) => t !== k ? t : S.set.tabs[1 - i] === 'verse' ? 'word' : 'verse');
  saveSet(); drawPanels(); app.homeAgain(); if (on) toast('Hidden. You can bring it back in Settings.');
}
function setTab(i, k) { if (two(S) && S.set.tabs[1 - i] === k) S.set.tabs[1 - i] = S.set.tabs[i]; S.set.tabs[i] = k; saveSet(); drawPanels(); }
function show(k) { app.home(false); app.reveal?.(); const open = two(S) ? [0, 1] : [0]; if (!open.some(i => S.set.tabs[i] === k)) setTab(k === 'comment' && two(S) ? 1 : 0, k); }
function refresh(what, skip) {
  panels.forEach((p, i) => { if ((!i || two(S)) && FOLLOWS[S.set.tabs[i]].includes(what) && S.set.tabs[i] !== skip) fill(p, S.set.tabs[i]); });
  app.homeAgain();
}
async function fill(p, tab) {
  const n = ++p.n;
  try { const kids = await VIEWS[tab](p); if (n === p.n) { p.body.replaceChildren(...[kids].flat(3).filter(Boolean)); p.body.scrollTop = 0; } }
  catch (e) { if (n === p.n) p.body.replaceChildren(h('p.bad', e.message)); }
}
const orig = (s, big) => h(`span.${/[\u0590-\u05ff]/.test(s) ? 'he' : 'gr'}${big ? '.big' : ''}`, { lang: /[\u0590-\u05ff]/.test(s) ? 'he' : 'grc' }, s);
const empty = t => h('p.quiet', t);
const VIEWS = {};

// ---------- word study
VIEWS.word = async () => S.word ? wordStudy(S.word) : chapterWords();
async function chapterWords() {
  return [h('div', h('h3.gloss', `Key words in ${chapterName([S.b, S.c])}`), empty(`${TAP()} any word in the text to study it. Or start with a word the author repeats here.`)), keyWords(24)];
}
function keyWords(max) {
  const count = new Map();
  for (const ws of Object.values(S.orig || {})) for (const w of ws) if (!w.e && (S.b < 40 ? /(^H|^A|\/)[NVA]/ : /^[NVA]-/).test(w.m)) { const s = plainStrong(w.s); count.set(s, (count.get(s) || 0) + 1); }
  const list = [...count].filter(([s, n]) => n > 1 && S.gloss[s] && T.stems(S.gloss[s][2]).size && ![...T.stems(S.gloss[s][2])].every(x => T.isSmall(x)) && !/^(H1961|H559|H3605|G3956|G3004|G2036|G1510|G2192|G1096|G5100)$/.test(s)).sort((a, b) => b[1] - a[1]).slice(0, max), top = list[0]?.[1] || 1;
  return list.length ? h('div.bars', list.map(([s, n]) => h('button.bar', { onclick: () => studyStrong(s) }, h('span', orig(S.gloss[s][0]), ' ', h('span.quiet', S.gloss[s][2])), h('i', { style: `width:${100 * n / top}%` }), h('b', n)))) : null;
}
async function wordStudy(w) {
  const [lexS, concS, morph, defS] = await Promise.all([data(`lex/${shard(w.strong)}.json`), data(`conc/${shard(w.strong)}.json`), data('morph.json'), data(`defs/${shard(w.strong)}.json`)]), def = defS?.[w.strong];
  const ow = w.v || w.oi >= 0 ? (S.orig[w.v] || [])[w.oi] : null, entries = lexS?.[w.strong] || [], conc = concS?.[w.strong];
  const g = S.gloss[w.strong], entry = entries.find(e => ow && e[0] === ow.s) || entries.find(e => e[1] === g?.[0] && e[4] === g?.[2]) || entries[0];
  const verse = w.v ? T.vid(S.b, S.c, w.v) : 0, fields = ow ? grammar(ow.m, morph) : [];
  const bsbHere = (S.bsb?.[w.v] || []).filter(k => k[2] === w.strong && (w.oi < 0 || k[3] === w.oi)).map(k => k[0]).join(' ');
  if (!entry && !g) return [h('button.link', { onclick: closeWord }, '← Chapter words'), empty(`No lexicon entry was found for ${w.strong}.`)];
  const lemma = entry?.[1] || g[0], out = [];
  out.push(h('button.link', { onclick: closeWord }, '← Chapter words'));
  if (w.list.length > 1) out.push(h('div.row', h('span.quiet', 'Stands for:'), w.list.map(([s, oi]) => h('button.chip', { 'aria-pressed': String(s === w.strong && oi === w.oi), onclick: () => { Object.assign(S.word, { strong: s, oi }); lightWords(); refresh('word'); } }, orig(oi >= 0 ? S.orig[w.v][oi].l || S.gloss[s]?.[0] || s : S.gloss[s]?.[0] || s)))));
  if (w.clicked && !w.exact) out.push(h('p.quiet', w.english && w.english !== w.clicked ? `“${w.clicked}” has no tag of its own. It belongs with “${w.english}”, shown here.` : `“${w.clicked}” has no tag of its own. The nearest tagged word is shown here.`));
  if (w.guess) out.push(h('p.quiet', `“${w.clicked}” was placed by its position in the verse, so check it against the Verse tab.`));
  out.push(h('div', h('div.lemma', orig(lemma, true), h('span.tr', T.roman(entry?.[2] || g[1], w.strong)), h('span.quiet', w.strong)), h('div.gloss', (entry?.[4] || g[2]).replace(/^[^:]+: (?=\S)/, ''))));
  out.push(app.sayWord(lemma, T.roman(entry?.[2] || g[1], w.strong), w.strong));
  const links = await app.nameLinks(ow?.s || entry?.[0] || '');
  out.push(h('div.row', links ? [...links.children] : null, h('button.chip', { onclick: () => app.findWord(w.strong) }, 'Find with grammar'),
    app.addButton(() => ({ t: 'word', strong: w.strong, lemma, tr: T.roman(entry?.[2] || g[1], w.strong), gloss: (entry?.[4] || g[2]).replace(/^[^:]+: (?=\S)/, ''), ref: verse || 0, text: [def?.d, ow ? `Form here: ${fields.map(describe).filter(Boolean).join(' + ')}.` : ''].filter(Boolean).join('\n'), ai: !!def?.d && !def.n }))));
  if (ow) {
    const parts = ow.p?.filter(p => !/^H901[4-9]/.test(p[1]));
    out.push(h('dl.facts', h('dt', 'In this verse'), h('dd', orig(ow.t), ' ', h('em', ow.x), ow.g ? `, “${ow.g.replace(/[<>\[\]]/g, '')}”` : ''),
      h('dt', 'Form'), h('dd', fields.map(describe).filter(Boolean).join(' + ') || 'Not recorded'),
      parts?.length > 1 ? [h('dt', 'Built from'), h('dd', parts.map((p, i) => [i ? ' + ' : '', orig(p[0]), ` ${p[2].replace(/[<>\[\]]/g, '')}`]))] : null,
      ow.v ? [h('dt', 'Manuscripts'), h('dd', ow.v)] : null, ow.e === 1 ? [h('dt', 'Note'), h('dd', 'This word is in later manuscripts but not in the Greek text most modern versions follow.')] : null));
  }
  const x = explain({ english: w.english || '', version: w.version, verse, strong: w.strong, word: ow, entry, entries, conc, def, fields, bsbHere });
  out.push(await app.meanings(w, verse), period(w, def, entry), await app.origin(w.strong));
  if (w.english && w.v) {
    out.push(h('div.why', h('div.sub', `Why “${w.english}”?`), x.note ? h('p', x.note.text) : null, x.reasons.map(t => h('p', t)),
      x.others.length ? h('details.others', h('summary', 'Why it is worded differently in other verses'), x.others.slice(0, 6).map(o => h('p', h('b', o.as.map(t => `“${t}”`).join(', ')), ' ', o.text))) : null,
      app.source({ [x.written ? 'ai' : 'text']: [x.note?.source === 'preface' ? 'The first point follows the ESV translators’ own preface.' : '', x.written ? 'This explanation was written for Lantern by Claude as background. It is not a statement by the translators, and it was written without the ESV text.' : 'Worked out from the dictionaries and the grammar. Translators do not publish a reason for each word.', w.matched ? `${label(w.version)} has no word tags here, so this word was matched through the Berean Standard Bible and can sometimes be wrong.` : ''].filter(Boolean).join(' ') })));
    if (w.version === 'ESV' && S.footnotes[w.v]) out.push(h('div', h('div.sub', 'ESV footnotes on this verse'), S.footnotes[w.v].map(t => h('p', t))));
  }
  const li = s => h('li' + (s.likely ? '.likely' : s.wrongStem ? '.off' : ''), { 'data-d': s.depth }, h('span.n', s.label), linkify(document.createTextNode(s.text)));
  const best = x.senses.filter(s => s.likely);
  if (w.v && best.length) out.push(h('div', h('div.sub', 'Likely meaning here'), h('ul.senses.best', x.context && x.context.toLowerCase() !== (entry?.[4] || '').replace(/^[^:]+: (?=\S)/, '').toLowerCase() && !best.some(s => s.text.toLowerCase().startsWith(x.context.toLowerCase())) ? h('li', x.context, h('div.quiet', 'As marked by Tyndale House for this verse')) : null, best.map(s => h('li', linkify(document.createTextNode(s.text.length > 260 ? s.text.slice(0, 250).replace(/\s\S*$/, '') + '…' : s.text)), s.cited ? h('div.quiet', 'The lexicon cites this verse here') : null)))));
  if (x.senses.length) out.push(h('details', { open: !w.v || !best.length }, h('summary', 'Full range of meaning'), h('ul.senses', x.senses.map(li)), entry?.[5] && w.strong[0] === 'G' ? app.source({ text: 'From Abbott-Smith’s Manual Greek Lexicon.', cite: `“${lemma},” in G. Abbott-Smith, A Manual Greek Lexicon of the New Testament (New York: Scribner’s, 1922).` }) : app.source({ text: 'From the Brown-Driver-Briggs tradition, abridged by STEPBible.' })));
  out.push(await app.inGreekOT(w.strong).catch(() => null));
  if (conc?.r.length) out.push(uses(w, conc, bsbHere));
  return out;
}

/** What the word meant when it was written, from sources outside the Bible. */
function period(w, def, entry) {
  const greek = w.strong[0] === 'G', box = h('div.period', h('div.sub', 'What it meant at the time')), open = !def?.d;
  if (def?.d) box.append(h('p', def.d));
  if (greek) {
    const known = (def?.s || []).slice(0, 10);
    if (known.length) {
      box.append(h('details', { open }, h('summary', 'Meanings in ancient Greek, with dates'), h('ul.dated', known.map(([m, c, lxx, nt]) => h('li', m, h('span.quiet', [c ? `From the ${century(c)}` : '', lxx ? 'Greek Old Testament' : '', nt ? 'New Testament' : ''].filter(Boolean).join(' · ')))))));
      const d = h('details.prose', h('summary', 'Full entry in Liddell-Scott-Jones'), h('div', 'Loading…'));
      d.addEventListener('toggle', async () => { const t = (await data(`lsj/${shard(w.strong)}.json`))?.[w.strong]; d.lastChild.replaceChildren(...(t ? safe(t.replace(/<Level(\d)><b>_*([^<]*)<\/b><\/Level\d>/g, '<br><b>$2</b> ')) : ['No entry for this word.'])); }, { once: true });
      box.append(d);
    }
  } else {
    const said = (def?.c || []).filter(c => c[1]), bare = (def?.c || []).filter(c => !c[1]).map(c => c[0]);
    if (def?.c) box.append(h('details', { open }, h('summary', def.cr ? 'The same root in neighboring languages' : 'Related words in neighboring languages'), h('ul.dated', said.map(([l, m]) => h('li', m, h('span.quiet', l))), bare.length ? h('li', h('span.quiet', `${said.length ? 'Also found in' : 'Found in'} ${bare.join(', ')}`)) : null)));
    if (def?.s?.length) box.append(h('details', { open: open && !def.c }, h('summary', 'Senses in ancient Hebrew'), h('ul.dated', def.s.slice(0, 16).map(m => h('li', m)))));
  }
  if (box.children.length === 1) box.append(h('p', /^N:/.test(entry?.[3] || '') ? 'This is a name. The period dictionaries used here have no entry for it.' : 'The period dictionaries used here have no entry for this word, so only its use in the Bible can be shown.'));
  else box.append(app.source({ ai: def.d && !def.n ? `The definition was written for Lantern by Claude, not taken from a dictionary. ${greek && def.s?.length || !greek && def.c || !greek && def.s?.length ? 'Check it against the entries above.' : 'No older dictionary here has an entry to check it against.'}` : '',
    text: [def.n ? 'Put together from STEPBible’s records of Bible names. The meaning of an old name is often uncertain.' : '', greek ? (def.s?.length ? 'Dated meanings from Liddell-Scott-Jones, the standard dictionary of ancient Greek.' : '') : def.c || def.s?.length ? 'Related words and senses from Brown-Driver-Briggs (1906). Some of its links between languages have been questioned since.' : ''].filter(Boolean).join(' '),
    cite: greek ? def.s?.length ? `“${S.gloss[w.strong]?.[0]},” in Henry George Liddell, Robert Scott and Henry Stuart Jones, A Greek-English Lexicon (Oxford: Clarendon, 1940).` : '' : def.c || def.s?.length ? `“${S.gloss[w.strong]?.[0]},” in Francis Brown, S. R. Driver and Charles A. Briggs, A Hebrew and English Lexicon of the Old Testament (Oxford: Clarendon, 1906).` : '' }));
  return box;
}
function closeWord() { S.word = null; lightWords(); refresh('word'); }

function uses(w, conc, bsbHere) {
  const top = conc.r[0][1], here = T.stems(bsbHere), box = h('div'), list = h('div.hits'), more = h('button.btn.plain', 'Show more'), head = h('div.sub');
  let filter = -1, n = 0, items = [], run = 0;
  const bars = h('div.bars'), draw = all => bars.replaceChildren(...conc.r.slice(0, all ? 60 : 6).map((r, i) => h('button.bar' + (bsbHere && T.overlap(new Set(r[2].split(' ')), here) ? '.here' : ''), { 'aria-pressed': String(filter === i), title: 'Show only these verses', onclick: () => { filter = filter === i ? -1 : i; draw(all); start(); } }, h('span', r[0]), h('i', { style: `width:${100 * r[1] / top}%` }), h('b', r[1]))), !all && conc.r.length > 6 ? h('button.link', { onclick: () => draw(true) }, `All ${conc.r.length >= 60 ? 'common' : conc.r.length} renderings`) : '');
  const start = () => { items = conc.o.filter(o => filter < 0 || o[1] === filter).map(o => o[0]); items = [...new Set(items)]; n = 0; list.replaceChildren(); head.textContent = filter < 0 ? `Every use: ${items.length.toLocaleString('en-US')} verse${items.length === 1 ? '' : 's'}` : `“${conc.r[filter][0]}”: ${items.length.toLocaleString('en-US')} verses`; next(++run); };
  const next = async me => {
    const ids = items.slice(n, n + 15); n += ids.length; more.hidden = n >= items.length;
    const vs = await api(`/api/verses?v=BSB&ids=${ids}`); if (me !== run) return;
    list.append(...vs.map(v => hit(v, conc.o.filter(o => o[0] === v.id && o[1] >= 0).map(o => conc.r[o[1]]?.[0]))));
  };
  more.onclick = () => next(run); draw(false); start();
  box.append(h('div.sub', 'How it is translated'), bars, h('p.quiet', { style: 'margin:6px 0 18px' }, 'Counted in the Berean Standard Bible, whose full text is free to analyze.'), h('details', { style: 'margin-bottom:18px' }, h('summary', 'Chart by book'), app.bookChart([[w.strong, app.byBook(conc.o.map(o => o[0]))]])), head, list, h('p', { style: 'margin-top:12px' }, more));
  return box;
}
function hit(v, marks = [], ver = '') { return h('button.hit', { onclick: () => { const p = T.unvid(v.id); go(p.b, p.c, p.v || 1); } }, h('strong', T.refName(v.id) + (ver ? ' ' + ver : '')), ...marked(v.text, marks)); }
function marked(text, marks) {
  marks = marks.filter(Boolean); if (!marks.length) return [text];
  const re = new RegExp(`(?<![\\p{L}])(${marks.map(m => m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\p{L}])`, 'giu');
  return text.split(re).map((s, i) => i % 2 ? h('mark', s) : s);
}

// ---------- verse
VIEWS.verse = async () => {
  const v = S.v || 1, ws = (S.orig[v] || []), he = S.b < 40;
  const id = T.vid(S.b, S.c, v), own = await Promise.all(added().map(async m => [m.abbr, (await api(`/api/verses?v=${m.id}&ids=${id}`))[0]?.text]));
  const [kjv, asv, ylt, bsb] = await Promise.all([data(`KJV/${S.b}/${S.c}.json`), data(`ASV/${S.b}/${S.c}.json`), data(`YLT/${S.b}/${S.c}.json`), api(`/api/verses?v=BSB&ids=${T.vid(S.b, S.c, v)}`)]);
  const latin = await app.latinOf(S.b, S.c, v).catch(() => null), other = [['BSB', bsb[0]?.text], ['KJV', kjv?.[v]], ['ASV', asv?.[v]], ['YLT', ylt?.[v]]], more = await alsoHere(id), lxx = he ? await app.greekOT(id, id).catch(() => null) : null;
  return [h('h3.gloss', T.refName({ b: S.b, c: S.c, v })), h('div.row', app.sayVerse(ws), h('button.chip', { onclick: () => app.moreLike(id) }, 'Find passages like this'), h('button.chip', { onclick: () => app.openSentence() }, 'Sentence grammar')), more,
    h('div', h('div.sub', he ? 'Hebrew, word by word' : 'Greek, word by word'), ws.length ? h('div.inter' + (he ? '.rtl' : ''), ws.map((w, i) => h('button.iw' + (w.e ? '.var' : '') + (S.word?.v === v && S.word.oi === i ? '.on' : ''), { title: w.e ? 'Not in the text most modern versions follow' : '', onclick: () => pickOriginal(v, i) }, h('span.o', orig(w.t)), h('span.t', w.x), h('span.g', w.g.replace(/[<>]/g, ''))))) : empty('No original text is recorded for this verse. It may be missing from the oldest manuscripts.')),
    S.footnotes[v] && S.shown === 'ESV' ? h('div', h('div.sub', 'ESV footnotes'), S.footnotes[v].map(t => h('p', t))) : null,
    h('div', h('div.sub', 'Compare translations'), h('div.versions', S.shown === 'ESV' ? h('div', h('b', 'ESV'), verseText(v)) : null, [...own, ...other].map(([n, t]) => h('div', h('b', n), t || h('span.quiet', 'Not in this version'))))),
    lxx ? h('div', h('div.sub', 'Greek Old Testament'), h('div.versions', h('div', lxx)), app.source({ text: 'The Septuagint, a Jewish translation begun about 250 BC and the Old Testament most New Testament writers quote. Brenton’s edition, with English updated by Adam Boyd.' }), h('button.link', { onclick: () => app.openGreek() }, 'Read the whole chapter in Greek')) : null,
    latin ? h('div', h('div.sub', 'Latin Vulgate'), h('div.versions', h('div', latin)), app.source({ text: 'Jerome’s Latin, about AD 400, in the Clementine edition of 1592. The English is the Douay-Rheims Bible, made from the Latin.' }), h('button.link', { onclick: () => app.openLatin() }, 'Read the whole chapter in Latin')) : null,
    empty('KJV 1769, American Standard Version 1901, Young’s Literal Translation 1898.')];
};

/** What the other tools have on a verse, as buttons that open them. */
async function alsoHere(id) {
  const [said, uses, differ, beside, old, creeds, preached, mine] = await Promise.all([app.speakersAt(id), app.quotesAt(id), app.differAt(id), app.gospelsAt(id), app.fathersAt(id), app.confessionsAt(id), app.spurgeonAt(id), app.ownBooksAt(id)].map(p => p.catch(() => [])));
  const row = (name, text, open) => h('button.also', { onclick: open }, h('span', name), text), first = (l, n = 2) => l.slice(0, n).join('; ') + (l.length > n ? ` and ${l.length - n} more` : '');
  const out = [said.length ? row('Speaking', first(said), () => app.show('speakers')) : null, uses.length ? row(S.b > 39 ? 'Old Testament' : 'In the New Testament', first(uses), () => app.openQuotes()) : null,
    differ.length ? row('Copies differ', differ.map(d => d.title).join('; '), () => app.openDiffer()) : null, beside.length ? row('Other Gospels', beside[0].title, () => app.openGospels(id)) : null, old.length ? row('Early church writers', first(old, 3).replace(/; /g, ', '), () => app.openFathers()) : null, creeds.length ? row('Creeds and confessions', first(creeds, 3).replace(/; /g, ', '), () => app.openConfessions()) : null, preached.length ? row('Spurgeon preached on this', first(preached), () => app.openSpurgeon()) : null, ...mine.slice(0, 4).map(([name, open]) => row('Your books', name, open))].filter(Boolean);
  return out.length ? h('div.alsos', out) : null;
}

// ---------- commentary
/** Parses HTML that the program itself cleaned, or lexicon text, into a few safe tags. */
function safe(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html'), ok = new Set(['P', 'BR', 'B', 'I', 'H4', 'UL', 'LI', 'SMALL', 'SUP', 'BLOCKQUOTE']);
  const walk = (n, to) => {
    if (n.nodeType === 3) return to.append(linkify(document.createTextNode(n.data)));
    if (n.nodeType !== 1 || /^(SCRIPT|STYLE)$/.test(n.tagName)) return;
    let e = to;
    if (n.tagName === 'A' && n.dataset.ref) {
      const r = T.parseRef(n.dataset.ref.split(' ')[0].includes('.') ? n.dataset.ref.split(' ')[0] : n.dataset.ref, S) || T.parseRef(n.textContent, S);
      if (r) { e = refLink(r, ''); to.append(e); e.textContent = n.textContent; return; }
    } else if (ok.has(n.tagName)) { e = h(n.tagName.toLowerCase()); to.append(e); }
    for (const k of n.childNodes) walk(k, e);
  };
  const box = h('div'); for (const n of doc.body.childNodes) walk(n, box);
  return [...box.childNodes];
}
function refLink(r, text) { const a = h('a', { href: '#', onclick: e => { e.preventDefault(); e.stopPropagation(); hideTip(); go(r.b, r.c, r.v, r.end); } }, text); a.dataset.go = T.vid(r.b, r.c, r.v || 1) + (r.end ? '-' + T.vid(r.b, r.c, r.end) : ''); return a; }
function linkify(node) {
  const f = document.createDocumentFragment(), t = node.data; let at = 0;
  for (const m of t.matchAll(T.REF_IN_TEXT)) { const r = T.parseRef(m[0]); if (!r) continue; f.append(t.slice(at, m.index), refLink(r, m[0])); at = m.index + m[0].length; }
  f.append(t.slice(at)); return f;
}
/** The notes of one commentary, long ones shortened, each with a button to put it in a study. */
function noteParts(list, m) {
  const body = [];
  for (const [a, z, html] of list) {
    const { b, c } = S, ref = a ? T.refName({ b, c, v: a, end: z > a ? z : 0 }) : chapterName([b, c]), t = h('div', safe(html));
    if (a === 0) body.push(h('div.range', 'Introduction')); else if (z > a) body.push(h('div.range', `Verses ${a}–${z}`));
    body.push(t); const tools = h('div.row.small');
    if (html.length > 1900) { t.classList.add('clip'); tools.append(h('button.link', { onclick: e => { const c = t.classList.toggle('clip'); e.target.textContent = c ? 'Read all' : 'Show less'; } }, 'Read all')); }
    if (app.addButton) tools.append(app.addButton(() => ({ t: 'quote', source: `${workName(m)} on ${ref}`, cite: app.cite(m, ref), text: picked(t) || t.innerText.replace(/\n{3,}/g, '\n\n').trim() }), 'Add to study. To add only a part, select it first'));
    tools.append(app.citeButton(() => app.cite(m, ref)));
    body.push(tools);
  }
  return body;
}
/** Text the reader has selected inside an element. */
const picked = el => { const s = getSelection(); return s.rangeCount && !s.isCollapsed && el.contains(s.getRangeAt(0).commonAncestorContainer) ? s.toString().trim() : ''; };
VIEWS.comment = async () => {
  const v = S.v || 1, all = commentaries(), shown = S.set.shown.map(id => all.find(m => m.id === id)).filter(Boolean);
  const head = h('div.row', h('h3.gloss', { style: 'flex:1' }, T.refName({ b: S.b, c: S.c, v })), h('button.btn.plain', { onclick: libraryDialog }, 'Choose or add'));
  if (!shown.length) return [head, empty('No commentaries are open. Choose one or add your own.')];
  const got = await Promise.all(shown.map(m => api(`/api/commentary/${m.id}/${S.b}/${S.c}`).catch(e => e)));
  const vols = shown.map((m, i) => {
    const es = got[i], covers = m.books?.includes(S.b);
    let list = Array.isArray(es) ? es.filter(e => (e[0] <= v && v <= e[1]) || (v === 1 && e[0] === 0)) : [], body = [];
    if (es instanceof Error) body = [h('p.bad', es.message)];
    else if (!covers) body = [empty(`Does not cover ${S.books[S.b - 1].name}.`)];
    else if (!list.length) {
      const near = es.filter(e => e[0] <= v && e[0] > 0).pop();
      const within = near && /^(mhc|mhcc)$/.test(m.id); // Henry writes one flowing piece per section
      if (within) list = [near];
      else body = [empty(`No note on verse ${v}.`), near ? h('button.link', { onclick: () => setVerse(near[0]) }, `Nearest earlier note: verse ${near[0]}${near[1] > near[0] ? '–' + near[1] : ''}`) : null];
    }
    list = [...list].sort((p, q) => (p[0] === 0) - (q[0] === 0) || p[1] - p[0] - (q[1] - q[0])); // the note on this very verse first, the ones on long passages after it
    if (!body.length) body = noteParts(list, m);
    const shut = (S.set.shut ||= []).includes(m.id);
    const [stand, standing] = app.stand(m), art = h('article.vol' + (shut ? '.shut' : ''), h('header', h('h3', { onclick: () => { const c = art.classList.toggle('shut'); S.set.shut = S.set.shut.filter(x => x !== m.id).concat(c ? m.id : []); saveSet(); } }, workName(m)), stand,
      i ? iconBtn('up', 'Move up', () => { const s = shown.map(x => x.id); [s[i - 1], s[i]] = [s[i], s[i - 1]]; S.set.shown = s; saveSet(); refresh('verse'); }) : null,
      iconBtn('close', `Close ${workName(m)}`, () => { S.set.shown = S.set.shown.filter(x => x !== m.id); saveSet(); refresh('verse'); })), standing, h('div.prose', body));
    return art;
  });
  return [head, h('div', vols)];
};

// ---------- cross references
VIEWS.xref = async () => {
  const v = S.v || 1, list = (await data(`xref/${S.b}/${S.c}.json`))?.[v] || [];
  const head = h('div', h('h3.gloss', `Passages linked to ${T.refName({ b: S.b, c: S.c, v })}`), empty('Strongest links first, ranked by reader votes at OpenBible.info. Verses are shown from the ' + label(quoted()) + '.'));
  if (!list.length) return [head, empty('No linked passages are listed for this verse.')];
  const vs = await api(`/api/verses?v=${quoted()}&ids=${list.map(r => r.join('-'))}`);
  return [head, h('div.hits', vs.map((x, i) => { const e = hit(x); $('strong', e).textContent = T.refName(x.id, list[i][1] && Math.floor(list[i][1] / 1000) === Math.floor(x.id / 1000) ? list[i][1] : 0); return e; }))];
};

// ---------- search
const F = { q: '', scope: '0-66' };
VIEWS.search = async () => {
  const only = F.scope.match(/^(\d+)-\1$/);
  const input = h('input.field', { value: F.q, placeholder: 'A word, or a "phrase in quotes"', 'aria-label': 'Search for' });
  const scope = h('select.field', { style: 'width:auto', 'aria-label': 'Where to search', onchange: () => { F.scope = scope.value; refresh('search'); } }, [['0-66', 'Whole Bible'], ['1-39', 'Old Testament'], ['40-66', 'New Testament'], [`${S.b}-${S.b}`, S.books[S.b - 1].name], ...only && +only[1] !== S.b ? [[F.scope, S.books[only[1] - 1].name]] : []].map(([v, t]) => h('option', { value: v, selected: F.scope === v }, t)));
  const form = h('form.row', { style: 'flex-wrap:nowrap', onsubmit: e => { e.preventDefault(); search(input.value); } }, input, scope, h('button.btn', 'Search'));
  const q = F.q.trim();
  if (!q) return [form, empty('Search finds verses, the Hebrew and Greek words behind an English word, and dictionary articles.')];
  const ver = quoted(), [from, to] = F.scope.split('-').map(Number), one = !/\s/.test(q);
  const [eng, dict, found, esv] = await Promise.all([one ? data('eng.json') : null, api('/api/dict?q=' + encodeURIComponent(q.replace(/"/g, ''))).then(l => { const best = d => d.key.toLowerCase() === q.toLowerCase() ? d.id === 'opendict' ? 0 : 1 : 2; return l.sort((a, b) => best(a) - best(b)); }), api(`/api/search?v=${ver}&q=${encodeURIComponent(q)}&from=${from}&to=${to}`),
    S.hasKey && S.set.version === 'ESV' ? api('/api/esvsearch?q=' + encodeURIComponent(q)).catch(e => e) : null]);
  const out = [form], behind = one ? (eng[T.stem(q)] || []).filter(x => S.gloss[x[0]]) : [];
  const subject = await app.hasSubject(q.replace(/"/g, ''));
  if (subject) out.push(h('div.row', h('button.chip', { onclick: () => app.openSubject(q.replace(/"/g, '')) }, `Subject page: ${subject}`)));
  if (behind.length) {
    const top = behind[0][1], bars = (l, n) => l.length ? h('div', h('p.quiet', n), h('div.bars', l.slice(0, 7).map(([s, k]) => h('button.bar', { onclick: () => studyStrong(s) }, h('span', orig(S.gloss[s][0]), ' ', h('span.quiet', S.gloss[s][2])), h('i', { style: `width:${100 * k / top}%` }), h('b', k))))) : null;
    out.push(h('div', h('div.sub', `Original words behind “${q}”`), bars(behind.filter(x => x[0][0] === 'H'), 'Hebrew'), bars(behind.filter(x => x[0][0] === 'G'), 'Greek')));
  }
  if (dict.length) {
    const box = h('div.prose'), draw = n => h('div.row', dict.slice(0, n).map(d => h('button.chip', { onclick: async e => { for (const c of $$('.chip', e.currentTarget.parentNode)) c.setAttribute('aria-pressed', 'false'); e.currentTarget.setAttribute('aria-pressed', 'true'); const a = await api(`/api/dict/${d.id}/${d.n}`); box.replaceChildren(h('h4', `${a.key}, ${workName({ id: d.id, name: d.book })}`), ...safe(a.html), h('p', app.citeButton(() => app.cite({ id: d.id, name: d.book }, a.key, true)))); } }, `${d.key} `, h('span', { style: 'opacity:.7' }, (NICE[d.id]?.[0] || d.book).split(/[’ ]/)[0]))));
    out.push(h('div', h('div.sub', 'Dictionary articles'), draw(14), box));
  }
  if (found.total) out.push(await app.searchChart(q, ver, found.books, from, to, b => { F.scope = `${b}-${b}`; refresh('search'); }));
  const marks = q.startsWith('"') ? [q.replace(/"/g, '')] : q.split(/\s+/);
  if (esv && !(esv instanceof Error)) {
    const rows = (esv.results || []).map(r => ({ r: T.parseRef(r.reference), text: r.content })).filter(x => x.r && x.r.b >= from && x.r.b <= to);
    out.push(h('div', h('div.sub', `ESV: ${esv.total_results.toLocaleString('en-US')} verses${esv.total_results > rows.length ? `, first ${rows.length} shown` : ''}`), h('div.hits', rows.map(x => hit({ id: T.vid(x.r.b, x.r.c, x.r.v), text: x.text }, marks))), h('p.quiet', { style: 'margin-top:8px' }, 'ESV® text © Crossway, ', h('a', { href: 'https://www.esv.org', target: '_blank' }, 'www.esv.org'))));
  } else {
    if (esv) out.push(h('p.bad', esv.message));
    const list = h('div.hits'), more = h('button.btn.plain', 'Show more'); let n = 0;
    const next = () => { list.append(...found.results.slice(n, n += 40).map(v => hit(v, marks))); more.hidden = n >= found.results.length; }; more.onclick = next; next();
    out.push(h('div', h('div.sub', `${label(ver)}: ${found.total.toLocaleString('en-US')} verses${found.total > 300 ? ', first 300 listed' : ''}`), list, h('p', { style: 'margin-top:12px' }, more)));
  }
  return out;
};
function search(q) {
  q = q.trim(); if (!q) return;
  const st = q.match(/^([HhGg])0*(\d{1,4})$/);
  if (st && S.gloss[st[1].toUpperCase() + st[2]]) return studyStrong(st[1].toUpperCase() + st[2]);
  F.q = q; show('search'); refresh('search');
}

// ---------- dialogs
function dialog(title, ...body) {
  const d = $('#dialog');
  d.replaceChildren(h('header', h('h2', title), iconBtn('close', 'Close', () => d.close())), h('div.dbody', body));
  d.setAttribute('aria-label', title); d.classList.remove('wide'); if (!d.open) d.showModal(); return d;
}
function placeDialog() {
  let b = S.b; const chapters = h('div.chapters'), title = h('div.sub');
  const pickBook = n => { b = n; const bk = S.books[n - 1]; for (const e of $$('.books button', $('#dialog'))) e.setAttribute('aria-pressed', String(+e.dataset.b === n)); title.textContent = bk.name; chapters.replaceChildren(...Array.from({ length: bk.ch }, (_, i) => h('button', { 'aria-pressed': String(n === S.b && i + 1 === S.c), onclick: () => { $('#dialog').close(); go(n, i + 1); } }, i + 1))); };
  const group = (n, a, z) => h('div', h('div.sub', n), h('div.books', S.books.slice(a, z).map(x => h('button', { 'data-b': x.n, onclick: () => { pickBook(x.n); title.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); chapters.scrollIntoView({ block: 'nearest' }); } }, x.name))));
  dialog('Go to', h('div', title, chapters), group('Old Testament', 0, 39), group('New Testament', 39, 66)); pickBook(b);
}
function keyDialog() {
  const f = h('input.field', { type: 'password', autocomplete: 'off', placeholder: 'Paste your key', 'aria-label': 'ESV key' }), msg = h('p.bad'), b = h('button.btn', 'Turn on the ESV');
  const form = h('form.row', { style: 'flex-wrap:nowrap', onsubmit: async e => {
    e.preventDefault(); if (!f.value.trim()) { msg.textContent = 'Paste your key first.'; return; } b.disabled = true; b.textContent = 'Checking…'; msg.textContent = '';
    try { S.hasKey = (await api('/api/key', { method: 'POST', body: JSON.stringify({ key: f.value }) })).hasKey; S.set.version = 'ESV'; S.word = null; $('#dialog').close(); toast('The ESV is on'); bar(); await load(); saveSet(); refresh('verse'); }
    catch (x) { msg.textContent = x.message; } finally { b.disabled = false; b.textContent = 'Turn on the ESV'; }
  } }, f, b);
  dialog('Turn on the ESV', h('p', 'Crossway, the ESV’s publisher, gives each reader a free key for personal, non-commercial use. You only do this once.'),
    h('ol.steps', h('li', 'Open ', h('a', { href: 'https://api.esv.org/', target: '_blank', rel: 'noreferrer' }, 'api.esv.org'), ' and create a free account, or sign in.'), h('li', 'Create an API application there. For the name, “Personal Bible study” is enough.'), h('li', 'Copy the key it gives you and paste it here.')), form, msg,
    empty(`The key stays on ${HERE()} and is sent only to Crossway. Chapters load as you open them, and the most recent ones (up to 500 verses, Crossway’s limit) stay available offline. Their terms do not allow the ESV text to be processed by AI, so Lantern’s word notes use lexicons and rules instead.`));
}
function libraryDialog() {
  const msg = h('p', { role: 'status' }), file = h('input', { type: 'file', multiple: true, hidden: true, onchange: () => add(file.files, kind) });
  let kind = '';
  const choose = k => { kind = k; file.accept = k === 'commentary' ? '.zip,.txt,.md,.json' : ''; file.click(); };
  const works = h('div');
  const draw = () => {
    const row = m => h('label.work', m.kind === 'commentary' ? h('input', { type: 'checkbox', checked: S.set.shown.includes(m.id), onchange: e => { S.set.shown = e.target.checked ? [...S.set.shown, m.id] : S.set.shown.filter(x => x !== m.id); saveSet(); refresh('verse'); } }) : h('span', { style: 'width:17px' }),
      h('span', h('b', workName(m)), ...app.stand(m), h('div.quiet', m.user ? `Added by you, ${m.count.toLocaleString('en-US')} ${m.kind === 'commentary' ? 'notes' : 'articles'}` : NICE[m.id]?.[1])),
      m.user ? h('button.link', { onclick: async e => { e.preventDefault(); if (e.target.dataset.sure) { S.lib = await api('/api/library/' + m.id, { method: 'DELETE' }); S.set.shown = S.set.shown.filter(x => x !== m.id); saveSet(); draw(); refresh('verse'); } else { e.target.dataset.sure = 1; e.target.textContent = `${TAP()} again to remove`; } } }, 'Remove') : null);
    const rename = m => {
      const abbr = h('input.field', { value: m.abbr, maxLength: 10, 'aria-label': 'Short name', style: 'width:7em' }), name = h('input.field', { value: m.name, maxLength: 120, 'aria-label': 'Full name', style: 'flex:1;width:auto' });
      return h('form.row.work-edit', { onsubmit: e => { e.preventDefault(); if (!abbr.value.trim() || !name.value.trim()) return; (S.set.names ||= {})[m.id] = { abbr: abbr.value.trim(), name: name.value.trim() }; saveSet(); draw(); bar(); credit(); refresh('verse'); if (S.shown === m.id) load(); } }, abbr, name, h('button.btn', 'Save'));
    };
    const bibleRow = m => { const box = h('div.work', h('b.abbr', m.abbr), h('span', h('b', m.name), h('div.quiet', `${m.count.toLocaleString('en-US')} verses${m.books.length < 66 ? ` in ${m.books.length} books` : ''}`)),
      h('span.row', S.shown === m.id ? null : h('button.link', { onclick: () => { $('#dialog').close(); setVersion(m.id); } }, 'Read'), h('button.link', { onclick: () => box.replaceWith(rename(m)) }, 'Rename'), h('button.link', { onclick: async e => {
        if (!e.target.dataset.sure) { e.target.dataset.sure = 1; e.target.textContent = `${TAP()} again to remove`; return; }
        S.lib = await api('/api/library/' + m.id, { method: 'DELETE' }); delete S.set.names?.[m.id]; if (S.set.version === m.id) { S.set.version = S.hasKey ? 'ESV' : 'BSB'; S.word = null; await load(); } saveSet(); draw(); bar(); refresh('verse');
      } }, 'Remove'))); return box; };
    const mine = added();
    works.replaceChildren(...(app.packList(() => { draw(); refresh('verse'); }) || []), h('div.sub', 'Bibles you added'), ...(mine.length ? mine.map(bibleRow) : [empty('None yet.')]), h('div.sub', { style: 'margin-top:20px' }, 'Commentaries'), ...commentaries().map(row), h('div.sub', { style: 'margin-top:20px' }, 'Dictionaries, used in Search'), ...S.lib.filter(m => m.kind === 'dictionary').map(row));
  };
  const add = async (files, kind = '') => {
    for (const f of files) {
      msg.className = ''; msg.textContent = `Adding ${f.name}…`;
      try {
        const r = await api(`/api/library?kind=${kind}&name=${encodeURIComponent(f.name)}`, { method: 'POST', body: f });
        S.lib = r.library; for (const id of r.added) if (commentaries().some(m => m.id === id) && !S.set.shown.includes(id)) S.set.shown.unshift(id);
        const got = r.added.map(id => bible(id) || S.lib.find(m => m.id === id)), first = got.find(m => m.kind === 'bible');
        msg.textContent = `Added ${got.map(m => m.name).join(', ')}.${r.skipped ? ` ${r.skipped.toLocaleString('en-US')} verses were left out because they are outside the 66 books or could not be placed.` : ''}${r.warning ? ' Skipped: ' + r.warning : ''}`;
        if (first) { S.set.version = first.id; S.word = null; S.loaded = ''; await load(); } else show('comment');
        saveSet(); draw(); bar(); refresh('verse');
      } catch (e) { msg.className = 'bad'; msg.textContent = `${f.name}: ${e.message}`; }
    }
    file.value = '';
  };
  const drop = h('div.drop', { ondragover: e => { e.preventDefault(); drop.classList.add('over'); }, ondragleave: () => drop.classList.remove('over'), ondrop: e => { e.preventDefault(); drop.classList.remove('over'); add(e.dataTransfer.files); } }, h('div.row', { style: 'justify-content:center' }, h('button.btn', { onclick: () => choose('bible') }, 'Add a Bible'), h('button.btn', { onclick: () => choose('commentary') }, 'Add a commentary')), S.ios ? null : h('p.quiet', { style: 'margin-top:8px' }, 'or drop a file here'), file);
  draw();
  dialog('Library', drop, msg, h('details', h('summary', 'What can I add?'), h('div', h('p', h('b', 'Bibles. '), 'Any translation in a common Bible file type: OSIS, Zefania, USFX, OpenSong or other XML; USFM; JSON; CSV or Excel saved as CSV; plain text with a reference on each verse, such as “John 3:16 For God…”; SWORD modules; and unlocked MyBible, MySword or e-Sword Bibles. A zip of these works too. PDF, EPUB and Kindle books do not. Verses should be numbered as in most English Bibles.'),
    h('p', { style: 'margin-top:8px' }, `Files stay on ${HERE()}. Add only copies whose license lets you use them in other software.`), h('p', { style: 'margin-top:8px' }, h('b', 'SWORD modules. '), 'The CrossWire Bible Society offers many free Bibles, commentaries and dictionaries at ', h('a', { href: 'https://www.crosswire.org/sword/modules/', target: '_blank', rel: 'noreferrer' }, 'crosswire.org'), '. Download the zip file and add it without unpacking it.'),
    h('p', { style: 'margin-top:8px' }, h('b', 'Your own commentary. '), 'A .txt or .md file where each section starts with a reference on its own line, such as “John 3:16” or “Romans 8:28-30”.'), h('p', { style: 'margin-top:8px' }, h('b', 'Your own documents. '), 'Word files, such as sermons and lessons, open in Tools, My books.'), h('p', { style: 'margin-top:8px' }, 'Books bought in Logos are locked to Logos and cannot be added.'))), works);
}
function settingsDialog() {
  const choice = (label, opts, cur, set) => [h('span', label), h('div.seg', { style: 'justify-self:start' }, opts.map(([v, t]) => h('button', { 'aria-pressed': String(cur() === v), onclick: e => { set(v); look(); saveSet(); for (const b of e.target.parentNode.children) b.setAttribute('aria-pressed', String(b === e.target)); } }, t)))];
  const slide = (label, key, a, z) => [h('label', { htmlFor: 'set-' + key }, label), h('input', { id: 'set-' + key, type: 'range', min: a, max: z, value: S.set[key], oninput: e => { S.set[key] = +e.target.value; look(); saveSet(); } })];
  const src = (u, t, d) => h('li', h('a', { href: u, target: '_blank', rel: 'noreferrer' }, t), ' ' + d);
  dialog('Settings', h('div.set', choice('Colors', [['dark', 'Dark'], ['light', 'Light'], ['sepia', 'Sepia'], ['auto', S.ios ? 'Automatic' : 'Match my computer']], colors, v => S.set.theme = v), slide('Bible text size', 'size', 15, 32), slide('Commentary text size', 'csize', 13, 24), choice('Words of Christ', [[false, 'Plain'], [true, 'Red (ESV)']], () => S.set.red, v => S.set.red = v), choice('Lantern opens at', [['home', 'Home'], ['text', 'Where I was reading']], () => S.set.opens || 'home', v => S.set.opens = v),
    choice('Creeds and confessions', [[false, 'Show'], [true, 'Hide']], () => hides('confessions'), v => hide('confessions', v)), h('span', 'Tradition to show first'), app.traditionChoice(),
    choice('Spurgeon’s sermons', [[false, 'Show'], [true, 'Hide']], () => hides('spurgeon'), v => hide('spurgeon', v)),
    h('span', 'ESV key'), h('div.row', S.hasKey ? [h('span', `Saved on ${HERE()}`), h('button.link', { onclick: keyDialog }, 'Change'), h('button.link', { onclick: async () => { await api('/api/key', { method: 'POST', body: '{"key":""}' }); S.hasKey = false; $('#dialog').close(); bar(); await load(); refresh('verse'); } }, 'Remove')] : h('button.btn', { onclick: keyDialog }, 'Add a key')),
    h('span', 'My work'), h('div.row', h('button.btn', { onclick: () => app.backupDialog() }, 'Back up or restore'), S.ios ? null : h('span.quiet', S.folder))),
    h('details', h('summary', 'Sources and licenses'), h('ul.steps', src('https://www.openbible.info/geo/', 'OpenBible.info Bible Geocoding', 'where places were and how sure scholars are (CC BY 4.0).'), src('https://www.naturalearthdata.com', 'Natural Earth and Terrain Tiles', 'map relief, coasts and rivers. Natural Earth is public domain. Terrain Tiles were assembled by Mapzen from public elevation data, including SRTM, GMTED2010 and ETOPO1.'), src('https://github.com/STEPBible/STEPBible-Data', 'STEPBible proper names', 'people, families and places (CC BY 4.0, Tyndale House). Some of its short descriptions were first drafted with AI.'), h('li', h('b', 'Passage guide, timeline dates and journeys'), ' written for Lantern by Claude, an AI. Dates are approximate.'), src('https://github.com/openscriptures/strongs', 'Strong’s dictionaries', 'where words come from (1890, public domain; files by Open Scriptures, CC BY-SA). Put in plainer words for Lantern. The origins of about 400 important words were written by Claude, an AI.'), src('https://github.com/HistoricalChristianFaith/Commentaries-Database', 'Historical Christian Faith', 'early church writers sorted by verse, from English translations printed between 1838 and 1921 (public domain).'), src('https://github.com/iandbuchanan/confessions-corpus', 'Creeds and confessions', 'old printings checked against scans of the books, joined to their proof texts with the help of the Creeds.json, Reformed Standards and 1689 Confession projects, and Project Gutenberg’s copies of Luther (public domain). Each document names its printing.'), src('https://github.com/lyteword/chspurgeon-sermons', 'Spurgeon’s sermons', 'gathered by lyteword (CC0), with dates from elcafe7’s spurgeon-json (CC0).'), src('http://www.spurgeongems.org', 'Spurgeon Gems', 'the modern-English edition of most of the sermons, by Emmett O’Donnell. Free to share, not for sale. Each sermon says which wording it has.'), src('https://github.com/BibleAquifer', 'Open Study Notes and Open Bible Dictionary', 'adapted in 2026 by Mission Mutual from the Tyndale Open Study Notes and Tyndale Open Bible Dictionary, © 2023 Tyndale House Publishers; Open Translator’s Notes © 2024 SIL International; Biblica Study Notes © 2023 Biblica, Inc. All CC BY-SA 4.0. Converted for Lantern without the pictures.'), src('https://github.com/Clear-Bible', 'MACULA Greek and Hebrew Linguistic Datasets', 'sentence grammar, © Biblica (CC BY 4.0), with the Westminster Hebrew Syntax of the J. Alan Groves Center and the Cherith glosses. Simplified for Lantern.'), src('https://github.com/QuantForgeSoftware/lxx', 'Swete’s Septuagint, analyzed by Morpheus', 'dictionary forms of Greek Old Testament words (CC BY-SA 4.0).'), src('https://github.com/mborders/vulgata', 'Clementine Vulgate and Douay-Rheims Bible', 'public domain.'), h('li', h('b', 'What connecting words do in a sentence'), ' written for Lantern by Claude, an AI.'), src('https://openbible.com/audio/', 'The Berean Bible read aloud', 'by Bob Souer, Barry Hays and Jordan Gilbert (CC0).'), src('https://github.com/ubsicap/ubs-open-license', 'UBS dictionaries of the Greek New Testament and Biblical Hebrew', 'word meanings and their groups. © United Bible Societies (CC BY-SA 4.0). Shortened and joined to the verses for Lantern.'), src('https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2', 'MiniLM', 'the language model behind search by meaning (Apache 2.0). It was run once on the Berean Standard Bible. Searches run on this device.'), h('li', h('b', 'Subject pages, illustrations, questions and courses'), ' written for Lantern by Claude, an AI.'), src('https://openlibrary.org', 'Open Library', 'titles of printed books, only when you look up a number.'), src('https://github.com/Clear-Bible/speaker-quotations', 'MACULA speaker data', 'who speaks and where each speech begins and ends, by Clear Bible (CC BY 4.0), based on Glyssen by SIL and Faith Comes By Hearing (MIT). Names were made plainer, and the listeners added, by Claude, an AI.'), h('li', h('b', 'Greek Old Testament'), ' edited by Lancelot Brenton, 1851 (typed text by the Brenton LXX print project, CC0), with his English translation updated by Adam Boyd. Public domain.'), h('li', h('b', 'Old Testament in the New, manuscript differences and the Gospels side by side'), ' written for Lantern by Claude, an AI. Not checked by a scholar.'), src('https://www.esv.org', 'ESV®', 'text © Crossway, fetched with your key for personal use. Not for commercial use.'), src('https://github.com/STEPBible/STEPBible-Data', 'STEPBible.org, Tyndale House Cambridge', 'Hebrew and Greek texts, grammar and lexicons, CC BY 4.0; ESV word tags, CC BY-NC 4.0. Reformatted for Lantern; repeated words in a verse are matched in order.'), h('li', 'Definitions and explanations of 11,536 Greek and Hebrew words and names: written for Lantern in 2026 by Claude, an AI made by Anthropic, without the ESV text. The other 1,668 are rare names, put together from STEPBible’s name records.'), h('li', 'Brown-Driver-Briggs Hebrew lexicon, 1906, public domain. Unabridged digital text prepared by Eliran Wong. Liddell-Scott-Jones Greek lexicon, from STEPBible.'), src('https://berean.bible', 'Berean Standard Bible', 'and its translation tables, public domain.'), src('https://www.openbible.info/labs/cross-references/', 'OpenBible.info', 'cross references, CC BY.'), src('https://www.crosswire.org/sword/modules/', 'CrossWire Bible Society', 'digital editions of the commentaries and dictionaries. Robertson’s Word Pictures: copyrighted, free non-commercial distribution. The others are public domain.'), h('li', 'Fonts: Literata, Figtree and Noto Serif Hebrew, SIL Open Font License.'))));
}
/** The colors chosen in Settings. Until something is chosen, the computer program is dark and the phone follows the device. */
const colors = () => S.set.theme || (S.ios ? 'auto' : 'dark');
function look() {
  const dark = matchMedia('(prefers-color-scheme:dark)').matches, r = document.documentElement;
  const pick = colors();
  r.dataset.theme = pick === 'auto' ? dark ? 'dark' : 'light' : pick; r.classList.toggle('redletter', S.set.red);
  r.style.setProperty('--size', S.set.size + 'px'); r.style.setProperty('--csize', S.set.csize + 'px');
  $('meta[name=theme-color]').content = getComputedStyle(r).getPropertyValue('--desk').trim(); // the title bar of the window
  native?.postMessage({ theme: pick === 'auto' ? '' : pick });
}

// ---------- hover
let tipT;
function hideTip() { clearTimeout(tipT); $('#tip').hidden = true; }
function tip(at, kids) {
  const t = $('#tip'); t.replaceChildren(...[kids].flat(2).filter(Boolean)); t.hidden = false;
  const r = at.getClientRects()[0] || at.getBoundingClientRect(), b = t.getBoundingClientRect();
  t.style.left = Math.max(8, Math.min(innerWidth - b.width - 8, r.left + r.width / 2 - b.width / 2)) + 'px';
  t.style.top = (r.top - b.height - 9 > 4 ? r.top - b.height - 9 : r.bottom + 9) + 'px';
}
// Only for a mouse: on a touch screen a tap opens the word or passage itself.
document.addEventListener('pointerover', e => {
  if (e.pointerType !== 'mouse') return;
  const w = e.target.closest?.('.w'), a = e.target.closest?.('[data-go]'), f = e.target.closest?.('.fn');
  hideTip(); if (!w && !a && !f) return;
  tipT = setTimeout(async () => {
    if (f) return tip(f, f.dataset.note);
    if (a) { const v = await api(`/api/verses?v=${quoted()}&ids=${a.dataset.go}`).catch(() => []); if (a.isConnected && a.matches(':hover') && v[0]?.text) tip(a, [h('b', T.refName(v[0].id)), h('div.q', v[0].text.length > 420 ? v[0].text.slice(0, 410) + '…' : v[0].text)]); return; }
    const x = S.words[w.dataset.i]; if (!x?.link || !x.link.exact) return;
    const [s, oi] = x.link.list[0], o = S.orig[x.v]?.[oi], g = S.gloss[s]; if (!g) return;
    tip(w, [h('div.o', orig(o?.t || g[0])), h('div', h('em', o?.x || g[1]), '  ', contextSense(o?.c) || g[2])]);
  }, w ? 260 : 200);
});

// ---------- the other tools, each in its own file
const app = { h, $, $$, icon, iconBtn, api, data, S, T, VIEWS, save, saveSet, saveNotes, saveNow, dropSaves, toast, dialog, empty, orig, go, show, refresh, setTab, hit, marked, linkify, refLink, safe, quoted, label, chapterName, drawPanels, markVerse, step, nextOf, prevOf, followVerse, commentaries, workName, workAbout: id => NICE[id]?.[1] || '', copy, noteParts, keyWords, studyStrong, pickOriginal, shard, plainStrong, search, hides, hide, versions: () => [...BUILT_IN, ...added()], toolNames: () => ({ ...TABS, ...TOOLS }) };
for (const part of [sources, packs, phone, backup, lexicon, notecore, study, notebook, topics, plans, find, guide, atlas, speakers, quotes, diagram, manuscripts, gospels, subjects, say, meaning, senses, charts, books, sermons, preach, courses, listen, fathers, confessions, spurgeon, sentence, ancient, home, notespace]) part(app);

// ---------- wiring
$('#text').addEventListener('click', e => {
  const vn = e.target.closest('.vn'), w = e.target.closest('.w'), f = e.target.closest('.fn');
  if (f && app.touch) return tip(f, f.dataset.note);
  if (vn) { const v = +vn.dataset.v; if ((e.shiftKey || app.touch && !$('#versebar').hidden) && S.v && v > S.v) S.end = v; else if (S.v === v && (!S.end || app.touch) && !$('#versebar').hidden) { S.end = 0; bar(); return markVerse(); } else { S.v = v; S.end = 0; } bar(); markVerse(true); saveSet(); refresh('verse'); }
  else if (w && getSelection().isCollapsed) { hideTip(); pick(+w.dataset.i); }
});
$('#text').addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.vn')) { e.preventDefault(); e.target.click(); } });
$('#reader').addEventListener('scroll', hideTip, { passive: true });
$('#prev').onclick = () => step(-1); $('#next').onclick = () => step(1);
$('#back').onclick = () => travel(S.past, S.future); $('#forward').onclick = () => travel(S.future, S.past);
$('#place').onclick = placeDialog; $('#library').onclick = libraryDialog; $('#settings').onclick = settingsDialog;
$('#version select').onchange = e => setVersion(e.target.value);
$('#omni').addEventListener('submit', e => { e.preventDefault(); const q = $('#q').value, r = T.parseRef(q); if (!q.trim()) return; $('#q').blur(); if (r) { go(r.b, r.c, r.v, r.end); $('#q').value = ''; } else app.search(q); });
document.addEventListener('keydown', e => {
  if (!e.defaultPrevented && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); $('#q').focus(); $('#q').select(); }
  if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); travel(S.past, S.future); }
  if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); travel(S.future, S.past); }
  if (e.key === 'Escape' && !$('#dialog').open) { hideTip(); markVerse(); }
});
$('#dialog').addEventListener('click', e => { if (e.target === $('#dialog')) $('#dialog').close(); });
for (const g of $$('.grip')) g.addEventListener('pointerdown', e => {
  if (narrow.matches) return; // the sheet in phone.js
  e.preventDefault(); g.setPointerCapture(e.pointerId); g.classList.add('on');
  const k = g.dataset.side === 'a' ? 'a' : 'bw', x0 = e.clientX, w0 = S.set[k], other = two(S) ? S.set[k === 'a' ? 'bw' : 'a'] + 14 : 0;
  g.onpointermove = m => { S.set[k] = Math.round(Math.max(300, Math.min(innerWidth - other - 370, w0 + x0 - m.clientX))); document.documentElement.style.setProperty(k === 'a' ? '--a' : '--b', S.set[k] + 'px'); };
  g.onpointerup = () => { g.onpointermove = g.onpointerup = null; g.classList.remove('on'); saveSet(); };
});
matchMedia('(prefers-color-scheme:dark)').addEventListener('change', look);

(async () => {
  try {
    const s = await api('/api/start');
    S.books = s.books; S.lib = s.library; S.extras = s.extras || {}; S.hasKey = s.hasKey; S.folder = s.folder; S.ios = s.platform === 'ios'; document.documentElement.classList.toggle('ios', S.ios);
    S.set = { ...DEFAULTS, ...s.state.settings }; S.marks = s.state.marks || {}; for (const k of ['notes', 'folders', 'topics', 'studies', 'plans', 'memory', 'diagrams', 'shelf', 'sermons', 'stories']) S[k] = s.state[k] || []; S.courses = s.state.courses || {}; app.fixNotes();
    if (!S.set.newer && S.lib.some(m => m.id === 'openstudy')) { S.set.newer = 1; if (!S.set.shown.includes('openstudy')) S.set.shown = ['openstudy', ...S.set.shown]; } // once, when these notes first came
    if (S.set.split === null) S.set.split = innerWidth >= 1340;
    T.setBooks(S.books); look();
    if (!S.ios) new EventSource('/api/alive'); // tells the desktop program that its window is open
    const [b, c, v] = S.set.place || [43, 3, 0]; S.b = b; S.c = c; S.v = v || 0;
    if (S.set.opens !== 'text') app.home(true);
    bar(); await load(); if (S.v) jump(S.v); drawPanels();
  } catch (e) { $('#text').replaceChildren(h('p.bad', e.message)); }
})();
