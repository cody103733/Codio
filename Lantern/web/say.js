// Pronunciation: how a Greek or Hebrew word sounds, written out and read aloud by the voices of the reader's own device.

const FRONT = 'εηιυ', VOWEL = /[αεηιουω]/;
const PAIRS = { αι: 1, ει: 1, οι: 1, υι: 1, αυ: 1, ευ: 1, ηυ: 1, ου: 1 };
// [written out, written so that a modern Greek voice says it the classroom way: before the accent, with the accent]
const CLASSROOM = { α: ['ah', 'α', 'ά'], ε: ['eh', 'ε', 'έ'], η: ['ay', 'εϊ', 'έι'], ι: ['ee', 'ι', 'ί'], ο: ['o', 'ο', 'ό'], υ: ['oo', 'ου', 'ού'], ω: ['oh', 'ο', 'ό'], αι: ['eye', 'αϊ', 'άι'], ει: ['ay', 'εϊ', 'έι'], οι: ['oy', 'οϊ', 'όι'], υι: ['wee', 'ουι', 'ουί'], αυ: ['ow', 'αου', 'άου'], ευ: ['yoo', 'εου', 'έου'], ηυ: ['yoo', 'εου', 'έου'], ου: ['oo', 'ου', 'ού'] };
const MODERN = { α: 'ah', ε: 'eh', η: 'ee', ι: 'ee', ο: 'oh', υ: 'ee', ω: 'oh', αι: 'eh', ει: 'ee', οι: 'ee', υι: 'ee', ου: 'oo' };
const LETTERS = { β: ['b', 'μπ', 'v'], γ: ['g', 'γκ', 'gh'], δ: ['d', 'ντ', 'th'], ζ: ['z', 'ζ', 'z'], θ: ['th', 'θ', 'th'], κ: ['k', 'κ', 'k'], λ: ['l', 'λ', 'l'], μ: ['m', 'μ', 'm'], ν: ['n', 'ν', 'n'], ξ: ['ks', 'ξ', 'ks'], π: ['p', 'π', 'p'], ρ: ['r', 'ρ', 'r'], σ: ['s', 'σ', 's'], τ: ['t', 'τ', 't'], φ: ['f', 'φ', 'f'], χ: ['kh', 'χ', 'kh'], ψ: ['ps', 'ψ', 'ps'] };
const STARTS = /^(?:[βγδθκπτφχ][ρλ]|[κπτ]ν|γν|θν|μν|πτ|κτ|φθ|χθ|σ[βθκμπτφχ][ρλ]?)$/; // clusters that can begin a syllable

/** The sounds of one Greek word: {show: 'ah-GAH-pay', speak: text for a modern Greek voice}. */
export function greekSounds(word, modern = false) {
  const marks = [...word.normalize('NFD').toLowerCase().replace(/ς/g, 'σ')], units = [];
  for (const c of marks) {
    if (/[α-ω]/.test(c)) {
      const p = units.at(-1);
      if (p && VOWEL.test(c) && PAIRS[p.s + c] && !p.split && p.s.length === 1 && !p.accent && !p.breath) p.s += c; else units.push({ s: c, vowel: VOWEL.test(c) });
    } else if (units.length) {
      const p = units.at(-1);
      if (c === '\u0308' && p.s.length === 2) { units.pop(); units.push({ s: p.s[0], vowel: true, rough: p.rough }, { s: p.s[1], vowel: true, split: true, accent: p.accent }); }
      else if (c === '\u0308') p.split = true; else if ('\u0301\u0300\u0342'.includes(c)) p.accent = true; else if (c === '\u0314') p.rough = true; else if (c === '\u0313') p.breath = p.s.length === 1 && units.length > 1; // a breathing inside a word marks a crasis
    }
  }
  const beats = units.flatMap((u, i) => u.vowel ? [i] : []); if (!beats.length) return null;
  // syllables: one vowel each, with as many consonants before it as a Greek word may begin with
  const cut = beats.map((b, k) => { if (!k) return 0; const from = beats[k - 1] + 1, run = units.slice(from, b); return run.length < 2 ? from : STARTS.test(run.map(u => u.s).join('')) ? from : STARTS.test(run.slice(1).map(u => u.s).join('')) || run.length < 3 ? from + 1 : b - 1; });
  const show = [], speak = [];
  cut.forEach((from, k) => {
    const part = units.slice(from, cut[k + 1] ?? units.length), on = part.some(u => u.accent) && beats.length > 1; let a = '', b = '';
    part.forEach((u, i) => {
      const at = from + i, next = units[at + 1]?.s || '';
      if (u.vowel) {
        const last = i === part.length - 1;
        if (modern) { const f = /^[αεη]υ$/.test(u.s); a += f ? (u.s[0] === 'α' ? 'ah' : u.s[0] === 'ε' ? 'eh' : 'ee') + (!next || /[θκξπσστφχψ]/.test(next[0]) ? 'f' : 'v') : MODERN[u.s]; }
        else { const s = CLASSROOM[u.s]; a += (u.rough && !at ? 'h' : '') + (u.s === 'ο' && last ? 'oh' : s[0]); b += (u.rough && !at ? 'χ' : '') + s[u.accent ? 2 : 1]; }
      } else if (u.s === 'γ' && /^[γκξχ]/.test(next)) { a += 'ng'; b += 'ν'; }
      else if (modern && u.s === 'γ' && FRONT.includes(next[0] || '-') || modern && u.s === 'γ' && next === 'αι') a += 'y';
      else if (u.s === next && u.s !== 'γ') { a += modern ? '' : LETTERS[u.s][0]; } // a doubled letter is one sound for the voice
      else { a += LETTERS[u.s][modern ? 2 : 0]; b += LETTERS[u.s][1]; }
    });
    show.push(on ? a.toUpperCase() : a); speak.push(b);
  });
  const plain = word.normalize('NFD').replace(/[\u0300\u0342]/g, '\u0301').replace(/[\u0313\u0314\u0345]/g, '').normalize('NFC');
  return { show: show.join('-'), speak: modern ? plain : speak.join('').replace(/σ$/, 'ς') };
}

const HE = { a: 'ah', e: 'eh', i: 'ee', o: 'oh', u: 'oo' };
/** The sounds of a Hebrew or Aramaic word from its syllables, such as "che.sed" or "be.re.Shit". A capital marks the stress; without one the stress mark in the word decides, or else the last syllable. */
export function hebrewSounds(syllables, word = '') {
  const words = syllables.split(/[ -]+/).map(w => w.split('.').filter(s => /[a-z]/i.test(s))).filter(w => w.length), pointed = word.split(/[ ־]+/);
  const show = words.map((w, k) => {
    let on = w.findIndex(s => /[A-Z]/.test(s));
    if (on < 0) {
      const t = pointed[k] || '', ole = t.indexOf('\u05ab'); on = w.length - 1;
      if (ole >= 0) on = Math.min(on, (t.slice(0, ole).replace(/\u05b0(?=[^\u05b0-\u05bb\u05c7]*$)/, '').match(/[\u05b1-\u05bb\u05c7]|\u05d5\u05bc/g) || [1]).length - 1 + (t.slice(0, ole).match(/^[^\u05b0-\u05bb]*\u05b0/) ? 1 : 0));
      else if (/[חעה]\u05bc?\u05b7$/.test(t.normalize('NFD')) && w.length > 1 && /^a/.test(w.at(-1))) on--; // the gliding "a" before a final guttural
      else if (w.at(-1) === 'yim' && /a$/.test(w.at(-2))) on--; // -ayim
    }
    return w.map((s, i) => { const x = s.toLowerCase().replace(/['’`ʾʿ]/g, '').replace(/ch/g, 'K').replace(/kh/g, 'K').replace(/tz/g, 'ts').replace(/q/g, 'k').replace(/[aeiou](h(?![aeiou]))?/g, m => HE[m[0]]).replace(/K/g, 'kh'); return i === on && w.length > 1 ? x.toUpperCase() : x; }).join('-');
  }).join(' ');
  return { show, speak: word.normalize('NFD').replace(/[\u0591-\u05af\u05bd\u05c0\u05c3]/g, '').normalize('NFC') };
}

export default function say(app) {
  const { h, S, icon, toast } = app, synth = globalThis.speechSynthesis;
  let told = false;
  const voices = () => synth?.getVoices() || [], find = lang => { const l = voices().filter(v => v.lang.toLowerCase().replace('_', '-').startsWith(lang) || lang === 'he' && /^iw/i.test(v.lang)); return l.find(v => /natural|premium|enhanced/i.test(v.name)) || l[0]; };
  synth?.getVoices(); // some browsers load the list only after the first call
  /** Reads text in a language. Without a voice for it, an English voice reads the sounds written out. */
  function read(text, lang, spelled = '') {
    if (!synth) return toast('This device cannot read aloud here.');
    synth.cancel(); const v = find(lang), say = v || lang === 'en' ? text : spelled;
    const u = new SpeechSynthesisUtterance(v || lang === 'en' ? say : say.toLowerCase().replace(/-/g, ' ')); u.voice = v || find('en') || null; u.lang = u.voice?.lang || (v ? lang : 'en-US'); u.rate = S.set.slow === false ? .9 : .7;
    if (!v && lang !== 'en' && !told) { told = true; toast(`No ${lang === 'el' ? 'Greek' : 'Hebrew'} voice is installed here, so an English voice is reading the sounds.`); }
    u.onerror = e => { if (!/interrupted|canceled/.test(e.error)) toast('The voice did not answer. Some voices need the internet.'); };
    synth.speak(u);
  }
  app.readAloud = read;
  /** The sounds of a word. syllables: the Hebrew spelling in Latin letters. */
  app.sounds = (word, syllables, strong = '') => {
    if (!/[\u0590-\u05ff]/.test(word)) { const g = greekSounds(word.split(/[ ,]/)[0].replace(/[^\p{L}\p{M}]/gu, ''), S.set.greek === 'modern'); return g && { ...g, lang: 'el' }; }
    if (!syllables) return null;
    if (/^H306[89]/.test(strong)) return { show: 'ah-doh-NYE', speak: 'אֲדֹנָי', lang: 'he', note: 'Readers have long said Adonai, “Lord”, in place of God’s name. How the name itself sounded is not certain; many scholars think YAH-weh.' };
    const x = hebrewSounds(syllables, word); return { ...x, lang: 'he' };
  };
  const button = (act, label) => h('button.chip.say', { title: label, 'aria-label': label, onclick: act }, icon('sound'));
  /** A button that says the word, with its sounds written beside it. */
  app.sayWord = (word, syllables, strong) => {
    const s = app.sounds(word, syllables, strong); if (!s?.show) return null;
    return h('div.sounds', button(() => read(s.speak, s.lang, s.show), 'Hear this word'), h('span', s.show), s.lang === 'el' ? h('button.link', { title: 'Change how Greek is said', onclick: () => { S.set.greek = S.set.greek === 'modern' ? '' : 'modern'; app.saveSet(); app.refresh('word'); } }, S.set.greek === 'modern' ? 'Modern Greek' : 'Classroom Greek') : null, s.note ? h('p.quiet', s.note) : null);
  };
  /** Reads a verse in Hebrew or Greek. */
  app.sayVerse = words => {
    words = words.filter(w => w.e !== 1); if (!words.length) return null; const he = /[\u0590-\u05ff]/.test(words[0].t);
    const parts = words.map(w => { const s = app.sounds(w.t, w.x, w.s); return s ? { speak: s.speak + (/[,.;·׃]$/.test(w.t) ? ',' : ''), show: s.show } : { speak: w.t, show: '' }; });
    return h('button.chip', { onclick: () => read(parts.map(p => p.speak).join(' '), he ? 'he' : 'el', parts.map(p => p.show).join(', ')) }, icon('sound'), he ? 'Hear it in Hebrew' : 'Hear it in Greek');
  };
}
