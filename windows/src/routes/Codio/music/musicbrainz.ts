// MusicBrainz and the Cover Art Archive: artists, albums, tracklists with ISRC codes, artwork.
// Calls go through Codio's own server (desktop/codio-music.js), which sends Codio's User-Agent, keeps to one request a
// second and caches what it gets. The server address is a setting, so a self-hosted mirror works without code changes.

import type { MusicAlbum, MusicArtist, MusicTrack, SearchResults } from './types';
import { lookup } from './lookup';

const SETTINGS_KEY = 'codioMusicSettings';

// lastfmKey: your own Last.fm API key. With one, the Popular rows use Last.fm's chart for your country instead of Apple's.
// chart: which chart the Popular songs/artists rows follow. Apple's (US streaming) unless you pick Last.fm and have a key.
// genres: the genre charts shown on the Music page (Apple genre ids), in the order picked.
export type MusicSettings = { mbBase: string, lastfmKey: string, chart: 'apple' | 'lastfm', genres: string[] };

export const loadMusicSettings = (): MusicSettings => {
    try {
        const saved = JSON.parse(window.localStorage.getItem(SETTINGS_KEY) ?? '{}');
        return {
            mbBase: typeof saved.mbBase === 'string' && saved.mbBase.length > 0 ? saved.mbBase : '',
            lastfmKey: typeof saved.lastfmKey === 'string' ? saved.lastfmKey.trim() : '',
            chart: saved.chart === 'lastfm' ? 'lastfm' : 'apple',
            genres: Array.isArray(saved.genres) ? saved.genres.filter((g: unknown) => typeof g === 'string' && /^\d+$/.test(g)) : ['14', '18', '6', '21', '15'],
        };
    } catch (_e) {
        return { mbBase: '', lastfmKey: '', chart: 'apple', genres: ['14', '18', '6', '21', '15'] };
    }
};

// The Last.fm key in use for the charts: only when you picked Last.fm.
export const activeLastfmKey = (): string => { const s = loadMusicSettings(); return s.chart === 'lastfm' ? s.lastfmKey : ''; };

export const saveMusicSettings = (settings: Partial<MusicSettings>) => {
    try {
        window.localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...loadMusicSettings(), ...settings }));
    } catch (_e) { /* storage full or off */ }
};

const enc = encodeURIComponent;

// What to ask MusicBrainz, ListenBrainz and Deezer and what their answers mean is in Codio's shared core
// (core/src/musicweb.rs, through ./lookup), the same on every Codio app.

// The MusicBrainz address in use (a mirror, if you set one).
const mbBase = (): string | null => loadMusicSettings().mbBase || null;

// Cover art goes through Codio's server, which keeps each picture on disk after the first time.
export const artUrl = (url: string) => `/api/music/img?u=${enc(url)}`;
export const coverUrl = (releaseGroupId: string, size: 250 | 500 | 1200 = 250) => artUrl(`https://coverartarchive.org/release-group/${releaseGroupId}/front-${size}`);
// An artist's photo, found by Codio's server (Deezer, by exact name; else the cover of their most played album).
const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const artistPhotoUrl = (artistId: string, name?: string | null): string | null =>
    MBID.test(artistId) ? `/api/music/artist-img?id=${enc(artistId)}${name ? `&name=${enc(name)}` : ''}` : null;
export const releaseCoverUrl = (releaseId: string, size: 250 | 500 = 250) => artUrl(`https://coverartarchive.org/release/${releaseId}/front-${size}`);

// The core's pictures are the services' own links: shown through Codio's server, which keeps each one on disk.
const viaServer = <T extends { artworkURL?: string | null },>(x: T): T => (x && typeof x.artworkURL === 'string' && !x.artworkURL.startsWith('/') ? { ...x, artworkURL: artUrl(x.artworkURL) } : x);
const allViaServer = <T extends { artworkURL?: string | null },>(list: unknown): T[] => (Array.isArray(list) ? list : []).map((x) => viaServer(x as T));

// Artists, then albums, then songs: each is handed over as soon as it arrives (the server spaces its calls one second
// apart), so the first results show after a second instead of after all three.
export const searchMusicBrainz = async (query: string, onPart?: (partial: SearchResults) => void): Promise<SearchResults> => {
    const out: SearchResults = { artists: [], albums: [], tracks: [] };
    const part = () => onPart && onPart({ artists: out.artists, albums: out.albums, tracks: out.tracks });
    const base = mbBase();
    await Promise.all([
        lookup({ what: 'mbSearchArtists', q: query, base }).catch(() => []).then((list) => {
            out.artists = allViaServer<MusicArtist>(list);
            part();
        }),
        lookup({ what: 'mbSearchAlbums', q: query, base }).catch(() => []).then((list) => {
            out.albums = allViaServer<MusicAlbum>(list);
            part();
        }),
        lookup({ what: 'mbSearchSongs', q: query, base }).catch(() => []).then((list) => {
            out.tracks = allViaServer<MusicTrack>(list);
            part();
        }),
    ]);
    return out;
};

export type ArtistPage = {
    id: string,
    name: string,
    detail: string | null,
    albums: MusicAlbum[],
    singles: MusicAlbum[],
    other: MusicAlbum[],
};

// An artist page: who they are, and their albums, singles and the rest, newest first.
export const getArtist = async (id: string, knownName?: string | null): Promise<ArtistPage> => {
    const base = mbBase();
    const [artist, groups] = await Promise.all([
        knownName ? Promise.resolve({ name: knownName, detail: null }) : lookup({ what: 'mbArtist', id, base }),
        lookup({ what: 'mbArtistAlbums', id, base }).catch(() => ({})),
    ]);
    return {
        id,
        name: String(artist?.name ?? ''),
        detail: artist?.detail ?? null,
        albums: allViaServer<MusicAlbum>(groups?.albums),
        singles: allViaServer<MusicAlbum>(groups?.singles),
        other: allViaServer<MusicAlbum>(groups?.other),
    };
};

export type AlbumPage = {
    id: string,
    title: string,
    artist: string,
    artistId: string | null,
    year: string | null,
    artworkURL: string,
    tracks: MusicTrack[],
};

// An album page: the earliest official release of the release group, with its tracks and their ISRC codes (one
// request; two more when that one has no tracks).
export const getAlbum = async (groupId: string): Promise<AlbumPage> => {
    const page = await lookup({ what: 'mbAlbum', id: groupId, base: mbBase() });
    return {
        id: groupId,
        title: String(page.title ?? ''),
        artist: String(page.artist ?? ''),
        artistId: page.artistId ?? null,
        year: page.year ?? null,
        artworkURL: coverUrl(groupId),
        tracks: allViaServer<MusicTrack>(page.tracks),
    };
};

// A recording's ISRC codes, asked when a track from a list without them is played.
export const getRecordingIsrc = async (mbid: string): Promise<string | null> => lookup({ what: 'mbIsrc', mbid, base: mbBase() });

// The recording and artist a song by name stands for (ListenBrainz Labs' name lookup; the main API's now
// asks for an account), or null.
export const lookupSong = async (artist: string, title: string): Promise<{ mbid: string, artistMbid: string | null } | null> => {
    const found = await lookup({ what: 'songLookup', artist, title });
    return found?.mbid ? { mbid: String(found.mbid), artistMbid: found.artistMbid ?? null } : null;
};

// An artist's id by name: the best match with exactly that name (else the first of several names, "A & B" -> "A"), or null.
export const artistIdByName = async (name: string): Promise<string | null> =>
    name.trim() ? lookup({ what: 'mbArtistByName', name, base: mbBase() }) : null;

// The same from Deezer, by the artist's name. No MusicBrainz ids: the addons find these songs by title and artist.
const deezerTopTracks = async (artistId: string | null, artistName: string, max: number): Promise<MusicTrack[]> => {
    try {
        const response = await fetch(`/api/music/artist-top?name=${enc(artistName)}`, { headers: { 'X-Codio': '1' } });
        const list = response.ok ? await response.json() : [];
        return (Array.isArray(list) ? list : []).slice(0, max).map((r: any): MusicTrack => ({
            id: `deezer:${r.id}`, mbid: null, title: String(r.title), artist: artistName, album: r.album ?? null,
            artworkURL: typeof r.art === 'string' ? artUrl(r.art) : null, artistMbid: artistId, durationMs: r.seconds ? r.seconds * 1000 : null, isrc: null,
        }));
    } catch (_e) {
        return [];
    }
};

// The artist's most listened-to tracks, up to max: from ListenBrainz (MusicBrainz itself has no popularity), or from
// Deezer when ListenBrainz has none or asks for an account, which it does for many artists. Empty if unavailable.
export const getTopTracks = async (artistId: string | null, artistName: string, max = 10): Promise<MusicTrack[]> => {
    const found = artistId ? await listenBrainzTopTracks(artistId, artistName, max) : [];
    return found.length > 0 ? found : deezerTopTracks(artistId, artistName, max);
};

const listenBrainzTopTracks = async (artistId: string, artistName: string, max: number): Promise<MusicTrack[]> => {
    try {
        return allViaServer<MusicTrack>(await lookup({ what: 'lbTopSongs', id: artistId, name: artistName })).slice(0, max);
    } catch (_e) {
        return [];
    }
};
