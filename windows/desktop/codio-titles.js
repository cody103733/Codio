// Codio for Windows: the movie data and the small search model behind For You, More like this and searching by topic
// (titles/README.md), and the music data behind music by mood (tunes/). Files from Codio's GitHub page, kept on this PC; looks for newer ones once a week.
//
//   GET /api/titles         -> { titles: file name or null, model: ..., tunes: ..., busy } (starts looking when it's time)
//   GET /api/titles/<name>  -> the file
// Every request needs the header X-Codio: 1, so other web pages can't use these.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const BASE = 'https://github.com/cody103733/Codio/releases/download/movie-data/';
const DIR = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'Codio', 'movie-data');
const LIST = path.join(DIR, 'titles.json');
const WEEK = 7 * 24 * 3600 * 1000;
const HOUR = 3600 * 1000;
const NAME_RE = /^(titles|model|tunes)-\w+\.bin$/;
const KINDS = ['titles', 'model'];
// Comes along when the list has it.
const ALL = [...KINDS, 'tunes'];

let busy = false;
let tried = 0;

const files = (kind) => {
    try {
        return fs.readdirSync(DIR).filter((n) => NAME_RE.test(n) && n.startsWith(kind + '-')).sort();
    } catch (_e) {
        return [];
    }
};
const newest = (kind) => files(kind).pop() || null;

const looked = () => {
    try {
        return fs.statSync(LIST).mtimeMs;
    } catch (_e) {
        return 0;
    }
};

const refresh = async () => {
    fs.mkdirSync(DIR, { recursive: true });
    const get = async (name) => {
        const r = await fetch(BASE + name, { headers: { 'User-Agent': 'Codio' }, redirect: 'follow', signal: AbortSignal.timeout(10 * 60000) });
        if (!r.ok) throw new Error(`${name} answered ${r.status}`);
        return Buffer.from(await r.arrayBuffer());
    };
    const about = await get('titles.json');
    const list = JSON.parse(about.toString('utf8'));
    for (const kind of ALL) {
        if (!list[kind]) continue;
        const { file, size } = list[kind];
        if (!NAME_RE.test(file)) throw new Error(`odd file name ${file}`);
        const to = path.join(DIR, file);
        if (!fs.existsSync(to)) {
            const bytes = await get(file);
            if (bytes.length !== size) throw new Error(`${file} was cut off`);
            fs.writeFileSync(to + '.part', bytes);
            fs.renameSync(to + '.part', to);
        }
        files(kind).filter((n) => n !== file).forEach((n) => fs.unlinkSync(path.join(DIR, n)));
    }
    fs.writeFileSync(LIST, about);
};

const look = () => {
    const have = KINDS.every(newest);
    if (busy || (have && Math.abs(Date.now() - looked()) < WEEK) || Date.now() - tried < (have ? HOUR : 60000)) return;
    busy = true;
    tried = Date.now();
    refresh().catch((e) => console.error(`movie data: ${e && e.message || e}`)).then(() => { busy = false; });
};

// Answers the request and returns true if it is one of the movie data's paths.
const handle = (request, response, pathname) => {
    if (pathname !== '/api/titles' && !pathname.startsWith('/api/titles/')) return false;
    if (request.headers['x-codio'] !== '1' || request.method !== 'GET') {
        response.writeHead(400).end();
        return true;
    }
    if (pathname === '/api/titles') {
        look();
        response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        response.end(JSON.stringify({ titles: newest('titles'), model: newest('model'), tunes: newest('tunes'), busy }));
        return true;
    }
    const name = pathname.slice('/api/titles/'.length);
    if (!NAME_RE.test(name)) {
        response.writeHead(404).end();
        return true;
    }
    fs.readFile(path.join(DIR, name), (error, bytes) => {
        if (error) {
            response.writeHead(404).end();
            return;
        }
        response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': bytes.length, 'Cache-Control': 'no-store' });
        response.end(bytes);
    });
    return true;
};

module.exports = { handle };
