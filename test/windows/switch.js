// Switching sources in the middle of a video, in Chromium, with Codio's own interface server and a made-up addon:
//   in windows/: pnpm install --frozen-lockfile && pnpm build
//   node test/windows/switch.js
// A better source that comes late, a source that dies, internet that is too slow, and a source picked by hand (never
// swapped). Prints PASS/FAIL lines; takes about two minutes. Needs Playwright and ffmpeg.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..', '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'codio-switch-'));
const SECONDS = 1200, PORT = 11499;
execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `testsrc=size=160x90:rate=2:duration=${SECONDS}`, '-c:v', 'libvpx', '-b:v', '20k',
    '-deadline', 'realtime', '-cpu-used', '8', '-g', '10', path.join(work, 'clip.webm')]);
const clip = fs.readFileSync(path.join(work, 'clip.webm'));

let failures = 0;
const check = (name, ok, more = '') => {
    if (!ok) failures++;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` ${more}`}`);
};
const until = async (what, seconds) => {
    for (let i = 0; i < seconds * 4; i++) {
        const v = await what().catch(() => null);
        if (v) return v;
        await new Promise((r) => setTimeout(r, 250));
    }
    return null;
};

// ---- Codio's server, as installed: the scripts with the built interface in "web" next to them
fs.readdirSync(path.join(ROOT, 'windows', 'desktop')).filter((f) => f.endsWith('.js')).forEach((f) => fs.copyFileSync(path.join(ROOT, 'windows', 'desktop', f), path.join(work, f)));
fs.copyFileSync(path.join(ROOT, 'android', 'assets', 'codio-core.js'), path.join(work, 'codio-core.js'));
fs.symlinkSync(path.join(ROOT, 'windows', 'build'), path.join(work, 'web'));
const app = spawn(process.execPath, [path.join(work, 'codio-web.js')], { env: { ...process.env, CODIO_WEB_PORT: String(PORT), HOME: work, APPDATA: work, LOCALAPPDATA: work }, stdio: 'ignore' });

// ---- two addons: one answers at once, the other (with the 1080p file) after Play has stopped waiting
let base = '';
const dead = new Set();
const manifest = (id, resources) => ({ id, version: '1.0.0', name: id, description: 'Check', types: ['movie'], catalogs: [], idPrefixes: ['cdt'], resources });
const file = (name, id) => ({ name, title: `Check.Movie.2020.${name}.mkv`, url: `${base}/clip/${id}.webm` });
const addons = http.createServer((q, r) => {
    const json = (o) => { r.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }); r.end(JSON.stringify(o)); };
    if (q.url.endsWith('/manifest.json')) return json(q.url.startsWith('/quick') ? manifest('quick', ['meta', 'stream']) : manifest('late', ['stream']));
    if (q.url.includes('/meta/')) return json({ meta: { id: 'cdt1', type: 'movie', name: 'Check Movie', runtime: '20 min' } });
    if (q.url.startsWith('/quick/stream')) return json({ streams: [file('720p 💾 0.9 GB', 'hd'), file('480p 💾 0.2 GB', 'sd')] });
    if (q.url.startsWith('/late/stream')) return setTimeout(() => json({ streams: [file('1080p 💾 2 GB', 'fhd')] }), 4300);
    const id = /^\/clip\/(\w+)/.exec(q.url)?.[1];
    if (!id || dead.has(id)) { r.writeHead(id ? 503 : 404, { 'Access-Control-Allow-Origin': '*' }); r.end(); return undefined; }
    const range = /bytes=(\d+)-(\d*)/.exec(q.headers.range || '');
    // A look at the first bytes sees a file as big as a real one.
    if (q.headers.range === 'bytes=0-1') { r.writeHead(206, { 'Content-Type': 'video/webm', 'Content-Range': 'bytes 0-1/900000000', 'Content-Length': 2 }); r.end(clip.subarray(0, 2)); return undefined; }
    const from = range ? Number(range[1]) : 0, to = range && range[2] ? Math.min(Number(range[2]), clip.length - 1) : clip.length - 1;
    r.writeHead(range ? 206 : 200, { 'Content-Type': 'video/webm', 'Access-Control-Allow-Origin': '*', 'Accept-Ranges': 'bytes', 'Content-Length': to - from + 1, ...(range ? { 'Content-Range': `bytes ${from}-${to}/${clip.length}` } : {}) });
    r.end(clip.subarray(from, to + 1));
    return undefined;
});

const open = async (browser) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await context.newPage();
    if (process.env.VERBOSE) page.on('console', (m) => console.log('  ', m.type(), m.text().slice(0, 220)));
    await page.route((u) => u.hostname !== '127.0.0.1', (route) => route.abort());
    const lock = path.join(ROOT, 'lock', 'access-lock.json');
    const at = new Date().toISOString();
    const descriptor = (n, resources) => ({ transportUrl: `${base}/${n}/manifest.json`, transportName: 'http', manifest: manifest(n, resources), flags: { official: false, protected: false } });
    await page.addInitScript((o) => { if (!localStorage.getItem('profile')) Object.entries(o).forEach(([k, v]) => localStorage.setItem(k, v)); }, {
        codio_access_unlocked: fs.existsSync(lock) ? JSON.parse(fs.readFileSync(lock)).hash : '',
        profile: JSON.stringify({ auth: null, addons: [descriptor('quick', ['meta', 'stream']), descriptor('late', ['stream'])], addonsLocked: false, settings: {} }),
        library: JSON.stringify({ uid: null, items: { cdt1: {
            _id: 'cdt1', name: 'Check Movie', type: 'movie', poster: '', posterShape: 'poster', removed: false, temp: false, _ctime: at, _mtime: at,
            behaviorHints: { defaultVideoId: null, featuredVideoId: null, hasScheduledVideos: false },
            state: { lastWatched: at, timeWatched: 60000, timeOffset: 60000, overallTimeWatched: 0, timesWatched: 0, flaggedWatched: 0, duration: SECONDS * 1000, video_id: 'cdt1', watched: null, noNotif: false },
        } } }),
        // The clip is tiny whatever its name says.
        autoPlaySettings: JSON.stringify({ enabled: true, hideSources: true, preferredQuality: '1080p', addonWaitSeconds: 2, verifyResolution: false }),
    });
    await page.goto(`http://127.0.0.1:${PORT}/#/detail/movie/cdt1/cdt1?autoplay=1`);
    const now = () => page.evaluate(() => {
        const v = document.querySelector('video');
        const url = window.core.stateNow('player').selected?.stream?.url ?? '';
        return { id: /clip\/(\w+)/.exec(url)?.[1] ?? null, time: v?.currentTime ?? 0, moving: !!v && !v.paused && v.readyState > 2 && v.currentTime > 0 };
    });
    const plays = (id, seconds) => until(async () => { const n = await now(); return n.id === id && n.moving ? n : null; }, seconds);
    return { page, now, plays };
};

const main = async () => {
    await new Promise((d) => addons.listen(0, '127.0.0.1', d));
    base = `http://127.0.0.1:${addons.address().port}`;
    await until(async () => (await fetch(`http://127.0.0.1:${PORT}/`)).ok, 10);
    const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });

    const auto = async () => {
        const { page, now, plays } = await open(browser);
        const first = await plays('hd', 20);
        check('720p starts at the saved spot while an addon is still answering', first && first.time >= 59 && first.time < 70, JSON.stringify(await now()));
        const better = await plays('fhd', 40);
        check('the late 1080p source takes over at the same spot', better && better.time >= 75 && better.time < 100, JSON.stringify(await now()));
        await page.waitForTimeout(3000);
        const before = await now();
        dead.add('fhd');
        await page.evaluate(() => document.querySelector('video').dispatchEvent(new Event('error')));
        const next = await plays('hd', 20);
        check('when it dies the next one goes on from there', next && Math.abs(next.time - before.time) < 8, `${JSON.stringify(before)} ${JSON.stringify(await now())}`);
        // The internet can't keep up: the picture stops three times.
        for (let i = 0; i < 3; i++) {
            await page.waitForTimeout(i === 0 ? 17000 : 5000);
            await page.evaluate(() => { document.querySelector('video').playbackRate = 0; });
            await page.waitForTimeout(5000);
            await page.evaluate(() => { document.querySelector('video').playbackRate = 1; });
        }
        const last = await now();
        const lighter = await plays('sd', 15);
        check('too slow: the lighter 480p file goes on from there', lighter && Math.abs(lighter.time - last.time) < 10, `${JSON.stringify(last)} ${JSON.stringify(await now())}`);
    };
    const byHand = async () => {
        const { page, now, plays } = await open(browser);
        await plays('hd', 20);
        // What picking a source in the list does.
        await page.evaluate(() => sessionStorage.removeItem('autoPlayQueue'));
        await page.waitForTimeout(35000);
        check('a source picked by hand stays', (await now()).id === 'hd', JSON.stringify(await now()));
    };
    await Promise.all([auto(), byHand()]);
    await browser.close();
};

main().catch((e) => { failures++; console.log(`FAIL the check itself: ${e.stack}`); }).then(() => {
    console.log(failures === 0 ? 'ALL PASSED' : `${failures} FAILED`);
    app.kill();
    fs.rmSync(work, { recursive: true, force: true });
    process.exit(failures === 0 ? 0 : 1);
});
