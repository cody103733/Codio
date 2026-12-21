// The parts of Music (DESIGN.md "Music sections"): For you, Browse, Your music and Podcasts. The one you were on is kept
// while the app runs. The first time, Music opens on For you when there is something to show there, else on Browse.

import { useSyncExternalStore } from 'react';
import { savedMix } from './dailymix';
import { getAccount } from './listenbrainz';
import { recentTracks } from './player';
import { getTaste, topSeeds } from './taste';

export type MusicSection = 'foryou' | 'browse' | 'yours' | 'podcasts';

export const SECTIONS: { id: MusicSection, label: string }[] = [
    { id: 'foryou', label: 'For you' },
    { id: 'browse', label: 'Browse' },
    { id: 'yours', label: 'Your music' },
    { id: 'podcasts', label: 'Podcasts' },
];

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
