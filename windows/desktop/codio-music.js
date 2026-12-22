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
const fetchUrl = (url, { headers = {}, timeout = 15000, redirects = 3, limit = 8 * 1024 * 1024 } = {}) => new Promise((resolve, reject) => {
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
            fetchUrl(new URL(res.headers.location, target).toString(), { headers, timeout, redirects: redirects - 1, limit }).then(resolve, reject);
            return;
        }
        const chunks = [];
        let size = 0;
        res.on('data', (c) => {
            size += c.length;
            if (size > limit) {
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
const nextStart = new Map();
const spaced = (origin, job, gap = GAP_MS) => new Promise((resolve, reject) => {
    const at = Math.max(Date.now(), nextStart.get(origin) || 0);
    nextStart.set(origin, at + gap);
    setTimeout(() => job().then(resolve, reject), at - Date.now());
});

// Background work (matching chart albums and artists) waits for a free moment, so a page you open goes first.
const bgChains = new Map();
const spacedBg = (origin, job, gap = GAP_MS) => {
    const run = (bgChains.get(origin) || Promise.resolve()).then(async () => {
        for (;;) {
            const wait = (nextStart.get(origin) || 0) - Date.now();
            if (wait <= 0) break;
            await new Promise((resolve) => setTimeout(resolve, wait));
        }
        return spaced(origin, job, gap);
    });
    bgChains.set(origin, run.catch(() => null));
    return run;
};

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
        const res = await spaced(origin, () => fetchUrl(url));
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

// An artist's picture. MusicBrainz has none, so: Deezer's photo of the artist with exactly that name, else the cover of
// their most played album (ListenBrainz). What was found is kept for a month (a miss for a day), so a row of artists
// only costs a lookup the first time.
const DEEZER = process.env.CODIO_TEST_DEEZER || 'https://api.deezer.com';
const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const plain = (s) => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '');
const findingPicture = new Map();

const deezerPicture = async (name) => {
    const res = await spaced(DEEZER, () => fetchUrl(`${DEEZER}/search/artist?q=${encodeURIComponent(name)}&limit=10`), 120);
    if (res.status !== 200) return null;
    const list = JSON.parse(res.body.toString('utf8')).data;
    if (!Array.isArray(list)) return null;
    const wanted = plain(name);
    const match = list.filter((a) => a && plain(a.name) === wanted).sort((a, b) => (b.nb_fan || 0) - (a.nb_fan || 0))[0];
    const url = match && (match.picture_big || match.picture_medium);
    // Deezer's stand-in for "no photo" has an empty picture id (/images/artist//...).
    return typeof url === 'string' && url.startsWith('https://') && !url.includes('/artist//') ? url : null;
};

// What a country is playing: Apple Music's public "most played" chart for that storefront (no account or key), each song
// matched to MusicBrainz ids with ListenBrainz's name lookup. ListenBrainz's own sitewide charts only reflect its few
// thousand listeners, which leans heavily towards a handful of very active fans (mostly J-pop and K-pop), so the
// Popular rows looked nothing like what people actually play. The chart is kept 6 hours, each lookup a month.
const CHART = process.env.CODIO_TEST_CHART || 'https://rss.applemarketingtools.com';
const LASTFM = process.env.CODIO_TEST_CHART || 'https://ws.audioscrobbler.com';
const charts = new Map();

const lookupSong = async (artist, title) => {
    const url = `${LB}/1/metadata/lookup/?artist_name=${encodeURIComponent(artist)}&recording_name=${encodeURIComponent(title)}`;
    let body = readCache(url, 30 * DAY);
    if (!body) {
        const res = await spaced(LB, () => fetchUrl(url), 150);
        if (res.status !== 200) return null;
        body = res.body;
        writeCache(url, body);
    }
    const j = JSON.parse(body.toString('utf8'));
    return j && j.recording_mbid ? j : null;
};

// "Artist A & Artist B", "A, B & C", "A feat. B": the first name is who the song is by.
const leadArtist = (name) => String(name || '').split(/\s+(?:&|feat\.?|ft\.?|featuring|with|x)\s+|,\s+(?!the\s)/i)[0].trim();

// Last.fm's chart for the country (your own API key). Cached under an address without the key.
const lastfmFeed = async (country, key) => {
    const p = `/2.0/?method=geo.gettoptracks&country=${encodeURIComponent(country)}&limit=100&format=json`;
    let body = readCache(LASTFM + p, 6 * 3600 * 1000);
    if (!body) {
        const res = await fetchUrl(`${LASTFM}${p}&api_key=${encodeURIComponent(key)}`);
        if (res.status !== 200) throw new Error(`lastfm ${res.status}`);
        body = res.body;
        const j = JSON.parse(body.toString('utf8'));
        if (!j || !j.tracks) throw new Error('lastfm error');
        writeCache(LASTFM + p, body);
    }
    const j = JSON.parse(body.toString('utf8'));
    const list = j && j.tracks && Array.isArray(j.tracks.track) ? j.tracks.track : [];
    return list.map((t) => ({ artistName: t && t.artist ? String(t.artist.name || '') : '', name: String((t && t.name) || '') }));
};

const appleFeed = async (cc) => {
    const url = `${CHART}/api/v2/${cc}/music/most-played/100/songs.json`;
    let body = readCache(url, 6 * 3600 * 1000);
    if (!body) {
        const res = await fetchUrl(url);
        if (res.status !== 200) {
            if (cc !== 'us') return appleFeed('us');
            throw new Error(`chart ${res.status}`);
        }
        body = res.body;
        writeCache(url, body);
    }
    const feed = JSON.parse(body.toString('utf8'));
    return feed && feed.feed && Array.isArray(feed.feed.results) ? feed.feed.results : [];
};

// A genre's top songs: the iTunes Store's genre charts (Apple's newer feed has no genres). Same shape as the chart's songs.
// The feed's entries carry the name, artist, a 170px cover and the song's Apple Music page. Kept 6 hours.
const ITUNES = process.env.CODIO_TEST_CHART || 'https://itunes.apple.com';
const label = (x) => x && typeof x.label === 'string' ? x.label : '';
const genreFeed = async (cc, genre) => {
    const url = `${ITUNES}/${cc}/rss/topsongs/limit=100/genre=${genre}/json`;
    let body = readCache(url, 6 * 3600 * 1000);
    if (!body) {
        const res = await fetchUrl(url);
        if (res.status !== 200) {
            if (cc !== 'us') return genreFeed('us', genre);
            throw new Error(`genre chart ${res.status}`);
        }
        body = res.body;
        writeCache(url, body);
    }
    const j = JSON.parse(body.toString('utf8'));
    const entries = j && j.feed ? (Array.isArray(j.feed.entry) ? j.feed.entry : j.feed.entry ? [j.feed.entry] : []) : [];
    return entries.map((e) => {
        const images = Array.isArray(e['im:image']) ? e['im:image'] : [];
        const art = label(images[images.length - 1]);
        const links = Array.isArray(e.link) ? e.link : e.link ? [e.link] : [];
        const page = links.map((l) => l && l.attributes ? l.attributes.href : '').find((h) => typeof h === 'string' && /^https:\/\/music\.apple\.com\//.test(h)) || '';
        const id = label(e.id);
        return {
            mbid: null, title: label(e['im:name']), artist: label(e['im:artist']), album: e['im:collection'] ? label(e['im:collection']['im:name']) || null : null,
            releaseMbid: null, artistMbid: null,
            art: /^https:\/\/is\d+-ssl\.mzstatic\.com\//.test(art) ? art.replace(/\/\d+x\d+bb\./, '/400x400bb.') : null,
            appleUrl: page || (/^https:\/\/music\.apple\.com\//.test(id) ? id : null),
        };
    }).filter((x) => x.title && x.artist);
};
const genreCharts = new Map();
const genreChartFor = (cc, genre) => {
    const id = `${cc}|${genre}`;
    const known = genreCharts.get(id);
    if (known && Date.now() - known.at < 30 * 60 * 1000) return known.job;
    const job = genreFeed(cc, genre).then((songs) => JSON.stringify({ country: cc, genre, source: 'apple', songs }));
    genreCharts.set(id, { at: Date.now(), job });
    job.catch(() => genreCharts.delete(id));
    return job;
};

// A song's cover from Deezer (Last.fm sends no real pictures, and not every song matches MusicBrainz). Kept a month.
const deezerCover = async (artist, title) => {
    const url = `${DEEZER}/search/track?q=${encodeURIComponent(`artist:"${String(artist).replace(/"/g, '')}" track:"${String(title).replace(/"/g, '')}"`)}&limit=5`;
    let body = readCache(url, 30 * DAY);
    if (!body) {
        const res = await spaced(DEEZER, () => fetchUrl(url), 120);
        if (res.status !== 200) return null;
        body = res.body;
        writeCache(url, body);
    }
    const j = JSON.parse(body.toString('utf8'));
    const list = j && Array.isArray(j.data) ? j.data : [];
    const lead = plain(leadArtist(artist));
    const hit = list.find((t) => t && t.artist && plain(t.artist.name) === lead) || list[0];
    const cover = hit && hit.album ? hit.album.cover_big || hit.album.cover_medium : null;
    return typeof cover === 'string' && cover.startsWith('https://') && !cover.includes('/cover//') ? cover : null;
};

// An artist's most played songs on Deezer (up to 100), by exact name: used when ListenBrainz has none or won't say.
const deezerJson = async (p, ttl) => {
    let body = readCache(DEEZER + p, ttl);
    if (!body) {
        const res = await spaced(DEEZER, () => fetchUrl(DEEZER + p), 120);
        if (res.status !== 200) return [];
        body = res.body;
        // Deezer says "too many requests" with a 200
        if (JSON.parse(body.toString('utf8')).error) return [];
        writeCache(DEEZER + p, body);
    }
    const j = JSON.parse(body.toString('utf8'));
    return Array.isArray(j.data) ? j.data : [];
};
const deezerTop = async (name) => {
    const same = (a, b) => (plain(a) || plain(b) ? plain(a) === plain(b) : String(a).trim().toLowerCase() === String(b).trim().toLowerCase());
    const found = await deezerJson(`/search/artist?q=${encodeURIComponent(name)}&limit=10`, 30 * DAY);
    const artist = found.filter((a) => a && same(a.name, name)).sort((a, b) => (b.nb_fan || 0) - (a.nb_fan || 0))[0];
    if (!artist) return [];
    return (await deezerJson(`/artist/${artist.id}/top?limit=100`, 7 * DAY)).filter((t) => t && t.id && t.title).map((t) => ({
        id: t.id, title: t.title, artist: artist.name, album: t.album ? t.album.title : null, seconds: t.duration || 0,
        art: t.album ? t.album.cover_big || t.album.cover_medium || null : null,
    }));
};

// Apple's 100px artwork, bigger.
const appleArt = (r) => typeof r.artworkUrl100 === 'string' && /^https:\/\/is\d+-ssl\.mzstatic\.com\//.test(r.artworkUrl100) ? r.artworkUrl100.replace(/\/\d+x\d+bb\./, '/400x400bb.') : null;

// Every chart song is shown (an addon finds it by title and artist); the MusicBrainz match only adds ids and covers. The
// artists row needs ids: from the song match, else an exact-name MusicBrainz search. ListenBrainz's own charts are never
// mixed in.
// The chart's songs, straight from the chart: no matching needed (an addon finds a song by title and artist), so the
// row shows at once. Apple gives covers; for Last.fm's chart (no real pictures) Deezer's cover is looked up.
const buildChart = async (cc, country, key) => {
    const source = key ? 'lastfm' : 'apple';
    const items = (key ? await lastfmFeed(country, key) : await appleFeed(cc)).slice(0, 100);
    const songs = items.map((r) => ({
        mbid: null, title: String(r.name || ''), artist: String(r.artistName || ''), album: null, releaseMbid: null, artistMbid: null,
        art: appleArt(r), appleUrl: typeof r.url === 'string' && /^https:\/\/music\.apple\.com\//.test(r.url) ? r.url : null,
    })).filter((x) => x.title && x.artist);
    await Promise.all(songs.map(async (x) => {
        if (!x.art) x.art = await deezerCover(x.artist, x.title).catch(() => null);
    }));
    return JSON.stringify({ country: cc, source, songs });
};

// The chart's artists, in chart order, matched to MusicBrainz by exact name in a batch or two (in the background lane,
// so pages you open never wait behind it).
const buildArtists = async (cc, country, key) => {
    const items = (key ? await lastfmFeed(country, key) : await appleFeed(cc)).slice(0, 60);
    const people = [];
    for (const r of items) {
        const name = leadArtist(String(r.artistName || ''));
        if (name && !people.some((x) => plain(x.name) === plain(name))) people.push({ name, song: String(r.name || ''), full: String(r.artistName || '') });
        if (people.length >= 20) break;
    }
    const ids = await artistsByName(people.map((x) => x.name));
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

// MusicBrainz search can look for many things in one request (a OR b OR ...), so matching a whole chart costs a few
// requests instead of one per item (MusicBrainz asks for no more than one a second). Kept a day.
const quoted = (x) => `"${String(x).replace(/["\\]/g, '')}"`;
const mbSearch = async (entity, query) => {
    const url = `${DEFAULT_MB}/ws/2/${entity}?query=${encodeURIComponent(query)}&limit=100&fmt=json`;
    let body = readCache(url, DAY);
    if (!body) {
        const res = await spacedBg(DEFAULT_MB, () => fetchUrl(url));
        if (res.status !== 200) return null;
        body = res.body;
        writeCache(url, body);
    }
    return JSON.parse(body.toString('utf8'));
};

// Artists by exact name (or alias), 25 names a request. Resolves [id or null] in the same order.
const artistsByName = async (names) => {
    const out = names.map(() => null);
    for (let i = 0; i < names.length; i += 25) {
        const chunk = names.slice(i, i + 25);
        const j = await mbSearch('artist', chunk.map((n) => `artist:${quoted(n)}`).join(' OR ')).catch(() => null);
        const list = j && Array.isArray(j.artists) ? j.artists : [];
        chunk.forEach((n, k) => {
            const wanted = plain(n);
            const hit = list.filter((a) => a && MBID.test(a.id) && (plain(a.name) === wanted || (Array.isArray(a.aliases) && a.aliases.some((x) => plain(x && x.name) === wanted))))
                .sort((a, b) => (b.score || 0) - (a.score || 0))[0];
            out[i + k] = hit ? hit.id : null;
        });
    }
    return out;
};

// Albums (release groups) by title and artist, the whole chart in one request (Apple adds " - Single" / " - EP"). Same order, or null.
const albumsByName = async (wanted) => {
    const out = wanted.map(() => null);
    const clean = (t) => String(t).replace(/\s+-\s+(single|ep)$/i, '');
    for (let i = 0; i < wanted.length; i += 50) {
        const chunk = wanted.slice(i, i + 50);
        const q = chunk.map((w) => `(releasegroup:${quoted(clean(w.title))} AND artist:${quoted(leadArtist(w.artist))})`).join(' OR ');
        const j = await mbSearch('release-group', q).catch(() => null);
        const list = j && Array.isArray(j['release-groups']) ? j['release-groups'] : [];
        chunk.forEach((w, k) => {
            const title = plain(clean(w.title)), who = plain(leadArtist(w.artist));
            const hit = list.filter((g) => {
                if (!g || !MBID.test(g.id) || plain(g.title) !== title) return false;
                const credit = plain((Array.isArray(g['artist-credit']) ? g['artist-credit'] : []).map((c) => c.name || '').join(' '));
                return credit.includes(who) || who.includes(credit);
            }).sort((a, b) => (b.score || 0) - (a.score || 0))[0];
            if (!hit) return;
            const credit = Array.isArray(hit['artist-credit']) ? hit['artist-credit'] : [];
            const first = credit[0] && credit[0].artist ? credit[0].artist : null;
            out[i + k] = { id: hit.id, title: hit.title, kind: hit['primary-type'] || null, artist: credit.map((c) => (c.name || '') + (c.joinphrase || '')).join('') || w.artist, artistMbid: first && MBID.test(first.id) ? first.id : null };
        });
    }
    return out;
};

const buildAlbums = async (cc) => {
    const url = `${CHART}/api/v2/${cc}/music/most-played/100/albums.json`;
    let body = readCache(url, 6 * 3600 * 1000);
    if (!body) {
        const res = await fetchUrl(url);
        if (res.status !== 200) {
            if (cc !== 'us') return buildAlbums('us');
            throw new Error(`albums ${res.status}`);
        }
        body = res.body;
        writeCache(url, body);
    }
    const feed = JSON.parse(body.toString('utf8'));
    const items = feed && feed.feed && Array.isArray(feed.feed.results) ? feed.feed.results : [];
    const cutoff = Date.now() - 56 * DAY;
    const recent = items.filter((r) => Date.parse(r.releaseDate || '') >= cutoff);
    // The top 30, plus every recent one further down, matched in batches.
    const wanted = items.slice(0, 30).concat(recent.filter((r) => items.indexOf(r) >= 30));
    const matches = await albumsByName(wanted.map((r) => ({ title: r.name || '', artist: r.artistName || '' })));
    const found = new Map();
    wanted.forEach((r, i) => {
        const m = matches[i];
        if (m) found.set(r, { ...m, year: typeof r.releaseDate === 'string' ? r.releaseDate.slice(0, 4) : null, art: appleArt(r), releaseDate: r.releaseDate || null });
    });
    const pick = (list) => list.map((r) => found.get(r)).filter(Boolean);
    return JSON.stringify({
        country: cc,
        popular: pick(items.slice(0, 30)),
        recent: pick(recent).sort((a, b) => String(b.releaseDate).localeCompare(String(a.releaseDate))),
    });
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

const albumPicture = async (id) => {
    const res = await spaced(LB, () => fetchUrl(`${LB}/1/popularity/top-release-groups-for-artist/${id}`));
    if (res.status !== 200) return null;
    const list = JSON.parse(res.body.toString('utf8'));
    const g = Array.isArray(list) ? list.find((x) => x && x.release_group && x.release_group.caa_release_mbid) : null;
    return g ? `https://coverartarchive.org/release/${g.release_group.caa_release_mbid}/front-500` : null;
};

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
// show's public RSS feed, read here and handed to the page as JSON. An episode's id is "podcast:" + FNV-1a 64 of its guid
// (or audio link), the same on every Codio app.
const PODCAST_CHARTS = process.env.CODIO_TEST_PODCASTS || 'https://rss.applemarketingtools.com';
const PODCAST_ITUNES = process.env.CODIO_TEST_PODCASTS || 'https://itunes.apple.com';
const fnv64 = (text) => {
    let h = 0xcbf29ce484222325n;
    for (const b of Buffer.from(text, 'utf8')) h = BigInt.asUintN(64, (h ^ BigInt(b)) * 0x100000001b3n);
    return h.toString(16);
};
const appleShow = (r) => {
    if (!r || typeof r.feedUrl !== 'string' || !r.collectionId) return null;
    return {
        id: String(r.collectionId), title: String(r.collectionName || r.trackName || ''), author: String(r.artistName || ''),
        artworkURL: r.artworkUrl600 || r.artworkUrl100 || null, feedURL: r.feedUrl,
    };
};
const cachedJson = async (url, ttl) => {
    const cached = readCache(url, ttl);
    if (cached) {
        try { return JSON.parse(cached.toString('utf8')); } catch (_e) { /* bad cache */ }
    }
    const res = await fetchUrl(url);
    if (res.status !== 200) throw new Error(`answered ${res.status}`);
    const j = JSON.parse(res.body.toString('utf8'));
    writeCache(url, res.body);
    return j;
};
const podcastLookup = async (cc, ids) => {
    if (ids.length === 0) return [];
    const j = await cachedJson(`${PODCAST_ITUNES}/lookup?entity=podcast&country=${cc}&id=${ids.join(',')}`, 7 * DAY);
    const by = new Map();
    for (const r of Array.isArray(j.results) ? j.results : []) {
        const s = appleShow(r);
        if (s) by.set(s.id, s);
    }
    return ids.map((id) => by.get(id)).filter(Boolean);
};
const podcastTop = async (cc) => {
    for (const c of cc === 'us' ? ['us'] : [cc, 'us']) {
        let ids = [];
        try {
            const j = await cachedJson(`${PODCAST_CHARTS}/api/v2/${c}/podcasts/top/50/podcasts.json`, 6 * 3600 * 1000);
            ids = ((j.feed && j.feed.results) || []).map((r) => String(r.id || '')).filter((x) => /^\d+$/.test(x));
        } catch (_e) { /* try the older chart */ }
        if (ids.length === 0) {
            try {
                const j = await cachedJson(`${PODCAST_ITUNES}/${c}/rss/toppodcasts/limit=50/json`, 6 * 3600 * 1000);
                ids = ((j.feed && j.feed.entry) || []).map((e) => String((e.id && e.id.attributes && e.id.attributes['im:id']) || '')).filter((x) => /^\d+$/.test(x));
            } catch (_e) { /* none */ }
        }
        if (ids.length > 0) {
            const shows = await podcastLookup(c, ids);
            if (shows.length > 0) return shows;
        }
    }
    return [];
};
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ' };
const unescapeXml = (t) => String(t).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
        if (e[0] === '#') {
            const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
            return isFinite(n) ? String.fromCodePoint(n) : m;
        }
        return Object.prototype.hasOwnProperty.call(ENTITIES, e.toLowerCase()) ? ENTITIES[e.toLowerCase()] : m;
    });
const tagText = (xml, name) => {
    const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i').exec(xml);
    return m ? unescapeXml(m[1]).trim() : null;
};
const tagAttr = (xml, name, attr) => {
    const m = new RegExp(`<${name}\\s[^>]*?\\b${attr}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(xml);
    return m ? unescapeXml(m[2] !== undefined ? m[2] : m[3]).trim() : null;
};
const plainNotes = (html) => {
    if (!html) return null;
    let t = unescapeXml(String(html).replace(/<br\s*\/?>|<\/p>|<\/li>/gi, '\n').replace(/<[^>]*>/g, ''));
    t = t.replace(/[ \t\r\f\v]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();
    if (!t) return null;
    return t.length > 1500 ? t.slice(0, 1500).trim() + '…' : t;
};
const durationSeconds = (s) => {
    if (!s) return 0;
    const parts = String(s).trim().split(':').map((x) => parseFloat(x));
    if (parts.some((x) => !isFinite(x))) return 0;
    return Math.floor(parts.reduce((a, x) => a * 60 + x, 0));
};
const parseFeed = (xml, given) => {
    const cut = xml.search(/<(item|entry)[\s>]/i);
    const head = cut >= 0 ? xml.slice(0, cut) : xml;
    const headNoImage = head.replace(/<image[\s>][\s\S]*?<\/image>/i, '');
    const show = { ...given };
    const title = tagText(headNoImage, 'title');
    if (title) show.title = title.replace(/\s+/g, ' ');
    const author = tagText(head, 'itunes:author');
    if (author) show.author = author.replace(/\s+/g, ' ');
    if (!show.artworkURL) show.artworkURL = tagAttr(head, 'itunes:image', 'href') || tagText(head.match(/<image[\s>][\s\S]*?<\/image>/i)?.[0] || '', 'url');
    show.about = plainNotes(tagText(headNoImage, 'description') || tagText(head, 'itunes:summary'));
    const episodes = [];
    const re = /<(item|entry)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi;
    let m;
    while ((m = re.exec(xml)) && episodes.length < 300) {
        const it = m[2];
        let audio = null;
        const encs = it.match(/<enclosure\s[^>]*>/gi) || [];
        for (const e of encs) {
            const type = tagAttr(e, 'enclosure', 'type') || '';
            const u = tagAttr(e, 'enclosure', 'url');
            if (u && (!type || type.startsWith('audio') || type.startsWith('video'))) { audio = u; break; }
        }
        if (!audio || !/^https?:\/\//i.test(audio)) continue;
        const guid = tagText(it, 'guid') || tagText(it, 'id') || '';
        const date = Date.parse(tagText(it, 'pubDate') || tagText(it, 'published') || '') || 0;
        const notesA = tagText(it, 'content:encoded');
        const notesB = tagText(it, 'description');
        const notes = (notesA && (!notesB || notesA.length > notesB.length)) ? notesA : notesB || tagText(it, 'itunes:summary');
        episodes.push({
            id: 'podcast:' + fnv64(guid.trim() || audio),
            title: (tagText(it, 'title') || 'Episode').replace(/\s+/g, ' '),
            date, durationMs: durationSeconds(tagText(it, 'itunes:duration')) * 1000,
            audioURL: audio, artworkURL: tagAttr(it, 'itunes:image', 'href') || null, notes: plainNotes(notes),
        });
    }
    episodes.sort((a, b) => b.date - a.date);
    return { show, episodes };
};
const podcastFeed = async (feedURL, id, fresh) => {
    const key = 'podcast-feed:' + feedURL;
    if (!fresh) {
        const cached = readCache(key, 3600 * 1000);
        if (cached) return cached.toString('utf8');
    }
    try {
        const res = await fetchUrl(feedURL, { headers: { Accept: 'application/rss+xml, application/xml, text/xml, */*' }, timeout: 25000, redirects: 6, limit: 60 * 1024 * 1024 });
        if (res.status !== 200) throw new Error(`answered ${res.status}`);
        const body = JSON.stringify(parseFeed(res.body.toString('utf8'), { id, title: '', author: '', artworkURL: null, feedURL }));
        writeCache(key, Buffer.from(body));
        return body;
    } catch (e) {
        const old = readCache(key, Infinity);
        if (old) return old.toString('utf8');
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
        fetchUrl(`${LASTFM}/2.0/?method=geo.gettoptracks&country=United%20States&limit=1&format=json&api_key=${encodeURIComponent(key)}`).then((res) => {
            let j = null;
            try { j = JSON.parse(res.body.toString('utf8')); } catch (_e) { /* not JSON */ }
            if (res.status === 200 && j && j.tracks) send(response, 200, JSON.stringify({ ok: true }));
            else if (j && (j.error === 10 || j.error === 26 || j.error === 4)) send(response, 200, JSON.stringify({ ok: false }));
            else fail(response, 502, 'Couldn\'t reach Last.fm');
        }, () => fail(response, 502, 'Couldn\'t reach Last.fm'));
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
    if (pathname === '/api/music/podcasts/search') {
        const cc = String(url.searchParams.get('cc') || 'us').toLowerCase();
        const q = String(url.searchParams.get('q') || '').trim().slice(0, 120);
        if (!q) {
            send(response, 200, '[]');
            return true;
        }
        cachedJson(`${PODCAST_ITUNES}/search?media=podcast&entity=podcast&limit=40&country=${/^[a-z]{2}$/.test(cc) ? cc : 'us'}&term=${encodeURIComponent(q)}`, DAY)
            .then((j) => send(response, 200, JSON.stringify((Array.isArray(j.results) ? j.results : []).map(appleShow).filter(Boolean))),
                () => fail(response, 502, 'Couldn\'t reach the podcast directory'));
        return true;
    }
    if (pathname === '/api/music/podcasts/top') {
        const cc = String(url.searchParams.get('cc') || 'us').toLowerCase();
        podcastTop(/^[a-z]{2}$/.test(cc) ? cc : 'us').then((list) => send(response, 200, JSON.stringify(list)), () => fail(response, 502, 'Couldn\'t reach the podcast directory'));
        return true;
    }
    if (pathname === '/api/music/podcasts/lookup') {
        const id = String(url.searchParams.get('id') || '');
        if (!/^\d{1,15}$/.test(id)) {
            response.writeHead(400).end();
            return true;
        }
        podcastLookup('us', [id]).then((list) => send(response, 200, JSON.stringify(list)), () => fail(response, 502, 'Couldn\'t reach the podcast directory'));
        return true;
    }
    if (pathname === '/api/music/podcasts/feed') {
        const feed = url.searchParams.get('url') || '';
        const id = String(url.searchParams.get('id') || '').slice(0, 40);
        let ok = false;
        try { ok = /^https?:$/.test(new URL(feed).protocol); } catch (_e) { ok = false; }
        if (!ok) {
            response.writeHead(400).end();
            return true;
        }
        podcastFeed(feed, id, url.searchParams.get('fresh') === '1').then((body) => send(response, 200, body), () => fail(response, 502, 'Couldn\'t load this show\'s feed'));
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

module.exports = { handle, fetchUrl, parseFeed, fnv64 };
