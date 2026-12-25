// Music by mood ("rainy day jazz", "like Norah Jones") and the artists and albums picked from what you play and heart
// (DESIGN.md "Music by mood"). Both are worked out on this PC by the shared core (core/src/tunes.rs) from the music data
// (engine/movieData.ts); without it there are no such rows and Music shows its others.

import { useEffect, useState } from 'react';
import { codioCore } from 'codio/autoplay/core';
import { tunesOpened } from 'codio/engine/movieData';
import { artUrl } from './musicbrainz';
import { today } from './dailymix';
import { getTaste, useTaste, type Taste } from './taste';
import type { MusicAlbum, MusicArtist } from './types';

export type PickRow =
    { id: string, title: string, kind: 'artists', items: MusicArtist[] } |
    { id: string, title: string, kind: 'albums', items: MusicAlbum[] };

// Covers go through Codio's server, which keeps each one on disk.
const shown = (rows: unknown): PickRow[] => (Array.isArray(rows) ? rows : []).map((r: any): PickRow =>
    r.kind === 'albums' ? { ...r, items: r.items.map((a: any) => ({ ...a, artworkURL: artUrl(a.artworkURL) })) } : r);

// null when the words are a name. `first`: before what was found by name, else after it.
export const searchMood = (query: string): { first: boolean, rows: PickRow[] } | null => {
    const t = getTaste();
    try {
        const r = codioCore()?.call('musicMood', { query, day: today(), hidden: [...Object.keys(t.hiddenArtists), ...Object.keys(t.hiddenAlbums)] });
        return r ? { first: r.first === true, rows: shown(r.rows) } : null;
    } catch (e) {
        console.error('music by mood', e);
        return null;
    }
};

let last: { key: string, rows: PickRow[] } = { key: '', rows: [] };
let opened = 0;
tunesOpened.add(() => { opened++; });

// Hearts and "Not interested" change the picks at once, plays only when there is an artist more or it's another day.
const keyOf = (t: Taste) => [
    today(), opened, Object.keys(t.plays).length, t.likedArtists.length, t.likedAlbums.length, t.likedTracks.length,
    Object.keys(t.hiddenArtists).length, Object.keys(t.hiddenAlbums).length,
].join('|');

export const useMusicPicks = (on: boolean): PickRow[] => {
    const taste = useTaste();
    const [rows, setRows] = useState(last.rows);
    const [, tick] = useState(0);
    useEffect(() => {
        const again = () => tick((n) => n + 1);
        tunesOpened.add(again);
        return () => { tunesOpened.delete(again); };
    }, []);
    const key = keyOf(taste);
    useEffect(() => {
        if (!on) return undefined;
        if (last.key === key) { setRows(last.rows); return undefined; }
        // After the page has drawn: it takes a moment.
        const timer = window.setTimeout(() => {
            try {
                last = { key, rows: shown(codioCore()?.call('musicForYou', { taste: getTaste(), now: Date.now(), day: today() })?.rows) };
            } catch (e) {
                console.error('music picks', e);
                last = { key, rows: [] };
            }
            setRows(last.rows);
        }, 50);
        return () => window.clearTimeout(timer);
    }, [key, on]);
    return rows;
};
