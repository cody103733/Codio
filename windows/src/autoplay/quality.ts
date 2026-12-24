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

const rankOnce = (streams: StreamLike[], settings: AutoPlaySettings, options: RankOptions): Candidate[] => {
    const core = codioCore();
    if (!core) {
        console.error('Codio core is not loaded: no sources ranked');
        return [];
    }
    try {
        // The core only needs to tell the links apart and see that an address is http(s). Both are long, and there can be
        // thousands: it gets a number and the address's start instead.
        const links: string[] = [];
        const numbers = new Map<string, string>();
        const short = streams.map((s) => {
            const link = s.deepLinks?.player;
            if (typeof link !== 'string') return { ...s, deepLinks: null };
            let number = numbers.get(link);
            if (number === undefined) {
                number = String(links.length);
                numbers.set(link, number);
                links.push(link);
            }
            return { ...s, deepLinks: { player: number }, url: typeof s.url === 'string' ? s.url.slice(0, 8) : null };
        });
        const ranked = core.rank(short, settings, {
            runtime: options.runtime ?? null,
            audioLanguage: options.audioLanguage ?? null,
            want: options.want ?? null,
            httpOnly: true,
        }) as Candidate[];
        return ranked.map((c) => ({ ...c, link: links[Number(c.link)] }));
    } catch (e) {
        console.error(e);
        return [];
    }
};

const winners = new WeakMap<StreamLike[], { key: string, best: StreamLike[] }>();

// Returns the ordered list of sources auto-play should try (only http(s) sources: Codio plays no torrents), from each
// addon's list. An addon's list is ranked once; the next addon's answer then only has to be compared with its best ones.
// A source's place depends on nothing but itself and its position, so this gives the same order as ranking all at once.
export const rankStreams = (lists: StreamLike[][], settings: AutoPlaySettings, options: RankOptions = {}): Candidate[] => {
    const key = JSON.stringify([settings, options]);
    const best = lists.flatMap((list) => {
        const kept = winners.get(list);
        if (kept && kept.key === key) return kept.best;
        const links = new Set(rankOnce(list, settings, options).map((c) => c.link));
        const found = list.filter((s) => typeof s.deepLinks?.player === 'string' && links.delete(s.deepLinks.player));
        // Without the core there is nothing to keep: it may still be loading.
        if (codioCore()) winners.set(list, { key, best: found });
        return found;
    });
    return rankOnce(best, settings, options);
};
