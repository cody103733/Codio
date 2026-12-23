// The Daily mix: 50 to 100 songs made for you, new every day and steady within the day.
//
// It blends four sources:
//   1. Your ListenBrainz "Daily Jams" (when you're signed in and ListenBrainz has made one for you).
//   2. Songs from the artists you play and heart (a few each, a different few every day), and songs you hearted.
//   3. Songs from artists like those (ListenBrainz similar artists, two or three each).
//   4. A handful from your ListenBrainz "Weekly Exploration".
// No song twice (the same title by the same artist counts as the same song), at most two per artist (three when the mix
// would be short otherwise), nothing you marked Not interested. Songs found later in the day (new listens, a fresh Daily
// Jams) are added at the end, so the mix you're in the middle of doesn't reshuffle.
//
// The rules are in Codio's shared core (core/src/dailymix.rs), the same on every app; this file fetches and keeps.

import type { MusicArtist, MusicTrack } from './types';
import { getTopTracks } from './musicbrainz';
import { type Seed, type Taste } from './taste';
import { codioCore } from 'stremio/common/AutoPlay/core';

const enc = encodeURIComponent;
const STORE = 'codioDailyMix';

export const today = () => {
    const d = new Date();
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
};

const lb = async (path: string): Promise<any> => {
    try {
        const response = await fetch(`/api/music/lb?p=${enc(path)}`, { headers: { 'X-Codio': '1' } });
        return response.ok && response.status !== 204 ? await response.json() : null;
    } catch (_e) {
        return null;
    }
};

// The newest Daily Jams and Weekly Exploration ListenBrainz made for this user (they're public). Empty when there are none.
export const madeForYou = async (user: string): Promise<{ jams: MusicTrack[], explore: MusicTrack[] }> => {
    const core = codioCore();
    const list = await lb(`/1/user/${enc(user)}/playlists/createdfor?count=25`);
    if (!core || !list) return { jams: [], explore: [] };
    const ids = core.call('dailyMixMadeForYou', list);
    const tracks = async (id: string | null): Promise<MusicTrack[]> => {
        if (!id) return [];
        const j = await lb(`/1/playlist/${id}`);
        return j ? core.call('dailyMixPlaylist', j) : [];
    };
    const [jams, explore] = await Promise.all([tracks(ids.jams), tracks(ids.explore)]);
    return { jams, explore };
};

export const norm = (s: string) => s.toLowerCase().replace(/\s*[([].*?[)\]]\s*/g, ' ').replace(/\s+-\s+.*$/, '').replace(/[^a-z0-9\u00c0-\uffff]+/g, ' ').trim();
// Today's mix as it was last built, shown right away while the new one is put together.
export const savedMix = (): MusicTrack[] => {
    try {
        const saved = JSON.parse(window.localStorage.getItem(STORE) ?? 'null');
        return saved && saved.day === today() && Array.isArray(saved.tracks) ? saved.tracks : [];
    } catch (_e) {
        return [];
    }
};

export const buildDailyMix = async (seeds: Seed[], similar: MusicArtist[], taste: Taste, user: string | null): Promise<MusicTrack[]> => {
    const core = codioCore();
    if (!core) return savedMix();
    const day = today();
    const mine = seeds.slice(0, 8);
    // Artists like yours: the closest ones always, the rest a different set each day.
    const like: MusicArtist[] = core.call('dailyMixLikeArtists', { similar, day });
    const [lists, likeLists, made] = await Promise.all([
        Promise.all(mine.map((s) => getTopTracks(s.id, s.name).catch(() => []))),
        Promise.all(like.map((a) => getTopTracks(a.id, a.name).catch(() => []))),
        user ? madeForYou(user).catch(() => ({ jams: [], explore: [] })) : Promise.resolve({ jams: [], explore: [] }),
    ]);
    const merged: MusicTrack[] = core.call('dailyMix', {
        day,
        own: mine.map((s, i) => ({ id: s.id, tracks: lists[i] })),
        like: like.map((a, i) => ({ id: a.id, tracks: likeLists[i] })),
        liked: taste.likedTracks,
        jams: made.jams,
        explore: made.explore,
        saved: savedMix(),
        hidden: { tracks: Object.keys(taste.hiddenTracks), artists: Object.keys(taste.hiddenArtists) },
    });
    try { window.localStorage.setItem(STORE, JSON.stringify({ day, tracks: merged })); } catch (_e) { /* storage full */ }
    return merged;
};
