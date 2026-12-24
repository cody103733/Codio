// Music for Codio: the part that needs a real network client.
//
//   GET /api/music/mb?p=/ws/2/...[&base=https://mirror]   MusicBrainz (or a mirror), one request a second, cached on disk
//   GET /api/music/lb?p=/1/{popularity,stats/sitewide,explore/fresh-releases}/...   ListenBrainz (charts, new releases, an artist's top tracks), cached
//   GET /api/music/lb?p=/1/user/<name>/playlists/createdfor?... and /1/playlist/<mbid>   playlists made for you (Daily Jams), cached
//   GET /api/music/artist-top?name=...                     an artist's most played songs (Deezer), cached
//   GET /api/music/labs?p=/{similar-artists,similar-recordings,acr-lookup}/json?...   ListenBrainz Labs (artists like an artist, songs like a song, a song's ids by name), cached
//   GET /api/music/lrclib?p=/api/get?... or /api/search?... song lyrics from LRCLIB, cached
//   GET /api/music/chart?cc=us&country=United%20States     the country's most played songs (Apple Music chart, or Last.fm's
//                                                           with header X-Lastfm-Key) matched to MusicBrainz ids, plus the
//                                                           artists in it: { source, songs, artists }. The key is never logged.
//   GET /api/music/genre-chart?cc=us&g=14                   a genre's top 100 songs (iTunes Store genre chart)
//   GET /api/music/chart-albums?cc=us                      the country's most played albums (Apple), matched to MusicBrainz
//                                                           release groups: { popular, recent } (recent = out in the last 8 weeks)
//   GET /api/music/img?u=https://coverartarchive.org/...   cover art, fetched once and kept on disk
//   GET /api/music/addon?url=https://addon/...             any music addon call, passed through as it is
//   GET /api/music/artist-img?id=<artist mbid>&name=...    a picture of the artist, kept on disk
//   GET|POST /api/music/me?p=/1/...                         your ListenBrainz account (header X-LB-Token): sign-in check,
//                                                           listens and loved songs. Never cached, the token never logged.
//
// Every call needs the header X-Codio: 1. Addon addresses (they can contain a personal token) are never logged or cached.

'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const USER_AGENT = 'Codio/1.7 ( https://github.com/cody103733/Codio )';
const DEFAULT_MB = 'https://musicbrainz.org';
// (CODIO_TEST_LB points both ListenBrainz hosts at a stand-in server, for testing without the internet.)
const LB = process.env.CODIO_TEST_LB || 'https://api.listenbrainz.org';
const LABS = process.env.CODIO_TEST_LB || 'https://labs.api.listenbrainz.org';
const LRCLIB = process.env.CODIO_TEST_LRCLIB || 'https://lrclib.net';
const CACHE_DIR = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'Codio', 'music-cache');
const DAY = 24 * 3600 * 1000;
const GAP_MS = 1000;

// Gets url (following up to 3 redirects). Resolves { status, headers, body } and rejects on network errors.
// cut: an answer longer than limit is cut there (instead of failing).
const fetchUrl = (url, { headers = {}, timeout = 15000, redirects = 3, limit = 8 * 1024 * 1024, cut = false } = {}) => new Promise((resolve, reject) => {
    let target;
    try {
        target = new URL(url);
    } catch (e) {
        reject(e);
        return;
    }
    const lib = target.protocol === 'http:' ? http : target.protocol === 'https:' ? https : null;
    if (!lib) {
        reject(new Error('Only http and https links work'));
        return;
    }
    const req = lib.get(target, { headers: { 'User-Agent': USER_AGENT, 'Accept': 'application/json', ...headers }, timeout }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
            res.resume();
            fetchUrl(new URL(res.headers.location, target).toString(), { headers, timeout, redirects: redirects - 1, limit, cut }).then(resolve, reject);
            return;
        }
        const chunks = [];
        let size = 0;
        res.on('data', (c) => {
            size += c.length;
            if (size > limit) {
                if (cut) {
                    chunks.push(c.subarray(0, c.length - (size - limit)));
                    resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) });
                    req.destroy();
                    return;
                }
                req.destroy(new Error('Answer too large'));
                return;
            }
            chunks.push(c);
        });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
});

// Calls to one server start at least GAP_MS apart (MusicBrainz asks for no more than one a second); they may overlap.
// Waiting calls go newest first: a page just opened (an album) asks last, after the dozens of lookups the page before
// it queued, and used to wait for all of them. A call whose page stopped waiting (gone()) is dropped without using a
// turn. Background work (matching chart albums and artists) only runs when no page is waiting.
const queues = new Map();
const GONE = new Error('nobody is waiting for this any more');
const pump = (origin) => {
    const q = queues.get(origin);
    if (!q || q.timer || (q.pages.length === 0 && q.background.length === 0)) return;
    // Which call goes is decided when its turn comes, so one asked for during the wait can still go first.
    q.timer = setTimeout(() => {
        q.timer = null;
        let item;
        while ((item = q.pages.pop() || q.background.shift())) {
            if (item.gone && item.gone()) item.reject(GONE);
            else break;
        }
        if (!item) return;
        q.next = Date.now() + item.gap;
        Promise.resolve().then(item.job).then(item.resolve, item.reject);
        pump(origin);
    }, Math.max(0, q.next - Date.now()));
};
const enqueue = (origin, job, gap, background, gone) => new Promise((resolve, reject) => {
    if (!queues.has(origin)) queues.set(origin, { next: 0, timer: null, pages: [], background: [] });
    const q = queues.get(origin);
    (background ? q.background : q.pages).push({ job, gap, gone, resolve, reject });
    pump(origin);
});
const spaced = (origin, job, gap = GAP_MS, gone = null) => enqueue(origin, job, gap, false, gone);
const spacedBg = (origin, job, gap = GAP_MS) => enqueue(origin, job, gap, true, null);

const cacheFile = (url) => path.join(CACHE_DIR, crypto.createHash('sha1').update(url).digest('hex') + '.json');
const readCache = (url, ttl) => {
    try {
        const file = cacheFile(url);
        const stat = fs.statSync(file);
        if (Date.now() - stat.mtimeMs > ttl) return null;
        return fs.readFileSync(file);
    } catch (_e) {
        return null;
    }
};
const writeCache = (url, body) => {
    try {
        fs.mkdirSync(CACHE_DIR, { recursive: true });
        fs.writeFileSync(cacheFile(url), body);
    } catch (_e) { /* the cache is a bonus */ }
};

// Keeps the cache from growing for ever: answers are never read after a month, pictures are fetched again after three,
// and the whole folder stays under 400 MB (oldest first). Runs once, a little after start, in the background.
const pruneCache = async () => {
    try {
        const names = await fs.promises.readdir(CACHE_DIR);
        const now = Date.now();
        const kept = [];
        let total = 0;
        for (const name of names) {
            const file = path.join(CACHE_DIR, name);
            try {
                const stat = await fs.promises.stat(file);
                const maxAge = name.startsWith('img-') ? 92 * DAY : 31 * DAY;
                if (now - stat.mtimeMs > maxAge) await fs.promises.unlink(file);
                else { kept.push({ file, at: stat.mtimeMs, size: stat.size }); total += stat.size; }
            } catch (_e) { /* gone already */ }
        }
        if (total <= 400 * 1024 * 1024) return;
        kept.sort((a, b) => a.at - b.at);
        for (const k of kept) {
            if (total <= 300 * 1024 * 1024) break;
            total -= k.size;
            await fs.promises.unlink(k.file).catch(() => null);
        }
    } catch (_e) { /* no cache yet */ }
};
setTimeout(() => { void pruneCache(); }, 60 * 1000).unref();

const send = (response, status, body, headers = {}) => {
    if (response.headersSent) return;
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
    response.end(body);
};

const fail = (response, status, message) => send(response, status, JSON.stringify({ error: message }));

// MusicBrainz or ListenBrainz: queued, cached, JSON only.
const metadata = async (response, origin, p, ttl) => {
    const url = origin + p;
    const cached = readCache(url, ttl);
    if (cached) {
        send(response, 200, cached);
        return;
    }
    try {
        const res = await spaced(origin, () => fetchUrl(url), GAP_MS, () => response.destroyed || !!(response.socket && response.socket.destroyed));
        if (res.status === 200) {
            writeCache(url, res.body);
            send(response, 200, res.body);
        } else if (res.status === 204) {
            send(response, 204, '');
        } else if (res.status === 503 || res.status === 429) {
            send(response, 503, JSON.stringify({ error: 'The music database is busy, try again in a moment' }), { 'Retry-After': '5' });
        } else {
            fail(response, res.status === 404 ? 404 : 502, `The music database answered ${res.status}`);
        }
    } catch (e) {
        fail(response, 502, 'Couldn\'t reach the music database');
    }
};

// Cover art: fetched once, kept on disk (a miss is remembered for a day), so every later look is instant.
const IMAGE_HOSTS = /^(coverartarchive\.org|([a-z0-9-]+\.)*archive\.org|([a-z0-9-]+\.)*dzcdn\.net|is\d+-ssl\.mzstatic\.com)$/;
const image = async (response, target) => {
    let u;
    try {
        u = new URL(target);
    } catch (_e) {
        response.writeHead(400).end();
        return;
    }
    if (u.protocol !== 'https:' || !IMAGE_HOSTS.test(u.hostname)) {
        response.writeHead(400).end();
        return;
    }
    const base = path.join(CACHE_DIR, 'img-' + crypto.createHash('sha1').update(target).digest('hex'));
    try {
        const stat = fs.statSync(base + '.none');
        if (Date.now() - stat.mtimeMs < DAY) {
            response.writeHead(404, { 'Cache-Control': 'max-age=3600' }).end();
            return;
        }
    } catch (_e) { /* no miss on file */ }
    try {
        const body = fs.readFileSync(base + '.img');
        const type = fs.readFileSync(base + '.type', 'utf8');
        response.writeHead(200, { 'Content-Type': type, 'Content-Length': body.length, 'Cache-Control': 'max-age=604800' });
        response.end(body);
        return;
    } catch (_e) { /* not kept yet */ }
    try {
        const res = await fetchUrl(target, { headers: { Accept: 'image/*' }, timeout: 20000 });
        fs.mkdirSync(CACHE_DIR, { recursive: true });
        if (res.status === 200 && String(res.headers['content-type'] || '').startsWith('image/')) {
            fs.writeFileSync(base + '.img', res.body);
            fs.writeFileSync(base + '.type', String(res.headers['content-type']));
            response.writeHead(200, { 'Content-Type': res.headers['content-type'], 'Content-Length': res.body.length, 'Cache-Control': 'max-age=604800' });
            response.end(res.body);
        } else {
            if (res.status === 404) fs.writeFileSync(base + '.none', '');
            response.writeHead(res.status === 404 ? 404 : 502).end();
        }
    } catch (_e) {
        response.writeHead(502).end();
    }
};

// Codio's shared core (core/ in this repository, Rust as WebAssembly) knows what to ask the music services and what their
// answers mean (core/src/musicweb.rs), the same on every Codio app. This file only fetches, spaces and caches.
const core = (() => {
    try {
        return require('./codio-core.js');
    } catch (_e) {
        return require(path.join(__dirname, '..', '..', 'android', 'assets', 'codio-core.js'));
    }
})();
const coreCall = async (fn, args) => {
    await core.loaded;
    return core.call(fn, args);
};

// Test stand-ins for the music services (no internet needed), by lookup.
const DEEZER = process.env.CODIO_TEST_DEEZER || null;
const CHART = process.env.CODIO_TEST_CHART || null;
const TEST_MB = process.env.CODIO_TEST_MB || null;
const baseFor = (what) => {
    if (/^deezer/.test(what)) return DEEZER;
    if (/^(apple|genre|lastfm)/.test(what)) return CHART;
    if (/^lb/.test(what)) return process.env.CODIO_TEST_LB ? LB : null;
    if (/^(similar|songLookup)/.test(what)) return process.env.CODIO_TEST_LB ? LABS : null;
    if (/^mb/.test(what)) return TEST_MB;
    return null;
};
const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// One lookup: the core says what to ask, the answer is fetched (spaced as the service asks, kept on disk as long as the
// core says), and the core reads it. An answer {retry} is a second step (another country's chart, a shorter name).
const lookup = async (args) => {
    let a = { ...args };
    if (a.base === undefined) a.base = baseFor(a.what);
    for (let step = 0; step < 4; step++) {
        const r = await coreCall('musicRequest', a);
        let status = 0, json = null;
        const cached = r.ttlMs > 0 ? readCache(r.cacheKey, r.ttlMs) : null;
        if (cached) {
            status = 200;
            try { json = JSON.parse(cached.toString('utf8')); } catch (_e) { json = null; }
        } else {
            const origin = new URL(r.url).origin;
            const res = r.gapMs > 0 ? await (r.background ? spacedBg : spaced)(origin, () => fetchUrl(r.url), r.gapMs) : await fetchUrl(r.url);
            status = res.status;
            try { json = res.body.length ? JSON.parse(res.body.toString('utf8')) : null; } catch (_e) { json = null; }
            // Deezer and Last.fm say "too many requests" or "bad key" with a 200: only real answers are kept.
            if (status === 200 && json && r.ttlMs > 0 && !(json && !Array.isArray(json) && json.error)) writeCache(r.cacheKey, res.body);
        }
        const out = await coreCall('musicParse', { ...a, status, json });
        if (out && typeof out === 'object' && !Array.isArray(out) && out.retry) {
            a = { ...out.retry };
            if (a.base === undefined || a.base === null) a.base = baseFor(a.what);
            continue;
        }
        return out;
    }
    throw new Error('music lookup went round in circles');
};

// An artist's picture. MusicBrainz has none, so: Deezer's photo of the artist with exactly that name, else the cover of
// their most played album (ListenBrainz). What was found is kept for a month (a miss for a day), so a row of artists
// only costs a lookup the first time.
const findingPicture = new Map();
const deezerPicture = async (name) => {
    const found = await lookup({ what: 'deezerArtist', name });
    return found && found.picture ? found.picture : null;
};

// The chart songs as the page reads them.
const pageSong = (t) => ({
    mbid: null, title: t.title, artist: t.artist, album: t.album || null, releaseMbid: null, artistMbid: null,
    art: t.artworkURL || null, appleUrl: t.appleUrl || null,
});

// What a country is playing: Apple Music's public "most played" chart for that storefront (no account or key), or
// Last.fm's with your key. ListenBrainz's own sitewide charts only reflect its few thousand listeners, which leans heavily
// towards a handful of very active fans (mostly J-pop and K-pop). Charts are kept 6 hours.
const charts = new Map();
const chartSongs = (cc, country, key) => key ? lookup({ what: 'lastfmSongs', country, key }) : lookup({ what: 'appleSongs', cc });

// A genre's top songs: the iTunes Store's genre charts (Apple's newer feed has no genres). Kept 6 hours.
const genreCharts = new Map();
const genreChartFor = (cc, genre) => {
    const id = `${cc}|${genre}`;
    const known = genreCharts.get(id);
    if (known && Date.now() - known.at < 30 * 60 * 1000) return known.job;
    const job = lookup({ what: 'genreSongs', cc, genre }).then((songs) => JSON.stringify({ country: cc, genre, source: 'apple', songs: songs.map(pageSong) }));
    genreCharts.set(id, { at: Date.now(), job });
    job.catch(() => genreCharts.delete(id));
    return job;
};

// A song's cover from Deezer (Last.fm sends no real pictures). Kept a month.
const deezerCover = (artist, title) => lookup({ what: 'deezerCover', artist, title });

// An artist's most played songs on Deezer (up to 100), by exact name: used when ListenBrainz has none or won't say.
const deezerTop = async (name) => {
    const artist = await lookup({ what: 'deezerArtist', name });
    if (!artist || !artist.id) return [];
    const list = await lookup({ what: 'deezerTop', id: artist.id, name: artist.name });
    return list.map((t) => ({
        id: String(t.id).replace(/^deezer:/, ''), title: t.title, artist: t.artist, album: t.album || null,
        seconds: t.durationMs ? Math.round(t.durationMs / 1000) : 0, art: t.artworkURL || null,
    }));
};

// The chart's songs, straight from the chart: no matching needed (an addon finds a song by title and artist), so the
// row shows at once. Apple gives covers; for Last.fm's chart (no real pictures) Deezer's cover is looked up.
const buildChart = async (cc, country, key) => {
    const source = key ? 'lastfm' : 'apple';
    const songs = (await chartSongs(cc, country, key)).slice(0, 100).map(pageSong);
    await Promise.all(songs.map(async (x) => {
        if (!x.art) x.art = await deezerCover(x.artist, x.title).catch(() => null);
    }));
    return JSON.stringify({ country: cc, source, songs });
};

// Batched MusicBrainz matching (a OR b OR ...): the core says how many names one request covers.
const matchAll = async (what, field, items) => {
    const out = [];
    while (out.length < items.length) {
        const rest = items.slice(out.length);
        const r = await coreCall('musicRequest', { what, [field]: rest, base: baseFor(what) });
        const found = await lookup({ what, [field]: rest.slice(0, r.take) }).catch(() => rest.slice(0, r.take).map(() => null));
        found.forEach((x) => out.push(x));
    }
    return out;
};

// The chart's artists, in chart order, matched to MusicBrainz by exact name in a batch or two (in the background lane,
// so pages you open never wait behind it).
const buildArtists = async (cc, country, key) => {
    const people = await coreCall('musicChartPeople', { songs: await chartSongs(cc, country, key) });
    const ids = await matchAll('mbArtistsByName', 'names', people.map((x) => x.name));
    const artists = [];
    people.forEach((x, i) => {
        if (ids[i] && !artists.some((a) => a.id === ids[i])) artists.push({ id: ids[i], name: x.name });
    });
    return JSON.stringify({ country: cc, artists });
};
const artistCharts = new Map();
const artistsFor = (cc, country, key) => {
    const id = `${cc}|${key ? crypto.createHash('sha1').update(key).digest('hex') : ''}`;
    const known = artistCharts.get(id);
    if (known && Date.now() - known.at < 30 * 60 * 1000) return known.job;
    const job = buildArtists(cc, country, key);
    artistCharts.set(id, { at: Date.now(), job });
    job.catch(() => artistCharts.delete(id));
    return job;
};

// The country's most played albums: the top 30, plus every one out in the last 8 weeks further down, matched to
// MusicBrainz release groups in a batch (albums it doesn't know are left out: their pages need its ids).
const buildAlbums = async (cc) => {
    const plan = await lookup({ what: 'appleAlbums', cc, now: Date.now() });
    const matches = await matchAll('mbAlbumsByName', 'wanted', plan.wanted.map((i) => plan.items[i]));
    const { popular, recent } = await coreCall('musicChartAlbums', { plan, matches });
    const page = (a) => ({ id: a.id, title: a.title, kind: a.kind || null, artist: a.artist, artistMbid: a.artistMbid || null, year: a.year || null, art: a.artworkURL || null });
    return JSON.stringify({ country: cc, popular: popular.map(page), recent: recent.map(page) });
};
const albumCharts = new Map();
const albumsFor = (cc) => {
    const known = albumCharts.get(cc);
    if (known && Date.now() - known.at < 30 * 60 * 1000) return known.job;
    const job = buildAlbums(cc);
    albumCharts.set(cc, { at: Date.now(), job });
    job.catch(() => albumCharts.delete(cc));
    return job;
};

const chartFor = (cc, country, key) => {
    const id = `${cc}|${key ? crypto.createHash('sha1').update(key).digest('hex') : ''}`;
    const known = charts.get(id);
    if (known && Date.now() - known.at < 30 * 60 * 1000) return known.job;
    const job = buildChart(cc, country, key);
    charts.set(id, { at: Date.now(), job });
    job.catch(() => charts.delete(id));
    return job;
};

const albumPicture = async (id) => (await lookup({ what: 'lbTopAlbums', id })).picture || null;

const artistPicture = (id, name) => {
    const key = `artist-picture:${id}`;
    const cached = readCache(key, 30 * DAY);
    if (cached) {
        try {
            const saved = JSON.parse(cached.toString('utf8'));
            if (saved.url || Date.now() - (saved.at || 0) < DAY) return Promise.resolve(saved.url || null);
        } catch (_e) { /* look again */ }
    }
    if (findingPicture.has(id)) return findingPicture.get(id);
    const job = (async () => {
        let url = null;
        try { if (name) url = await deezerPicture(name); } catch (_e) { /* try the album */ }
        try { if (!url) url = await albumPicture(id); } catch (_e) { /* none */ }
        writeCache(key, JSON.stringify({ url, at: Date.now() }));
        return url;
    })();
    findingPicture.set(id, job);
    job.finally(() => findingPicture.delete(id));
    return job;
};

// Your ListenBrainz account. Only these calls are let through, with your token added as ListenBrainz asks.
const ME_PATHS = [
    /^\/1\/validate-token$/,
    /^\/1\/submit-listens$/,
    /^\/1\/feedback\/recording-feedback$/,
    /^\/1\/feedback\/user\/[^/?]+\/get-feedback\?[\w=&-]*$/,
    /^\/1\/user\/[^/?]+\/listens\?[\w=&-]*$/,
];
const account = (request, response, p) => {
    const token = String(request.headers['x-lb-token'] || '');
    if (!ME_PATHS.some((r) => r.test(p)) || !/^[\w-]{8,100}$/.test(token) || (request.method === 'POST') !== (p === '/1/submit-listens' || p === '/1/feedback/recording-feedback')) {
        response.writeHead(400).end();
        return;
    }
    const chunks = [];
    let size = 0;
    request.on('data', (c) => { size += c.length; if (size <= 1024 * 1024) chunks.push(c); });
    request.on('end', () => {
        if (size > 1024 * 1024) { fail(response, 413, 'Too large'); return; }
        const body = Buffer.concat(chunks);
        const target = new URL(LB + p);
        const lib = target.protocol === 'http:' ? http : https;
        const req = lib.request(target, {
            method: request.method,
            timeout: 15000,
            headers: {
                'User-Agent': USER_AGENT, 'Accept': 'application/json', 'Authorization': `Token ${token}`,
                ...(request.method === 'POST' ? { 'Content-Type': 'application/json', 'Content-Length': body.length } : {}),
            },
        }, (res) => {
            const out = [];
            res.on('data', (c) => out.push(c));
            res.on('end', () => send(response, res.statusCode || 502, Buffer.concat(out)));
            res.on('error', () => fail(response, 502, 'ListenBrainz read failed'));
        });
        req.on('timeout', () => req.destroy(new Error('timeout')));
        req.on('error', () => fail(response, 502, 'Couldn\'t reach ListenBrainz'));
        req.end(request.method === 'POST' ? body : undefined);
    });
};

const validBase = (text) => {
    try {
        const u = new URL(text);
        return (u.protocol === 'https:' || u.protocol === 'http:') ? u.origin + u.pathname.replace(/\/+$/, '') : null;
    } catch (_e) {
        return null;
    }
};

// Podcasts (DESIGN.md "Podcasts"): shows from Apple's free podcast directory (iTunes Search, no key), episodes from each
// show's public RSS feed. This server only fetches and keeps copies: the page builds the directory links and reads the
// answers and feeds with Codio's shared core (core/src/podcast.rs), the same code as the other apps.
const PODCAST_HOSTS = ['https://itunes.apple.com/', 'https://rss.applemarketingtools.com/'];
// A directory answer (search, lookup, charts), kept a day, a week or six hours.
const podcastDirectory = async (asked) => {
    // tests send both hosts to a local server
    const link = process.env.CODIO_TEST_PODCASTS ? asked.replace(/^https:\/\/[^/]+/, process.env.CODIO_TEST_PODCASTS.replace(/\/+$/, '')) : asked;
    const ttl = /\/search\?/.test(link) ? DAY : /\/lookup\?/.test(link) ? 7 * DAY : 6 * 3600 * 1000;
    const cached = readCache(link, ttl);
    if (cached) return cached;
    const res = await fetchUrl(link);
    if (res.status !== 200) throw new Error(`answered ${res.status}`);
    writeCache(link, res.body);
    return res.body;
};
// A show's feed as it was sent (any text encoding: the core reads it), kept an hour; the last copy when offline.
const podcastFeed = async (feedURL, fresh) => {
    const key = 'podcast-feed-raw:' + feedURL;
    if (!fresh) {
        const cached = readCache(key, 3600 * 1000);
        if (cached) return cached;
    }
    try {
        const res = await fetchUrl(feedURL, { headers: { Accept: 'application/rss+xml, application/xml, text/xml, */*' }, timeout: 25000, redirects: 6, limit: 16 * 1024 * 1024, cut: true });
        if (res.status !== 200) throw new Error(`answered ${res.status}`);
        writeCache(key, res.body);
        return res.body;
    } catch (e) {
        const old = readCache(key, Infinity);
        if (old) return old;
        throw e;
    }
};

const handle = (request, response, pathname) => {
    if (!pathname.startsWith('/api/music/')) return false;
    const url = new URL(request.url, 'http://127.0.0.1');
    if (pathname === '/api/music/me' && request.headers['x-codio'] === '1' && (request.method === 'GET' || request.method === 'POST')) {
        account(request, response, url.searchParams.get('p') || '');
        return true;
    }
    // Pictures are loaded by <img>, which can't send the header; they only come from the cover art hosts.
    if (request.method !== 'GET' ||(request.headers['x-codio'] !== '1' && pathname !== '/api/music/img' && pathname !== '/api/music/artist-img')) {
        response.writeHead(400).end();
        return true;
    }
    if (pathname === '/api/music/mb') {
        const p = url.searchParams.get('p') || '';
        const base = validBase(url.searchParams.get('base') || DEFAULT_MB);
        if (!p.startsWith('/ws/2/') || !base) {
            response.writeHead(400).end();
            return true;
        }
        const withFmt = p.includes('fmt=') ? p : p + (p.includes('?') ? '&' : '?') + 'fmt=json';
        const search = /^\/ws\/2\/[a-z-]+\?(?:.*&)?query=/.test(p);
        metadata(response, base, withFmt, search ? DAY : 7 * DAY);
        return true;
    }
    if (pathname === '/api/music/lb') {
        const p = url.searchParams.get('p') || '';
        const madeFor = /^\/1\/user\/[^/?]+\/playlists\/createdfor\?[\w=&-]*$/.test(p);
        const playlist = /^\/1\/playlist\/[0-9a-f-]{36}$/.test(p);
        if (!madeFor && !playlist && !/^\/1\/(popularity|stats\/sitewide|explore\/fresh-releases)\//.test(p)) {
            response.writeHead(400).end();
            return true;
        }
        // Charts and new releases change by the day; an artist's top tracks hardly at all. The playlists ListenBrainz
        // makes for you (Daily Jams) are looked for every two hours; one playlist never changes once made.
        metadata(response, LB, p, madeFor ? 2 * 3600 * 1000 : playlist ? 7 * DAY : p.startsWith('/1/popularity/') ? DAY : 6 * 3600 * 1000);
        return true;
    }
    if (pathname === '/api/music/lrclib') {
        // Song lyrics (LRCLIB): an exact lookup or a search, cached a month (a miss is not cached).
        const p = url.searchParams.get('p') || '';
        if (!/^\/api\/(get|search)\?/.test(p)) {
            response.writeHead(400).end();
            return true;
        }
        metadata(response, LRCLIB, p, 30 * DAY);
        return true;
    }
    if (pathname === '/api/music/labs') {
        const p = url.searchParams.get('p') || '';
        if (!/^\/(similar-artists|similar-recordings|acr-lookup)\/json\?/.test(p)) {
            response.writeHead(400).end();
            return true;
        }
        metadata(response, LABS, p, p.startsWith('/acr-lookup/') ? 30 * DAY : 7 * DAY);
        return true;
    }
    if (pathname === '/api/music/artist-top') {
        const name = String(url.searchParams.get('name') || '').slice(0, 200);
        deezerTop(name).then((list) => send(response, 200, JSON.stringify(list)), () => fail(response, 502, 'Couldn\'t reach Deezer'));
        return true;
    }
    if (pathname === '/api/music/chart') {
        const cc = String(url.searchParams.get('cc') || 'us').toLowerCase();
        const key = String(request.headers['x-lastfm-key'] || '').trim();
        const country = String(url.searchParams.get('country') || 'United States').slice(0, 80);
        chartFor(/^[a-z]{2}$/.test(cc) ? cc : 'us', country, /^[A-Za-z0-9]{16,64}$/.test(key) ? key : '').then((body) => send(response, 200, body), () => fail(response, 502, 'Couldn\'t reach the charts'));
        return true;
    }
    if (pathname === '/api/music/genre-chart') {
        // A genre's top 100 songs (iTunes Store genre chart), e.g. g=14 for Pop.
        const cc = String(url.searchParams.get('cc') || 'us').toLowerCase();
        const genre = String(url.searchParams.get('g') || '');
        if (!/^\d{1,5}$/.test(genre)) {
            response.writeHead(400).end();
            return true;
        }
        genreChartFor(/^[a-z]{2}$/.test(cc) ? cc : 'us', genre).then((body) => send(response, 200, body), () => fail(response, 502, 'Couldn\'t reach the charts'));
        return true;
    }
    if (pathname === '/api/music/lastfm-check') {
        // Is this Last.fm key accepted? { ok: true } / { ok: false } (Last.fm said no) / 502 (couldn't ask). Never cached.
        const key = String(request.headers['x-lastfm-key'] || '').trim();
        if (!/^[A-Za-z0-9]{16,64}$/.test(key)) {
            send(response, 200, JSON.stringify({ ok: false }));
            return true;
        }
        lookup({ what: 'lastfmCheck', key }).then((ok) => send(response, 200, JSON.stringify({ ok: ok === true })), () => fail(response, 502, 'Couldn\'t reach Last.fm'));
        return true;
    }
    if (pathname === '/api/music/chart-artists') {
        const cc = String(url.searchParams.get('cc') || 'us').toLowerCase();
        const key = String(request.headers['x-lastfm-key'] || '').trim();
        const country = String(url.searchParams.get('country') || 'United States').slice(0, 80);
        artistsFor(/^[a-z]{2}$/.test(cc) ? cc : 'us', country, /^[A-Za-z0-9]{16,64}$/.test(key) ? key : '')
            .then((body) => send(response, 200, body), () => fail(response, 502, 'Couldn\'t reach the charts'));
        return true;
    }
    if (pathname === '/api/music/chart-albums') {
        const cc = String(url.searchParams.get('cc') || 'us').toLowerCase();
        albumsFor(/^[a-z]{2}$/.test(cc) ? cc : 'us').then((body) => send(response, 200, body), () => fail(response, 502, 'Couldn\'t reach the charts'));
        return true;
    }
    if (pathname === '/api/music/podcasts/directory') {
        // only Apple's podcast directory and charts (the page builds the links with the core)
        const link = String(url.searchParams.get('url') || '');
        if (!PODCAST_HOSTS.some((h) => link.startsWith(h)) || link.length > 2000) {
            response.writeHead(400).end();
            return true;
        }
        podcastDirectory(link).then((body) => send(response, 200, body), () => fail(response, 502, 'Couldn\'t reach the podcast directory'));
        return true;
    }
    if (pathname === '/api/music/podcasts/feed') {
        const feed = url.searchParams.get('url') || '';
        let ok = false;
        try { ok = /^https?:$/.test(new URL(feed).protocol); } catch (_e) { ok = false; }
        if (!ok) {
            response.writeHead(400).end();
            return true;
        }
        podcastFeed(feed, url.searchParams.get('fresh') === '1')
            .then((body) => send(response, 200, body, { 'Content-Type': 'application/octet-stream' }), () => fail(response, 502, 'Couldn\'t load this show\'s feed'));
        return true;
    }
    if (pathname === '/api/music/img') {
        image(response, url.searchParams.get('u') || '');
        return true;
    }
    if (pathname === '/api/music/artist-img') {
        const id = url.searchParams.get('id') || '';
        const name = (url.searchParams.get('name') || '').slice(0, 200);
        if (!MBID.test(id)) {
            response.writeHead(400).end();
            return true;
        }
        artistPicture(id, name).then((found) => {
            if (found) image(response, found);
            else response.writeHead(404, { 'Cache-Control': 'max-age=3600' }).end();
        }, () => response.writeHead(502).end());
        return true;
    }
    if (pathname === '/api/music/addon') {
        const target = url.searchParams.get('url') || '';
        if (!validBase(target)) {
            response.writeHead(400).end();
            return true;
        }
        fetchUrl(target, { timeout: 12000 }).then((res) => {
            const headers = {};
            if (res.headers['retry-after']) headers['Retry-After'] = String(res.headers['retry-after']);
            send(response, res.status, res.body, headers);
        }, () => fail(response, 502, 'Couldn\'t reach the addon'));
        return true;
    }
    response.writeHead(404).end();
    return true;
};

module.exports = { handle, fetchUrl };
