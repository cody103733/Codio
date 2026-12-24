// Listen: a chapter read aloud while the text follows along. The Berean Bible and the ESV have recordings by people.
// Other Bibles, and any Bible without internet, are read by a voice of the reader's own device.

import { align, verseAt } from './align.js';
import { native } from './phone.js';

const READER = { BSB: 'Bob Souer and others, recorded', ESV: 'Crossway’s recording' };
const SPEEDS = [.75, .9, 1, 1.1, 1.25, 1.5, 1.75, 2];

export default function listen(app) {
  const { h, $, S, T, api, icon, iconBtn, toast } = app, synth = globalThis.speechSynthesis, bar = $('#player'), sound = new Audio(); sound.preload = 'auto';
  let L = null; // what is being read: {b, c, ver, voice, verses: [[v, text]], starts, at, playing}
  let run = 0, watch = 0, marked = '', handsOff = 0, sleepAt = 0;

  // ---------- voices of the device. Texts that are not free to pass on are only given to voices that work without the internet.
  const free = ver => ['BSB', 'KJV', 'ASV', 'YLT'].includes(ver);
  const voices = ver => (synth?.getVoices() || []).filter(v => /^en/i.test(v.lang) && (v.localService || free(ver))).sort((a, b) => good(b) - good(a) || a.name.localeCompare(b.name));
  const good = v => (/natural|premium/i.test(v.name) ? 4 : /enhanced/i.test(v.name) ? 3 : 0) + (/en[-_]US/i.test(v.lang) ? 1 : 0) + (v.default ? .5 : 0) - (/bad|bells|boing|bubbles|cellos|jester|organ|superstar|trinoids|whisper|wobble|zarvox|albert|bahh|fred|junior|ralph|kathy/i.test(v.name) ? 9 : 0);
  const voiceName = v => v.name.replace(/^Microsoft /, '').replace(/ Online \(Natural\).*$/, ' (natural)').replace(/ - English.*$/, '');
  /** What reads a version: 'recording', or a voice of the device. */
  const readerOf = ver => { const all = voices(ver), want = S.set.voice; if (READER[ver] && (!want || want === 'recording')) return 'recording'; return all.find(v => v.voiceURI === want) || all[0] || (READER[ver] ? 'recording' : null); };
  synth?.getVoices(); // some browsers load the list only after the first call

  app.canListen = () => !!S.books;
  app.listen = (v = S.v) => start(S.b, S.c, S.shown || S.set.version, v || 1);

  async function start(b, c, ver, v, note = '') {
    const me = ++run; quiet(); let voice = readerOf(ver);
    if (!voice) { shut(); return toast('This device has no English voice for reading aloud.'); }
    if (note) voice = voices(ver)[0]; if (!voice) { shut(); return toast(note); }
    L = { b, c, ver, voice, verses: [], starts: null, at: Math.max(0, v - 1), playing: true, busy: true }; draw();
    try {
      const last = S.books[b - 1].v[c - 1], text = await app.passage(T.vid(b, c, 1), T.vid(b, c, last), ver); if (me !== run) return;
      L.verses = text.map(([id, t]) => [id % 1000, t.trim()]).filter(x => x[1]); if (!L.verses.length) throw new Error('This Bible does not have that chapter.');
      L.at = Math.max(0, L.verses.findIndex(x => x[0] >= v));
      if (voice !== 'recording') { L.busy = false; draw(); session(); return say(); }
      await playSound(me);
    } catch (e) {
      if (me !== run) return;
      if (voice === 'recording' && L.verses.length && voices(ver).length) { toast(`${e.message.replace(/\.$/, '')}. A voice of this device is reading instead.`); return start(b, c, ver, v, e.message); }
      toast(e.message); shut();
    }
    if (me === run && L) { draw(); session(); }
  }

  // ---------- recordings
  async function playSound(me) {
    const at = `/api/listen/${L.ver}/${L.b}/${L.c}`, own = L, pauses = api(`${at}/pauses`).then(p => { own.starts = align(own.verses.map(x => x[1]), p); own.length = p.length; }); pauses.catch(() => {});
    if (L.at > 0) await pauses; if (me !== run) return; // the place of a later verse is known only when the whole chapter is here
    sound.src = `${at}/sound.mp3`; pace();
    if (L.at > 0) await new Promise((ok, no) => { sound.onloadedmetadata = ok; sound.onerror = () => no(new Error('The recording could not be played.')); }); if (me !== run) return;
    if (L.at > 0) sound.currentTime = Math.max(0, L.starts[L.at] - .12);
    sound.onerror = () => { if (me !== run || !sound.src) return; run++; pauses.then(() => { throw new Error('The recording could not be played.'); }).catch(e => { if (own !== L) return; if (voices(own.ver).length) { toast(`${e.message.replace(/\.$/, '')}. A voice of this device is reading instead.`); start(own.b, own.c, own.ver, own.verses[own.at]?.[0] || 1, e.message); } else { toast(e.message); shut(); } }); };
    try { await sound.play(); } catch (e) { if (me !== run || e.name === 'AbortError' || sound.error) return; L.playing = false; } // the browser may want another press
    L.busy = false;
  }
  const pace = () => { sound.playbackRate = sound.defaultPlaybackRate = S.set.pace || 1; sound.preservesPitch = true; };
  sound.addEventListener('ended', () => ended());
  sound.addEventListener('pause', () => { if (L?.voice === 'recording' && !sound.ended && L.playing && !L.busy) { L.playing = false; draw(); } }); // paused from the lock screen or by a call
  sound.addEventListener('play', () => { if (L?.voice === 'recording' && !L.playing) { L.playing = true; draw(); } });
  function tick() {
    if (!L) return;
    if (sleepAt && Date.now() > sleepAt) { sleepAt = 0; if (L.playing) toggle(); toast('Stopped, as you asked'); return; }
    if (L.voice === 'recording' && L.verses.length) {
      const starts = L.starts || (sound.duration > 1 && isFinite(sound.duration) ? align(L.verses.map(x => x[1]), { length: sound.duration, quiet: [] }) : null);
      if (starts && !L.busy) { const i = Math.max(0, verseAt(starts, sound.currentTime)); if (i !== L.at) { L.at = i; draw(); } }
      if (!L.ahead && L.length && sound.currentTime > L.length * .6 && !L.last) { L.ahead = true; const n = app.nextOf(L.b, L.c); if (n && S.set.playOn !== false) fetch(`/api/listen/${L.ver}/${n[0]}/${n[1]}/pauses`).catch(() => {}); }
    }
    follow();
  }

  // ---------- voices
  function say() {
    synth.cancel(); const me = ++run, own = L; own.word = null;
    const [v, text] = own.verses[own.at], u = own.u = new SpeechSynthesisUtterance(text); u.voice = own.voice; u.lang = own.voice.lang; u.rate = S.set.pace || 1;
    u.onboundary = e => { if (me === run && (!e.name || e.name === 'word')) { own.word = [v, text.slice(0, e.charIndex).split(/\s+/).filter(x => /[\p{L}\d]/u.test(x)).length]; follow(); } };
    u.onend = () => { if (me !== run) return; if (own.at + 1 < own.verses.length) { own.at++; draw(); say(); } else ended(); };
    u.onerror = e => { if (me !== run || /interrupted|canceled/.test(e.error)) return; own.playing = false; draw(); toast('The voice did not answer. Choose another one in the listening settings.'); };
    synth.speak(u); follow();
  }

  // ---------- following the text
  /** Whether the chapter being read is the one on the screen. */
  const here = () => L && S.b === L.b && S.c === L.c;
  function follow() {
    const v = here() && L.verses[L.at]?.[0], key = v ? `${S.loaded}.${v}.${S.words.length}.${L.word?.[1] ?? ''}` : ''; if (key === marked) return;
    const moved = key.split('.').slice(0, 4).join() !== marked.split('.').slice(0, 4).join(); marked = key;
    for (const e of app.$$('#text .heard, #text .hearing')) e.classList.remove('heard', 'hearing'); if (!v) return;
    const words = S.words.filter(w => w.v === v); for (const w of words) w.el.classList.add('heard'); if (L.word?.[0] === v) words[L.word[1]]?.el.classList.add('hearing');
    if (moved && L.playing && Date.now() > handsOff) bring(words[0]?.el, words.at(-1)?.el);
  }
  function bring(a, z) {
    if (!a) return; const box = $('#reader'), r = box.getBoundingClientRect(), top = a.getBoundingClientRect().top - r.top, end = z.getBoundingClientRect().bottom - r.top; if (!r.height) return;
    if (top < 60 || end > r.height * .72) box.scrollTo({ top: box.scrollTop + top - r.height * .28, behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth' });
  }
  for (const e of ['wheel', 'touchmove', 'keydown']) $('#reader').addEventListener(e, () => { handsOff = Date.now() + 7000; }, { passive: true }); // the reader is looking elsewhere for a moment

  // ---------- controls
  function quiet() { sound.pause(); if (sound.src) { sound.removeAttribute('src'); sound.load(); } synth?.cancel(); }
  function shut() { run++; quiet(); L = null; follow(); draw(); if (navigator.mediaSession) navigator.mediaSession.playbackState = 'none'; }
  function toggle() {
    if (!L || L.busy) return; L.playing = !L.playing;
    if (L.voice === 'recording') L.playing ? sound.play().catch(() => { L.playing = false; draw(); }) : sound.pause(); else if (L.playing) say(); else { run++; synth.cancel(); }
    draw();
  }
  function to(i) {
    if (!L || L.busy || i >= L.verses.length) return; L.at = Math.max(0, i); handsOff = 0;
    if (L.voice === 'recording') { const s = L.starts; if (!s) return; sound.currentTime = L.at ? Math.max(0, s[L.at] - .12) : 0; } else if (L.playing) say();
    draw(); follow();
  }
  function chapter(d) {
    const n = d > 0 ? app.nextOf(L.b, L.c) : app.prevOf(L.b, L.c); if (!n) return shut();
    const { ver } = L, along = here() && $('#home').hidden && $('#notespace').hidden; if (along) { const from = ++run; quiet(); app.go(n[0], n[1]).then(() => { if (from === run) start(n[0], n[1], ver, 1); }); } else start(n[0], n[1], ver, 1);
  }
  function ended() { if (S.set.playOn === false || sleepAt === 1) { sleepAt = 0; shut(); } else chapter(1); }

  function draw() {
    clearInterval(watch); if (L) watch = setInterval(tick, 200);
    bar.hidden = !L; document.body.classList.toggle('playing', !!L); if (!L) return bar.replaceChildren();
    const v = L.verses[L.at]?.[0], name = `${app.chapterName([L.b, L.c])}${v ? `:${v}` : ''}`, who = L.voice === 'recording' ? READER[L.ver] : `${app.label(L.ver)}, ${voiceName(L.voice)}`;
    const old = bar.querySelector('input'); if (old && old.max === String(Math.max(1, L.verses.length - 1)) && bar.dataset.key === `${L.b}.${L.c}.${L.playing}.${L.busy}.${who}`) { if (old !== document.activeElement || !old.matches(':active')) old.value = L.at; old.setAttribute('aria-valuetext', name); bar.querySelector('.what b').textContent = name; return; }
    bar.dataset.key = `${L.b}.${L.c}.${L.playing}.${L.busy}.${who}`; const had = bar.contains(document.activeElement) ? document.activeElement.title : '';
    const slide = h('input', { type: 'range', min: 0, max: Math.max(1, L.verses.length - 1), value: L.at, 'aria-label': 'Verse', oninput: () => { bar.querySelector('.what b').textContent = `${app.chapterName([L.b, L.c])}:${L.verses[slide.value]?.[0]}`; }, onchange: () => { to(+slide.value); slide.blur(); } });
    slide.setAttribute('aria-valuetext', name);
    const speed = h('select', { 'aria-label': 'Speed', title: 'Speed', onchange: () => { S.set.pace = +speed.value; app.saveSet(); pace(); if (L.voice !== 'recording' && L.playing) say(); } }, SPEEDS.map(x => h('option', { value: x, selected: x === (S.set.pace || 1) }, `${x}×`)));
    bar.replaceChildren(iconBtn('up', 'Verse before', () => to(L.at - 1)), h('button.play', { title: L.playing ? 'Pause' : 'Play', 'aria-label': L.playing ? 'Pause' : 'Play', disabled: L.busy, onclick: toggle }, icon(L.playing ? 'pause' : 'play')), iconBtn('down', 'Verse after', () => L.at + 1 < L.verses.length ? to(L.at + 1) : chapter(1)),
      h('button.what', { title: 'Show this place in the text', onclick: () => { handsOff = 0; if (here()) { app.home(false); marked = ''; follow(); bring(...['.heard'].flatMap(s => { const l = app.$$('#text ' + s); return [l[0], l.at(-1)]; })); } else app.go(L.b, L.c); } }, h('b', name), h('span', L.busy ? 'Getting the chapter…' : who)), slide, speed, iconBtn('gear', 'Listening settings', settings), iconBtn('close', 'Stop listening', shut));
    if (had) bar.querySelector(`[title="${CSS.escape(had === 'Pause' ? 'Play' : had === 'Play' ? 'Pause' : had)}"]`)?.focus();
  }
  function settings() {
    const ver = L?.ver || S.shown, again = () => { if (L) start(L.b, L.c, L.ver, L.verses[L.at]?.[0] || 1); }, all = voices(ver), cur = L?.voice, now = cur === 'recording' ? cur : cur?.voiceURI;
    const voice = h('select.field', { 'aria-label': 'Voice', onchange: () => { S.set.voice = voice.value; app.saveSet(); again(); } }, READER[ver] ? h('option', { value: 'recording', selected: now === 'recording' }, READER[ver]) : null, h('optgroup', { label: 'Voices of this device' }, all.map(v => h('option', { value: v.voiceURI, selected: v.voiceURI === now }, `${voiceName(v)}${v.localService ? '' : ', needs internet'}`))));
    const on = h('input', { type: 'checkbox', checked: S.set.playOn !== false, onchange: () => { S.set.playOn = on.checked; app.saveSet(); } });
    const left = sleepAt > 1 ? Math.max(1, Math.round((sleepAt - Date.now()) / 6e4)) : 0, stop = h('select.field', { 'aria-label': 'Stop', onchange: () => { const n = +stop.value; sleepAt = n > 1 ? Date.now() + n * 6e4 : n; } }, [[0, 'When I stop it'], [1, 'At the end of this chapter'], ...left ? [[left, `In ${left} minutes`]] : [], ...[15, 30, 45, 60].filter(n => n !== left).map(n => [n, `In ${n} minutes`])].map(([n, t]) => h('option', { value: n, selected: n === (left || sleepAt) }, t)));
    app.dialog('Listening', h('div.set', h('span', 'Voice'), voice, h('span', 'Next chapter'), h('label.check', { style: 'margin:0' }, on, 'Go on to the next chapter by itself'), h('span', 'Stop'), stop),
      h('p.quiet', ver === 'ESV' ? 'The ESV is played from its publisher with your own key and is not stored. Without internet, only a voice that works on this device reads it.' : ver !== 'BSB' ? 'This Bible has no recording that is free to use, so a voice of this device reads it. The Berean Bible is read by a person.' : 'The recording of the Berean Bible comes from the internet. The last 40 chapters you heard stay on this device for listening offline. The verse shown is found from the pauses in the recording, so it can be a moment early or late.'));
  }
  function session() {
    const m = navigator.mediaSession; if (!m || !globalThis.MediaMetadata || !L) return;
    m.metadata = new MediaMetadata({ title: app.chapterName([L.b, L.c]), artist: app.versions().find(x => x.id === L.ver)?.name || L.ver, album: 'Lantern' });
    for (const [k, f] of Object.entries({ play: () => L && !L.playing && toggle(), pause: () => L?.playing && toggle(), previoustrack: () => L && (L.at > 2 ? to(0) : chapter(-1)), nexttrack: () => L && chapter(1), seekbackward: () => to(L.at - 1), seekforward: () => to(L.at + 1) })) try { m.setActionHandler(k, f); } catch { /* not known here */ }
  }
  $('#listen').onclick = () => L && here() ? toggle() : app.listen();
  addEventListener('pagehide', () => synth?.cancel());
}
