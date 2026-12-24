// Small and touch screens: the study panel becomes a sheet that slides up over the text,
// and the iPhone and iPad app gets its links to the system (printing, copying, colors).

export const native = globalThis.webkit?.messageHandlers?.lantern;
/** One column: phones held upright, and narrow windows. */
export const narrow = globalThis.matchMedia?.('(max-width:640px), (max-width:860px) and (orientation:portrait)');
/** Whether the second study panel is open and there is room for it. */
export const two = S => !!S.set.split && innerWidth >= 980;
const ios = () => globalThis.document?.documentElement.classList.contains('ios');
export const HERE = () => ios() ? 'this device' : 'this computer';
export const TAP = () => ios() ? 'Tap' : 'Click';

export default function phone(app) {
  const { $, S } = app, root = document.documentElement, desk = $('#desk'), reader = $('#reader'), panel = $('#panel-a'), grip = $('.grip[data-side=a]');
  const STRIP = () => parseFloat(getComputedStyle(panel).minHeight) || 46;

  // ---------- the sheet: 0 is shut, showing its tabs only; otherwise its share of the desk
  let share = 0;
  const HALF = .52, FULL = .92;
  const set = s => { share = s; root.style.setProperty('--sheet', s ? `${s * 100}%` : '0px'); desk.dataset.sheet = s ? s > .8 ? 'full' : 'open' : 'shut'; };
  const reveal = to => { if (narrow.matches && share < to) { set(to); setTimeout(keepWord, 260); } };
  /** Keeps the word being studied in view above the sheet. */
  const keepWord = () => {
    const w = $('#text .w.on') || (S.v && $(`.vn[data-v="${S.v}"]`)); if (!w || share > .8) return;
    const r = w.getBoundingClientRect(), box = reader.getBoundingClientRect();
    if (r.bottom > box.bottom - 50 || r.top < box.top + 10) reader.scrollTop += r.top - box.top - box.height * .4;
  };
  app.reveal = () => reveal(HALF);
  set(0);

  grip.tabIndex = 0;
  let drag = null;
  grip.addEventListener('pointerdown', e => {
    if (!narrow.matches) return;
    e.preventDefault(); grip.setPointerCapture(e.pointerId); drag = { y: e.clientY, h: panel.offsetHeight, moved: false };
    desk.classList.add('dragging');
  });
  grip.addEventListener('pointermove', e => {
    if (!drag) return;
    const d = drag.y - e.clientY; if (Math.abs(d) > 5) drag.moved = true;
    if (drag.moved) set(Math.max(.001, Math.min(FULL, (drag.h + d) / desk.clientHeight)));
  });
  const drop = () => {
    if (!drag) return;
    const { moved } = drag; drag = null; desk.classList.remove('dragging');
    if (!moved) set(share ? 0 : HALF); else if (panel.offsetHeight < STRIP() + 70) set(0); else if (share > .78) set(FULL);
  };
  grip.addEventListener('pointerup', drop); grip.addEventListener('pointercancel', drop);
  grip.addEventListener('keydown', e => { if (narrow.matches && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); set(share ? 0 : HALF); } });

  // A tab opens the sheet. The tab already in use shuts it.
  panel.addEventListener('click', e => {
    const tab = e.target.closest('button.tab'); if (!tab || !narrow.matches) return;
    if (share && tab.getAttribute('aria-selected') === 'true') { e.stopPropagation(); set(0); } else reveal(HALF);
  }, true);
  panel.addEventListener('change', e => { if (e.target.closest('.tools')) reveal(HALF); }, true);
  // Going to a passage from the sheet or a dialog shows it, unless half of the text is in view already.
  panel.addEventListener('click', e => { if (narrow.matches && share > .8 && e.target.closest('.hit,[data-go],.reading .link')) set(HALF); });
  // Room to write while the keyboard is up.
  panel.addEventListener('focusin', e => { if (e.target.matches('textarea,input:not([type=checkbox],[type=radio],[type=range])')) reveal(FULL); });

  let wasTwo = null;
  const layout = () => {
    root.style.setProperty('--under', Math.max(0, innerHeight - reader.getBoundingClientRect().bottom) + 'px');
    const now = `${two(S)} ${innerWidth < 980}`;
    if (wasTwo !== null && now !== wasTwo && S.books) app.drawPanels();
    if (S.books) wasTwo = now;
  };
  new ResizeObserver(layout).observe(reader); addEventListener('resize', layout);

  // ---------- touch
  app.touch = false;
  addEventListener('pointerdown', e => { app.touch = e.pointerType === 'touch'; }, true);
  let from = null;
  reader.addEventListener('touchstart', e => { const t = e.touches[0]; from = e.touches.length === 1 && getSelection().isCollapsed ? [t.clientX, t.clientY, e.timeStamp] : null; }, { passive: true });
  reader.addEventListener('touchend', e => {
    if (!from || !getSelection().isCollapsed) return;
    const t = e.changedTouches[0], x = t.clientX - from[0], y = t.clientY - from[1], quick = e.timeStamp - from[2] < 600; from = null;
    if (quick && Math.abs(x) > 70 && Math.abs(y) < 45) app.step(x < 0 ? 1 : -1);
  }, { passive: true });

  // Text boxes that grow as you write, where the browser does not do it by itself.
  if (!CSS.supports('field-sizing', 'content')) {
    const grow = t => { t.style.height = 'auto'; t.style.height = t.scrollHeight + 2 + 'px'; };
    addEventListener('input', e => { if (e.target.matches('.block textarea')) grow(e.target); });
    new MutationObserver(() => { for (const t of app.$$('.block textarea')) if (!t.dataset.grown) { t.dataset.grown = 1; grow(t); } }).observe(desk, { childList: true, subtree: true });
  }

  // ---------- the iPhone and iPad app
  window.lanternSave = app.saveNow; // called when the app goes to the background
  if (native) addEventListener('click', e => { if (e.target.matches?.('input[type=file][accept="image/*"]:not([capture])')) native.postMessage({ photos: true }); }, true);
  if (native) window.print = () => native.postMessage({ print: document.title });
}
