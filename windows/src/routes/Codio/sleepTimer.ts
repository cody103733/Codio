// Sleep timer (chosen in the video player and in the music mini player): stop after 15, 30, 45, 60 or 90 minutes, or
// at the end of what's playing now. One timer for the whole app; videos, songs and podcasts all stop when it runs
// out. The rules (choices, labels, when to stop) are Codio's shared core (core/src/sleep.rs), the same on every app;
// this file keeps the state and the alarm.

import { useEffect, useState, useSyncExternalStore } from 'react';
import { codioCore } from 'stremio/common/AutoPlay/core';

// What "at the end" waits for: the episode or movie playing, or the song or podcast episode playing.
export type SleepKind = 'video' | 'music';

type View = { state: { endsAt: number, endOf: SleepKind | null }, on: boolean, stop: boolean, due: number | null, label: string, chosen: number, minutesLeft: number, waitsFor: SleepKind | null, choices: string[] };

let state: View['state'] = { endsAt: 0, endOf: null };
let ring: ReturnType<typeof setTimeout> | null = null;
let version = 0;
const listeners = new Set<() => void>();
const sleepers = new Set<() => void>();

const OFF: View = { state: { endsAt: 0, endOf: null }, on: false, stop: false, due: null, label: 'Sleep timer', chosen: 0, minutesLeft: 0, waitsFor: null, choices: ['Off'] };

// Asks the core (and keeps the new state). Without the core the timer stays off.
const ask = (op: string, extra: Record<string, unknown> = {}): View => {
    const core = codioCore();
    if (!core) return OFF;
    try {
        const v: View = core.call('sleepTimer', { op, state, now: Date.now(), ...extra });
        state = v.state;
        return v;
    } catch (e) {
        console.error('Sleep timer', e);
        return OFF;
    }
};

const changed = () => {
    version++;
    listeners.forEach((l) => l());
};

const clearRing = () => {
    if (ring !== null) clearTimeout(ring);
    ring = null;
};

// Checked at least once a minute, so a PC that slept in between still stops on time when it wakes.
const arm = (due: number | null) => {
    clearRing();
    if (due !== null) ring = setTimeout(check, Math.min(Math.max(due, 0), 60000));
};

const check = () => {
    ring = null;
    const v = ask('tick');
    if (!v.stop) {
        arm(v.due);
        return;
    }
    changed();
    sleepers.forEach((s) => { try { s(); } catch (e) { console.error('Sleep timer', e); } });
};

// What stops when the time is up: the video player and the music player each add theirs.
export const onSleep = (stop: () => void) => {
    sleepers.add(stop);
    return () => { sleepers.delete(stop); };
};

export const off = () => {
    arm(ask('off').due);
    changed();
};

export const isOn = () => state.endsAt > 0 || state.endOf !== null;
export const waitsForEndOf = (kind: SleepKind) => state.endOf === kind;

// Minutes left, rounded up (0 when no time is set).
export const minutesLeft = () => ask('look').minutesLeft;

// What just played reached its end and the next would start by itself: true means stop here instead (the timer was
// set to the end of it, and is now spent).
export const stopsAtEndOf = (kind: SleepKind) => {
    if (state.endOf !== kind) return false;
    const v = ask('ended', { kind });
    if (v.stop) changed();
    return v.stop;
};

// The video player closed: "end of this episode" doesn't carry over to whatever plays later.
export const videoClosed = () => {
    if (state.endOf === 'video') {
        ask('videoClosed');
        changed();
    }
};

// The button: "Sleep timer", "Sleep · 23 min", "Sleep · end of episode".
export const sleepLabel = (endWord: string) => ask('look', { endWord }).label;

// The choices, in order: Off, the minutes, then the end of what's playing.
export const sleepChoices = (endWord: string) => ask('look', { endWord }).choices;

// Which of sleepChoices() is picked now (-1 = some minutes are running).
export const chosen = () => ask('look').chosen;

export const pick = (i: number, kind: SleepKind) => {
    arm(ask('pick', { i, kind }).due);
    changed();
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
        if (state.endsAt === 0) return;
        const t = setInterval(() => setTick((n) => n + 1), 20000);
        return () => clearInterval(t);
    }, [v]);
    return v;
};
