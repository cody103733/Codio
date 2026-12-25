// An addon that never answers, in Chromium, with Codio's Windows screens and made-up addons on this machine:
//   in windows/: pnpm install --frozen-lockfile && pnpm build
//   node test/windows/dead.js [folder for pictures]
// It may cost the time limit once. After that nothing waits for it, it says so, and it comes back by itself.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..', '..');
const BUILD = path.join(ROOT, 'windows', 'build');
const shots = process.argv[2] || null;
let failures = 0;
const check = (name, ok, more = '') => {
    if (!ok) failures++;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${more === '' ? '' : ` (${more})`}`);
};
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const files = http.createServer((q, r) => {
    const file = path.join(BUILD, decodeURIComponent(q.url.split('?')[0]).replace(/\/$/, '/index.html'));
    if (!file.startsWith(BUILD) || !fs.existsSync(file)) { r.writeHead(404); r.end(); return; }
    r.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(r);
});

const manifest = (id, resources) => ({ id, version: '1.0.0', name: id, description: 'Check', types: ['movie'], idPrefixes: ['cdt'], resources, catalogs: [{ type: 'movie', id: 'top', name: `${id} row` }] });
const manifests = { good: manifest('Good addon', ['catalog', 'meta', 'stream']), dead: manifest('Dead addon', ['catalog', 'meta', 'stream']) };
let alive = false;
const asked = [];
const addons = http.createServer((q, r) => {
    const name = q.headers.host.split('.')[0], url = q.url;
    asked.push(`${name}${url}`);
    if (name === 'dead' && !alive) return; // taken, never answered
    const n = (/cdt(\d+)/.exec(url) || [])[1];
    const body = url.includes('/meta/') ? { meta: { id: `cdt${n}`, type: 'movie', name: `Check movie ${n}` } } :
        url.includes('/stream/') ? { streams: [{ name: `${name} 1080p`, title: 'Check.Movie.1080p.mkv', url: `http://${q.headers.host}/x.mkv` }] } :
            { metas: [1, 2].map((i) => ({ id: `cdt${i}`, type: 'movie', name: `Check movie ${i}` })) };
    // Slower than the browser's cache, like a real server.
    setTimeout(() => { r.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }); r.end(JSON.stringify(body)); }, 60);
});

(async () => {
    await new Promise((d) => files.listen(0, '127.0.0.1', d));
    await new Promise((d) => addons.listen(0, '127.0.0.1', d));
    const port = addons.address().port, home = `http://127.0.0.1:${files.address().port}/`;
    const list = ['dead', 'good'].map((n) => ({ transportUrl: `http://${n}.test:${port}/settings/manifest.json`, manifest: manifests[n], flags: {} }));
    // On the same server, and its address is the start of the dead one's: not the one to name.
    list.unshift({ transportUrl: `http://dead.test:${port}/manifest.json`, manifest: { ...manifest('Bystander', []), catalogs: [] }, flags: {} });
    const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP *.test 127.0.0.1'] });
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    if (process.env.VERBOSE) page.on('console', (m) => console.log('  ', m.type(), m.text().slice(0, 220)));
    await page.route((u) => u.hostname !== '127.0.0.1' && !u.hostname.endsWith('.test'), (route) => route.abort());
    const lock = path.join(ROOT, 'lock', 'access-lock.json');
    await page.addInitScript(([profile, unlocked]) => {
        if (localStorage.getItem('codio.engine.profile')) return;
        localStorage.setItem('codio.engine.profile', profile);
        if (unlocked) localStorage.setItem('codio_access_unlocked', unlocked);
    }, [JSON.stringify({ auth: null, addons: list, settings: {} }), fs.existsSync(lock) ? JSON.parse(fs.readFileSync(lock)).hash : null]);
    const details = () => page.evaluate(() => window.core.getState('meta_details'));
    const text = () => page.evaluate(() => document.body.innerText);
    const until = async (what, ms) => {
        const from = Date.now();
        while (Date.now() - from < ms) {
            if (await what()) return Date.now() - from;
            await page.waitForTimeout(50);
        }
        return -1;
    };
    const go = (hash) => page.evaluate((h) => { location.hash = h; }, hash);
    const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }); };
    const count = (what) => asked.filter((a) => a.startsWith('dead') && a.includes(what)).length;
    /** Opens a title with its sources; how long until no addon is waited for, and whose sources are there then. */
    const sources = async (n) => {
        await go(`/detail/movie/cdt${n}?sources=1`);
        let from = [];
        const took = await until(async () => {
            const { selected, streams } = await details();
            if (selected?.streamPath?.id !== `cdt${n}` || streams.length === 0 || streams.some((x) => x.content.type === 'Loading')) return false;
            from = streams.filter((x) => x.content.type === 'Ready').map((x) => x.addon.manifest.name);
            return true;
        }, 9000);
        return { took, from };
    };

    await page.goto(home);
    const told = await until(async () => /Dead addon isn't answering/.test(await text()), 9000);
    check('it says once that the addon is out, after the time limit', told > 3500, `${told} ms`);
    await shot('notice');
    const first = await sources(1);
    check('sources don\'t wait for it', first.took >= 0 && first.took < 1500 && first.from.join() === 'Good addon', `${first.took} ms, from ${first.from.join()}`);
    await page.waitForTimeout(500);
    await shot('sources');
    await go('/');
    await page.reload();
    const before = count('/catalog/');
    await until(async () => /Good addon row/.test(await text()), 5000);
    await page.waitForTimeout(500);
    check('after a restart Home doesn\'t ask it either', count('/catalog/') === before && !/Dead addon row/.test(await text()));
    await go('/addons');
    await until(async () => /Not answering/.test(await text()), 3000);
    check('the Addons page says it is out', /Not answering, so Codio isn't waiting for it\. Next check/.test(await text()));
    await shot('addons');
    // It works again; the next check is due (its time is set back here instead of waiting).
    alive = true;
    await go('/');
    await page.evaluate(() => {
        const s = JSON.parse(localStorage.getItem('codio.addonHealth'));
        Object.values(s.down).forEach((d) => { d.next = 1; d.asked = 1; });
        localStorage.setItem('codio.addonHealth', JSON.stringify(s));
    });
    await page.reload();
    const back = await until(() => page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('codio.addonHealth')).down).length === 0), 6000);
    check('it comes back by itself', back >= 0, `${back} ms`);
    await page.reload();
    check('its row is on Home again', await until(async () => /Dead addon row/.test(await text()), 5000) >= 0);
    const again = await sources(2);
    check('and its sources are in the list', again.from.includes('Dead addon'), again.from.join());
    await browser.close();
})().catch((e) => { failures++; console.log(`FAIL the check itself: ${e.stack}`); }).then(() => {
    console.log(failures === 0 ? 'ALL PASSED' : `${failures} FAILED`);
    process.exit(failures === 0 ? 0 : 1);
});
