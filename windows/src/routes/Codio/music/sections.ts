// The parts of Music (DESIGN.md "Music sections"): For you, Browse, Your music and Podcasts. The one you were on is kept
// while the app runs. The first time, Music opens on For you when there is something to show there, else on Browse.

import { useSyncExternalStore } from 'react';
import { savedMix } from './dailymix';
import { getAccount } from './listenbrainz';
import { recentTracks } from './player';
import { getTaste, topSeeds } from './taste';
import { menus } from '../menus';

export type MusicSection = 'foryou' | 'browse' | 'yours' | 'podcasts';

// The chips, in the core's order and words (menus.ts). The core's ids are camelCase ("forYou"); a part it names that
// this app doesn't have is skipped.
const IDS: Record<string, MusicSection> = { forYou: 'foryou', browse: 'browse', yours: 'yours', podcasts: 'podcasts' };
export const sectionChips = (): { id: MusicSection, label: string }[] =>
    menus().musicSections.filter((s) => IDS[s.id]).map((s) => ({ id: IDS[s.id], label: s.label }));

let section: MusicSection | null = null;
const listeners = new Set<() => void>();

const getSection = (): MusicSection => {
    if (section === null) {
        const personal = topSeeds(getTaste(), 1).length > 0 || recentTracks().length > 0 || savedMix().length > 0 || getAccount() !== null;
        section = personal ? 'foryou' : 'browse';
    }
    return section;
};

export const setMusicSection = (next: MusicSection) => {
    section = next;
    listeners.forEach((l) => l());
};

export const useMusicSection = (): MusicSection =>
    useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, getSection);
