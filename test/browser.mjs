// A page in Edge or Chrome, without any package. BROWSER names the program.
import { spawn } from 'node:child_process'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
export const wait = ms => new Promise(r => setTimeout(r, ms));
export async function browser(port = 9333, size = '1440,920') {
  const exe = process.env.BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', home = fs.mkdtempSync(path.join(os.tmpdir(), 'page'));
  const p = spawn(exe, ['--headless=new', '--no-sandbox', '--disable-gpu', '--no-proxy-server', '--remote-debugging-port=' + port, '--user-data-dir=' + home, '--window-size=' + size, 'about:blank'], { stdio: 'ignore' });
  let t; for (let i = 0; i < 80 && !t; i++) { await wait(250); t = await fetch(`http://127.0.0.1:${port}/json`).then(r => r.json()).then(l => l.find(x => x.type === 'page')).catch(() => 0); }
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
  let n = 0; const open = {}, errors = [];
  ws.onmessage = m => { const d = JSON.parse(m.data); open[d.id]?.(d.result); if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text); };
  const call = (method, params = {}) => new Promise(r => { open[++n] = r; ws.send(JSON.stringify({ id: n, method, params })); setTimeout(r, 20000); });
  const run = async e => (await call('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }))?.result?.value;
  await call('Page.enable'); await call('Runtime.enable');
  return { run, errors, open: url => call('Page.navigate', { url }), press: t => run(`(()=>{const b=[...document.querySelectorAll('button,a.btn')].find(b=>b.textContent.trim()===${JSON.stringify(t)}&&b.offsetParent!==null);b?.click();return !!b})()`),
    until: async (e, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(200)) if (await run(`(()=>{try{return !!(${e})}catch{return false}})()`)) return true; return false; },
    shot: async f => fs.writeFileSync(f, Buffer.from((await call('Page.captureScreenshot')).data, 'base64')), close: () => { ws.close(); p.kill(); } };
}
