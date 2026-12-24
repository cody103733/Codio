// Source ranking for auto-play. The rules live in Codio's shared core (core/src/rank.rs), used by every app.

import type { AutoPlaySettings, Quality } from './settings';
import type { Want } from './episode';
import { codioCore } from './core';

export type StreamLike = {
    name?: string | null,
    description?: string | null,
    title?: string | null,
    behaviorHints?: { filename?: string | null, bingeGroup?: string | null } | null,
    deepLinks?: { player?: string | null } | null,
    addonName?: string,
    url?: string | null,
};

export type Candidate = {
    link: string,
    label: string,
    quality: Quality | null,
    cached: boolean,
    // Estimated average bitrate in Mbit/s (from the size in the source's text and the runtime), if known.
    mbps?: number | null,
};

export type RankOptions = {
    runtime?: string | null,
    // The viewer's audio language (profile setting, e.g. "eng"): sources only in another language go last.
    audioLanguage?: string | null,
    // The episode the sources were found for: files of another episode are left out, another show's go last.
    want?: Want | null,
};

const kept = new WeakMap<StreamLike[], { key: string, best: StreamLike[] }>();

// Returns the ordered list of sources auto-play should try (only http(s) sources: Codio plays no torrents), from each
// addon's list. The core says which sources of a list are worth keeping, so when the next addon answers only those are
// ranked again, not the whole list.
export const rankStreams = (lists: StreamLike[][], settings: AutoPlaySettings, options: RankOptions = {}): Candidate[] => {
    const core = codioCore();
    if (!core) {
        console.error('Codio core is not loaded: no sources ranked');
        return [];
    }
    const key = JSON.stringify([settings, options]);
    const sent = lists.map((list) => {
        const before = kept.get(list);
        return before && before.key === key ? before.best : list;
    });
    try {
        const { ranked, keep } = core.rankLists(sent, settings, {
            runtime: options.runtime ?? null,
            audioLanguage: options.audioLanguage ?? null,
            want: options.want ?? null,
            httpOnly: true,
        });
        lists.forEach((list, n) => kept.set(list, { key, best: keep[n].map((place) => sent[n][place]) }));
        return ranked as Candidate[];
    } catch (e) {
        console.error(e);
        return [];
    }
};
