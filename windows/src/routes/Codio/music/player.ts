// The music player: one audio element for the whole app, a queue, shuffle and repeat. It keeps playing while you move
// around Codio (the mini player in App shows it), and pauses by itself when a video starts.

import { useSyncExternalStore } from 'react';
import type { MusicTrack } from './types';
import { loadAddons, onNotice } from './addons';
import { findAudio } from './match';
import { getRecordingIsrc } from './musicbrainz';
import { recordPlay } from './taste';
import { artistStation, nextSongs, songStation, type Station } from './station';
import { recordListen } from '../stats';
import { listened, playingNow } from './listenbrainz';
import { heard as podcastHeard, isPodcast, resumeAt, setPlayed } from './podcastData';
import { onSleep, stopsAtEndOf } from '../sleepTimer';

export type Repeat = 'off' | 'all' | 'one';

export type PlayerState = {
    queue: MusicTrack[],
    index: number,
    playing: boolean,
    loading: boolean,
    // Set while an addon says the song is still being prepared (e.g. "Preparing song on TorBox…").
    preparing: string | null,
    position: number,
    duration: number,
    shuffle: boolean,
    repeat: Repeat,
    message: string | null,
    quality: string | null,
    source: string | null,
    volume: number,
};

const RECENT_KEY = 'codioMusicRecent';
const VOLUME_KEY = 'codioMusicVolume';
const savedVolume = (): number => {
    try {
        const v = parseFloat(window.localStorage.getItem(VOLUME_KEY) ?? '');
        return isFinite(v) ? Math.min(1, Math.max(0, v)) : 1;
    } catch (_e) {
        return 1;
    }
};

let state: PlayerState = {
    queue: [], index: -1, playing: false, loading: false, preparing: null, position: 0, duration: 0,
    shuffle: false, repeat: 'off', message: null, quality: null, source: null, volume: savedVolume(),
};
const listeners = new Set<() => void>();
const set = (patch: Partial<PlayerState>) => {
    state = { ...state, ...patch };
    listeners.forEach((l) => l());
};

let audio: HTMLAudioElement | null = null;
let token = 0;
let messageTimer: ReturnType<typeof setTimeout> | null = null;

const say = (text: string | null) => {
    if (messageTimer) clearTimeout(messageTimer);
    set({ message: text });
    if (text) messageTimer = setTimeout(() => set({ message: null }), 6000);
};

const current = () => state.queue[state.index] ?? null;

// How long the current song has really been heard (seeking doesn't count), so it is sent to ListenBrainz (when signed in)
// once it counts as listened to: half of it, or four minutes.
let heard = 0;
let lastPosition = 0;
let listenSent = false;
let startedAt = 0;
const startListening = (t: MusicTrack) => {
    heard = 0;
    lastPosition = 0;
    listenSent = false;
    startedAt = Date.now();
    if (!isPodcast(t)) playingNow(t);
};
const countListening = (position: number) => {
    if (position > 1) unheard = 0;
    const cur = current();
    if (isPodcast(cur)) {
        // a podcast keeps its place instead (and is never sent to ListenBrainz)
        if (!state.loading) podcastHeard(cur as MusicTrack, position, state.duration);
        return;
    }
    const step = position - lastPosition;
    lastPosition = position;
    if (step > 0 && step < 2) heard += step;
    const t = current();
    if (listenSent || !t || state.loading) return;
    const length = state.duration > 0 ? state.duration : 480;
    if (length < 30 || heard < Math.min(240, length / 2)) return;
    listenSent = true;
    listened(t, startedAt);
};

const ensureAudio = () => {
    if (audio) return audio;
    audio = new Audio();
    audio.preload = 'auto';
    audio.volume = state.volume;
    audio.addEventListener('timeupdate', () => {
        set({ position: audio!.currentTime, duration: isFinite(audio!.duration) ? audio!.duration : state.duration });
        countListening(audio!.currentTime);
    });
    audio.addEventListener('durationchange', () => set({ duration: isFinite(audio!.duration) ? audio!.duration : 0 }));
    audio.addEventListener('play', () => set({ playing: true }));
    audio.addEventListener('pause', () => set({ playing: false }));
    audio.addEventListener('ended', () => {
        const t = current();
        if (isPodcast(t)) setPlayed(t as MusicTrack, true);
        advance(true);
    });
    audio.addEventListener('error', () => {
        if (!audio!.src) return;
        const t = current();
        say(`Couldn't play ${t ? `“${t.title}”` : 'this track'}`);
        advance(true);
    });
    onNotice((text) => say(text));
    setupMediaSession();
    return audio;
};

const setupMediaSession = () => {
    const ms = (navigator as any).mediaSession;
    if (!ms) return;
    const handlers: [string, () => void][] = [
        ['play', () => resume()], ['pause', () => pause()], ['previoustrack', () => previous()], ['nexttrack', () => next()],
    ];
    handlers.forEach(([name, fn]) => { try { ms.setActionHandler(name, fn); } catch (_e) { /* not supported */ } });
};

const publishToSystem = (t: MusicTrack) => {
    const ms = (navigator as any).mediaSession;
    if (!ms || typeof (window as any).MediaMetadata !== 'function') return;
    ms.metadata = new (window as any).MediaMetadata({ title: t.title, artist: t.artist, album: t.album ?? '', artwork: t.artworkURL ? [{ src: t.artworkURL, sizes: '250x250' }] : [] });
};

const remember = (t: MusicTrack) => {
    try {
        const list: MusicTrack[] = JSON.parse(window.localStorage.getItem(RECENT_KEY) ?? '[]');
        const kept = [t, ...(Array.isArray(list) ? list : []).filter((x) => !(x.id === t.id && x.addon === t.addon))].slice(0, 20);
        window.localStorage.setItem(RECENT_KEY, JSON.stringify(kept));
    } catch (_e) { /* storage full or off */ }
};

export const recentTracks = (): MusicTrack[] => {
    try {
        const list = JSON.parse(window.localStorage.getItem(RECENT_KEY) ?? '[]');
        return Array.isArray(list) ? list : [];
    } catch (_e) {
        return [];
    }
};

// A song or an artist you picked goes on with music like it (station.ts): the queue is filled up before it runs out.
let station: Station | null = null;
let filling: Station | null = null;
// The queue ran out while more songs were still being looked for: the first one plays as soon as it's there.
let waiting = false;
// The songs the station added, so a song you add yourself goes before them.
const added = new Set<MusicTrack>();
// Songs started since one was really heard. When nothing plays (addon down), the station stops adding more.
let unheard = 0;
const GIVE_UP = 8;

const setStation = (next: Station | null) => {
    station = next;
    waiting = false;
    unheard = 0;
    added.clear();
};

const fill = async () => {
    const s = station;
    if (!s || filling === s) return;
    filling = s;
    const found: MusicTrack[] = await nextSongs(s, state.queue).catch(() => []);
    if (filling === s) filling = null;
    if (station !== s) return;
    // Copies, so they are told apart from the same song added by hand.
    const more = (found.length > 0 ? found : s.rest).map((t) => ({ ...t }));
    s.rest = [];
    more.forEach((t) => added.add(t));
    if (more.length > 0) set({ queue: [...state.queue, ...more] });
    if (!waiting) {
        if (found.length > 0) keepFilled();
        return;
    }
    waiting = false;
    if (state.index < state.queue.length - 1) void load(state.index + 1);
    else set({ loading: false, preparing: null, playing: false, position: 0 });
};

// Songs left after this one: with only a few, the station finds more.
const keepFilled = () => {
    if (station && state.repeat !== 'all' && unheard < GIVE_UP && state.queue.length - state.index <= 5) void fill();
};

// Loads and starts the track at index in the queue.
const load = async (index: number) => {
    const t = state.queue[index];
    if (!t) return;
    const a = ensureAudio();
    const mine = ++token;
    waiting = false;
    unheard++;
    a.pause();
    set({ index, loading: true, preparing: null, position: 0, duration: t.durationMs ? t.durationMs / 1000 : 0, quality: null, source: null });
    publishToSystem(t);
    keepFilled();
    // A podcast episode plays straight from the show's own link, where you left off.
    if (isPodcast(t)) {
        if (!t.streamURL) {
            set({ loading: false, playing: false });
            say('This episode has no audio link');
            return;
        }
        a.src = t.streamURL;
        const from = resumeAt(t);
        if (from > 0) {
            const jump = () => { a.removeEventListener('loadedmetadata', jump); if (mine === token) a.currentTime = from; };
            a.addEventListener('loadedmetadata', jump);
        }
        set({ loading: false, preparing: null, quality: 'Podcast', source: null });
        try {
            await a.play();
        } catch (_e) {
            if (mine === token) say(`Couldn't play “${t.title}”`);
        }
        return;
    }
    const addons = loadAddons();
    if (addons.length === 0) {
        set({ loading: false, playing: false });
        say('No music addon installed yet. Add one in Music settings.');
        return;
    }
    const found = await findAudio(t, addons, t.mbid ? () => getRecordingIsrc(t.mbid as string) : undefined, {
        cancelled: () => mine !== token,
        onPreparing: (text) => { if (mine === token) set({ preparing: text }); },
    });
    if (mine !== token) return;
    if (!found) {
        set({ loading: false, preparing: null });
        say(`No source available for “${t.title}”`);
        // Move on so a queue doesn't stall on one missing song.
        if (state.index < state.queue.length - 1 || station) setTimeout(() => { if (mine === token) advance(true); }, 1500);
        return;
    }
    a.src = found.url;
    set({ loading: false, preparing: null, quality: found.quality ?? found.format, source: found.addon.manifest?.name ?? null });
    remember(t);
    recordPlay(t);
    recordListen(t);
    startListening(t);
    try {
        await a.play();
    } catch (_e) {
        if (mine === token) say(`Couldn't play “${t.title}”`);
    }
};

const advance = (auto: boolean) => {
    if (state.queue.length === 0) return;
    if (auto && stopsAtEndOf('music')) {
        // Sleep timer set to the end of this song: stop here.
        set({ playing: false, position: 0 });
        return;
    }
    if (auto && state.repeat === 'one') {
        if (audio) { audio.currentTime = 0; void audio.play(); }
        const t = current();
        if (t) startListening(t);
        return;
    }
    const last = state.index >= state.queue.length - 1;
    if (last) {
        if (state.repeat === 'all') {
            void load(0);
        } else if (station && (!auto || unheard < GIVE_UP)) {
            token++;
            audio?.pause();
            waiting = true;
            set({ loading: true, preparing: 'Finding similar songs…' });
            void fill();
        } else set({ playing: false, position: 0 });
        return;
    }
    void load(state.index + 1);
};

const shuffled = <T,>(list: T[]) => {
    const copy = list.slice();
    for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
};

// Plays these songs and stops at the end of them: albums, charts, mixes, downloads, podcasts.
export const playQueue = (tracks: MusicTrack[], start = 0, shuffleOn = state.shuffle) => begin(tracks, start, shuffleOn, null);

// Plays one song you picked from a list (search results, a chart, Recently played), then songs like it.
export const playSong = (list: MusicTrack[], index: number) => {
    const song = list[index];
    if (!song) return;
    if (isPodcast(song) || loadAddons().length === 0) { playQueue(list, index); return; }
    begin([song], 0, state.shuffle, songStation(song, list.slice(index + 1)));
};

// Plays an artist: 'play' = their top songs in order, 'pick' = the song at index first, 'shuffle' = any of them first.
// More of their songs follow (not just the ones shown), then music like theirs. id = their MusicBrainz id, when known.
export const playArtist = (id: string | null, name: string, top: MusicTrack[], how: 'play' | 'pick' | 'shuffle', index = 0) => {
    if (top.length === 0) return;
    const at = how === 'shuffle' ? Math.floor(Math.random() * top.length) : index;
    begin(how === 'play' ? top : [top[at]], 0, how === 'shuffle', artistStation(id, name, top, how !== 'play'));
};

const begin = (tracks: MusicTrack[], start: number, shuffleOn: boolean, from: Station | null) => {
    if (tracks.length === 0) return;
    setStation(from);
    let queue = tracks.slice();
    let index = Math.max(0, Math.min(start, queue.length - 1));
    if (shuffleOn) {
        const first = queue[index];
        queue = [first, ...shuffled(queue.filter((_, i) => i !== index))];
        index = 0;
    }
    set({ queue, index: -1, shuffle: shuffleOn });
    void load(index);
    if (from) void fill();
};

export const playNext = (track: MusicTrack) => {
    if (state.queue.length === 0) { playQueue([track]); return; }
    const queue = state.queue.slice();
    queue.splice(state.index + 1, 0, track);
    set({ queue });
};

export const addToQueue = (track: MusicTrack) => {
    if (state.queue.length === 0) { playQueue([track]); return; }
    // Before the songs the station added, after the ones you added earlier.
    const at = state.queue.findIndex((t, i) => i > state.index && added.has(t));
    const queue = state.queue.slice();
    queue.splice(at < 0 ? queue.length : at, 0, track);
    set({ queue });
};

export const playIndex = (index: number) => void load(index);
export const next = () => advance(false);
export const previous = () => {
    if (!audio) return;
    if (audio.currentTime > 4 || state.index <= 0) { audio.currentTime = 0; return; }
    void load(state.index - 1);
};
export const pause = () => {
    audio?.pause();
    const t = current();
    if (audio && isPodcast(t) && !state.loading) podcastHeard(t as MusicTrack, audio.currentTime, state.duration, true);
};
export const resume = () => { if (audio && audio.src) void audio.play(); };
export const toggle = () => { if (state.playing) pause(); else resume(); };
export const seek = (seconds: number) => { if (audio) audio.currentTime = Math.max(0, seconds); };
export const toggleShuffle = () => {
    if (!state.shuffle && state.queue.length > 2) {
        const rest = shuffled(state.queue.slice(state.index + 1));
        set({ shuffle: true, queue: [...state.queue.slice(0, state.index + 1), ...rest] });
    } else {
        set({ shuffle: !state.shuffle });
    }
};
export const cycleRepeat = () => set({ repeat: state.repeat === 'off' ? 'all' : state.repeat === 'all' ? 'one' : 'off' });
export const removeFromQueue = (index: number) => {
    if (index === state.index) return;
    const queue = state.queue.filter((_, i) => i !== index);
    set({ queue, index: index < state.index ? state.index - 1 : state.index });
};
export const stop = () => {
    token++;
    setStation(null);
    if (audio) { audio.pause(); audio.removeAttribute('src'); audio.load(); }
    set({ queue: [], index: -1, playing: false, loading: false, preparing: null, position: 0, duration: 0, quality: null, source: null });
};

const subscribe = (l: () => void) => {
    listeners.add(l);
    return () => { listeners.delete(l); };
};

// The sleep timer ran out: music pauses.
onSleep(() => { if (state.playing) pause(); });

export const usePlayer = (): PlayerState => useSyncExternalStore(subscribe, () => state);

// Only the playing song's id: pages that just mark the playing song use this, so they don't redraw 4 times a second
// while the position moves.
const currentId = () => state.queue[state.index]?.id ?? null;
export const useCurrentTrackId = (): string | null => useSyncExternalStore(subscribe, currentId);

// Volume 0 to 1, kept for next time. This is the music's own volume, on top of the computer's.
export const setVolume = (value: number) => {
    const volume = Math.min(1, Math.max(0, value));
    if (audio) audio.volume = volume;
    try { window.localStorage.setItem(VOLUME_KEY, String(volume)); } catch (_e) { /* ignore */ }
    set({ volume });
};
let volumeBeforeMute = 1;
export const toggleMute = () => {
    if (state.volume > 0) { volumeBeforeMute = state.volume; setVolume(0); } else setVolume(volumeBeforeMute || 1);
};
