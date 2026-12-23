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

// Returns the ordered list of sources auto-play should try (only http(s) sources: Codio plays no torrents).
export const rankStreams = (streams: StreamLike[], settings: AutoPlaySettings, options: RankOptions = {}): Candidate[] => {
    const core = codioCore();
    if (!core) {
        console.error('Codio core is not loaded: no sources ranked');
        return [];
    }
    try {
        return core.rank(streams, settings, {
            runtime: options.runtime ?? null,
            audioLanguage: options.audioLanguage ?? null,
            want: options.want ?? null,
            httpOnly: true,
        }) as Candidate[];
    } catch (e) {
        console.error(e);
        return [];
    }
};
