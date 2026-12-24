// Finding the audio for a track: ask each music addon, in the order you put them, and trust only an exact answer.
//   1. The track came from this addon: use its own id.
//   2. The track has an ISRC and the addon lists "isrc": /resolve-isrc.
//   3. The addon lists "resolve": /resolve with title, artist and length.
//   4. Otherwise search "artist title" and take a result only if it passes the strict check below.
// A wrong song is worse than none, so a doubtful match counts as a miss and the next addon is tried.

import type { MusicAddon, MusicTrack } from './types';
import { codioCore } from 'stremio/common/AutoPlay/core';
import { has, resolveIsrc, resolveTrack, searchAddon, streamFor, type Stream, type Waiting } from './addons';

export const DURATION_TOLERANCE_MS = 3000;

// Lower case, no accents, no "(Remastered 2011)" / "- Live" style tails, no punctuation (core/src/music.rs).
export const normalise = (text: string): string => {
    try {
        const core = codioCore();
        if (core) return core.call('musicNormalise', { text: text ?? '' });
    } catch (e) {
        console.error('core musicNormalise', e);
    }
    return (text ?? '').trim().toLowerCase();
};

// Is `candidate` the recording `wanted`? An equal ISRC says yes outright; otherwise title and artist must agree and the
// length must be within a few seconds (when both are known). The rule is in Codio's shared core.
export const isSameRecording = (wanted: MusicTrack, candidate: MusicTrack): boolean => {
    try {
        const core = codioCore();
        return !!core && core.call('musicMatch', { wanted, candidates: [candidate] }) === 0;
    } catch (e) {
        console.error('core musicMatch', e);
        return false;
    }
};

// The results that are the song, surest first (at most three), by the same rule.
const pick = (wanted: MusicTrack, found: MusicTrack[]): MusicTrack[] => {
    try {
        const places: number[] = codioCore()?.call('musicPick', { wanted, candidates: found }) ?? [];
        return places.map((i) => found[i]).filter(Boolean);
    } catch (e) {
        console.error('core musicPick', e);
        return [];
    }
};

export type Playable = { url: string, addon: MusicAddon, quality: string | null, format: string | null };

const viaId = async (addon: MusicAddon, id: string, direct?: string | null, waiting?: Waiting): Promise<Playable | null> => {
    if (direct) return { url: direct, addon, quality: null, format: null };
    const s: Stream | null = await streamFor(addon, id, waiting);
    return s ? { url: s.url, addon, quality: s.quality, format: s.format } : null;
};

export const findAudio = async (track: MusicTrack, addons: MusicAddon[], isrcLookup?: () => Promise<string | null>, waiting?: Waiting): Promise<Playable | null> => {
    let wanted = track;
    let isrcTried = !!track.isrc;
    for (const addon of addons) {
        if (waiting?.cancelled?.()) return null;
        try {
            if (track.addon === addon.url && !track.id.startsWith('mbid:')) {
                const own = await viaId(addon, track.id, track.streamURL, waiting);
                if (own) return own;
            }
            if (!wanted.isrc && !isrcTried && isrcLookup && (has(addon, 'isrc') || has(addon, 'resolve'))) {
                isrcTried = true;
                const code = await isrcLookup().catch(() => null);
                if (code) wanted = { ...track, isrc: code };
            }
            if (wanted.isrc && has(addon, 'isrc')) {
                const id = await resolveIsrc(addon, wanted.isrc);
                if (id) {
                    const hit = await viaId(addon, id, null, waiting);
                    if (hit) return hit;
                }
            }
            if (has(addon, 'resolve')) {
                const item = await resolveTrack(addon, wanted);
                if (item) {
                    const hit = await viaId(addon, item.id, item.streamURL, waiting);
                    if (hit) return hit;
                }
            }
            if (has(addon, 'search')) {
                const found = await searchAddon(addon, `${wanted.artist} ${wanted.title}`.trim());
                // The same song is often listed more than once, and not every copy has a link: try the first three.
                for (const t of pick(wanted, found.tracks)) {
                    if (waiting?.cancelled?.()) return null;
                    const hit = await viaId(addon, t.id, t.streamURL, waiting);
                    if (hit) return hit;
                }
            }
        } catch (_e) { /* this addon failed: try the next one */ }
    }
    return null;
};
