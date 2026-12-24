// Music lookups through Codio's shared core (core/src/musicweb.rs): the core says what to ask a music service and what
// its answer means, the same on every Codio app. The page only fetches, through Codio's own server
// (desktop/codio-music.js), which sends Codio's User-Agent, spaces the calls and keeps the answers on disk.

import { codioCore } from 'stremio/common/AutoPlay/core';

const enc = encodeURIComponent;

export type Answer = { status: number, retryAfter: number | null, json: any };

// A core call; its own complaints come without the "Codio core: " prefix, so they can be shown as they are.
export const musicCore = (fn: string, args: unknown): any => {
    const core = codioCore();
    if (!core) throw new Error('Codio core is not loaded');
    try {
        return core.call(fn, args);
    } catch (e) {
        throw new Error(String((e as Error)?.message ?? e).replace(/^Codio core: /, ''));
    }
};

// Codio's server route for a service address, or null for services the page never asks itself.
const route = (url: string, host: string): string | null => {
    const u = new URL(url);
    const p = u.pathname + u.search;
    switch (host) {
        case 'musicbrainz': {
            const at = url.indexOf('/ws/2/');
            const base = url.slice(0, at);
            return `/api/music/mb?p=${enc(url.slice(at))}${base !== 'https://musicbrainz.org' ? `&base=${enc(base)}` : ''}`;
        }
        case 'listenbrainz': return `/api/music/lb?p=${enc(p)}`;
        case 'labs': return `/api/music/labs?p=${enc(p)}`;
        case 'addon': return `/api/music/addon?url=${enc(url)}`;
        default: return null;
    }
};

// What was asked this run is kept (MusicBrainz and ListenBrainz only: addons answer differently each time).
const asked = new Map<string, Promise<Answer>>();

const fetchAnswer = async (to: string): Promise<Answer> => {
    // MusicBrainz says "busy" now and then: wait a moment and ask again (twice).
    for (let attempt = 0; ; attempt++) {
        const response = await fetch(to, { headers: { 'X-Codio': '1' } });
        if (response.status === 503 && attempt < 2 && to.startsWith('/api/music/mb')) {
            await new Promise((r) => setTimeout(r, 3000));
            continue;
        }
        const retry = response.headers.get('Retry-After');
        let json: any = null;
        try {
            json = await response.json();
        } catch (_e) { /* no JSON body */ }
        return { status: response.status, retryAfter: retry ? Number(retry) : null, json };
    }
};

// The answer to one request the core made (an addon that can't be reached answers status 0).
export const ask = async (request: { url: string, host: string }): Promise<Answer> => {
    const to = route(request.url, request.host);
    if (!to) throw new Error(`Codio's server doesn't ask ${request.host}`);
    if (request.host === 'addon') {
        try {
            return await fetchAnswer(to);
        } catch (_e) {
            return { status: 0, retryAfter: null, json: null };
        }
    }
    const known = asked.get(to);
    if (known) return known;
    const job = fetchAnswer(to);
    asked.set(to, job);
    job.then((a) => { if (a.status !== 200) asked.delete(to); }, () => asked.delete(to));
    return job;
};

// One lookup: {what, ...} -> what the answer means (core/src/musicweb.rs lists them). Second steps are followed.
export const lookup = async (args: Record<string, unknown>): Promise<any> => {
    let a = args;
    for (let step = 0; step < 4; step++) {
        const request = musicCore('musicRequest', a);
        const answer = await ask(request);
        const out = musicCore('musicParse', { ...a, status: answer.status, json: answer.json, retryAfter: answer.retryAfter });
        if (out && typeof out === 'object' && !Array.isArray(out) && out.retry) {
            a = out.retry;
            continue;
        }
        return out;
    }
    throw new Error('Music lookup went round in circles');
};
