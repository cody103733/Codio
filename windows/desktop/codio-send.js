// Codio for Windows: Send to TV, the receiving side (SEND.md at the repository root).
//
// While Codio is open, phones with Codio on the same Wi-Fi can send a movie or episode to this PC and use it as a
// remote. A small server on the home network takes their requests on port 47632:
//   GET  /codio/info     -> { app: "codio", v: 1, id, name, kind: "pc" }
//   GET  /codio/status   -> what's playing (the page reports it, see /api/send/state)
//   POST /codio/play     -> { type, id, videoId, name, time, from, profile }
//   POST /codio/control  -> { action: pause|play|toggle|seek|skip|next|stop, value }
// Every request needs the header X-Codio: 1 (a web page can't send it without asking first, and nothing here says yes).
// The PC announces itself on the network as _codio._tcp (a tiny mDNS responder below), so phones find it.
//
// The interface (routes/Codio/sendReceiver.ts) talks to this on 127.0.0.1:
//   GET  /api/send/inbox     -> waits up to 25 s for { events: [{ kind: play|control, ... }] }
//   POST /api/send/state     -> what the player shows now
//   GET  /api/send/settings  -> { enabled, name, address }; POST { enabled } switches it.

'use strict';

const http = require('http');
const dgram = require('dgram');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const PORT = 47632;
const DIR = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'Codio');
const SETTINGS = path.join(DIR, 'send.json');
const SERVICE = '_codio._tcp.local';

let settings = { enabled: true, id: null };
try {
    settings = { ...settings, ...JSON.parse(fs.readFileSync(SETTINGS, 'utf8')) };
} catch (_e) { /* first run */ }
if (!settings.id) {
    settings.id = crypto.randomBytes(8).toString('hex');
    save();
}

function save() {
    try {
        fs.mkdirSync(DIR, { recursive: true });
        fs.writeFileSync(SETTINGS, JSON.stringify(settings));
    } catch (_e) { /* not important */ }
}

const deviceName = () => (process.env.COMPUTERNAME || os.hostname() || 'PC').trim();

const addresses = () => {
    const out = [];
    for (const list of Object.values(os.networkInterfaces())) {
        for (const a of list || []) {
            if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')) out.push(a.address);
        }
    }
    return out;
};

// ---------------------------------------------------------------- the page's side (inbox + state)

let inbox = [];
let waiting = [];
let lastPoll = 0;
let state = null;

const deliver = () => {
    if (inbox.length === 0) return;
    const w = waiting;
    waiting = [];
    if (w.length === 0) return;
    const events = inbox;
    inbox = [];
    for (const res of w) json(res, 200, { events });
};

const push = (event) => {
    inbox.push(event);
    if (inbox.length > 20) inbox = inbox.slice(-20);
    deliver();
};

const json = (res, status, body) => {
    if (res.headersSent) return;
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
};

const readBody = (req) => new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
        size += c.length;
        if (size <= 65536) chunks.push(c);
    });
    req.on('end', () => {
        try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
        } catch (_e) {
            resolve({});
        }
    });
    req.on('error', () => resolve({}));
});

const currentState = () => {
    if (state && Date.now() - state.receivedAt < 5000) {
        const { receivedAt, ...rest } = state;
        return { ...rest, name: deviceName() };
    }
    return { state: 'idle', name: deviceName() };
};

// Requests to the interface server (127.0.0.1). True when handled.
const handle = (req, res, pathname) => {
    if (!pathname.startsWith('/api/send/')) return false;
    if (req.headers['x-codio'] !== '1') {
        res.writeHead(403).end();
        return true;
    }
    if (pathname === '/api/send/inbox' && req.method === 'GET') {
        lastPoll = Date.now();
        waiting.push(res);
        const timer = setTimeout(() => {
            waiting = waiting.filter((r) => r !== res);
            json(res, 200, { events: [] });
        }, 25000);
        res.on('close', () => {
            clearTimeout(timer);
            waiting = waiting.filter((r) => r !== res);
        });
        deliver();
        return true;
    }
    if (pathname === '/api/send/state' && req.method === 'POST') {
        lastPoll = Math.max(lastPoll, Date.now() - 20000);
        readBody(req).then((body) => {
            state = { ...body, receivedAt: Date.now() };
            json(res, 200, { ok: true });
        });
        return true;
    }
    if (pathname === '/api/send/settings') {
        if (req.method === 'POST') {
            readBody(req).then((body) => {
                settings.enabled = body.enabled !== false;
                save();
                if (settings.enabled) start(); else stop();
                json(res, 200, describe());
            });
        } else {
            json(res, 200, describe());
        }
        return true;
    }
    json(res, 404, {});
    return true;
};

const describe = () => ({ enabled: settings.enabled, name: deviceName(), address: addresses()[0] || null, port: PORT, listening: !!server });

// ---------------------------------------------------------------- the network side

let server = null;

const serveLan = (req, res) => {
    let url;
    try {
        url = new URL(req.url, 'http://localhost/');
    } catch (_e) {
        res.writeHead(400).end();
        return;
    }
    if (req.headers['x-codio'] !== '1') {
        json(res, 403, { ok: false, error: 'Codio only' });
        return;
    }
    const p = url.pathname;
    if (req.method === 'GET' && p === '/codio/info') {
        json(res, 200, { app: 'codio', v: 1, id: settings.id, name: deviceName(), kind: 'pc' });
    } else if (req.method === 'GET' && p === '/codio/status') {
        json(res, 200, { ok: true, ...currentState() });
    } else if (req.method === 'POST' && (p === '/codio/play' || p === '/codio/control')) {
        readBody(req).then((body) => {
            if (Date.now() - lastPoll > 60000) {
                json(res, 200, { ok: false, error: 'Codio isn\'t ready on this PC yet' });
                return;
            }
            if (p === '/codio/play') {
                if (typeof body.id !== 'string' || body.id === '') {
                    json(res, 200, { ok: false, error: 'Nothing to play' });
                    return;
                }
                push({ kind: 'play', request: body });
            } else {
                push({ kind: 'control', action: String(body.action || ''), value: Number(body.value) || 0 });
            }
            json(res, 200, { ok: true });
        });
    } else {
        json(res, 404, { ok: false, error: 'Unknown' });
    }
};

// ---------------------------------------------------------------- mDNS: "_codio._tcp" so phones find this PC

let mdns = null;
const instanceName = () => `Codio ${deviceName()}`.slice(0, 60);
const hostLabel = () => `codio-${deviceName().replace(/[^A-Za-z0-9-]/g, '-')}`.slice(0, 60);

const encodeName = (name) => {
    const parts = name.split('.').filter(Boolean);
    // The instance label may hold dots/spaces; it's always the first label of the instance name.
    const bufs = [];
    for (const p of parts) {
        const b = Buffer.from(p, 'utf8');
        bufs.push(Buffer.from([b.length]), b);
    }
    bufs.push(Buffer.from([0]));
    return Buffer.concat(bufs);
};

const instanceFull = () => encodeName2([instanceName(), '_codio', '_tcp', 'local']);
const encodeName2 = (labels) => {
    const bufs = [];
    for (const l of labels) {
        const b = Buffer.from(l, 'utf8').slice(0, 63);
        bufs.push(Buffer.from([b.length]), b);
    }
    bufs.push(Buffer.from([0]));
    return Buffer.concat(bufs);
};

const record = (nameBuf, type, cls, ttl, rdata) => {
    const head = Buffer.alloc(10);
    head.writeUInt16BE(type, 0);
    head.writeUInt16BE(cls, 2);
    head.writeUInt32BE(ttl, 4);
    head.writeUInt16BE(rdata.length, 8);
    return Buffer.concat([nameBuf, head, rdata]);
};

const answerPacket = (ttl = 120, id = 0, question = null) => {
    const host = encodeName2([hostLabel(), 'local']);
    const inst = instanceFull();
    const srv = Buffer.alloc(6);
    srv.writeUInt16BE(0, 0);
    srv.writeUInt16BE(0, 2);
    srv.writeUInt16BE(PORT, 4);
    const txt = Buffer.concat([`id=${settings.id}`, `name=${deviceName()}`, 'kind=pc', 'v=1'].map((s) => {
        const b = Buffer.from(s, 'utf8').slice(0, 255);
        return Buffer.concat([Buffer.from([b.length]), b]);
    }));
    const records = [
        record(encodeName(SERVICE), 12, 1, ttl === 0 ? 0 : 4500, inst),
        record(inst, 33, 0x8001, ttl, Buffer.concat([srv, host])),
        record(inst, 16, 0x8001, ttl === 0 ? 0 : 4500, txt),
        ...addresses().map((a) => record(host, 1, 0x8001, ttl, Buffer.from(a.split('.').map(Number)))),
    ];
    const header = Buffer.alloc(12);
    header.writeUInt16BE(id, 0);
    header.writeUInt16BE(0x8400, 2);
    header.writeUInt16BE(question ? 1 : 0, 4);
    header.writeUInt16BE(records.length, 6);
    return Buffer.concat([header, ...(question ? [question] : []), ...records]);
};

// The names asked for in a query (lower case), with the raw question section for a unicast answer.
const readQuestions = (msg) => {
    const names = [];
    if (msg.length < 12) return { names, raw: null };
    const flags = msg.readUInt16BE(2);
    if (flags & 0x8000) return { names, raw: null }; // a response, not a question
    const qd = msg.readUInt16BE(4);
    let off = 12;
    const start = off;
    const readName = (o, depth = 0) => {
        const labels = [];
        while (o < msg.length && depth < 10) {
            const len = msg[o];
            if (len === 0) return { labels, end: o + 1 };
            if ((len & 0xc0) === 0xc0) {
                const ptr = msg.readUInt16BE(o) & 0x3fff;
                const r = readName(ptr, depth + 1);
                return { labels: labels.concat(r.labels), end: o + 2 };
            }
            labels.push(msg.slice(o + 1, o + 1 + len).toString('utf8'));
            o += 1 + len;
        }
        return { labels, end: msg.length };
    };
    for (let i = 0; i < qd && off < msg.length; i++) {
        const r = readName(off);
        names.push(r.labels.join('.').toLowerCase());
        off = r.end + 4;
    }
    return { names, raw: msg.slice(start, Math.min(off, msg.length)), qd };
};

const sendMdns = (packet, rinfo) => {
    if (!mdns) return;
    if (rinfo) {
        mdns.send(packet, rinfo.port, rinfo.address, () => {});
        return;
    }
    for (const a of addresses()) {
        try {
            mdns.setMulticastInterface(a);
            mdns.send(packet, 5353, '224.0.0.251', () => {});
        } catch (_e) { /* that network is gone */ }
    }
};

const startMdns = () => {
    if (mdns) return;
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    sock.on('error', (e) => {
        console.warn(`Send to TV: network announcement off (${e.message})`);
        try { sock.close(); } catch (_e) { /* closed */ }
        if (mdns === sock) mdns = null;
    });
    sock.on('message', (msg, rinfo) => {
        const { names, raw, qd } = readQuestions(msg);
        const mine = [SERVICE, '_services._dns-sd._udp.local', `${instanceName()}.${SERVICE}`.toLowerCase(), `${hostLabel()}.local`.toLowerCase()];
        if (!names.some((n) => mine.includes(n))) return;
        if (rinfo.port !== 5353) {
            // An old-style one-off question: answer the asker directly, with its id and question.
            sendMdns(answerPacket(10, msg.readUInt16BE(0), qd === 1 ? raw : null), rinfo);
        } else {
            sendMdns(answerPacket());
        }
    });
    sock.bind(5353, () => {
        try {
            sock.setMulticastTTL(255);
            sock.setMulticastLoopback(true);
        } catch (_e) { /* defaults are fine */ }
        for (const a of addresses()) {
            try { sock.addMembership('224.0.0.251', a); } catch (_e) { /* already a member */ }
        }
        mdns = sock;
        // Say hello twice, as mDNS asks.
        sendMdns(answerPacket());
        setTimeout(() => sendMdns(answerPacket()), 1000);
    });
};

const stopMdns = () => {
    if (!mdns) return;
    try {
        sendMdns(answerPacket(0)); // goodbye
        mdns.close();
    } catch (_e) { /* closed */ }
    mdns = null;
};

function start() {
    if (!settings.enabled) return;
    if (!server) {
        server = http.createServer(serveLan);
        server.on('error', (e) => {
            console.warn(`Send to TV: can't listen on ${PORT} (${e.message})`);
            server = null;
        });
        server.listen(PORT, '0.0.0.0');
    }
    startMdns();
}

function stop() {
    if (server) {
        server.close();
        server = null;
    }
    stopMdns();
}

const init = () => {
    start();
    // The network may change (Wi-Fi back, laptop moved): say hello again now and then.
    setInterval(() => {
        if (!settings.enabled) return;
        if (!mdns) startMdns();
        else sendMdns(answerPacket());
    }, 5 * 60 * 1000).unref();
};

module.exports = { init, handle };
