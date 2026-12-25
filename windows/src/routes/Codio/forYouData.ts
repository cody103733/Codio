// For You and "More like this": picks made on this PC from everything you watched and rated (DESIGN.md "For You"). The
// picking is in Codio's shared core (core/src/foryou.rs), the same on every app; this file hands it the library and the
// ratings, and keeps the day's picks. Nothing leaves the PC.

import type { Meta } from './api';
import { profileId } from './stats';
import { allRatings } from './ratings';
import { savedLibrary } from 'codio/engine/saved';
import { codioCore } from 'codio/autoplay/core';

export type PickRow = { id: string, title: string, items: Meta[] };
export type ForYouResult = { day: string, mix: number, sig: string, rows: PickRow[] };

const storeKey = () => `codioForYou2|${profileId()}`;

export const today = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// What the core reads: the library, the ratings and the time.
const history = () => ({ items: savedLibrary(), ratings: allRatings(), now: Date.now() });

export const cached = (): ForYouResult | null => {
    try {
        const v = JSON.parse(localStorage.getItem(storeKey()) ?? 'null');
        return Array.isArray(v?.rows) ? v as ForYouResult : null;
    } catch (_e) {
        return null;
    }
};

// Whether the saved picks are out of date: a new day, or something new watched or rated.
export const needsBuild = (): boolean => {
    const c = cached();
    if (!c || c.day !== today()) return true;
    try {
        return c.sig !== codioCore()?.call('forYouSeeds', history()).signature;
    } catch (_e) {
        return true;
    }
};

// Fields the pages expect that the core leaves out.
export const toMeta = (p: any): Meta => ({
    logo: null, runtime: null, cast: [], videos: [], genres: [], releaseInfo: null, imdbRating: null, description: null, ...p,
});
const toRows = (rows: any[]): PickRow[] => rows.map((r) => ({ id: r.id, title: r.title, items: r.items.map(toMeta) }));

// New picks, or what the page says instead. `fresh` = other picks than today's so far.
export const build = (fresh: boolean): { result: ForYouResult | null, message: string | null } => {
    const day = today();
    const old = cached();
    const mix = (old?.day === day ? old.mix || 0 : 0) + (fresh ? 1 : 0);
    try {
        const r = codioCore()?.call('forYou', { ...history(), day: mix > 0 ? `${day}#${mix}` : day });
        if (!r) return { result: null, message: 'Couldn\'t make your picks.' };
        if (r.rows.length === 0) return { result: null, message: r.message };
        const result = { day, mix, sig: r.signature, rows: toRows(r.rows) };
        try { localStorage.setItem(storeKey(), JSON.stringify(result)); } catch (_e) { /* storage full */ }
        return { result, message: null };
    } catch (e) {
        console.error('core forYou', e);
        return { result: null, message: 'Couldn\'t make your picks.' };
    }
};

// The "More like this" row for a title's page; empty when there is nothing.
export const moreLikeThis = (id: string): PickRow[] => {
    try {
        return toRows(codioCore()?.call('moreLikeThis', { ...history(), imdb: id })?.rows ?? []);
    } catch (e) {
        console.error('core moreLikeThis', e);
        return [];
    }
};
