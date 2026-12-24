// New versions: a line that says when one is ready, and the part of Settings about them.
// The program looks for them, fetches them and puts them in place (update.go).

const QUIET = 30 * 60e3; // away for this long, the reader will not notice a new version opening

/** What Settings says about new versions. */
export function status(u, { ios, now = Date.now() } = {}) {
  const ago = Math.round((now - u.checked) / 60e3), when = !u.checked ? '' : ago < 1 ? ', checked just now' : ago < 60 ? `, checked ${ago} minutes ago` : ago < 1440 ? `, checked ${Math.round(ago / 60)} hours ago` : '';
  if (u.state === 'off') return 'This copy was built by hand and does not update itself.';
  if (u.state === 'getting') return `Getting ${u.next}: ${u.total ? Math.min(99, Math.floor(100 * (u.got || 0) / u.total)) : 0}%`;
  if (u.state === 'ready') return `${u.next} is ready. It opens the next time Lantern starts.`;
  if (u.state === 'ask') return `${u.next} is waiting for your answer.`;
  if (u.state === 'sidestore') return `${u.next} is ready in SideStore.`;
  if (u.state === 'error') return `${u.error.replace(/\. Try again$/, '')}. Lantern tries again by itself.`;
  if (u.failed) return `${u.failed} did not open, so this version came back. Lantern takes the next one.`;
  return `The newest version${when}`;
}
const size = n => `${Math.max(1, Math.round(n / 1048576))} MB`;
const listed = l => l.length < 4 ? l.join(', ') : `${l.slice(0, 3).join(', ')} and ${l.length - 3} more`;

/** What the line at the edge of the window says, or null: [text, button, what it does]. */
export function news(u, { ios, folder = '' } = {}) {
  if (u.state === 'ready') return [`Lantern ${u.next} is ready.`, ios ? 'Open it now' : 'Restart now', 'apply'];
  if (u.state === 'sidestore') return [`Lantern ${u.next} is ready. It changes the app itself, so SideStore has to install it. Connect LocalDevVPN first.`, 'Open SideStore', 'sidestore'];
  if (u.state === 'ask' && u.edited?.length) return [`Lantern ${u.next} is ready, but these files were changed by hand on this computer: ${listed(u.edited)}. The update replaces them and keeps your copies in ${folder}\\edited.`, 'Update', 'sure'];
  if (u.state === 'ask') return [`Lantern ${u.next} is ready to download (${size(u.total)}).`, 'Get it', 'sure'];
  return null;
}
/** The link that makes SideStore install the new app. */
export const sidestore = app => 'sidestore://install?url=' + encodeURIComponent(app);

export default function update(app) {
  const { h, $, S, api, toast } = app, line = h('section', { id: 'update', role: 'status', hidden: true });
  document.body.append(line);
  let u = { state: 'off' }, turning = false, away = 0, draw = () => {};
  const later = () => { sessionStorage.setItem('later', u.next); show(); };

  function show() {
    draw();
    const n = !turning && sessionStorage.getItem('later') !== u.next && news(u, { ios: S.ios, folder: S.folder });
    line.hidden = !n; if (!n) return;
    const key = n.join(); if (line.dataset.key === key) return; line.dataset.key = key; // nothing jumps while it stays the same
    line.replaceChildren(h('p', n[0]), h('div.row', n[2] === 'sidestore' ? h('a.btn', { href: sidestore(u.app) }, n[1]) : h('button.btn', { onclick: () => n[2] === 'apply' ? apply() : look(true) }, n[1]), h('button.btn.plain', { onclick: later }, 'Later')));
  }
  const ask = async () => { try { u = await api('/api/update'); show(); } catch { /* the program is starting again, or gone */ } };
  async function look(sure) { u = await api('/api/update/look?sure=' + +!!sure, { method: 'POST' }); show(); for (let i = 0; i < 1200 && u.state === 'getting'; i++) { await new Promise(r => setTimeout(r, 500)); await ask(); } await ask(); }

  /** Opens the version that waits. The same window shows it, at the same address. */
  async function apply() {
    if (turning) return; turning = true;
    const was = u.version; line.hidden = true; toast('Opening the new version…');
    try {
      await app.saveNow(); await api('/api/update/apply', { method: 'POST' });
      let still = 0;
      for (const end = Date.now() + 15e4; Date.now() < end;) {
        await new Promise(r => setTimeout(r, 300));
        const n = await fetch('/api/update').then(r => r.ok ? r.json() : null).catch(() => null);
        if (n && (n.version !== was || n.failed)) return location.reload();
        if (n && n.state !== 'ready' && ++still > 20) { u = n; break; }
      }
      toast('The new version did not open yet. It opens the next time Lantern starts.');
    } catch (e) { toast(e.message); }
    turning = false; show();
  }

  /** The part of Settings about versions. */
  app.updateSettings = choice => {
    const said = h('span.quiet'), b = h('button.btn', { onclick: async () => { b.disabled = true; said.textContent = 'Looking…'; try { await look(false); } catch (e) { said.textContent = e.message; } b.disabled = false; } }, 'Look now');
    draw = () => { if (said.isConnected || !said.textContent) said.textContent = status(u, { ios: S.ios }); }; draw(); ask();
    return [h('span', 'Version'), h('div.row', h('b', u.version && u.version !== 'dev' ? u.version : ''), u.state === 'off' ? null : b, said),
      u.state === 'off' ? null : choice('New versions', [[false, 'Get them by themselves'], [true, 'Only when I look']], () => !!S.set.noupdates, v => S.set.noupdates = v)];
  };

  /** The page is up. The program keeps this version from now on. */
  app.opened = async () => {
    await api('/api/update/ok', { method: 'POST' }).catch(() => {});
    await ask();
    if (u.new) setTimeout(() => toast(`Lantern is now ${u.version}.`), 700);
    else if (u.failed && S.set.toldFailed !== u.failed) { S.set.toldFailed = u.failed; app.saveSet(); setTimeout(() => toast(`Lantern ${u.failed} did not open, so ${u.version} came back.`), 700); }
  };
  const busy = () => $('dialog[open],#preach') || !$('#player').hidden;
  const tick = async () => {
    await ask();
    if (away && Date.now() - away > QUIET && u.state === 'ready' && !busy() && !S.set.noupdates) apply();
    if (!document.hidden) away = 0;
  };
  document.addEventListener('visibilitychange', () => { if (document.hidden) away ||= Date.now(); else tick(); });
  setInterval(tick, 60e3); setTimeout(tick, 12e3);
}
