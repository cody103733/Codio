// Works out the likely senses of a word and the reasons an English rendering fits.
// The explanations were written beforehand, word by word (words/*.txt), without the
// ESV text. Here plain rules pick the one that matches the English word on screen.
// Nothing is sent anywhere, and no AI reads the ESV text.
import { stem, stems, overlap, parseRef } from './text.js';
import { noteFor } from './notes.js';

const strip = h => (h || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

/** "beginning»first:1_beginning" to "beginning". */
export function contextSense(c) {
  if (!c) return '';
  const s = c.split('»')[0].split('@')[0].replace(/_/g, ' ').replace(/^[\s:]+/, '').split(';')[0].replace(/\[.*?\]/g, '').trim();
  return /^\W*$/.test(s) ? '' : s;
}

/** Breaks a lexicon entry into [{label, depth, text, refs}]. */
export function senses(html, hebrew) {
  if (!html) return [];
  const out = [];
  if (hebrew) {
    for (const raw of html.split(/<br\s*\/?>/i)) {
      const t = strip(raw).replace(/\s*\(([^()]*H\d{4}\w?)\)/g, '');
      if (!t || /^(:|Also means|Combined with|Another )/i.test(t)) continue;
      const m = t.match(/^(\d+[a-z]?\d*[a-z]?\d*)\)\s*(.*)/i);
      out.push({ label: m ? m[1] : '', depth: m ? m[1].match(/\d+|[a-z]+/gi).length : 1, text: m ? m[2] : t, refs: [] });
    }
    return out.filter(s => s.text);
  }
  const body = html.replace(/<re>[\s\S]*?<\/re>/gi, '').replace(/\[in LXX[\s\S]*?\]/gi, '').replace(/\(AS\)\s*$/, '');
  for (const raw of body.split(/<br\s*\/?>/i)) {
    const refs = [...raw.matchAll(/<ref='([^']*)'>/g)].map(m => m[1]);
    let t = strip(raw.replace(/<\/?ref[^>]*>/g, ' ')).replace(/\s+([,;.)])/g, '$1');
    if (!t || (!out.length && /^[\u0370-\u03ff\u1f00-\u1fff][^a-z]*$/.test(t))) continue;
    const m = t.match(/^__\s*(\([a-z]+\)|\([ivx]+\)|\d+|[IVX]+)\.?\s*(.*)/i);
    if (m) t = m[2]; else t = t.replace(/^__\s*/, '');
    if (/[a-z]{2}/i.test(t.replace(/\([^)]*\)/g, '')) || refs.length) out.push({ label: m ? m[1].replace(/[()]/g, '') : '', depth: m && /^\(/.test(m[1]) ? 2 : 1, text: t, refs });
  }
  return out;
}

const cites = (s, verse) => s.refs.some(r => {
  const p = parseRef(r.split(/[,;]/)[0]);
  if (!p) return false;
  const base = p.b * 1000000 + p.c * 1000;
  return Math.floor(verse / 1000) === base / 1000 && (p.v === verse % 1000 || r.split(/[,;]/).slice(1).some(x => /^\s*\d+\s*$/.test(x) && +x === verse % 1000));
});

export function grammar(code, table) {
  const parts = !code ? [] : /^[HA]/.test(code) && !code.includes('-') && !/^(ADV|ARAM|HEB|A)$/.test(code) ? code.split('/').map((p, i) => i ? code[0] + p : p) : [code];
  return parts.map(p => {
    const f = {};
    for (const x of (table[p] || '').replace(/\(hence [^)]*\)/g, '').split(';')) { const [k, v] = x.split('='); if (v) f[k.trim()] = v.trim(); }
    return f;
  });
}
const PERSON = { '1st': 'first person', '2nd': 'second person', '3rd': 'third person', First: 'first person', Second: 'second person', Third: 'third person' };
export function describe(f) {
  if (!f || !f.Function) return '';
  const w = [f.Stem, f.Tense, f.Voice, f.Mood, f.Form && f.Form !== 'Common' ? f.Form : '', PERSON[f.Person] || f.Person, f.Case, f.Gender, f.Number, f.State && f.State !== 'Absolute' ? f.State : ''].filter(Boolean).join(' ').toLowerCase();
  return `${f.Function}${w ? ', ' + w : ''}`;
}

function grammarReason(f, english) {
  const e = english.toLowerCase();
  if (f.Function === 'Verb') {
    if (/Imperative/.test(f.Mood || f.Form || '')) return 'The verb is an imperative, so the English is a command or request.';
    if (f.Stem) {
      if (/^(Niphal|Pual|Hophal)/.test(f.Stem)) return `The ${f.Stem} stem is usually passive${/^Niphal/.test(f.Stem) ? ' or reflexive' : ''}, so the subject receives the action.`;
      if (/^Hiphil/.test(f.Stem)) return 'The Hiphil stem is usually causative: making something happen.';
      if (/^Hit?h?pael/.test(f.Stem)) return 'The Hithpael stem usually turns the action back on the subject.';
      if (/^Piel/.test(f.Stem)) return 'The Piel stem often marks a stronger or completed form of the action.';
    }
    if (/Passive/.test(f.Voice || '') && !/Middle|Deponent/.test(f.Voice)) return 'The verb is passive, so the subject receives the action.';
    if (/Subjunctive/.test(f.Mood || '')) return 'The subjunctive marks purpose or possibility, which English shows with words such as “may”, “might” or “should”.';
    if (/Participle/.test(f.Form || '')) return 'It is a participle, a verb form that describes or names someone by what they do.';
    if (/Infinitive/.test(f.Form || '')) return 'It is an infinitive, usually “to …” in English.';
    if (/Pluperfect/.test(f.Tense || '')) return 'The pluperfect looks back to an action already complete in the past (“had …”).';
    if (/Perfect/.test(f.Tense || '')) return 'The Greek perfect points to a completed action whose result still stands.';
    if (/Imperfect/.test(f.Tense || '')) return 'The Greek imperfect pictures an action going on in the past.';
    if (/Aorist/.test(f.Tense || '')) return 'The Greek aorist views the action as a whole, usually a simple past in English.';
    if (/Present/.test(f.Tense || '')) return 'The Greek present shows an action as ongoing or generally true.';
    if (/Future/.test(f.Tense || '')) return 'The verb is future tense.';
    if (/Consecutive/.test(f.Form || '')) return 'This verb form carries a story forward, so it usually becomes a simple past.';
  }
  if (f.Case === 'Genitive' && /\bof\b|'s|’s/.test(e)) return 'The genitive case shows belonging or relation, which English puts as “of” or “’s”.';
  if (f.Case === 'Vocative') return 'The vocative case means the person is being addressed.';
  if (f.State === 'Construct' && /\bof\b|'s|’s/.test(e)) return 'The Hebrew construct form ties this noun to the next one, which gives the English “of”.';
  return '';
}

const ordinal = n => n + (['th', 'st', 'nd', 'rd'][n % 100 > 10 && n % 100 < 14 ? 0 : n % 10] || 'th');
/** -5 to "5th century BC". */
export const century = c => c ? `${ordinal(Math.abs(c))} century ${c < 0 ? 'BC' : 'AD'}` : '';

/** The written reasons for a word: the one that fits this English, and the others with a sample wording. */
export function written(def, english, conc) {
  const all = (def?.w || []).map(([p, text]) => ({ re: new RegExp(p, 'i'), text }));
  const e = english.replace(/’/g, "'"), here = all.find(w => w.re.test(e)) || null, used = new Map();
  for (const r of conc?.r || []) {
    const w = all.find(w => w.re.test(r[0].replace(/’/g, "'")));
    if (w && w !== here) used.set(w, (used.get(w) || []).concat(r[0]));
  }
  return { here: here?.text || '', others: [...used].map(([w, r]) => ({ as: r.slice(0, 3), text: w.text })) };
}

/** Many short entries say only that a wording "is direct". This spells it out, or says so when this Bible words it another way. */
export function plain(text, english) {
  const m = text.match(/^((?:“[^”]+”(?:, or |, and |, | or | and )?)+) (?:is|are) direct\b(.*)$/);
  if (!m) return text;
  const same = overlap(stems(m[1]), stems(english)), one = (m[1].match(/“/g) || []).length < 2, e = `“${english.trim()}”`;
  const rest = m[2].replace(/^, (of|from) (?=\S)/, (x, w) => w === 'of' ? '. It is said of ' : '. The line comes from ');
  if (same) return `${one ? m[1] : e} says directly what the original word means${rest}`;
  return `The plain sense is ${m[1]}, and ${e} puts it in other words${rest}`;
}

/** Where the big Hebrew lexicon files this very verse. */
export function placed(def, verse) {
  if (!def?.v || !verse) return '';
  const hits = Object.keys(def.v).filter(i => def.v[i].includes(verse)).map(i => def.s[i]);
  return hits.length === 1 && hits[0].split(', ').every(p => p.split(' ').length <= 3) ? hits[0] : '';
}
const root = w => w.slice(0, 4);
/** Loose overlap: "humbly" and "be humble" share a beginning. */
const near = (a, b) => overlap(a, b) || [...a].some(x => x.length > 3 && [...b].some(y => root(x) === root(y)));
const adds = (text, eng) => [...stems(text)].some(x => ![...eng].some(y => root(x) === root(y)));

/** One sentence on how people outside the Bible used the sense that matches the English. */
function outside(def, eng, lemma) {
  if (!def) return '';
  if (def.c) {
    const c = def.c.find(c => c[1] && overlap(stems(c[1]), eng));
    return c ? `Israel’s neighbors help here: a related word in ${c[0]} means “${c[1]}”.` : '';
  }
  const s = (def.s || []).filter(s => Array.isArray(s) && s[0].split('; ').some(m => overlap(stems(m), eng) && adds(m, eng))).sort((a, b) => (a[1] || 9) - (b[1] || 9))[0];
  if (!s) return '';
  const m = s[0].split('; ').find(x => overlap(stems(x), eng) && adds(x, eng));
  if (s[1] && s[1] <= 1) return `Greek writers used ${lemma} in this sense, “${m}”, from the ${century(s[1])} on${s[1] <= -2 ? ', long before the New Testament' : ''}.`;
  if (s[2] || s[3]) return `This sense, “${m}”, is recorded in ${s[2] ? 'Jewish writing in Greek' : 'the New Testament'}, and the dictionary dates no earlier Greek example of it.`;
  return '';
}

/**
 * d: { english, version, verse, strong, word, entry, entries, conc, def, fields, bsbHere }
 * Returns { senses, reasons, note, others, written }.
 */
export function explain(d) {
  const hebrew = d.strong[0] === 'H';
  const eng = stems(d.english), gloss = strip(d.entry?.[4] || '').replace(/^[^:]+: (?=\S)/, '').replace(/\([^)]*\)/g, '').trim(), lemma = d.entry?.[1] || d.word?.l || '';
  const ctx = contextSense(d.word?.c);
  const literal = (d.word?.g || '').replace(/[<>\[\]]/g, '').trim();
  const list = senses(d.entry?.[5], hebrew);
  let stemOf = [];
  const main = d.fields.find(f => /Verb|Noun|Adjective/.test(f.Function || '')) || d.fields[0] || {};
  list.forEach(s => {
    stemOf = stemOf.slice(0, s.depth - 1);
    const named = s.text.match(/^\((Qal|Niphal|Piel|Pual|Hiphil|Hophal|Hithpael)\)/);
    stemOf[s.depth - 1] = named ? named[1] : null;
    const own = stemOf.filter(Boolean).pop();
    const words = stems(s.text.replace(/^\([A-Z][a-z]+\)/, ''));
    s.cited = cites(s, d.verse);
    s.fits = overlap(words, eng);
    s.wrongStem = !!(own && main.Stem && !main.Stem.startsWith(own));
    s.stem = !!(own && main.Stem && main.Stem.startsWith(own));
    s.score = (s.cited ? 6 : 0) + (s.fits ? 3 : 0) + (ctx && overlap(words, stems(ctx)) ? 2 : 0) + (s.stem && s.fits ? 1.5 : 0) - (s.wrongStem ? 4 : 0) + Math.min(0.5, s.text.length / 400);
  });
  const ranked = list.filter(s => s.score >= 2.5 && s.text.length > 2).sort((a, b) => b.score - a.score);
  ranked.filter(s => s.score >= ranked[0].score - 2).slice(0, 3).forEach(s => { s.likely = true; });
  // Several equal sub-senses with nothing to tell them apart say less than their heading does.
  const vague = list.filter(s => s.likely && s.depth > 1 && !s.cited && !s.stem);
  if (!hebrew && vague.length > 1 && list.some(s => s.likely && !vague.includes(s))) vague.forEach(s => { s.likely = false; });

  const reasons = [];
  const q = `“${d.english}”`;
  const own = d.exact === false ? { here: '', others: [] } : written(d.def, d.english, d.conc);
  const found = noteFor(d.strong, d.english, d.verse), note = found && d.noai && found.source === 'study' ? null : found && own.here && found.source === 'study' && !found.only ? null : found;
  const proper = /^N:/.test(d.entry?.[3] || '') && !/Title/.test(main['Name type'] || '') && !['H3068', 'H3069', 'G5547', 'G2316'].includes(d.strong);
  const cited = list.find(s => s.cited && s.likely), where = placed(d.def, d.verse);
  if (own.here) reasons.push(plain(own.here, d.english));
  else if (proper) reasons.push('This is a name, so it is carried over into English instead of being translated.');
  else if (d.exact === false) { /* the clicked word only supports the tagged one */ }
  else if (/^(of |to |for |with |from )?(he|him|his|she|her|it|its|they|them|their|you|your)$/i.test(d.english.trim()) && /Noun|Verb/.test(main.Function || '')) reasons.push(`The original repeats ${lemma}, “${gloss}”, here. English uses “${d.english.trim()}” so as not to say it twice.`);
  else {
    const o = outside(d.def, eng, lemma);
    if (overlap(eng, stems(gloss)) && !adds(gloss, eng)) reasons.push(`English has a close match here: ${lemma} means “${gloss}”.`);
    else if (near(eng, stems(gloss))) reasons.push(`${lemma} means “${gloss}”, and ${q} gives that sense directly.`);
    else if (ctx && overlap(eng, stems(ctx))) reasons.push(`${lemma} has several meanings. Tyndale House’s scholars mark this use as “${ctx}”, which matches ${q}.`);
    else if (cited && cited.fits) { /* said below */ }
    else if (list.some(s => s.fits && !s.wrongStem)) reasons.push(`${q} follows one of the recorded senses of ${lemma}: “${short(list.find(s => s.fits && !s.wrongStem).text)}”.`);
    else if (gloss && !o) reasons.push(`${lemma} on its own means “${gloss}”. ${q} is a freer wording, chosen to fit this sentence${literal && !overlap(stems(literal), eng) ? `. Word for word it is “${literal}”` : ''}.`);
    if (o) reasons.push(o);
  }
  const about = stems([gloss, d.def?.d || '', ...list.map(s => s.text)].join(' '));
  if (where && !proper && adds(where, eng) && overlap(stems(where), about)) reasons.push(`For this very verse, the Brown-Driver-Briggs lexicon gives the sense “${where}”.`);
  else if (cited) reasons.push(`The Abbott-Smith lexicon cites this very verse under “${short(cited.text)}”.`);
  const g = grammarReason(main, d.english);
  if (g && !(/participle/.test(g) && /participle/.test(own.here))) reasons.push(g);
  if (!proper && d.version !== 'BSB' && d.bsbHere && !overlap(stems(d.bsbHere), eng)) reasons.push(`The Berean Standard Bible has “${d.bsbHere}” here, so translators do differ.`);
  return { senses: list, reasons, note, others: own.others, written: !!own.here, context: ctx, literal };
}
const short = t => { t = t.replace(/^\([A-Z][a-z]+\)\s*/, '').replace(/\s*[:;,]\s*$/, ''); t = t.split(/ : | \( ?[A-Z]/)[0].trim(); return t.length > 90 ? t.slice(0, 88).replace(/\s\S*$/, '') + '…' : t; };
export { stem };
