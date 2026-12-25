// Codio interface server.
// Codio.exe starts this on its bundled Node.js runtime (codio-runtime.exe) and it
// serves the "web" folder next to it on http://127.0.0.1:11471/ until Codio closes
// (Codio.exe keeps it in its job, so it stops with the app).

'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const https = require('https');

const PORT = parseInt(process.env.CODIO_WEB_PORT, 10) || 11471;
const BASE_URL = `http://127.0.0.1:${PORT}/`;
const WEB_DIR = path.resolve(__dirname, 'web');
const downloads = require('./codio-downloads.js');
const updates = require('./codio-update.js');
const music = require('./codio-music.js');
const titles = require('./codio-titles.js');
const sendTv = require('./codio-send.js');

// Versions before 1.30 kept the interface in a service worker's cache. This worker takes its place once: it empties
// those caches, removes itself and reloads the window, so an update shows the new interface right away.
const RETIRE_WORKER = `self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil((async () => {
    for (const key of await caches.keys()) await caches.delete(key);
    await self.registration.unregister();
    for (const client of await self.clients.matchAll({ type: 'window' })) client.navigate(client.url);
})()));
`;

const MIME = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
    '.map': 'application/json; charset=utf-8', '.wasm': 'application/wasm',
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
    '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webp': 'image/webp',
    '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
    '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json',
};

// Skip Intro times (IntroDB) for the player, asked from here so browser CORS rules don't matter.
// GET /api/skip?imdb_id=tt..&season=N&episode=N -> IntroDB's JSON (404 when nothing is timed).
const skipCache = new Map();
const skipTimes = (request, response, url) => {
    const imdb = url.searchParams.get('imdb_id') || '';
    const season = parseInt(url.searchParams.get('season'), 10);
    const episode = parseInt(url.searchParams.get('episode'), 10);
    if (request.headers['x-codio'] !== '1' || !/^tt\d+$/.test(imdb) || !(season > 0) || !(episode > 0)) {
        response.writeHead(400).end();
        return;
    }
    const key = `${imdb}:${season}:${episode}`;
    const send = (status, body) => {
        if (response.headersSent) return;
        response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        response.end(body);
    };
    const cached = skipCache.get(key);
    if (cached && Date.now() - cached.at < 6 * 3600 * 1000) {
        send(cached.status, cached.body);
        return;
    }
    const target = `https://api.introdb.app/segments?imdb_id=${imdb}&season=${season}&episode=${episode}`;
    const req = https.get(target, { headers: { 'User-Agent': 'Codio/1.5 (+https://introdb.app)', 'Accept': 'application/json' }, timeout: 12000 }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
            const body = Buffer.concat(chunks).toString('utf8');
            const status = res.statusCode === 200 ? 200 : res.statusCode === 404 ? 404 : 502;
            if (status !== 502) skipCache.set(key, { at: Date.now(), status, body });
            send(status, status === 502 ? JSON.stringify({ error: `IntroDB answered ${res.statusCode}` }) : body);
        });
        res.on('error', () => send(502, '{"error":"IntroDB read failed"}'));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => send(502, JSON.stringify({ error: String(e && e.message || e) })));
};

// Does an address give a video right now? Asked from here, where browser CORS rules don't hide the answer.
// POST /api/probe {url} -> {status, type, total} of its first bytes (total: the whole file's size, 0 when it doesn't
// say; status 0: no answer). The shared core decides what that means (sourceProbe).
const probe = (request, response) => {
    if (request.method !== 'POST' || request.headers['x-codio'] !== '1') {
        response.writeHead(400).end();
        return;
    }
    const send = (answer) => {
        if (response.headersSent) return;
        response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        response.end(JSON.stringify(answer));
    };
    const nothing = { status: 0, type: '', total: 0 };
    const ask = (address, hops) => {
        let target;
        try {
            target = new URL(address);
        } catch (_e) {
            send(nothing);
            return;
        }
        if (target.protocol !== 'http:' && target.protocol !== 'https:') {
            send(nothing);
            return;
        }
        const req = (target.protocol === 'https:' ? https : http).get(target, { headers: { 'User-Agent': 'Codio', 'Range': 'bytes=0-1' }, timeout: 8000 }, (res) => {
            const { statusCode: status, headers } = res;
            res.on('error', () => { /* cut off on purpose */ });
            if (status >= 300 && status < 400 && headers.location && hops > 0) {
                res.resume();
                ask(new URL(headers.location, target).toString(), hops - 1);
                return;
            }
            const range = /\/(\d+)\s*$/.exec(headers['content-range'] || '');
            send({ status, type: headers['content-type'] || '', total: range ? Number(range[1]) : status === 200 ? Number(headers['content-length']) || 0 : 0 });
            req.destroy();
        });
        req.on('timeout', () => req.destroy(new Error('timeout')));
        req.on('error', () => send(nothing));
    };
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (c) => {
        body += c;
        if (body.length > 65536) request.destroy();
    });
    request.on('end', () => {
        let url = '';
        try {
            url = String(JSON.parse(body).url || '');
        } catch (_e) { /* answered below */ }
        ask(url, 8);
    });
};

const serve = (request, response) => {
    let pathname;
    try {
        const url = new URL(request.url, BASE_URL);
        if (url.pathname === '/api/skip') {
            skipTimes(request, response, url);
            return;
        }
        if (url.pathname === '/api/probe') {
            probe(request, response);
            return;
        }
        if (updates.handle(request, response, url.pathname)) return;
        if (music.handle(request, response, url.pathname)) return;
        if (titles.handle(request, response, url.pathname)) return;
        if (sendTv.handle(request, response, url.pathname)) return;
        if (downloads.handle(request, response, url.pathname)) return;
        pathname = decodeURIComponent(new URL(request.url, BASE_URL).pathname);
    } catch (_e) {
        response.writeHead(400).end();
        return;
    }
    if (pathname === '/' || pathname === '') pathname = '/index.html';
    if (pathname === '/service-worker.js') {
        response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' }).end(RETIRE_WORKER);
        return;
    }
    const file = path.resolve(WEB_DIR, '.' + pathname);
    if (!file.toLowerCase().startsWith(WEB_DIR.toLowerCase() + path.sep)) {
        response.writeHead(403).end();
        return;
    }
    fs.stat(file, (error, stat) => {
        if (error || !stat.isFile()) {
            response.writeHead(404).end();
            return;
        }
        const ext = path.extname(file).toLowerCase();
        const name = path.basename(file).toLowerCase();
        const headers = {
            'Content-Type': MIME[ext] || 'application/octet-stream',
            'Content-Length': stat.size,
        };
        if (ext === '.html' || name === 'service-worker.js' || name === 'manifest.json') {
            headers['Cache-Control'] = 'no-cache';
        }
        response.writeHead(200, headers);
        if (request.method === 'HEAD') {
            response.end();
            return;
        }
        fs.createReadStream(file).on('error', () => response.destroy()).pipe(response);
    });
};

downloads.init();
sendTv.init();
http.createServer(serve).listen(PORT, '127.0.0.1');
