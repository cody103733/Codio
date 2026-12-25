// Your star ratings (half to five stars), kept per profile and sent to your other devices with the sync passcode
// (vault.ts). They steer For You. What the stars mean, how the control moves and when to ask "How was it?" are Codio's
// shared core (core/src/rating.rs), the same on every app; this file keeps the list. Rating.tsx draws the control.

import { useSyncExternalStore } from 'react';
import { codioCore } from 'codio/autoplay/core';
import { profileId } from './stats';

export type Look = { stars: number, fills: number[], label: string, word: string, button: string };
export type Rateable = { id: string, type: string, name: string };

const NO_LOOK: Look = { stars: 0, fills: [0, 0, 0, 0, 0], label: '', word: '', button: 'Rate' };
const storeKey = () => `codioRatings|${profileId()}`;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

const core = (fn: string, args: object): any => {
    try {
        return codioCore()?.call(fn, args) ?? null;
    } catch (e) {
        console.error('core', fn, e);
        return null;
    }
};

// The whole list, as the core reads it.
export const allRatings = (): Record<string, any> => {
    try { return JSON.parse(localStorage.getItem(storeKey()) ?? '{}') ?? {}; } catch (_e) { return {}; }
};

export const keepRatings = (all: Record<string, any>) => {
    try { localStorage.setItem(storeKey(), JSON.stringify(all)); } catch (e) { console.error('ratings', e); }
    changed();
};

const starsOf = (id: string): number => Number(allRatings()[id]?.stars) || 0;
export const useStars = (id: string): number => useSyncExternalStore(subscribe, () => starsOf(id));

export const look = (stars: number): Look => core('ratingView', { stars }) ?? NO_LOOK;
// The control opens on the title's rating, or in the middle.
export const openAt = (stars: number): Look => core('ratingControl', { stars }) ?? NO_LOOK;
// Half a star down (-1) or up (1).
export const step = (stars: number, by: number): Look => core('ratingControl', { stars, step: by }) ?? NO_LOOK;
// The pointer this far along the stars, 0 to 1.
export const at = (x: number): Look => core('ratingControl', { at: x }) ?? NO_LOOK;

// Saves a rating (0 takes it back) and returns the words to show.
export const saveRating = (m: Rateable, stars: number): string => {
    const r = core('ratingSave', { all: allRatings(), id: m.id, type: m.type, name: m.name, stars, now: Date.now() });
    if (!r) return 'Couldn\'t save the rating';
    keepRatings(r.all);
    return r.toast;
};

// ---- The open card: from a title's page, or by itself after a movie or a show's last episode.

export type Card = Rateable & { asked: boolean };
let card: Card | null = null;
export const openRating = (c: Card | null) => { card = c; changed(); };
export const useRatingCard = (): Card | null => useSyncExternalStore(subscribe, () => card);

// The player closed after `part` (0 to 1) of the video.
export const askAfter = (m: Rateable, part: number, hasNext: boolean) => {
    const all = core('ratingAsk', { all: allRatings(), id: m.id, type: m.type, name: m.name, part, hasNext, now: Date.now() });
    if (!all) return;
    keepRatings(all);
    openRating({ id: m.id, type: m.type, name: m.name, asked: true });
};
