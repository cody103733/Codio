// Plays Codio for Windows' screens in Chromium against a made-up account and addon, all on this machine:
//   in windows/: pnpm install --frozen-lockfile && pnpm build
//   node test/windows/check.js [folder for pictures]
// Prints PASS/FAIL lines. Needs Playwright and ffmpeg.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..', '..');
const BUILD = path.join(ROOT, 'windows', 'build');
const shots = process.argv[2] || null;
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'codio-win-'));
const SECONDS = 30;
execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `testsrc=size=1280x720:rate=10:duration=${SECONDS}`, '-c:v', 'libvpx', '-b:v', '400k',
    '-deadline', 'realtime', '-cpu-used', '8', '-g', '10', path.join(work, 'clip.webm')]);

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

// ---- the app's own files
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
// CODIO_DATA=<folder with titles.bin, model.bin and tunes.bin>: the search by topic and music by mood are checked on the real data too.
const DATA = process.env.CODIO_DATA || null;
// What was played in Music, for the picks.
const TASTE = {
    plays: {
        '985c709c-7771-4de3-9024-7bda29ebe3f9': { name: 'Norah Jones', count: 30, last: 1798100000000 },
        '67d2cb7a-9ddb-4a7f-82bf-5a2d1a038e98': { name: 'Diana Krall', count: 12, last: 1798100000000 },
        '056e4f3e-d505-4dad-8ec1-d04f521cbb56': { name: 'Daft Punk', count: 25, last: 1798100000000 },
    },
};
const files = http.createServer((q, r) => {
    if (DATA && q.url.startsWith('/api/titles')) {
        const kind = (/^\/api\/titles\/(titles|model|tunes)-/.exec(q.url) || [])[1];
        r.writeHead(200);
        r.end(kind ? fs.readFileSync(path.join(DATA, `${kind}.bin`)) : JSON.stringify({ titles: 'titles-1.bin', model: 'model-1.bin', tunes: fs.existsSync(path.join(DATA, 'tunes.bin')) ? 'tunes-1.bin' : null, busy: false }));
        return;
    }
    const file = path.join(BUILD, decodeURIComponent(q.url.split('?')[0]).replace(/\/$/, '/index.html'));
    if (!file.startsWith(BUILD) || !fs.existsSync(file)) { r.writeHead(404); r.end(); return; }
    r.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(r);
});

// ---- the addons and the account
const addon = (id, more) => ({ id, version: '1.0.0', name: id, description: 'Check', types: ['series', 'movie'], catalogs: [], idPrefixes: ['cdt'], ...more });
const DAY = 864e5;
let base = '';
const manifests = {
    main: addon('Check main', { resources: ['meta', 'stream', 'catalog'], catalogs: [{ type: 'series', id: 'top', name: 'Check row' }, { type: 'series', id: 'last', name: 'Last', extra: [{ name: 'lastVideosIds', isRequired: true, optionsLimit: 20 }] }] }),
    subs: addon('Check subs', { resources: ['subtitles'] }),
    other: addon('Check other', { resources: ['stream'] }),
};
const episodes = [1, 2].map((n) => ({ id: `cdt1:1:${n}`, season: 1, episode: n, title: `Part ${n}`, released: `2020-01-0${n}T00:00:00.000Z` }));
episodes.push({ id: 'cdt1:1:3', season: 1, episode: 3, title: 'Not out yet', released: '2099-01-01T00:00:00.000Z' });
const show = { id: 'cdt1', type: 'series', name: 'Check show', videos: [...episodes].reverse() };
const news = { id: 'cdt2', type: 'series', name: 'Check news', videos: [{ id: 'cdt2:1:1', season: 1, episode: 1, title: 'Fresh', released: new Date(Date.now() - DAY).toISOString() }] };
const now = Date.now();
const item = (m, at, state) => ({
    _id: m.id, name: m.name, type: m.type, poster: '', posterShape: 'poster', removed: false, temp: false, _ctime: new Date(at).toISOString(), _mtime: new Date(at).toISOString(),
    behaviorHints: { defaultVideoId: null, featuredVideoId: null, hasScheduledVideos: false },
    state: { lastWatched: new Date(at).toISOString(), timeWatched: 0, timeOffset: 0, overallTimeWatched: 0, timesWatched: 0, flaggedWatched: 0, duration: 0, video_id: null, watched: null, noNotif: false, ...state },
});
const account = {
    calls: [], signedIn: true,
    store: new Map([['cdt3', item({ id: 'cdt3', type: 'movie', name: 'Check movie from the account' }, now - DAY, {})]]),
};
const descriptor = (name) => ({ transportUrl: `${base}/${name}/manifest.json`, transportName: 'http', manifest: manifests[name], flags: { official: false, protected: false } });
const user = { _id: 'u1', email: 'someone@example.com', dateRegistered: '2020-01-01T00:00:00.000Z', lastModified: '2020-01-01T00:00:00.000Z' };
const api = (method, body) => {
    account.calls.push(method);
    if (method === 'login') return body.password === 'right' ? { result: { authKey: 'key', user } } : { error: { message: 'Wrong passphrase', code: 3 } };
    if (method === 'getUser') return { result: user };
    if (method === 'addonCollectionGet') return { result: { addons: account.addons } };
    if (method === 'addonCollectionSet') { account.addons = body.addons; return { result: { success: true } }; }
    if (method === 'datastoreMeta') return { result: [...account.store.values()].map((i) => [i._id, Date.parse(i._mtime)]) };
    if (method === 'datastoreGet') return { result: [...account.store.values()].filter((i) => body.all || body.ids.includes(i._id)) };
    if (method === 'datastorePut') { body.changes.forEach((i) => account.store.set(i._id, i)); return { result: { success: true } }; }
    return { result: { success: true } };
};
const asked = [];
const addons = http.createServer((q, r) => {
    const url = decodeURIComponent(q.url);
    asked.push(url);
    const json = (o) => { r.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }); r.end(JSON.stringify(o)); };
    const m = /^\/(main|subs|other)\/(\w+)/.exec(url);
    if (m && m[2] === 'manifest') return json(manifests[m[1]]);
    if (m && m[2] === 'meta') return json({ meta: url.includes('cdt2') ? news : show });
    if (m && m[2] === 'catalog') return json(url.includes('lastVideosIds') ? { metasDetailed: [news, show] } : { metas: [{ id: 'cdt1', type: 'series', name: 'Check show' }] });
    if (m && m[2] === 'subtitles') return json({ subtitles: [{ id: '1', lang: 'eng', url: `${base}/s.srt` }] });
    if (m && m[1] === 'other') return json({ streams: [] });
    if (m && m[2] === 'stream') return json({ streams: [
        { name: 'Broken 1080p', title: 'Check.Show.S01.1080p.WEB.mkv', url: `${base}/missing.webm`, behaviorHints: { bingeGroup: 'a' } },
        { name: 'Torrent 1080p', infoHash: 'dd8255ecdc7ca55fb0bbf81323d87062db1f6d1c' },
        { name: 'Good 720p', title: 'Check.Show.S01.720p.WEB.webm', url: `${base}/clip.webm?${url.slice(-7, -5)}`, behaviorHints: { filename: 'Check.Show.S01.720p.webm', bingeGroup: `b${url.slice(-7, -5)}` } },
    ] });
    if (url === '/s.srt') { r.writeHead(200, { 'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': '*' }); r.end('1\n00:00:01,000 --> 00:00:29,000\nHello\n'); return; }
    if (url.startsWith('/clip.webm')) {
        const data = fs.readFileSync(path.join(work, 'clip.webm'));
        const range = /bytes=(\d+)-(\d*)/.exec(q.headers.range || '');
        const from = range ? Number(range[1]) : 0, to = range && range[2] ? Math.min(Number(range[2]), data.length - 1) : data.length - 1;
        r.writeHead(range ? 206 : 200, { 'Content-Type': 'video/webm', 'Access-Control-Allow-Origin': '*', 'Accept-Ranges': 'bytes', 'Content-Length': to - from + 1, ...(range ? { 'Content-Range': `bytes ${from}-${to}/${data.length}` } : {}) });
        r.end(data.subarray(from, to + 1));
        return;
    }
    r.writeHead(404, { 'Access-Control-Allow-Origin': '*' });
    r.end();
});

const main = async () => {
    await new Promise((d) => files.listen(0, '127.0.0.1', d));
    await new Promise((d) => addons.listen(0, '127.0.0.1', d));
    const home = `http://127.0.0.1:${files.address().port}/`;
    base = `http://127.0.0.1:${addons.address().port}`;
    account.addons = [descriptor('main'), descriptor('subs')];
    const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    if (process.env.VERBOSE) page.on('response', (r) => { if (r.status() === 404) console.log('   404', r.url()); });
    if (process.env.VERBOSE) page.on('console', (m) => console.log('  ', m.type(), m.text().slice(0, 220)));
    await page.route((u) => u.hostname !== '127.0.0.1', (route) => {
        const url = new URL(route.request().url());
        if (url.hostname !== 'api.strem.io') return route.abort();
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' } });
        return route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, contentType: 'application/json', body: JSON.stringify(api(url.pathname.split('/').pop(), JSON.parse(route.request().postData() || '{}'))) });
    });
    // What the web engine had saved: signed in, half way the first episode, and a show whose new episode is out.
    const lock = path.join(ROOT, 'lock', 'access-lock.json');
    const old = {
        codio_access_unlocked: fs.existsSync(lock) ? JSON.parse(fs.readFileSync(lock)).hash : '',
        profile: JSON.stringify({ auth: { key: 'key', user }, addons: account.addons, addonsLocked: false, settings: { subtitlesLanguage: 'eng', subtitlesSize: 125, bingeWatching: true } }),
        library: JSON.stringify({ uid: 'u1', items: { cdt1: item(show, now - 9 * DAY, {}), cdt2: item(news, now - 9 * DAY, {}) } }),
        library_recent: JSON.stringify({ uid: 'u1', items: { cdt1: item(show, now - 3600000, { video_id: 'cdt1:1:1', timeOffset: 12000, timeWatched: 12000, duration: SECONDS * 1000 }) } }),
        autoPlaySettings: JSON.stringify({ enabled: true, hideSources: true, preferredQuality: '1080p', fallbackMode: 'closest', addonWaitSeconds: 3 }),
    };
    await page.addInitScript((o) => { if (!localStorage.getItem('codio_access_unlocked')) Object.entries(o).forEach(([k, v]) => localStorage.setItem(k, v)); }, old);

    const body = () => page.innerText('body');
    const go = (hash) => page.evaluate((h) => { location.hash = h; }, hash);
    const state = (model) => page.evaluate((m) => window.core.getState(m), model);
    const saved = (id) => page.evaluate((i) => JSON.parse(localStorage.getItem('codio.engine.library')).items[i], id);
    const clock = () => page.evaluate(() => { const v = document.querySelector('video'); return v && !v.paused ? v.currentTime : 0; });
    const shot = async (name) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `${name}.png`) }); } };

    await page.goto(home);
    check('Home shows Continue Watching', await until(async () => (await state('continue_watching_preview')).items.some((i) => i._id === 'cdt1' && i.progress === 40), 15), JSON.stringify(await state('continue_watching_preview')).slice(0, 300));
    check('the settings came along', (await state('ctx')).profile.settings.subtitlesSize === 125);
    check('the account\'s library came in', await until(() => saved('cdt3'), 15));
    check('newer progress went to the account', await until(async () => account.store.get('cdt1')?.state.timeOffset === 12000, 10));
    check('a new episode is marked and first', await until(async () => { const i = (await state('continue_watching_preview')).items[0]; return i._id === 'cdt2' && i.notifications === 1; }, 10));
    check('Home draws the addon\'s row', await until(async () => /Check row/i.test(await body()), 10), (await body()).slice(0, 300));
    await shot('home');

    await go('/detail/series/cdt1/cdt1:1:1?autoplay=1');
    const from = await until(clock, 25);
    check('the broken source is skipped and the good one resumes at 12 s', from >= 11.5 && from < 16, String(from));
    const playing = await state('player');
    check('title, episode and next episode', playing.title === 'Check show - Part 1 (1x1)' && playing.nextVideo?.id === 'cdt1:1:2', `${playing.title} ${playing.nextVideo?.id}`);
    check('no torrents among the sources', !JSON.stringify((await state('meta_details')).streams).includes('infoHash'));
    check('subtitles from the addon', await until(async () => (await state('player')).subtitles.length === 1 && asked.some((u) => u.includes('filename=Check.Show')), 10));
    await shot('player');
    // The page's own player shows no subtitles (mpv does), so this looks at the setting that turns them on.
    check('English subtitles from before 1.33 are off now', (await state('ctx')).profile.settings.subtitlesLanguage === null);
    await page.mouse.move(640, 300);
    await page.click('button[aria-label="Subtitles"]');
    check('the subtitles menu lists the addon\'s subtitles', await until(async () => /From addons/i.test(await body()), 5), (await body()).slice(0, 300));
    await shot('player-subtitles');
    await page.getByText('Check subs').first().click();
    check('picked subtitles are kept for the show', await until(async () => (await state('player')).streamState?.subtitleTrack?.language === 'eng', 5));
    await page.keyboard.press('Escape');
    await page.keyboard.press(' ');
    check('Space pauses', await until(() => page.evaluate(() => document.querySelector('video').paused), 3));
    await page.keyboard.press(' ');
    check('and plays again', await until(() => page.evaluate(() => !document.querySelector('video').paused), 3));
    check('the spot is kept while it plays', await until(async () => (await saved('cdt1')).state.timeOffset > 15000, 12), JSON.stringify((await saved('cdt1')).state));
    check('the next episode starts by itself', await until(async () => (await state('player')).selected?.streamRequest?.path.id === 'cdt1:1:2' && await clock() > 0, 45), await page.evaluate(() => location.hash.slice(0, 200)));
    check('the picked subtitle language goes on to another release', (await state('player')).streamState?.subtitleTrack?.language === 'eng', JSON.stringify((await state('player')).streamState));
    check('an episode that isn\'t out yet is not up next', (await state('player')).nextVideo === null);
    check('it starts at its beginning', await clock() < 6, String(await clock()));
    const marks = await until(async () => { const v = (await state('player')).metaItem.content.videos; return v[0].watched && !v[1].watched; }, 5);
    check('the first episode is marked watched', marks);
    check('the sent item says so too', await until(async () => account.store.get('cdt1').state.timesWatched === 1, 5));

    await page.evaluate(() => { document.querySelector('video').currentTime = 20; });
    await page.waitForTimeout(7000);
    await page.evaluate(() => history.back());
    check('leaving the player keeps the spot', await until(async () => { const s = (await saved('cdt1')).state; return s.video_id === 'cdt1:1:2' && s.timeOffset > 20000 && account.store.get('cdt1').state.video_id === 'cdt1:1:2'; }, 8), JSON.stringify((await saved('cdt1')).state));

    await go('/library');
    check('Library lists what was saved', await until(async () => /Check movie from the account/.test(await body()) && /Check show/.test(await body()), 8), (await body()).slice(0, 300));
    await shot('library');
    await go('/detail/series/cdt1');
    await until(async () => (await state('meta_details')).metaItem?.content.type === 'Ready', 8);
    const toggle = page.getByText('Library', { exact: false }).locator('visible=true').last(); // not the page before's top bar
    await toggle.click();
    check('taken off the Library', await until(async () => (await saved('cdt1')).removed === true, 5));
    await toggle.click();
    check('put back in the Library', await until(async () => (await saved('cdt1')).removed === false, 5));
    await shot('title');

    // Stars: the pointer picks half stars and a click saves; the keyboard does the same.
    const stars = () => page.evaluate(() => JSON.parse(localStorage.getItem('codioRatings|u1') || '{}').cdt1?.stars ?? null);
    await page.getByText('☆ Rate').click();
    check('the rating control opens at 2.5', await until(async () => /2\.5\s+·/.test(await body()), 5), (await body()).slice(-300));
    const box = await page.locator('button[aria-label*="stars"]').boundingBox();
    await page.mouse.move(box.x + box.width * 0.88, box.y + box.height / 2);
    await page.waitForTimeout(200);
    await shot('rate');
    await page.mouse.click(box.x + box.width * 0.88, box.y + box.height / 2);
    check('a click on the left half of the fifth star is 4.5', await until(async () => await stars() === 4.5, 3), String(await stars()));
    await page.getByText('★ 4.5').first().click();
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Enter');
    check('two steps left and Enter is 3.5', await until(async () => await stars() === 3.5, 3), String(await stars()));

    // More like this and For You, with made-up picks (the movie data file is not part of this check).
    await page.evaluate(() => {
        const real = window.CodioCore.call;
        const items = (n) => Array.from({ length: 12 }, (_, i) => ({ id: `cdt${n}${i}`, type: 'movie', name: `Pick ${n}${i}`, poster: null, background: null, genres: ['Crime', 'Drama'], releaseInfo: '1999' }));
        window.CodioCore.call = (fn, args) => {
            if (fn === 'moreLikeThis') return { state: 'ok', message: '', signature: '', rows: [{ id: 'more', title: 'More like this', items: items(5) }] };
            if (fn === 'forYou') { window.askedForYou = args; return { state: 'ok', message: '', signature: 's', rows: [{ id: 'top', title: 'Top picks for you', items: items(6) }, { id: 'group-0', title: 'Crime · Drama', items: items(7) }] }; }
            return real.call(window.CodioCore, fn, args);
        };
    });
    await go('/');
    await page.waitForTimeout(300);
    await go('/detail/series/cdt1');
    check('More like this is on the title page', await until(async () => /More like this/.test(await body()), 8), (await body()).slice(-300));
    await page.mouse.move(640, 300);
    for (let i = 0; i < 2; i++) { await page.mouse.wheel(0, 100); await page.waitForTimeout(600); }
    check('the wheel goes down to it', await page.evaluate(() => { const b = [...document.querySelectorAll('div')].find((d) => d.children.length === 0 && d.textContent === 'More like this').getBoundingClientRect(); return b.top > 0 && b.bottom < 500; }));
    await shot('more-like-this');
    await go('/foryou');
    check('For You shows the picks', await until(async () => /Top picks for you/.test(await body()) && /Crime · Drama/.test(await body()), 8), (await body()).slice(0, 300));
    check('made from the library and the ratings as they are now', await page.evaluate(() => window.askedForYou.items.some((i) => i._id === 'cdt3') && window.askedForYou.ratings.cdt1.stars === 3.5));
    await shot('foryou-picks');

    const music = async () => {
        await go('/music');
        await page.evaluate((t) => localStorage.setItem('codioMusicTaste', JSON.stringify(t)), TASTE);
        await page.reload();
        check('Music picks artists and albums from what was played', await until(async () => /Artists for you/i.test(await body()) && /Albums for you/i.test(await body()), 25), (await body()).slice(0, 400));
        await shot('music-picks');
        await page.fill('input[placeholder^="Search artists"]', 'rainy day jazz');
        await page.keyboard.press('Enter');
        check('music by mood finds albums', await until(async () => /Albums for .rainy day jazz/i.test(await body()), 10), (await body()).slice(0, 400));
        await shot('music-mood');
    };
    if (DATA) {
        await until(async () => page.evaluate(() => { const i = window.CodioCore.call('titlesInfo', {}); return i.count > 0 && i.model; }), 20);
        const took = await page.evaluate(() => { const at = performance.now(); window.CodioCore.call('topicSearch', { query: 'spooky movies for kids', kind: 'both', day: '2026-12-25' }); return performance.now() - at; });
        console.log(`a search by topic takes ${Math.round(took)} ms`);
        await go('/search?search=christmas%20movies');
        check('searching by topic finds Christmas movies', await until(async () => /Home Alone/.test(await body()) && /Elf/.test(await body()), 8), (await body()).slice(0, 300));
        await shot('topic');
        if (fs.existsSync(path.join(DATA, 'tunes.bin'))) await music();
    }

    await go('/addons');
    await page.fill('input[placeholder^="Paste an addon link"]', `${base}/other/manifest.json`);
    await page.keyboard.press('Enter');
    await page.getByText('Check other').waitFor({ timeout: 8000 });
    await page.getByText('Install', { exact: true }).first().click();
    check('an addon is installed and sent to the account', await until(async () => account.addons.length === 3, 8), String(account.addons.length));
    await shot('addons');

    // Someone who turns them on again keeps them.
    await page.evaluate(() => { const k = 'codio.engine.profile', p = JSON.parse(localStorage.getItem(k)); p.settings.subtitlesLanguage = 'eng'; localStorage.setItem(k, JSON.stringify(p)); });
    await page.reload();
    check('all of it is still there after a restart', await until(async () => (await state('ctx')).profile.addons.length === 3 && (await saved('cdt1')).state.video_id === 'cdt1:1:2', 10));
    check('subtitles turned on again stay on', (await state('ctx')).profile.settings.subtitlesLanguage === 'eng');
    check('the web engine\'s own data is untouched', await page.evaluate((p) => localStorage.getItem('profile') === p, old.profile));

    await go('/settings');
    await page.getByText('Sign out').first().click();
    check('signed out', await until(async () => (await state('ctx')).profile.auth === null && (await state('continue_watching_preview')).items.length === 0, 8));
    await page.getByText('Sign in', { exact: true }).first().click();
    await page.fill('input[type=email]', 'someone@example.com');
    await page.fill('input[type=password]', 'wrong');
    await page.keyboard.press('Enter');
    check('a wrong password is said', await until(async () => /Couldn.t sign in/.test(await body()), 8));
    await page.fill('input[type=password]', 'right');
    await page.keyboard.press('Enter');
    check('signed in again, with the library', await until(async () => (await state('continue_watching_preview')).items.some((i) => i._id === 'cdt1') && (await state('ctx')).profile.addons.length === 3, 10));

    for (const h of ['/movies', '/series', '/foryou', '/calendar', '/search', '/stats', '/music', '/settings']) {
        await go(h);
        await page.waitForTimeout(700);
        await shot(h.slice(1));
    }
    // An older version's engine choice is left over from before 1.30: Codio starts on its own engine anyway.
    await page.evaluate(() => localStorage.setItem('codio.engine', 'web'));
    await page.goto(home);
    check('an old engine choice changes nothing', await until(async () => (await state('ctx')).profile.addons.length === 3, 10));
    check('no errors on the pages', errors.length === 0, errors.slice(0, 5).join(' | '));
    await browser.close();
};

main().catch((e) => { failures++; console.log(`FAIL the check itself: ${e.stack}`); }).then(() => {
    console.log(failures === 0 ? 'ALL PASSED' : `${failures} FAILED`);
    fs.rmSync(work, { recursive: true, force: true });
    process.exit(failures === 0 ? 0 : 1);
});
