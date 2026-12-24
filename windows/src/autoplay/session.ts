// Keeps the list of sources auto-play is working through, so the player can
// jump to the next one. Stored in sessionStorage so it survives route changes
// (and a reload) but not an app restart.

import { Candidate } from './quality';

export type AutoPlayQueue = {
    key: string,
    candidates: Candidate[],
    index: number,
    createdAt: number,
};

const QUEUE_KEY = 'autoPlayQueue';
const HANDLED_KEY = 'autoPlayHandled';
// After auto-play ran for a video, coming back to its source list will not
// trigger it again for this long (you probably came back on purpose).
const HANDLED_TTL_MS = 30 * 60 * 1000;

const read = <T>(key: string): T | null => {
    try {
        const raw = window.sessionStorage.getItem(key);
        return raw ? JSON.parse(raw) as T : null;
    } catch (_e) {
        return null;
    }
};

const write = (key: string, value: unknown) => {
    try {
        window.sessionStorage.setItem(key, JSON.stringify(value));
    } catch (_e) {
        // ignore
    }
};

export const getQueue = (): AutoPlayQueue | null => read<AutoPlayQueue>(QUEUE_KEY);

export const startQueue = (key: string, candidates: Candidate[]): AutoPlayQueue => {
    const queue: AutoPlayQueue = { key, candidates, index: 0, createdAt: Date.now() };
    write(QUEUE_KEY, queue);
    markHandled(key);
    return queue;
};

export const setQueueIndex = (index: number) => {
    const queue = getQueue();
    if (queue) write(QUEUE_KEY, { ...queue, index });
};

export const clearQueue = () => {
    try {
        window.sessionStorage.removeItem(QUEUE_KEY);
    } catch (_e) {
        // ignore
    }
};

export const markHandled = (key: string) => {
    const handled = read<Record<string, number>>(HANDLED_KEY) ?? {};
    const now = Date.now();
    for (const k of Object.keys(handled)) {
        if (now - handled[k] > HANDLED_TTL_MS) delete handled[k];
    }
    handled[key] = now;
    write(HANDLED_KEY, handled);
};

export const wasHandled = (key: string): boolean => {
    const handled = read<Record<string, number>>(HANDLED_KEY) ?? {};
    return typeof handled[key] === 'number' && Date.now() - handled[key] <= HANDLED_TTL_MS;
};

// Sources that didn't play, for the video the queue is for: switching never goes back to them.
const bad = { key: '', links: new Set<string>() };

export const markBad = (link: string) => {
    const key = getQueue()?.key ?? '';
    if (bad.key !== key) {
        bad.key = key;
        bad.links.clear();
    }
    bad.links.add(link);
};

export const badLinks = (): string[] => bad.key === (getQueue()?.key ?? '') ? Array.from(bad.links) : [];

// What the internet managed the last time it was too slow for a source (Mbit/s, 0 = no such trouble), for an hour.
const CAP_TTL_MS = 60 * 60 * 1000;
let cap = { mbps: 0, at: 0 };

export const setCap = (mbps: number) => {
    cap = { mbps, at: Date.now() };
};

export const getCap = (): number => Date.now() - cap.at < CAP_TTL_MS ? cap.mbps : 0;

// The settings to rank by: after a slow spell, files above what the internet managed are tried last.
export const withCap = <T extends { maxBitrateMbps: number, switchBetter: boolean }>(settings: T): T => {
    const mbps = getCap();
    return mbps > 0 && settings.switchBetter && (settings.maxBitrateMbps <= 0 || mbps < settings.maxBitrateMbps) ? { ...settings, maxBitrateMbps: mbps } : settings;
};

const safeDecode = (value: string) => {
    try {
        return decodeURIComponent(value);
    } catch (_e) {
        return value;
    }
};

// The `stream` route segment of a "#/player/<stream>/..." deep link.
export const streamSegmentOf = (link: string): string | null => {
    const match = /^#?\/player\/([^/?]+)/.exec(link);
    return match ? safeDecode(match[1]) : null;
};

// Finds which queued source the player is currently showing.
export const findCandidateIndex = (queue: AutoPlayQueue, streamParam: string | undefined): number => {
    if (typeof streamParam !== 'string') return -1;
    const current = safeDecode(streamParam);
    return queue.candidates.findIndex((candidate) => {
        const segment = streamSegmentOf(candidate.link);
        return segment === streamParam || segment === current;
    });
};

// "#/player/..." deep link -> router path.
export const toPath = (link: string): string => link.startsWith('#') ? link.slice(1) : link;
