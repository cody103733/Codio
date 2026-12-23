// Does a source look like the episode (and show) it was found for? The rules live in Codio's shared core
// (core/src/episode.rs), used by every app.

import { codioCore } from './core';

export type Want = {
    // The show's name, e.g. "The Office". Optional: without it only the episode is checked.
    name?: string | null,
    season?: number | null,
    episode?: number | null,
};

// 0 = fits (or can't tell), 1 = probably another show (try it last), 2 = another episode or season (never auto-play).
export type Fit = 0 | 1 | 2;

export const sourceFit = (text: string, want: Want | null | undefined): Fit => {
    const core = codioCore();
    return core && want ? core.sourceFit(text, want) as Fit : 0;
};

// "tt0386676:2:5" -> season 2, episode 5 (null for movies and ids without a season).
export const wantFromVideoId = (videoId: string | null | undefined, name?: string | null): Want | null => {
    const core = codioCore();
    return core && typeof videoId === 'string' ? core.wantFromVideoId(videoId, name ?? null) as Want | null : null;
};
