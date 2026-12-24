// Preaching mode: a study in large type on an empty screen, one part at a time, with a clock.
import { simpleText } from './notecore.js';

export default function preach(app) {
  const { h, $, S, T, icon } = app;
  let stop = null;
  /** Groups the parts of a study under their headings. */
  const pages = s => { const out = [{ name: '', blocks: [] }]; for (const b of s.blocks) if (b.t === 'heading') out.push({ name: b.text, blocks: [] }); else out.at(-1).blocks.push(b); return out.filter(p => p.blocks.length ? p.blocks.some(b => b.t !== 'text' || b.text.trim()) : p.name.trim()); }; // parts still to be written are passed over
  const lines = t => (t || '').split(/\n+/).filter(x => x.trim()).map(l => /^[-*•]\s/.test(l) ? h('p.dot', l.replace(/^[-*•]\s+/, '')) : h('p', l));
  async function verse(b) { const vs = await app.passage(b.a, b.z, b.ver); return h('blockquote', vs.map(([v, t]) => [vs.length > 1 ? h('sup', v % 1000) : null, t + ' ']), h('cite', `${T.refName(b.a, b.z > b.a ? b.z : 0)} (${app.label(b.ver)})`)); }
  async function block(b) {
    try {
      if (b.t === 'text') return lines(b.text);
      if (b.t === 'verse') return await verse(b);
      if (b.t === 'diagram') return h('div', (await app.diagramLines(b)).map(l => h('p', { style: `margin-left:${l.d}em${l.m ? ';font-weight:650' : ''}` }, l.text)));
      if (b.t === 'word') return h('div', h('p', app.orig(b.lemma), ` ${b.tr}, “${b.gloss}”`), lines(b.text));
      if (b.t === 'quote') return h('blockquote', lines(b.text), h('cite', b.source));
      if (b.t === 'note') return h('div', lines(b.plain ? b.text : simpleText(b.text)));
      return h('div', b.title || b.name ? h('h3', b.title || b.name) : null, lines(b.text), (b.list || []).map(x => h('p.dot', x)));
    } catch (e) { return h('p.bad', e.message); }
  }
  /** Opens a study for speaking from. */
  app.preach = async s => {
    stop?.(); const list = pages(s); if (!list.length) return app.toast('This study is empty. Write something first.');
    let at = 0, started = 0, gone = 0, lock = null; const back = document.activeElement;
    const body = h('main', { tabIndex: 0 }), clock = h('button.clock', { title: 'Start or pause the clock' }), where = h('span.where'), size = d => { S.set.preachSize = Math.max(18, Math.min(72, (S.set.preachSize || 32) + d)); box.style.setProperty('--big', S.set.preachSize + 'px'); app.saveSet(); };
    const btn = (label, act, kid) => h('button', { 'aria-label': label, title: label, onclick: act }, kid), target = h('select', { 'aria-label': 'Length', onchange: () => { S.set.preachLength = +target.value; app.saveSet(); tick(); } }, [0, 10, 15, 20, 25, 30, 35, 40, 45, 60].map(n => h('option', { value: n, selected: n === (S.set.preachLength || 0) }, n ? `${n} min` : 'No limit')));
    const box = h('section', { id: 'preach', role: 'dialog', 'aria-modal': 'true', 'aria-label': `Preaching: ${s.title}` }, h('header', btn('Smaller', () => size(-4), 'A−'), btn('Larger', () => size(4), 'A+'), h('span', { style: 'flex:1' }), clock, target, btn('Close', () => stop(), icon('close'))), body, h('footer', btn('Back', () => to(at - 1), icon('left')), where, btn('Next', () => to(at + 1), icon('right'))));
    const passed = () => gone + (started ? Date.now() - started : 0), time = ms => { const t = Math.floor(Math.abs(ms) / 1000); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
    const tick = () => { const max = (S.set.preachLength || 0) * 60000, ms = passed(), over = max && ms > max; clock.textContent = max ? over ? `+${time(ms - max)}` : time(max - ms) : time(ms); clock.dataset.state = over ? 'over' : max && max - ms < 180000 && started ? 'soon' : ''; clock.setAttribute('aria-label', `${max ? over ? 'Over by ' : 'Left: ' : 'Passed: '}${clock.textContent}. ${started ? 'Pause' : 'Start'}`); clock.classList.toggle('on', !!started); };
    clock.onclick = () => { if (started) { gone = passed(); started = 0; } else started = Date.now(); tick(); };
    let run = 0; const to = async n => { if (n < 0 || n >= list.length) return; at = n; const me = ++run, p = list[at], kids = await Promise.all(p.blocks.map(block)); if (me !== run) return; body.replaceChildren(...[at ? null : h('h1', s.title), p.name ? h('h2', p.name) : null, kids].flat(4).filter(Boolean)); body.scrollTop = 0; where.textContent = `${at + 1} of ${list.length}${list[at + 1]?.name ? `. Next: ${list[at + 1].name}` : ''}`; };
    const page = d => { const max = body.scrollHeight - body.clientHeight; if (d > 0 && body.scrollTop < max - 4 || d < 0 && body.scrollTop > 4) body.scrollBy({ top: d * body.clientHeight * .85, behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth' }); else to(at + d); };
    const keys = e => { const k = e.key; if (k === 'Escape') stop(); else if (k === 'ArrowRight' || k === 'PageDown' || k === ' ' && !e.target.closest('button,select')) page(1); else if (k === 'ArrowLeft' || k === 'PageUp') page(-1); else if (k === '+' || k === '=') size(4); else if (k === '-') size(-4); else if (k === 'Tab') { const all = [...box.querySelectorAll('button,select,main')], i = all.indexOf(document.activeElement); all[(i + (e.shiftKey ? -1 : 1) + all.length) % all.length].focus(); } else return; e.preventDefault(); e.stopPropagation(); };
    let x = 0, y = 0; body.addEventListener('touchstart', e => { x = e.touches[0].clientX; y = e.touches[0].clientY; }, { passive: true }); body.addEventListener('touchend', e => { const dx = e.changedTouches[0].clientX - x, dy = e.changedTouches[0].clientY - y; if (Math.abs(dx) > 70 && Math.abs(dx) > 2 * Math.abs(dy)) to(at + (dx < 0 ? 1 : -1)); }, { passive: true });
    const awake = async () => { try { if (document.visibilityState === 'visible') lock = await navigator.wakeLock?.request('screen'); } catch { /* the screen may turn itself off */ } }, timer = setInterval(tick, 500);
    stop = () => { clearInterval(timer); removeEventListener('keydown', keys, true); document.removeEventListener('visibilitychange', awake); lock?.release(); box.remove(); stop = null; back?.focus?.(); };
    addEventListener('keydown', keys, true); document.addEventListener('visibilitychange', awake); awake(); size(0); tick(); document.body.append(box); await to(0); body.focus();
  };
}
