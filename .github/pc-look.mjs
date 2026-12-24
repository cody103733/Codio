// Temporary: opens Lantern's page in Edge on Windows and looks at it.
import { spawn } from 'node:child_process'; import fs from 'node:fs';
const url = process.argv[2], wait = ms => new Promise(r => setTimeout(r, ms));
spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', ['--headless=new', '--disable-gpu', '--remote-debugging-port=9333', '--user-data-dir=C:/edge', '--window-size=1440,920', 'about:blank'], { stdio: 'ignore' });
let t; for (let i = 0; i < 40 && !t; i++) { await wait(500); t = await fetch('http://127.0.0.1:9333/json').then(r => r.json()).then(l => l.find(x => x.type === 'page')).catch(() => 0); }
const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r); let n = 0; const open = {}; ws.onmessage = m => { const d = JSON.parse(m.data); open[d.id]?.(d.result); };
const call = (method, params = {}) => new Promise(r => { open[++n] = r; ws.send(JSON.stringify({ id: n, method, params })); });
const run = async e => (await call('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }))?.result?.value;
let bad = 0; const until = async (name, e) => { let ok = false; for (let i = 0; i < 40 && !ok; i++) { ok = await run(`!!(${e})`); if (!ok) await wait(500); } console.log((ok ? 'ok   ' : 'FAIL ') + name); if (!ok) bad = 1; };
await call('Page.enable'); await call('Page.navigate', { url });
await until('the chapter is drawn', `document.querySelector('.chapter-title')`);
await until('home page lists the new tools', `/Creeds and confessions/.test(document.querySelector('#home')?.textContent) && /Spurgeon/.test(document.querySelector('#home')?.textContent)`);
for (const [k, has] of [['confessions', 'Which tradition should come first?'], ['spurgeon', 'original wording']]) {
  await run(`document.querySelector('#home') && !document.querySelector('#home').hidden && document.querySelector('#homebtn').click(); (() => { const s = document.querySelector('.tools select'); s.value = '${k}'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await until('tool: ' + k, `document.querySelector('#panel-a, .body') && document.body.textContent.includes(${JSON.stringify(has)})`);
}
const s = await call('Page.captureScreenshot'); fs.writeFileSync('C:/shot.png', Buffer.from(s.data, 'base64')); console.log('INFO picture', s.data.length); process.exit(bad);
