// Sleep timer (chosen in the video player and in the music mini player): stop after 15, 30, 45, 60 or 90 minutes, or
// at the end of what's playing now. One timer for the whole app; videos, songs and podcasts all stop when it runs
// out. Same rule on every Codio app (DESIGN.md "Sleep timer").

import { useEffect, useState, useSyncExternalStore } from 'react';

export const MINUTES = [15, 30, 45, 60, 90];
// What "at the end" waits for: the episode or movie playing, or the song or podcast episode playing.
export type SleepKind = 'video' | 'music';

let endsAt = 0;
let endOf: SleepKind | null = null;
let ring: ReturnType<typeof setTimeout> | null = null;
let version = 0;
const listeners = new Set<() => void>();
const sleepers = new Set<() => void>();

const changed = () => {
    version++;
    listeners.forEach((l) => l());
};

const clearRing = () => {
    if (ring !== null) clearTimeout(ring);
    ring = null;
};

const check = () => {
    ring = null;
    if (endsAt === 0) return;
    const left = endsAt - Date.now();
    if (left > 500) {
        ring = setTimeout(check, Math.min(left, 60000));
        return;
    }
    endsAt = 0;
    changed();
    sleepers.forEach((s) => { try { s(); } catch (e) { console.error('Sleep timer', e); } });
};

// What stops when the time is up: the video player and the music player each add theirs.
export const onSleep = (stop: () => void) => {
    sleepers.add(stop);
    return () => { sleepers.delete(stop); };
};

export const setMinutes = (minutes: number) => {
    clearRing();
    endOf = null;
    endsAt = Date.now() + minutes * 60000;
    // Checked at least once a minute, so a PC that slept in between still stops on time when it wakes.
    ring = setTimeout(check, Math.min(minutes * 60000, 60000));
    changed();
};

export const setEndOf = (kind: SleepKind) => {
    clearRing();
    endsAt = 0;
    endOf = kind;
    changed();
};

export const off = () => {
    clearRing();
    endsAt = 0;
    endOf = null;
    changed();
};

export const isOn = () => endsAt > 0 || endOf !== null;
export const waitsForEndOf = (kind: SleepKind) => endOf === kind;

// Minutes left, rounded up (0 when no time is set).
export const minutesLeft = () => endsAt > 0 ? Math.max(1, Math.ceil((endsAt - Date.now()) / 60000)) : 0;

// What just played reached its end and the next would start by itself: true means stop here instead (the timer was
// set to the end of it, and is now spent).
export const stopsAtEndOf = (kind: SleepKind) => {
    if (endOf !== kind) return false;
    endOf = null;
    changed();
    return true;
};

// The video player closed: "end of this episode" doesn't carry over to whatever plays later.
export const videoClosed = () => {
    if (endOf === 'video') {
        endOf = null;
        changed();
    }
};

// The button: "Sleep timer", "Sleep · 23 min", "Sleep · end of episode".
export const sleepLabel = (endWord: string) => {
    if (endsAt > 0) return `Sleep · ${minutesLeft()} min`;
    if (endOf !== null) return `Sleep · end of ${endWord}`;
    return 'Sleep timer';
};

// The choices, in order: Off, the minutes, then the end of what's playing.
export const sleepChoices = (endWord: string) => ['Off', ...MINUTES.map((m) => `${m} minutes`), `End of this ${endWord}`];

// Which of sleepChoices() is picked now (-1 = some minutes are running).
export const chosen = () => endOf !== null ? MINUTES.length + 1 : endsAt > 0 ? -1 : 0;

export const pick = (i: number, kind: SleepKind) => {
    if (i <= 0) off();
    else if (i <= MINUTES.length) setMinutes(MINUTES[i - 1]);
    else setEndOf(kind);
};

const subscribe = (l: () => void) => {
    listeners.add(l);
    return () => { listeners.delete(l); };
};

// Re-renders when the timer changes, and every 20 s while minutes count down.
export const useSleepTimer = () => {
    const v = useSyncExternalStore(subscribe, () => version);
    const [, setTick] = useState(0);
    useEffect(() => {
        if (endsAt === 0) return;
        const t = setInterval(() => setTick((n) => n + 1), 20000);
        return () => clearInterval(t);
    }, [v]);
    return v;
};
