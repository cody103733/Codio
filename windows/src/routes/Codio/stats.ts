// Your stats. Codio counts it itself: the seconds a video really played (from the player's clock, so pauses and jumps
// don't count) and the songs that started, on this PC, for each profile. Every device keeps its own counts in the
// account (hidden library entry codio:stats, one slot per device), so all of them show the same totals. Same rules and
// format as android/.../ui/Stats.java and ios/Codio/Store/Stats.swift (DESIGN.md "Your stats").

import type { MusicTrack } from './music/types';
import { codioCore } from 'stremio/common/AutoPlay/core';

const WATCH = 'codioStatsWatch2';
const LISTEN = 'codioStatsListen';
const REMOTE = 'codioStatsRemote';
const DEVICE = 'codioStatsDevice';
const ITEM_ID = 'codio:stats';
const API = 'https://api.strem.io/api/';
export const MAX_SONGS = 2000;

export const thisYear = () => new Date().getFullYear();

const readJson = (key: string): any => {
    try {
        const v = JSON.parse(window.localStorage.getItem(key) ?? '{}');
        return v && typeof v === 'object' ? v : {};
    } catch (_e) {
        return {};
    }
};

const writeJson = (key: string, value: any) => {
    try {
        window.localStorage.setItem(key, JSON.stringify(value));
    } catch (_e) { /* storage full or off */ }
};

const savedProfile = (): any => {
    try {
        return JSON.parse(window.localStorage.getItem('profile') ?? 'null');
    } catch (_e) {
        return null;
    }
};

// Who is signed in (same id the core keeps), '' before sign-in.
export const profileId = (): string => {
    const user = savedProfile()?.auth?.user;
    return String(user?._id ?? user?.email ?? '');
};

const deviceId = (): string => {
    let id = window.localStorage.getItem(DEVICE);
    if (!id) {
        id = `windows-${Math.random().toString(16).slice(2, 10)}`;
        try { window.localStorage.setItem(DEVICE, id); } catch (_e) { /* storage off */ }
    }
    return id;
};

let dirty = true;

export type LibraryEntry = { id: string, type: string, name: string, poster: string | null, overall: number, lastWatched: string | null };

// The whole library as the engine saved it ('library', then 'library_recent', which is newer), removed and temp titles too.
export const libraryEntries = (): LibraryEntry[] => {
    const out = new Map<string, LibraryEntry>();
    ['library', 'library_recent'].forEach((key) => {
        const items = readJson(key)?.items;
        if (!items || typeof items !== 'object') return;
        Object.keys(items).forEach((k) => {
            const it = items[k];
            if (!it || typeof it !== 'object') return;
            const id = String(it._id ?? k);
            out.set(id, {
                id,
                type: String(it.type ?? ''),
                name: String(it.name ?? ''),
                poster: typeof it.poster === 'string' ? it.poster : null,
                overall: Number(it.state?.overallTimeWatched) || 0,
                lastWatched: typeof it.state?.lastWatched === 'string' ? it.state.lastWatched : null,
            });
        });
    });
    return Array.from(out.values());
};

// ---- Counting what plays

type PlayingMeta = { id: string, type: string, name: string, poster: string | null };
let playingId: string | null = null;
let lastPos = -1;
let pendingMs = 0;
let pendingMeta: PlayingMeta | null = null;
let lastFlush = Date.now();

const flush = () => {
    lastFlush = Date.now();
    const m = pendingMeta;
    if (pendingMs <= 0 || !m) {
        pendingMs = 0;
        return;
    }
    const add = pendingMs;
    pendingMs = 0;
    const all = readJson(WATCH);
    const profile = profileId();
    const mine = all[profile] ?? {};
    if (!mine.since) mine.since = Date.now();
    const years = mine.years ?? {};
    const year = years[String(thisYear())] ?? {};
    const prev = Array.isArray(year[m.id]) ? Number(year[m.id][0]) || 0 : 0;
    year[m.id] = [Math.round(prev + add), m.type, m.name, m.poster];
    years[String(thisYear())] = year;
    mine.years = years;
    all[profile] = mine;
    writeJson(WATCH, all);
    dirty = true;
};

// The player's clock moved to pos (seconds) while m plays. Only forward steps of up to 3 s count, so a pause, a seek or a
// source switch adds nothing. Saved every 30 s of watching and when the video stops.
export const watchTick = (m: PlayingMeta, pos: number) => {
    if (!m.id) return;
    if (m.id !== playingId) {
        flush();
        playingId = m.id;
        lastPos = pos;
        return;
    }
    const d = pos - lastPos;
    lastPos = pos;
    if (d > 0 && d <= 3) {
        pendingMs += d * 1000;
        pendingMeta = m;
    }
    if (pendingMs >= 30000 || (pendingMs > 0 && Date.now() - lastFlush > 60000)) flush();
};

export const watchStopped = () => {
    flush();
    playingId = null;
    lastPos = -1;
};

// ---- Listening

type ListenYear = { seconds: number, plays: number, songs: Record<string, { track: MusicTrack, count: number }>, artists: Record<string, { name: string, count: number }> };
export type Listen = { seconds: number, plays: number, songs: { track: MusicTrack, count: number }[], artists: { name: string, count: number }[] };

const norm = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();

// A song started playing.
export const recordListen = (t: MusicTrack) => {
    const all = readJson(LISTEN);
    const profile = profileId();
    const mine = all[profile] ?? {};
    const year = String(thisYear());
    const y: ListenYear = { seconds: 0, plays: 0, songs: {}, artists: {}, ...(mine[year] ?? {}) };
    y.plays += 1;
    y.seconds += Math.max(0, (t.durationMs ?? 0) / 1000);
    const sk = `${norm(t.artist)}|${norm(t.title)}`;
    const prev = y.songs[sk];
    y.songs[sk] = { track: prev && !t.artworkURL ? prev.track : t, count: (prev?.count ?? 0) + 1 };
    const keys = Object.keys(y.songs);
    if (keys.length > MAX_SONGS) {
        keys.sort((a, b) => y.songs[b].count - y.songs[a].count).slice(MAX_SONGS).forEach((k) => { delete y.songs[k]; });
    }
    const ak = norm(t.artist);
    if (ak) y.artists[ak] = { name: t.artist, count: (y.artists[ak]?.count ?? 0) + 1 };
    mine[year] = y;
    all[profile] = mine;
    writeJson(LISTEN, all);
    dirty = true;
};

// ---- This PC's slot in the account, and everyone's together

// This PC's slot for the account (the shared core picks what goes in: core/src/stats.rs).
const mySlot = (profile: string): any => {
    const core = codioCore();
    if (!core) throw new Error('Codio core is not loaded');
    return core.call('statsSlot', { watch: readJson(WATCH)[profile] ?? {}, listen: readJson(LISTEN)[profile] ?? {}, kind: 'windows', at: Date.now() });
};

// Every device's slot for the profile: the others as last read from the account, this PC's as it is now.
const slots = (): any[] => {
    const profile = profileId();
    const others = readJson(REMOTE)[profile] ?? {};
    const me = deviceId();
    const out = Object.keys(others).filter((id) => id !== me && others[id] && typeof others[id] === 'object').map((id) => others[id]);
    try { out.push(mySlot(profile)); } catch (e) { console.error('core statsSlot', e); }
    return out;
};

// ---- Account sync

const call = async (method: string, body: unknown): Promise<any> => {
    const response = await fetch(`${API}${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!response.ok) throw new Error(`Stremio answered ${response.status}`);
    const json = await response.json();
    if (json?.error) throw new Error(String(json.error?.message ?? json.error));
    return json;
};

const hiddenItem = (name: string) => {
    const now = new Date().toISOString();
    return {
        _id: ITEM_ID, name, type: 'other', poster: null, posterShape: 'poster', removed: true, temp: true, _ctime: now, _mtime: now,
        state: { lastWatched: null, timeWatched: 0, timeOffset: 0, overallTimeWatched: 0, timesWatched: 0, flaggedWatched: 0, duration: 0, video_id: null, watched: null, noNotif: true },
        behaviorHints: { defaultVideoId: null, featuredVideoId: null, hasScheduledVideos: false },
    };
};

let busy = false;
let lastSync = 0;

// Puts this PC's counts in the account and reads the other devices'. At most every 10 minutes unless forced.
export const syncStats = async (force = false) => {
    const authKey = savedProfile()?.auth?.key;
    if (busy || typeof authKey !== 'string' || !authKey) return;
    if (!force && Date.now() - lastSync < 10 * 60000) return;
    busy = true;
    lastSync = Date.now();
    const profile = profileId();
    try {
        flush();
        const r = await call('datastoreGet', { authKey, collection: 'libraryItem', ids: [ITEM_ID], all: false });
        const item = Array.isArray(r?.result) ? r.result.find((i: any) => i && i._id === ITEM_ID) : null;
        let devices: Record<string, any> = {};
        try {
            const box = item && typeof item.name === 'string' && item.name ? JSON.parse(item.name) : null;
            if (box && box.devices && typeof box.devices === 'object') devices = box.devices;
        } catch (_e) { /* unreadable: start again */ }
        const remote = readJson(REMOTE);
        remote[profile] = devices;
        writeJson(REMOTE, remote);
        const me = deviceId();
        if (dirty || !devices[me]) {
            devices[me] = mySlot(profile);
            await call('datastorePut', { authKey, collection: 'libraryItem', changes: [hiddenItem(JSON.stringify({ v: 1, devices }))] });
            dirty = false;
        }
    } catch (_e) {
        lastSync = 0;
    } finally {
        busy = false;
    }
};

// Kept for Home: a cheap call that syncs now and then.
export const observeNow = () => { void syncStats(false); };

// ---- What the stats page shows

export type Title = { entry: LibraryEntry, ms: number };
export type Watch = { ms: number, before: number, since: number, shows: Title[], movies: Title[] };

// year 0 = all time. lib gives names, posters and the older totals for "before Codio".
export const watchStats = (lib: LibraryEntry[], _profile: string, year: number): Watch => {
    const core = codioCore();
    const empty: Watch = { ms: 0, before: 0, since: 0, shows: [], movies: [] };
    if (!core) return empty;
    try {
        const w = core.call('statsWatch', { slots: slots(), library: lib, year });
        const byId = new Map(lib.map((e) => [e.id, e]));
        const title = (t: any): Title => ({
            entry: byId.get(t.id) ?? { id: t.id, type: t.type, name: t.name, poster: t.poster ?? null, overall: 0, lastWatched: null },
            ms: t.ms,
        });
        return { ms: w.ms, before: w.before, since: w.since, shows: w.shows.map(title), movies: w.movies.map(title) };
    } catch (e) {
        console.error('core statsWatch', e);
        return empty;
    }
};

export const sinceLine = (w: Watch) => w.since > 0
    ? `Counted by Codio on all your devices since ${new Date(w.since).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}.`
    : 'Codio counts what plays on all your devices, from now on.';

// Hours with one decimal under 10 ("2.5", "14").
export const hours = (ms: number) => {
    const h = ms / 3600000;
    return h < 10 ? h.toFixed(1) : String(Math.round(h));
};

export const count = (n: number, word: string) => n === 1 ? `1 ${word}` : `${n} ${word}s`;

// year 0 = all years added together; every device of the profile.
export const listenStats = (year: number): Listen => {
    const core = codioCore();
    try {
        if (core) return core.call('statsListen', { slots: slots(), year }) as Listen;
    } catch (e) {
        console.error('core statsListen', e);
    }
    return { seconds: 0, plays: 0, songs: [], artists: [] };
};
