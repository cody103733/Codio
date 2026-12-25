// For You: picks made for you, on this PC, from what you watch (DESIGN.md "For You"). The picking itself is in
// Codio's shared core (core/src/foryou.rs), the same code on every app: taste profile from your history, TMDB
// "recommendations"/"similar" candidates, 512-number feature-hashing embeddings, a stable daily shake and a few
// wildcards. This file reads the library, makes the TMDB lookups (your own key) and keeps the result.
// Nothing leaves the PC except those lookups.

import type { Meta } from './api';
import { profileId } from './stats';
import { codioCore } from 'codio/autoplay/core';

export type Pick = Meta & { reason: string };
export type PickRow = { id: string, title: string, items: Pick[] };
export type ForYouResult = { day: string, sig: string, builtAt: number, rows: PickRow[] };

const API = 'https://api.themoviedb.org/3';
const STORE = 'codioForYou';
const PARALLEL = 6;

export const tmdbKey = () => {
    try { return (localStorage.getItem('codio.tmdbKey') ?? '').trim(); } catch (_e) { return ''; }
};

export const today = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// ---- Your history

type Seed = { imdb: string, kind: 'movie' | 'tv', name: string, weight: number };
type Seeds = { seeds: Seed[], signature: string, seen: string[] };

const readJson = (key: string): any => {
    try { return JSON.parse(localStorage.getItem(key) ?? '{}') ?? {}; } catch (_e) { return {}; }
};

// The engine's library items (library, then library_recent), as the core reads them.
const libraryItems = (): any[] => {
    const out: any[] = [];
    ['library', 'library_recent'].forEach((key) => {
        const items = readJson(key)?.items;
        if (!items || typeof items !== 'object') return;
        Object.keys(items).forEach((k) => {
            const it = items[k];
            if (it && typeof it === 'object') out.push({ ...it, _id: String(it._id ?? k) });
        });
    });
    return out;
};

const seedsNow = (): Seeds | null => {
    const core = codioCore();
    if (!core) return null;
    try {
        return core.call('forYouSeeds', { items: libraryItems(), now: Date.now() }) as Seeds;
    } catch (e) {
        console.error('core forYouSeeds', e);
        return null;
    }
};

// ---- TMDB

const memo = new Map<string, Promise<any>>();
// TMDB's answer to an API path (with your key), or null. Also used by Search.
export const get = (path: string): Promise<any> => {
    const key = tmdbKey();
    const url = `${API}${path}${path.includes('?') ? '&' : '?'}api_key=${key}`;
    const hit = memo.get(url);
    if (hit) return hit;
    const p = fetch(url).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    memo.set(url, p);
    void p.then((answer) => { if (answer === null) memo.delete(url); }); // Failed: ask again next time.
    if (memo.size > 400) memo.delete(memo.keys().next().value as string);
    return p;
};

export const pool = async <T, R>(list: T[], fn: (t: T) => Promise<R>): Promise<R[]> => {
    const out: R[] = new Array(list.length);
    let next = 0;
    const worker = async () => {
        while (next < list.length) {
            const i = next++;
            out[i] = await fn(list[i]);
        }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, list.length) }, worker));
    return out;
};

const findTmdb = async (imdb: string, kind: 'movie' | 'tv'): Promise<{ kind: 'movie' | 'tv', id: number } | null> => {
    const f = await get(`/find/${imdb}?external_source=imdb_id`);
    const movie = f?.movie_results?.[0];
    const tv = f?.tv_results?.[0];
    const first = kind === 'tv' ? (tv ? { kind: 'tv', r: tv } : movie ? { kind: 'movie', r: movie } : null) : (movie ? { kind: 'movie', r: movie } : tv ? { kind: 'tv', r: tv } : null);
    return first && typeof first.r.id === 'number' ? { kind: first.kind as 'movie' | 'tv', id: first.r.id } : null;
};

const storeKey = () => `${STORE}|${profileId()}`;

export const cached = (): ForYouResult | null => {
    const v = readJson(storeKey());
    return Array.isArray(v?.rows) ? v as ForYouResult : null;
};

// Whether the saved picks are stale: a new day, or something new watched (after half an hour).
export const needsBuild = (): boolean => {
    const c = cached();
    if (!c) return true;
    if (c.day !== today()) return true;
    return c.sig !== (seedsNow()?.signature ?? c.sig) && Date.now() - c.builtAt > 30 * 60e3;
};

export type BuildState = 'nokey' | 'nohistory' | 'ok' | 'failed';

// Fields the pages expect that the core leaves out.
export const toPick = (p: any): Pick => ({
    logo: null, runtime: null, cast: [], videos: [], genres: [],
    ...p,
    poster: p.poster ?? null,
    background: p.background ?? null,
    description: p.description ?? null,
    releaseInfo: p.releaseInfo ?? null,
    imdbRating: p.imdbRating ?? null,
});

export const build = async (): Promise<{ state: BuildState, result: ForYouResult | null }> => {
    if (!tmdbKey()) return { state: 'nokey', result: null };
    const core = codioCore();
    const s = seedsNow();
    if (!core || !s) return { state: 'failed', result: null };
    if (s.seeds.length === 0) return { state: 'nohistory', result: null };
    const day = today();

    // Seeds: their details, keywords, credits and both candidate lists in one call each.
    const seedInfo = await pool(s.seeds, async (seed) => {
        const t = await findTmdb(seed.imdb, seed.kind);
        if (!t) return null;
        const d = await get(`/${t.kind}/${t.id}?append_to_response=keywords,credits,recommendations,similar`);
        return d ? { seed: { ...seed, kind: t.kind }, key: `${t.kind}:${t.id}`, d } : null;
    });
    const seeds = seedInfo.filter((x) => !!x);
    if (seeds.length === 0) return { state: 'failed', result: null };
    const trending = ((await get('/trending/all/week'))?.results ?? []).slice(0, 20);

    let rows: PickRow[] = [];
    try {
        const plan: { kind: string, id: number }[] = core.call('forYouPlan', { seeds, trending, day });
        const details = await pool(plan, (c) => get(`/${c.kind}/${c.id}?append_to_response=keywords,credits,external_ids`));
        const out: any[] = core.call('forYouRows', { seeds, trending, day, seen: s.seen, details });
        rows = out.map((r) => ({ id: r.id, title: r.title, items: r.items.map(toPick) }));
    } catch (e) {
        console.error('core forYouRows', e);
        return { state: 'failed', result: null };
    }

    const result: ForYouResult = { day, sig: s.signature, builtAt: Date.now(), rows };
    if (rows.length > 0) {
        try { localStorage.setItem(storeKey(), JSON.stringify(result)); } catch (_e) { /* storage full */ }
    }
    return { state: rows.length > 0 ? 'ok' : 'failed', result };
};
