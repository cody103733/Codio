// Podcasts (DESIGN.md "Podcasts"): shows come from Apple's free podcast directory, episodes from each show's public RSS
// feed (Codio's server fetches them: /api/music/podcasts/*). An episode is a MusicTrack whose id starts with "podcast:" and
// whose streamURL is the episode's audio, so the music player and the mini player take it as it is. No addon, no debrid.
// Followed shows and where you are in each episode stay on this PC. The rules (directory links, reading answers and
// feeds, what's new, progress) are in Codio's shared core, core/src/podcast.rs, the same on every app.

import { useSyncExternalStore } from 'react';
import type { MusicTrack } from './types';
import { country } from './discovery';
import { codioCore } from 'stremio/common/AutoPlay/core';

export type PodcastShow = {
    id: string,
    title: string,
    author: string,
    artworkURL?: string | null,
    feedURL?: string | null,
    about?: string | null,
};

export type PodcastFeed = { show: PodcastShow, episodes: MusicTrack[] };

type Progress = { p: number, d: number, done: boolean, at: number, t: MusicTrack };

const FOLLOWS_KEY = 'codioPodcastFollows';
const PROGRESS_KEY = 'codioPodcastProgress';
const headers = { 'X-Codio': '1' };
const enc = encodeURIComponent;

export const isPodcast = (t: MusicTrack | null | undefined): boolean => !!t && typeof t.id === 'string' && t.id.indexOf('podcast:') === 0;

// What is known about episodes seen this run.
const dates = new Map<string, number>();
const notes = new Map<string, string>();
const shows = new Map<string, PodcastShow>();
export const episodeNotes = (t: MusicTrack) => notes.get(t.id) ?? null;
export const episodeShow = (t: MusicTrack) => shows.get(t.id) ?? null;

// ---- the store (follows and progress), so pages redraw when either changes

type State = { follows: PodcastShow[], progress: Record<string, Progress> };
const read = <T,>(key: string, fallback: T): T => {
    try {
        const v = JSON.parse(window.localStorage.getItem(key) ?? 'null');
        return v ?? fallback;
    } catch (_e) {
        return fallback;
    }
};
let state: State = { follows: read<PodcastShow[]>(FOLLOWS_KEY, []), progress: read<Record<string, Progress>>(PROGRESS_KEY, {}) };
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const set = (patch: Partial<State>) => {
    state = { ...state, ...patch };
    try {
        if (patch.follows) window.localStorage.setItem(FOLLOWS_KEY, JSON.stringify(state.follows));
        if (patch.progress) window.localStorage.setItem(PROGRESS_KEY, JSON.stringify(state.progress));
    } catch (_e) { /* storage full */ }
    listeners.forEach((l) => l());
};
export const usePodcasts = (): State => useSyncExternalStore(subscribe, () => state);

export const isFollowed = (s: PodcastShow) => state.follows.some((x) => x.id === s.id);
export const setFollowed = (s: PodcastShow, on: boolean) => {
    const rest = state.follows.filter((x) => x.id !== s.id);
    set({ follows: on ? [{ id: s.id, title: s.title, author: s.author, artworkURL: s.artworkURL ?? null, feedURL: s.feedURL ?? null }, ...rest] : rest });
};

// ---- progress (rules in the core)

const core = () => {
    const c = codioCore();
    if (!c) throw new Error('Codio core is not loaded');
    return c;
};
type ProgressState = { fraction: number | null, played: boolean, resumeAt: number, started: boolean, line: string };
const progressState = (t: MusicTrack): ProgressState | null => {
    try {
        return core().call('podcastProgress', { entry: state.progress[t.id] ?? null, durationMs: t.durationMs ?? 0, album: t.album ?? null });
    } catch (e) {
        console.error('podcast progress', e);
        return null;
    }
};

export const fraction = (t: MusicTrack): number | null => state.progress[t.id] ? progressState(t)?.fraction ?? null : null;
export const isPlayed = (t: MusicTrack) => !!state.progress[t.id]?.done;
export const resumeAt = (t: MusicTrack): number => state.progress[t.id] ? progressState(t)?.resumeAt ?? 0 : 0;

const progressList = (all: Record<string, Progress>): { inProgress: string[], drop: string[] } => {
    try {
        return core().call('podcastProgressList', { progress: all });
    } catch (e) {
        console.error('podcast progress', e);
        return { inProgress: [], drop: [] };
    }
};
const trim = (all: Record<string, Progress>) => {
    if (Object.keys(all).length <= 500) return all;
    const out = { ...all };
    progressList(all).drop.forEach((k) => { delete out[k]; });
    return out;
};

let lastSave = 0;
// Called while playing; written every 10 seconds (or now). Near the end counts as finished.
export const heard = (t: MusicTrack, position: number, duration: number, now = false) => {
    if (!isPodcast(t) || !(position >= 1)) return;
    if (!now && Date.now() - lastSave < 10000) return;
    lastSave = Date.now();
    try {
        const e = core().call('podcastHeard', { entry: state.progress[t.id] ?? null, position, duration: isFinite(duration) ? duration : 0, now: Date.now() });
        if (e) set({ progress: trim({ ...state.progress, [t.id]: { ...e, t } }) });
    } catch (err) {
        console.error('podcast progress', err);
    }
};
export const setPlayed = (t: MusicTrack, played: boolean) => {
    if (!isPodcast(t)) return;
    try {
        const e = core().call('podcastSetPlayed', { played, durationMs: t.durationMs ?? 0, now: Date.now() });
        set({ progress: trim({ ...state.progress, [t.id]: { ...e, t } }) });
    } catch (err) {
        console.error('podcast progress', err);
    }
};
export const inProgress = (s: State): MusicTrack[] =>
    progressList(s.progress).inProgress.map((k) => s.progress[k]?.t).filter((t): t is MusicTrack => !!t);

// "Nov 28 · 42 min", then "· Played" or "· 12 min left".
export const episodeLine = (t: MusicTrack) => progressState(t)?.line ?? (t.album ?? '');

// ---- the directory and feeds

const tzOffset = () => -new Date().getTimezoneOffset();

const directory = async (args: Record<string, unknown>): Promise<any> => {
    const link = core().call('podcastUrls', { country: country(), ...args });
    const r = await fetch(`/api/music/podcasts/directory?url=${enc(link)}`, { headers });
    if (!r.ok) throw new Error('Couldn\'t reach the podcast directory');
    return r.json();
};

const lookup = async (ids: string[]): Promise<PodcastShow[]> => {
    if (ids.length === 0) return [];
    return core().call('podcastShows', { answer: await directory({ kind: 'lookup', ids }), ids });
};

export const searchPodcasts = async (q: string): Promise<PodcastShow[]> => {
    if (!q.trim()) return [];
    return core().call('podcastShows', { answer: await directory({ kind: 'search', q }) });
};

let topJob: Promise<PodcastShow[]> | null = null;
export const topPodcasts = (): Promise<PodcastShow[]> => {
    if (!topJob) {
        topJob = (async () => {
            // this country's chart, its older chart, then the same for the US
            const charts: { url: string }[] = core().call('podcastUrls', { kind: 'top', country: country() });
            for (const chart of charts) {
                try {
                    const r = await fetch(`/api/music/podcasts/directory?url=${enc(chart.url)}`, { headers });
                    if (!r.ok) continue;
                    const ids: string[] = core().call('podcastChartIds', { answer: await r.json() });
                    const shows = ids.length > 0 ? await lookup(ids) : [];
                    if (shows.length > 0) return shows;
                } catch (_e) { /* the next chart */ }
            }
            return [];
        })().catch(() => []);
        topJob.then((l) => { if (l.length === 0) topJob = null; });
    }
    return topJob;
};

// The bytes as base64, a piece at a time (a whole feed at once is too much for one call).
const base64 = (bytes: Uint8Array) => {
    let out = '';
    for (let i = 0; i < bytes.length; i += 0x6000) out += btoa(String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x6000))));
    return out;
};

type CoreEpisode = MusicTrack & { date: number, notes?: string | null };
const feeds = new Map<string, { at: number, feed: PodcastFeed }>();

export const loadFeed = async (given: PodcastShow, fresh = false): Promise<PodcastFeed> => {
    let feedURL = given.feedURL;
    if (!feedURL) {
        feedURL = (await lookup([given.id]))[0]?.feedURL ?? null;
        if (!feedURL) throw new Error('This show has no feed');
    }
    const kept = feeds.get(feedURL);
    if (!fresh && kept && Date.now() - kept.at < 3600 * 1000) return kept.feed;
    const r = await fetch(`/api/music/podcasts/feed?url=${enc(feedURL)}${fresh ? '&fresh=1' : ''}`, { headers });
    if (!r.ok) throw new Error('Couldn\'t load this show\'s episodes');
    const bytes = new Uint8Array(await r.arrayBuffer());
    const j: { show: PodcastShow, episodes: CoreEpisode[] } = core().call('podcastFeed', {
        base64: base64(bytes), show: { ...given, feedURL }, now: Date.now(), tzOffsetMinutes: tzOffset(),
    });
    const show: PodcastShow = { ...given, ...j.show, id: given.id, feedURL };
    const episodes: MusicTrack[] = j.episodes.map((e) => {
        dates.set(e.id, e.date);
        if (e.notes) notes.set(e.id, e.notes);
        return {
            id: e.id, title: e.title, artist: e.artist, album: e.album, durationMs: e.durationMs || null,
            artworkURL: e.artworkURL || null, streamURL: e.streamURL, addon: null,
        };
    });
    episodes.forEach((t) => shows.set(t.id, show));
    const feed = { show, episodes };
    feeds.set(feedURL, { at: Date.now(), feed });
    return feed;
};

// The newest episodes of the shows you follow (from the last 60 days, up to 3 a show), newest first.
export const newEpisodes = async (): Promise<MusicTrack[]> => {
    const lists = await Promise.all(state.follows.map((s) => loadFeed(s).then((f) => f.episodes.slice(0, 3), () => [] as MusicTrack[])));
    const byId = new Map<string, MusicTrack>();
    lists.forEach((l) => l.forEach((t) => byId.set(t.id, t)));
    try {
        const picked: { id: string }[] = core().call('podcastNewEpisodes', {
            feeds: lists.map((l) => l.map((t) => ({ id: t.id, date: dates.get(t.id) ?? 0 }))), now: Date.now(),
        });
        return picked.map((e) => byId.get(e.id)).filter((t): t is MusicTrack => !!t);
    } catch (e) {
        console.error('podcast new episodes', e);
        return [];
    }
};
