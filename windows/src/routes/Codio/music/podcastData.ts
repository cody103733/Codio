// Podcasts (DESIGN.md "Podcasts"): shows come from Apple's free podcast directory, episodes from each show's public RSS
// feed (Codio's server reads them: /api/music/podcasts/*). An episode is a MusicTrack whose id starts with "podcast:" and
// whose streamURL is the episode's audio, so the music player and the mini player take it as it is. No addon, no debrid.
// Followed shows and where you are in each episode stay on this PC.

import { useSyncExternalStore } from 'react';
import type { MusicTrack } from './types';
import { country } from './discovery';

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

// ---- progress

export const fraction = (t: MusicTrack): number | null => {
    const p = state.progress[t.id];
    if (!p) return null;
    if (p.done) return 1;
    const d = p.d > 0 ? p.d : (t.durationMs ?? 0) / 1000;
    return d > 0 ? Math.min(1, p.p / d) : 0;
};
export const isPlayed = (t: MusicTrack) => !!state.progress[t.id]?.done;
export const resumeAt = (t: MusicTrack): number => {
    const p = state.progress[t.id];
    if (!p || p.done) return 0;
    const d = (t.durationMs ?? 0) / 1000;
    return p.p > 15 && (d <= 0 || p.p < d - 20) ? Math.max(0, p.p - 3) : 0;
};

const trim = (all: Record<string, Progress>) => {
    const keys = Object.keys(all);
    if (keys.length <= 500) return all;
    keys.sort((a, b) => all[a].at - all[b].at);
    const out = { ...all };
    keys.slice(0, keys.length - 500).forEach((k) => { delete out[k]; });
    return out;
};

let lastSave = 0;
// Called while playing; written every 10 seconds (or now). Near the end counts as finished.
export const heard = (t: MusicTrack, position: number, duration: number, now = false) => {
    if (!isPodcast(t) || !(position >= 1)) return;
    if (!now && Date.now() - lastSave < 10000) return;
    lastSave = Date.now();
    const wasDone = !!state.progress[t.id]?.done;
    const done = duration > 60 && position >= duration - Math.min(45, duration * 0.05);
    set({ progress: trim({ ...state.progress, [t.id]: { p: position, d: duration, done: done || (wasDone && position < 15), at: Date.now(), t } }) });
};
export const setPlayed = (t: MusicTrack, played: boolean) => {
    if (!isPodcast(t)) return;
    set({ progress: trim({ ...state.progress, [t.id]: { p: 0, d: (t.durationMs ?? 0) / 1000, done: played, at: Date.now(), t } }) });
};
export const inProgress = (s: State): MusicTrack[] =>
    Object.keys(s.progress).map((k) => s.progress[k]).filter((p) => !p.done && p.p > 15 && p.t).sort((a, b) => b.at - a.at).slice(0, 20).map((p) => p.t);

// "Nov 28 · 42 min", then "· Played" or "· 12 min left".
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const label = (date: number, ms: number) => {
    const parts: string[] = [];
    if (date > 0) {
        const d = new Date(date);
        parts.push(`${MONTHS[d.getMonth()]} ${d.getDate()}${d.getFullYear() !== new Date().getFullYear() ? `, ${d.getFullYear()}` : ''}`);
    }
    const min = Math.round(ms / 60000);
    if (min > 0) parts.push(min >= 60 ? `${Math.floor(min / 60)} hr${min % 60 > 0 ? ` ${min % 60} min` : ''}` : `${min} min`);
    return parts.join(' · ');
};
export const episodeLine = (t: MusicTrack) => {
    let l = t.album ?? '';
    const f = fraction(t);
    if (isPlayed(t)) l += (l ? ' · ' : '') + 'Played';
    else if (f !== null && f > 0 && t.durationMs) l += (l ? ' · ' : '') + `${Math.max(1, Math.round((t.durationMs / 1000) * (1 - f) / 60))} min left`;
    return l;
};

// ---- the directory and feeds

export const searchPodcasts = async (q: string): Promise<PodcastShow[]> => {
    const r = await fetch(`/api/music/podcasts/search?cc=${country()}&q=${enc(q)}`, { headers });
    if (!r.ok) throw new Error('Couldn\'t reach the podcast directory');
    return r.json();
};

let topJob: Promise<PodcastShow[]> | null = null;
export const topPodcasts = (): Promise<PodcastShow[]> => {
    if (!topJob) {
        topJob = fetch(`/api/music/podcasts/top?cc=${country()}`, { headers }).then((r) => r.ok ? r.json() : []).catch(() => []);
        topJob.then((l) => { if (l.length === 0) topJob = null; });
    }
    return topJob;
};

type RawEpisode = { id: string, title: string, date: number, durationMs: number, audioURL: string, artworkURL?: string | null, notes?: string | null };
const feeds = new Map<string, { at: number, feed: PodcastFeed }>();

export const loadFeed = async (given: PodcastShow, fresh = false): Promise<PodcastFeed> => {
    let feedURL = given.feedURL;
    if (!feedURL) {
        const r = await fetch(`/api/music/podcasts/lookup?id=${enc(given.id)}`, { headers });
        const l: PodcastShow[] = r.ok ? await r.json() : [];
        feedURL = l[0]?.feedURL ?? null;
        if (!feedURL) throw new Error('This show has no feed');
    }
    const kept = feeds.get(feedURL);
    if (!fresh && kept && Date.now() - kept.at < 3600 * 1000) return kept.feed;
    const r = await fetch(`/api/music/podcasts/feed?id=${enc(given.id)}&url=${enc(feedURL)}${fresh ? '&fresh=1' : ''}`, { headers });
    if (!r.ok) throw new Error('Couldn\'t load this show\'s episodes');
    const j: { show: PodcastShow, episodes: RawEpisode[] } = await r.json();
    const show: PodcastShow = { ...given, ...j.show, id: given.id, feedURL, title: j.show.title || given.title, author: j.show.author || given.author, artworkURL: given.artworkURL || j.show.artworkURL };
    const episodes: MusicTrack[] = j.episodes.map((e) => {
        dates.set(e.id, e.date);
        if (e.notes) notes.set(e.id, e.notes);
        return {
            id: e.id, title: e.title, artist: show.title, album: label(e.date, e.durationMs), durationMs: e.durationMs || null,
            artworkURL: e.artworkURL || show.artworkURL || null, streamURL: e.audioURL, addon: null,
        };
    });
    episodes.forEach((t) => shows.set(t.id, show));
    const feed = { show, episodes };
    feeds.set(feedURL, { at: Date.now(), feed });
    return feed;
};

// The newest episodes of the shows you follow (from the last 60 days, up to 3 a show), newest first.
export const newEpisodes = async (): Promise<MusicTrack[]> => {
    const since = Date.now() - 60 * 24 * 3600 * 1000;
    const lists = await Promise.all(state.follows.map((s) => loadFeed(s).then((f) => f.episodes.slice(0, 3).filter((t) => (dates.get(t.id) ?? 0) >= since), () => [] as MusicTrack[])));
    const all: MusicTrack[] = [];
    lists.forEach((l) => l.forEach((t) => all.push(t)));
    all.sort((a, b) => (dates.get(b.id) ?? 0) - (dates.get(a.id) ?? 0));
    return all.slice(0, 40);
};
