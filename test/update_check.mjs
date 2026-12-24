// Temporary: the folder a person has after the one-time step, and an update whose files come from GitHub.
// Usage: node test/update_check.mjs FOLDER OLDEXE LIST-ADDRESS
import { spawn, execFileSync } from 'node:child_process'; import crypto from 'node:crypto'; import fs from 'node:fs'; import path from 'node:path';
const [pc, old, address] = process.argv.slice(2), wait = ms => new Promise(r => setTimeout(r, ms)), sum = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
let bad = 0; const ok = (n, g, m = '') => { console.log((g ? 'ok   ' : 'FAIL ') + n + (g ? '' : ' ' + m)); if (!g) bad = 1; };
const l = JSON.parse(fs.readFileSync(path.join(pc, 'version.json'))), off = l.files.filter(f => sum(path.join(pc, f.path)) !== f.sum); ok('the downloaded folder is the one that was built', !off.length, JSON.stringify(off));
const list = await fetch(address).then(r => r.text()); ok('the list is on GitHub', JSON.parse(list).version === l.version);
// go back to an older version: another program, two other files
fs.copyFileSync(old, path.join(pc, 'Lantern.exe')); fs.appendFileSync(path.join(pc, 'web/app.css'), ' '); fs.rmSync(path.join(pc, 'data/fathers.zip'));
const now = { ...l, version: '1.0.1', files: l.files.filter(f => f.path !== 'data/fathers.zip').map(f => ({ ...f, sum: sum(path.join(pc, f.path)) })) }; fs.writeFileSync(path.join(pc, 'version.json'), JSON.stringify(now));
fs.mkdirSync('C:/site', { recursive: true }); fs.writeFileSync('C:/site/update.json', list); fs.writeFileSync('C:/site/github.txt', '1');
const site = spawn(process.execPath, ['test/update_site.mjs', '8872', 'C:/site'], { stdio: 'inherit' }), home = path.join(process.env.APPDATA, 'Lantern'), env = { ...process.env, LANTERN_UPDATE_URL: 'http://127.0.0.1:8872/', LANTERN_NO_WINDOW: '1' };
const begin = async () => { fs.rmSync(path.join(home, 'running.txt'), { force: true }); spawn(path.join(pc, 'Lantern.exe'), [], { env, stdio: 'ignore', detached: true }).unref(); for (let i = 0; i < 200; i++) { try { const u = fs.readFileSync(path.join(home, 'running.txt'), 'utf8'), r = await fetch(u, { redirect: 'manual' }); if (r.status === 303) return [u.split('/?')[0], r.headers.get('set-cookie').split(';')[0]]; } catch {} await wait(200); } };
let [at, cookie] = await begin(), s; const t = Date.now(); for (let i = 0; i < 300; i++) { s = await fetch(at + '/api/update', { headers: { cookie } }).then(r => r.json()); if (s.state === 'ready' || s.state === 'error') break; await wait(300); }
ok('fetched from GitHub', s.state === 'ready', JSON.stringify(s)); console.log('INFO', JSON.stringify(s), ((Date.now() - t) / 1000).toFixed(1), 's');
execFileSync('taskkill', ['/F', '/IM', 'Lantern.exe'], { stdio: 'ignore' }); await wait(1000); [at, cookie] = await begin(); s = await fetch(at + '/api/update', { headers: { cookie } }).then(r => r.json());
ok('the next start has the new version', s.version === l.version, JSON.stringify(s)); const still = l.files.filter(f => sum(path.join(pc, f.path)) !== f.sum).map(f => f.path); ok('every file is the published one', !still.length, still.join());
execFileSync('taskkill', ['/F', '/IM', 'Lantern.exe'], { stdio: 'ignore' }); site.kill(); process.exit(bad);
