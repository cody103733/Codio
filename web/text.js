// Pure text helpers: word splitting, stemming, references, and lining up the
// ESV's words with the word tags. No page access here, so it can be tested alone.

const IRREGULAR = Object.fromEntries(`gave given>give went gone goes>go came>come said says>say saw seen>see took taken>take made>make did done does>do knew known>know men>man women>woman children>child brought>bring spoke spoken>speak told>tell found>find left>leave sent>send stood>stand sat>sit slew slain>slay fell fallen>fall ate eaten>eat was were is are am been being>be has had having>have kept>keep built>build dwelt>dwell fled>flee heard>hear held>hold led>lead lost>lose meant>mean met>meet paid>pay rose risen arose arisen>rise sought>seek sold>sell struck>strike taught>teach thought>think understood>understand wrote written>write chose chosen>choose drew drawn>draw feet>foot lives>life wives>wife began begun>begin bore born borne>bear broke broken>break became>become swore sworn>swear threw thrown>throw laid>lay lay lain>lie brethren>brother fought>fight bought>buy caught>catch bound>bind hid hidden>hide wept>weep slept>sleep wore worn>wear forgot forgotten>forget`
  .split(/ (?=[a-z ]+>[a-z]+)/).flatMap(g => { const [a, b] = g.split('>'); return a.trim().split(' ').map(w => [w, b]); }));

export function stem(word) {
  let w = word.toLowerCase().replace(/[’]/g, "'").replace(/'s?$/, '').replace(/[^a-z'-]/g, '');
  if (IRREGULAR[w]) w = IRREGULAR[w];
  else {
    for (const [suffix, rep, min] of [['iness', 'y', 3], ['ies', 'y', 2], ['ied', 'y', 2], ['sses', 'ss', 2], ['shes', 'sh', 2], ['ches', 'ch', 2], ['xes', 'x', 2], ['eth', '', 3], ['ing', '', 3], ['ed', '', 3], ['ly', '', 4], ['s', '', 3]]) {
      if (!w.endsWith(suffix) || w.length - suffix.length < min) continue;
      if (suffix === 's' && /(ss|us|is)$/.test(w)) continue;
      if (suffix === 'ed' && w.endsWith('eed')) continue;
      w = w.slice(0, -suffix.length) + rep;
      if ((suffix === 'ing' || suffix === 'ed') && /([^lsz])\1$/.test(w)) w = w.slice(0, -1);
      break;
    }
  }
  return w.length > 3 && w.endsWith('e') ? w.slice(0, -1) : w;
}

const SMALL = new Set('a an the and or of to in on at by for with from his her their its my your our he she it they we you i him them us me that this these those who which whom be is are was were been am will shall would should may might can could has have had do did does not o then so but as into unto upon out up also even let one\'s himself themselves someone something etc'.split(' '));
/** Greek in English letters, with the h in front: the source writes “ohutos” for “houtos”. */
export const roman = (s, strong) => strong[0] === 'G' ? s.replace(/(^|[ ,])([aeou])h([iu])/g, '$1h$2$3') : s;
export const isSmall = w => SMALL.has(w.toLowerCase());

/** Stems of the words that carry meaning; all words when there are none. */
export function stems(phrase) {
  const ws = (phrase || '').replace(/<[^>]*>/g, ' ').match(/[A-Za-z][A-Za-z'’-]*/g) || [];
  const big = ws.filter(w => !isSmall(w));
  return new Set((big.length ? big : ws).flatMap(w => w.includes('-') ? [stem(w), ...w.split('-').map(stem)] : [stem(w)]).filter(Boolean));
}
export const overlap = (a, b) => { for (const x of a) if (b.has(x)) return true; return false; };

/** Splits text into words. Numerals are marked because the tags do not count them. */
export function splitWords(text) {
  const out = [];
  for (const m of text.matchAll(/\d[\d,]*|[\p{L}\u0300-\u036f]+(?:['’][\p{L}]+)*['’]?/gu)) {
    let w = m[0];
    if (/['’]$/.test(w) && !/s['’]$/i.test(w)) w = w.slice(0, -1);
    out.push({ w, start: m.index, end: m.index + w.length, num: /^\d/.test(w) });
  }
  return out;
}

/**
 * Lines up the words of one verse with its tags.
 * words: [{w, num, joined}] where joined means "hyphenated to the previous word".
 * tags:  [[positions], [[strong, wordIndex]...], numeral?]
 * hints: one Set of expected stems per tag.
 * Returns, for each word, {tag, exact} or null.
 *
 * Tag positions count words in the 2011/2016 text. Later wording changes and
 * different ways of counting hyphenated words can shift them, so each tag may
 * slide a few places when the words around it fit better there.
 */
export function align(words, tags, hints) {
  let best = null;
  for (const joinHyphens of [false, true]) {
    const units = [];
    words.forEach((w, i) => {
      if (w.num) return;
      if (joinHyphens && w.joined && units.length) units[units.length - 1].push(i);
      else units.push([i]);
    });
    const r = slide(words, units, tags, hints);
    if (!best || r.score > best.score) best = r;
    if (!words.some(w => w.joined)) break;
  }
  const out = words.map(() => null);
  tags.forEach((t, ti) => {
    if (t.length > 2) {
      const i = words.findIndex((w, k) => w.num && !out[k] && +w.w.replace(/,/g, '') === t[2]);
      if (i >= 0) { out[i] = { tag: ti, exact: true }; return; }
    }
    for (const p of t[0]) for (const i of best.units[p - 1 + best.shift[ti]] || []) if (!out[i]) out[i] = { tag: ti, exact: true };
  });
  // Untagged words ("the", "of", "will") belong with the tagged word they lead into.
  let next = null;
  for (let i = words.length - 1; i >= 0; i--) {
    if (out[i]) next = out[i].tag;
    else if (next !== null) out[i] = { tag: next, exact: false };
  }
  let prev = null;
  for (let i = 0; i < words.length; i++) {
    if (out[i]) prev = out[i].tag;
    else if (prev !== null) out[i] = { tag: prev, exact: false };
  }
  return out;
}

const REACH = 5;
function slide(words, units, tags, hints) {
  const live = tags.map((t, i) => i).filter(i => tags[i][0].length);
  const unitStems = units.map(u => stems(u.map(i => words[i].w).join(' ')));
  const n = 2 * REACH + 1;
  let prev = Array(n).fill(0).map((_, d) => -0.8 * Math.abs(d - REACH));
  const back = [];
  for (const ti of live) {
    const cur = Array(n).fill(-1e9), from = Array(n).fill(0);
    for (let d = 0; d < n; d++) {
      let s = 0;
      for (const p of tags[ti][0]) {
        const u = p - 1 + d - REACH;
        if (u < 0 || u >= units.length) s -= 2;
        else if (overlap(unitStems[u], hints[ti])) s += 1 / tags[ti][0].length;
      }
      for (let e = 0; e < n; e++) {
        const v = prev[e] + s - (e === d ? 0 : 1.6 + 0.2 * Math.abs(e - d));
        if (v > cur[d]) { cur[d] = v; from[d] = e; }
      }
    }
    back.push(from); prev = cur;
  }
  let d = prev.indexOf(Math.max(...prev));
  const score = live.length ? prev[d] : 0, shift = tags.map(() => 0);
  for (let k = live.length - 1; k >= 0; k--) { shift[live[k]] = d - REACH; d = back[k][d]; }
  return { score, shift, units };
}

/** Many files run a psalm's title into verse 1. Returns [title, rest], or null when there is none. known is the title in another version. */
export function splitTitle(text, known) {
  const want = stems(known), long = splitWords(known).length;
  let best = null;
  for (const m of text.matchAll(/[.}>\])]+\s+(?=\S)/g)) {
    const title = text.slice(0, m.index + m[0].length).trim(), n = splitWords(title).length, got = stems(title);
    const shared = [...got].filter(x => want.has(x)).length, off = Math.abs(n - long);
    if (shared >= Math.max(1, Math.min(want.size, got.size) / 2) && n < long * 2 + 3 && (!best || off < best.off)) best = { off, at: m.index + m[0].length };
  }
  return best && [text.slice(0, best.at).trim(), text.slice(best.at)];
}

/** Describes a verse of the tagged translation for match(). bsb: [[english, after, strong, wordIndex]...]. */
export function tokens(bsb, orig, gloss, sense) {
  return bsb.filter(k => k[2]).map(k => {
    const wide = new Set(), o = orig[k[3]], add = s => { for (const x of stems(s)) wide.add(x); };
    if (gloss[k[2]]) add(gloss[k[2]][2]);
    if (o) { add((o.g || '').replace(/<[^>]*>/g, '')); add(sense(o.c)); }
    return { strong: k[2], oi: k[3], near: stems(k[0]), wide };
  });
}

/**
 * Lines up the words of a verse with the original words when the translation
 * carries no word tags, by comparing it with a tagged translation of the verse.
 * tokens: [{strong, oi, near, wide}] in the tagged translation's order, where near
 * holds the stems of its wording and wide those of the lexicon's.
 * english: stem to [[strong, count]...], the originals each English word stands for anywhere.
 * Returns, for each word, {tag, exact, guess} or null. guess marks a word that was
 * placed only by its position between two sure ones.
 */
export function match(words, tokens, english = {}) {
  const out = words.map(() => null), big = [], live = [];
  words.forEach((w, i) => { if (!w.num && !isSmall(w.w)) big.push(i); });
  tokens.forEach((t, i) => { if (t.near.size && ![...t.near].every(isSmall)) live.push(i); });
  const at = words.map(w => stems(w.w)), pairs = [];
  big.forEach((i, x) => live.forEach((k, y) => {
    const t = tokens[k], fit = overlap(at[i], t.near) ? 3 : overlap(at[i], t.wide) ? 2 : [...at[i]].some(s => Object.hasOwn(english, s) && english[s].some(e => e[0] === t.strong && e[1] > 1)) ? 1.6 : 0;
    const score = fit - 2 * Math.abs(x / big.length - y / live.length);
    if (fit && score > 1.2) pairs.push([score, i, k]);
  }));
  pairs.sort((a, b) => b[0] - a[0]);
  const used = new Map();
  for (const [, i, k] of pairs) {
    if (out[i]) continue;
    const mine = used.get(k) || [];
    // One original word may need several English ones, but not the same one twice.
    if (mine.some(j => Math.abs(j - i) > 4 || overlap(at[j], at[i]))) continue;
    out[i] = { tag: k, exact: true }; used.set(k, [...mine, i]);
  }
  // Unplaced words between two placed neighbours take the originals left over between them, when the counts agree.
  for (let x = 0; x < big.length; x++) {
    if (out[big[x]]) continue;
    let end = x; while (end + 1 < big.length && !out[big[end + 1]]) end++;
    if (end - x < 3) {
      const a = x ? live.indexOf(out[big[x - 1]].tag) : -1, b = end + 1 < big.length ? live.indexOf(out[big[end + 1]].tag) : live.length;
      const free = b > a ? live.slice(a + 1, b).filter(k => !used.has(k)) : [];
      if (free.length === end - x + 1) free.forEach((k, j) => { out[big[x + j]] = { tag: k, exact: true, guess: true }; used.set(k, [big[x + j]]); });
    }
    x = end;
  }
  // Small words lean on the next placed word, unless an unplaced one stands between.
  let next = null;
  for (let i = words.length - 1; i >= 0; i--) {
    if (out[i]) next = out[i].tag;
    else if (words[i].num || !isSmall(words[i].w)) next = null;
    else if (next !== null) out[i] = { tag: next, exact: false };
  }
  return out;
}

// ---------- references
let BOOKS = [], KEYS = new Map();
const EXTRA = { ps: 19, psalm: 19, pss: 19, psa: 19, jn: 43, joh: 43, jhn: 43, mt: 40, mk: 41, mr: 41, mrk: 41, mar: 41, lk: 42, lu: 42, ac: 44, ro: 45, rm: 45, '1co': 46, '2co': 47, ga: 48, php: 50, phm: 57, phil: 50, philem: 57, '1th': 52, '2th': 53, heb: 58, he: 58, jas: 59, jam: 59, '1pe': 60, '2pe': 61, '1jo': 62, '2jo': 63, '3jo': 64, '1jn': 62, '2jn': 63, '3jn': 64, re: 66, rv: 66, rev: 66, ge: 1, gn: 1, ex: 2, le: 3, lv: 3, nu: 4, nm: 4, de: 5, dt: 5, jos: 6, jdg: 7, jud: 7, ru: 8, '1sa': 9, '2sa': 10, '1ki': 11, '2ki': 12, '1ch': 13, '2ch': 14, ezr: 15, ne: 16, es: 17, pr: 20, prov: 20, ec: 21, qoh: 21, so: 22, ss: 22, song: 22, canticles: 22, songofsongs: 22, sng: 22, isa: 23, is: 23, jer: 24, la: 25, eze: 26, ezk: 26, da: 27, dn: 27, ho: 28, joe: 29, jol: 29, am: 30, ob: 31, jon: 32, mic: 33, na: 34, nam: 34, hab: 35, zep: 36, hag: 37, zec: 38, mal: 39, acts: 44, jude: 65, tit: 56, eph: 49, col: 51 };
export function setBooks(books) {
  BOOKS = books; KEYS = new Map(Object.entries(EXTRA));
  for (const b of books) for (const k of [b.name, b.osis, b.id]) KEYS.set(k.toLowerCase().replace(/[\s.]/g, ''), b.n);
}
export function findBook(s) {
  const k = s.toLowerCase().replace(/^(iii|ii|i)\s+/, m => ({ i: 1, ii: 2, iii: 3 })[m.trim()]).replace(/[\s.]/g, '');
  if (KEYS.has(k)) return KEYS.get(k);
  if (k.length < 2) return 0;
  const hit = BOOKS.find(b => b.name.toLowerCase().replace(/\s/g, '').startsWith(k));
  return hit ? hit.n : 0;
}
const REF = /^\s*((?:[1-3]|i{1,3})?\s*[a-z][a-z .]*?)\s*(?:[ .]\s*)?(\d{1,3})?(?:\s*[:.]\s*(\d{1,3}))?(?:\s*[-–]\s*(?:(\d{1,3})\s*[:.]\s*)?(\d{1,3}))?\s*(?:,.*)?$/i;
/** "John 3:16-18", "1Cor.13.4" or "Joh 3:16" to {b, c, v, end}, or null. here fills in a missing book. */
export function parseRef(s, here) {
  if (!s) return null;
  s = s.replace(/^[A-Za-z]+:(?=\S)/, '').trim();
  const osis = s.match(/^(\w+)\.(\d+)(?:\.(\d+))?(?:-(?:(\w+)\.(\d+)\.)?(\d+))?/);
  if (osis && findBook(osis[1])) return check({ b: findBook(osis[1]), c: +osis[2], v: +osis[3] || 0, end: osis[6] && (!osis[5] || osis[5] === osis[2]) ? +osis[6] : 0 });
  if (here && /^\d/.test(s)) {
    const l = s.match(/^(\d+)(?:[:.](\d+))?(?:[-–](\d+))?$/);
    if (l) return check(l[2] ? { b: here.b, c: +l[1], v: +l[2], end: +l[3] || 0 } : { b: here.b, c: here.c, v: +l[1], end: +l[3] || 0 });
  }
  const m = s.match(REF);
  if (!m) return null;
  const b = findBook(m[1]);
  if (!b) return null;
  const r = { b, c: +m[2] || 1, v: +m[3] || 0, end: m[5] && !m[4] && m[3] ? +m[5] : 0 };
  if (BOOKS[b - 1].ch === 1 && m[2] && !m[3]) { r.v = r.c; r.c = 1; }
  return check(r);
}
function check(r) {
  const b = BOOKS[r.b - 1];
  if (!b || r.c < 1 || r.c > b.ch || r.v > Math.max(b.v[r.c - 1] + 2, 1)) return null;
  if (r.end <= r.v) r.end = 0;
  return r;
}
export const vid = (b, c, v) => b * 1000000 + c * 1000 + v;
export const unvid = n => ({ b: Math.floor(n / 1000000), c: Math.floor(n / 1000) % 1000, v: n % 1000 });
export function refName(n, end) {
  const { b, c, v } = typeof n === 'number' ? unvid(n) : n;
  const e = end || (typeof n === 'object' && n.end) || 0;
  const name = b === 19 ? 'Psalm' : BOOKS[b - 1].name;
  return `${name} ${c}${v ? ':' + v : ''}${e ? '–' + (e > 1000 ? e % 1000 : e) : ''}`;
}
const NAMES = '(?:[1-3]\\s?)?(?:Gen(?:esis)?|Ge|Exod?(?:us)?|Lev(?:iticus)?|Le|Num(?:bers)?|Nu|Deut?(?:eronomy)?|Josh?(?:ua)?|Judges|Judg|Jdg|Ruth?|Ru|Sam(?:uel)?|Sa|Kings?|Kgs|Ki|Chron(?:icles)?|Chr?|Ezra?|Neh(?:emiah)?|Ne|Esth?(?:er)?|Job|Psalms?|Psa?|Prov(?:erbs)?|Pr|Eccl?(?:esiastes)?|Song(?:\\sof\\s(?:Solomon|Songs))?|Sng|So|Isa(?:iah)?|Jer(?:emiah)?|Lam(?:entations)?|Ezek?(?:iel)?|Eze|Ezk|Dan(?:iel)?|Da|Hos(?:ea)?|Joel?|Amos|Am|Obad?(?:iah)?|Jon(?:ah)?|Mic(?:ah)?|Nah(?:um)?|Hab(?:akkuk)?|Zeph?(?:aniah)?|Hag(?:gai)?|Zech?(?:ariah)?|Mal(?:achi)?|Matt?(?:hew)?|Mt|Mark?|Mrk|Mr|Mk|Luke?|Lu|Lk|John|Jhn|Joh|Jn|Jo|Acts?|Ac|Rom(?:ans)?|Ro|Cor(?:inthians)?|Co|Gal(?:atians)?|Ga|Eph(?:esians)?|Phil(?:ippians)?|Php|Col(?:ossians)?|Thess?(?:alonians)?|Th|Tim(?:othy)?|Ti|Tit(?:us)?|Philem(?:on)?|Phm|Heb(?:rews)?|Jas|James|Jam|Pet(?:er)?|Pe|Jude|Rev(?:elation)?|Re)';
export const REF_IN_TEXT = new RegExp(`\\b${NAMES}\\.?\\s?\\d{1,3}:\\d{1,3}(?:[-–]\\d{1,3})?`, 'g');
