// Lantern for the computer updates itself from an older version to the one that was just built, with the real program.
// Usage: node test/update_pc.mjs NEW OLDEXE [PICTURES]
//   NEW     the folder that pc/build.sh made          OLDEXE  the same program, built with the version 1.0.1
// On Windows it also starts the program the way a person does, with its own window (WINDOW=1).
import { spawn, execFileSync } from 'node:child_process'; import crypto from 'node:crypto'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { browser, wait } from './browser.mjs';
const [fresh, oldExe, pictures] = process.argv.slice(2).map(p => path.resolve(p)), here = path.dirname(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lantern ')), pc = path.join(tmp, 'my programs', 'Lantern'), site = path.join(tmp, 'site'), home = path.join(tmp, 'home');
const win = process.platform === 'win32', py = win ? 'python' : 'python3', COMMIT = 'ab'.repeat(20), PORT = 8871;
let bad = 0; const ok = (n, good, more = '') => { console.log((good ? 'ok   ' : 'FAIL ') + n + (good ? '' : ' ' + more)); if (!good) bad = 1; };
const sum = f => { try { return crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'); } catch { return ''; } };
const list = (dir, v, commit = '') => execFileSync(py, [path.join(here, 'tools/release.py'), 'pc', dir, v, ...commit ? [commit] : []], { maxBuffer: 1e8 });
const copy = (a, b) => { fs.mkdirSync(b, { recursive: true }); for (const e of fs.readdirSync(a, { withFileTypes: true })) e.isDirectory() ? copy(path.join(a, e.name), path.join(b, e.name)) : win ? fs.copyFileSync(path.join(a, e.name), path.join(b, e.name)) : fs.linkSync(path.join(a, e.name), path.join(b, e.name)); };
const put = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.rmSync(f, { force: true }); fs.writeFileSync(f, s); };

// the older version: another program, other pages, a pack less and a file that is gone since
const NEW = JSON.parse(fs.readFileSync(path.join(fresh, 'version.json'))).version, next = n => NEW.replace(/\d+$/, x => +x + n);
copy(fresh, pc); fs.rmSync(path.join(pc, 'Lantern.exe')); fs.copyFileSync(oldExe, path.join(pc, 'Lantern.exe')); fs.chmodSync(path.join(pc, 'Lantern.exe'), 0o755);
put(path.join(pc, 'web/app.css'), fs.readFileSync(path.join(fresh, 'web/app.css'), 'utf8') + '\n#credit{outline:3px dashed red}'); put(path.join(pc, 'web/gone.js'), '1'); fs.rmSync(path.join(pc, 'data/spurgeon.zip'));
put(path.join(pc, 'version.json'), list(pc, '1.0.1'));
put(path.join(pc, 'my own file.txt'), 'mine');
put(path.join(home, 'userdata.json'), JSON.stringify({ settings: { version: 'BSB', place: [45, 8, 28], opens: 'text' }, marks: { 45008028: 'gold' }, notes: [] }));
const offer = (v, files, root = fresh) => { fs.rmSync(path.join(site, 'files'), { recursive: true, force: true }); for (const [f, s] of Object.entries(files)) put(path.join(site, 'files', f), s); put(path.join(site, 'root.txt'), root);
  const l = JSON.parse(list(root, v, COMMIT)); for (const f of Object.keys(files)) { const e = l.files.find(x => x.path === f), b = fs.readFileSync(path.join(site, 'files', f)); e.sum = crypto.createHash('sha256').update(b).digest('hex'); e.size = b.length; } put(path.join(site, 'update.json'), JSON.stringify(l)); };
offer(NEW, {});
const server = spawn(process.execPath, [path.join(here, 'test/update_site.mjs'), PORT, site], { stdio: 'inherit' });
const env = { ...process.env, LANTERN_HOME: home, LANTERN_UPDATE_URL: `http://127.0.0.1:${PORT}/`, NO_PROXY: '127.0.0.1', LANTERN_LISTEN_BASE: 'http://127.0.0.1:1/' };
const address = async () => { for (let i = 0; i < 200; i++) { try { const u = fs.readFileSync(path.join(home, 'running.txt'), 'utf8').trim(); if (u && await fetch(u.replace('/?t=', '/ping?t=')).then(r => r.ok)) return u; } catch {} await wait(150); } return ''; };
const begin = more => { spawn(path.join(pc, 'Lantern.exe'), [], { env: { ...env, ...more }, stdio: 'ignore', detached: true }).unref(); return address(); };
const log = () => { try { return fs.readFileSync(path.join(home, 'log.txt'), 'utf8'); } catch { return ''; } };
/** The files are exactly those of a version, beside the reader's own. */
const isNow = (n, v, dir = fresh, but = {}) => { const l = JSON.parse(list(dir, v)).files, off = l.filter(f => sum(path.join(pc, f.path)) !== (but[f.path] ?? f.sum)).map(f => f.path); ok(n, !off.length && fs.existsSync(path.join(pc, 'my own file.txt')), off.join()); };
const quit = async () => { if (win) try { execFileSync('taskkill', ['/F', '/IM', 'Lantern.exe'], { stdio: 'ignore' }); } catch {} else try { execFileSync('pkill', ['-f', pc]); } catch {} fs.rmSync(path.join(home, 'running.txt'), { force: true }); await wait(700); };

const p = await browser(); if (pictures) fs.mkdirSync(pictures, { recursive: true });
try {
  // 1. a download that is cut off, then the update with "Restart now"
  put(path.join(site, 'fault.txt'), 'cut Lantern.exe');
  let u = await begin({ LANTERN_NO_WINDOW: '1' }); ok('the older version opens', !!u); await p.open(u);
  const state = () => p.run(`fetch('/api/update').then(r=>r.json())`);
  await p.until(`document.querySelector('.chapter-title')`); await p.until(`window.__s?.state==='error'||(fetch('/api/update').then(r=>r.json()).then(s=>window.__s=s),0)`);
  let s = await state(); ok('a cut-off download is not used', s.state === 'error' && s.version === '1.0.1', JSON.stringify(s));
  await p.run(`document.querySelector('#settings').click()`); ok('Settings says why', await p.until(`/connection was lost|one piece/.test(document.querySelector('dialog').textContent)`)); if (pictures) await p.shot(path.join(pictures, 'settings-error.png'));
  fs.rmSync(path.join(site, 'fault.txt')); await p.press('Look now');
  ok('the line says that it is ready', await p.until(`document.querySelector('#update p')?.textContent==='Lantern ${NEW} is ready.'&&!document.querySelector('#update').hidden`, 60000), JSON.stringify(await state())); await p.run(`document.querySelector('dialog').close()`); if (pictures) await p.shot(path.join(pictures, 'ready.png'));
  const asked = fs.readFileSync(path.join(site, 'asked.txt'), 'utf8').split('\n'); ok('only what changed was fetched', !asked.includes('data/bibles.zip') && asked.includes('data/spurgeon.zip') && !asked.includes('web/app.js'), String(asked));
  isNow('nothing is replaced while it is open', '1.0.1', pc);
  await p.run(`(()=>{const b=[...document.querySelectorAll('.tabs button')].find(b=>b.textContent==='Notes');b.click()})()`); await p.until(`document.querySelector('.body textarea')`);
  await p.run(`(()=>{const t=document.querySelector('.body textarea');t.value='Typed a moment before';t.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  const t0 = Date.now(); ok('Restart now', await p.press('Restart now'));
  ok('the same window shows the new version', await p.until(`document.querySelector('#toast').textContent==='Lantern is now ${NEW}.'`, 60000), JSON.stringify(await state())); console.log(`INFO it took ${((Date.now() - t0) / 1000).toFixed(1)} s`); if (pictures) await p.shot(path.join(pictures, 'after.png'));
  s = await state(); ok('and says so', s.version === NEW && s.state === 'current', JSON.stringify(s));
  isNow('every file is the new one', NEW); ok('a file that is gone since is gone', !fs.existsSync(path.join(pc, 'web/gone.js')));
  ok('the sermons came with it', await p.run(`fetch('/data/spurgeon.json').then(r=>r.json()).then(x=>!!x)`));
  let d = JSON.parse(fs.readFileSync(path.join(home, 'userdata.json'))); ok('notes and settings are kept', JSON.stringify(d.notes).includes('Typed a moment before') && d.marks[45008028] === 'gold' && String(d.settings.place) === '45,8,28', JSON.stringify(d).slice(0, 300));
  ok('a copy of them was made first', fs.readdirSync(path.join(home, 'backups')).some(f => f.startsWith('before-update-')));
  await wait(1500); ok('it reads where it was', await p.run(`document.querySelector('.chapter-title').textContent`) === 'Romans 8');

  // 2. a newer version whose program is damaged beyond opening: this one goes on
  offer(next(1), { 'Lantern.exe': 'no program', 'web/theme.js': '/* newer */' }); await p.run(`fetch('/api/update/look',{method:'POST'})`); await p.until(`window.__s?.state==='ready'||(fetch('/api/update').then(r=>r.json()).then(s=>window.__s=s),0)`);
  await quit(); u = await begin({ LANTERN_NO_WINDOW: '1' }); await p.open(u); await p.until(`document.querySelector('.chapter-title')`); s = await state();
  ok('a version that cannot start is taken back', s.version === NEW && s.failed === next(1), JSON.stringify(s) + log()); isNow('with every file', NEW);
  ok('and the reader is told', await p.until(`/did not open, so/.test(document.querySelector('#toast').textContent)`)); if (pictures) await p.shot(path.join(pictures, 'taken-back.png'));

  // 3. pages changed by hand: it asks first, and keeps them
  put(path.join(pc, 'web/theme.js'), fs.readFileSync(path.join(fresh, 'web/theme.js'), 'utf8') + '\n// my change'); offer(next(2), { 'web/theme.js': fs.readFileSync(path.join(fresh, 'web/theme.js'), 'utf8') + '\n// newer' }); fs.writeFileSync(path.join(site, 'x'), '');
  await p.run(`fetch('/api/update/look',{method:'POST'})`); await p.open(u); ok('it asks before it replaces a page changed by hand', await p.until(`/changed by hand on this computer: web\\/theme\\.js/.test(document.querySelector('#update').textContent)`, 30000), JSON.stringify(await state())); if (pictures) await p.shot(path.join(pictures, 'by-hand.png'));
  await p.press('Later'); await quit();

  // 4. the way a person has it: the window closes, Lantern ends by itself, and the next start has the new version
  if (process.env.WINDOW) {
    fs.rmSync(path.join(pc, 'web/theme.js')); fs.copyFileSync(path.join(fresh, 'web/theme.js'), path.join(pc, 'web/theme.js')); offer(next(3), { 'web/theme.js': fs.readFileSync(path.join(fresh, 'web/theme.js'), 'utf8') + '\n// newest' });
    const windows = () => execFileSync('powershell', ['-Command', "Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'msedge|chrome' } | ForEach-Object { $_.CommandLine }"], { maxBuffer: 1e8 }).toString().split('\n').filter(l => l.includes('--app=http://127.0.0.1') && !l.includes('--type='));
    u = await begin(); ok('its own window opens', windows().length === 1, String(windows().length));
    const cookie = async () => { const r = await fetch(u, { redirect: 'manual' }); return r.headers.get('set-cookie').split(';')[0]; }, at = u.split('/?')[0]; let c = await cookie();
    for (let i = 0; i < 100 && s.state !== 'ready'; i++) { s = await fetch(at + '/api/update', { headers: { cookie: c } }).then(r => r.json()); await wait(300); } ok('the newer version is fetched while it is open', s.state === 'ready', JSON.stringify(s));
    execFileSync('powershell', ['-Command', "Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'msedge|chrome' -and $_.CommandLine -match '--app=http://127.0.0.1' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"]);
    let gone = false; for (let i = 0; i < 60 && !gone; i++) { await wait(500); gone = !execFileSync('tasklist', ['/FI', 'IMAGENAME eq Lantern.exe']).toString().includes('Lantern.exe'); } ok('Lantern ends when its window closes', gone);
    u = await begin(); c = await cookie(); s = await fetch(u.split('/?')[0] + '/api/update', { headers: { cookie: c } }).then(r => r.json()); ok('the next start opens the new version', s.version === NEW && fs.readFileSync(path.join(pc, 'web/theme.js'), 'utf8').endsWith('// newest') && JSON.parse(fs.readFileSync(path.join(pc, 'version.json'))).version === next(3), JSON.stringify(s)); await wait(4000);
    ok('in one window', windows().length === 1, String(windows().length));
    await wait(1000); ok('one Lantern is running', execFileSync('tasklist', ['/FI', 'IMAGENAME eq Lantern.exe']).toString().split('Lantern.exe').length === 2); await quit();
  }
  ok('no errors in the page', !p.errors.length, p.errors.join('\n'));
} catch (e) { ok('finished', false, e.stack + '\n' + log()); }
p.close(); server.kill(); await quit(); if (bad) console.log(log()); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} process.exit(bad);
