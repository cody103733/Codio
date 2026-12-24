// What to listen to, without any account: what is popular right now, new releases, and artists like the ones you played.
// Charts come from Apple (or Last.fm), new releases from ListenBrainz, similar artists and songs from ListenBrainz Labs.
// What to ask and what the answers mean is in Codio's shared core (core/src/musicweb.rs). Each call is made once and kept
// by Codio's server for hours or days, so the Music page opens fast after the first time.

import type { MusicAlbum, MusicArtist, MusicTrack } from './types';
import { activeLastfmKey, artUrl, coverUrl } from './musicbrainz';
import { lookup } from './lookup';

const enc = encodeURIComponent;

const list = (x: unknown): any[] => Array.isArray(x) ? x : [];
// The core's pictures are the services' own links: shown through Codio's server, which keeps each one on disk.
const viaServer = <T extends { artworkURL?: string | null },>(x: T): T => (x && typeof x.artworkURL === 'string' && !x.artworkURL.startsWith('/') ? { ...x, artworkURL: artUrl(x.artworkURL) } : x);
const allViaServer = <T extends { artworkURL?: string | null },>(x: unknown): T[] => list(x).map((y) => viaServer(y as T));

// The country's most played albums (Apple's chart), matched to MusicBrainz by Codio's server.
let albumJob: Promise<any> | null = null;
const albumChart = (): Promise<any> => {
    if (!albumJob) {
        albumJob = fetch(`/api/music/chart-albums?cc=${country()}`, { headers: { 'X-Codio': '1' } })
            .then((r) => r.ok ? r.json() : null)
            .catch(() => null)
            .then((j) => {
                if (!j) albumJob = null;
                return j;
            });
    }
    return albumJob;
};
const chartAlbum = (a: any): MusicAlbum => ({
    id: String(a.id), title: String(a.title ?? ''), artist: String(a.artist ?? ''), year: a.year ?? null, kind: a.kind ?? null,
    artworkURL: typeof a.art === 'string' ? artUrl(a.art) : coverUrl(String(a.id)), artistMbid: a.artistMbid ?? null,
});

// Albums people are playing now in your country.
export const popularAlbums = async (): Promise<MusicAlbum[]> => list((await albumChart())?.popular).filter((a) => a.id).map(chartAlbum);

// Popular albums out in the last 8 weeks, newest first.
export const chartNewReleases = async (): Promise<MusicAlbum[]> => list((await albumChart())?.recent).filter((a) => a.id).map(chartAlbum);

// Every album out in the last two weeks (ListenBrainz, worldwide): only used to find new music from artists you like.
export const newReleases = async (): Promise<MusicAlbum[]> => allViaServer<MusicAlbum>(await lookup({ what: 'lbFreshReleases' }).catch(() => []));

// The country's chart (Apple Music's most played, matched to MusicBrainz by Codio's server). The country comes from
// Windows' region setting, US if it has none.
export const country = (): string => {
    try {
        const tag = Intl.DateTimeFormat().resolvedOptions().locale || navigator.language || '';
        const m = /[-_]([A-Za-z]{2})(?:[-_]|$)/.exec(tag);
        return m ? m[1].toLowerCase() : 'us';
    } catch (_e) {
        return 'us';
    }
};
// Last.fm wants the country's English name ("United States").
const countryName = (cc: string): string => {
    try {
        return new (Intl as any).DisplayNames(['en'], { type: 'region' }).of(cc.toUpperCase()) || 'United States';
    } catch (_e) {
        return 'United States';
    }
};
// 'lastfm' when your Last.fm key is set (its chart replaces Apple's), else 'apple'.
export const chartSource = (): 'lastfm' | 'apple' => activeLastfmKey() ? 'lastfm' : 'apple';
let chartJob: Promise<any> | null = null;
let chartFor = '';
const chart = (): Promise<any> => {
    const key = activeLastfmKey();
    if (chartFor !== key) {
        chartFor = key;
        chartJob = null;
        appleLinks.clear();
    }
    if (!chartJob) {
        const cc = country();
        const headers: Record<string, string> = { 'X-Codio': '1' };
        if (key) headers['X-Lastfm-Key'] = key;
        chartJob = fetch(`/api/music/chart?cc=${cc}&country=${enc(countryName(cc))}`, { headers })
            .then((r) => r.ok ? r.json() : null)
            .catch(() => null)
            .then((j) => {
                if (!j) chartJob = null;
                return j;
            });
    }
    return chartJob;
};

// The song's page on Apple Music, for songs that came from Apple's chart (the chart is meant to send people there).
const appleLinks = new Map<string, string>();
export const appleMusicUrl = (t: MusicTrack): string | null => appleLinks.get(t.id) ?? null;

// Songs people are playing now: the country's chart (Apple's, or Last.fm's with your key). A song the music database
// didn't match still plays: the addons find it by title and artist.
export const popularSongs = async (): Promise<MusicTrack[]> => {
    const c = await chart();
    return list(c?.songs).filter((r) => r.title && r.artist).slice(0, 100).map((r): MusicTrack => {
        const id = r.mbid ? `mbid:${r.mbid}` : `chart:${String(r.artist).toLowerCase()}|${String(r.title).toLowerCase()}`;
        if (typeof r.appleUrl === 'string') appleLinks.set(id, r.appleUrl);
        return {
            id, mbid: r.mbid ? String(r.mbid) : null, title: String(r.title), artist: String(r.artist), album: r.album ?? null,
            artworkURL: r.art ? artUrl(String(r.art)) : null, artistMbid: r.artistMbid ?? null,
        };
    });
};

// Genre charts (the iTunes Store's top 100 per genre; Last.fm has no current genre charts, so these are Apple's whichever
// chart you picked). The ids are Apple's genre ids. You pick which ones show in Music settings > Charts.
// (The same list as GENRES in core/src/musicweb.rs; kept here because this module loads before the core does.)
export const GENRES: { id: string, name: string }[] = [
    { id: '14', name: 'Pop' }, { id: '18', name: 'Hip-Hop/Rap' }, { id: '6', name: 'Country' }, { id: '21', name: 'Rock' },
    { id: '15', name: 'R&B/Soul' }, { id: '20', name: 'Alternative' }, { id: '17', name: 'Dance' }, { id: '7', name: 'Electronic' },
    { id: '12', name: 'Latin' }, { id: '1153', name: 'Metal' }, { id: '22', name: 'Christian' }, { id: '10', name: 'Singer/Songwriter' },
    { id: '11', name: 'Jazz' }, { id: '2', name: 'Blues' }, { id: '5', name: 'Classical' }, { id: '24', name: 'Reggae' },
    { id: '16', name: 'Soundtrack' }, { id: '51', name: 'K-Pop' }, { id: '4', name: "Children's Music" },
];
export const genreName = (id: string) => GENRES.find((g) => g.id === id)?.name ?? 'Genre';

const genreJobs = new Map<string, Promise<any>>();
export const genreSongs = async (genre: string): Promise<MusicTrack[]> => {
    let job = genreJobs.get(genre);
    if (!job) {
        job = fetch(`/api/music/genre-chart?cc=${country()}&g=${enc(genre)}`, { headers: { 'X-Codio': '1' } })
            .then((r) => r.ok ? r.json() : null).catch(() => null)
            .then((j) => { if (!j) genreJobs.delete(genre); return j; });
        genreJobs.set(genre, job);
    }
    const c = await job;
    return list(c?.songs).filter((r) => r.title && r.artist).slice(0, 100).map((r): MusicTrack => {
        const id = `chart:${String(r.artist).toLowerCase()}|${String(r.title).toLowerCase()}`;
        if (typeof r.appleUrl === 'string') appleLinks.set(id, r.appleUrl);
        return { id, mbid: null, title: String(r.title), artist: String(r.artist), album: r.album ?? null, artworkURL: r.art ? artUrl(String(r.art)) : null, artistMbid: null };
    });
};

// A chart by its page id: 'top' (the Top 100) or a genre id.
export const chartSongs = (id: string): Promise<MusicTrack[]> => id === 'top' ? popularSongs() : genreSongs(id);
export const chartTitle = (id: string) => id === 'top' ? 'Top 100' : `Top ${genreName(id)}`;

// Artists in the country's chart (a separate, slower call: their ids are looked up).
export const popularArtists = async (): Promise<MusicArtist[]> => {
    const key = activeLastfmKey();
    const cc = country();
    const headers: Record<string, string> = { 'X-Codio': '1' };
    if (key) headers['X-Lastfm-Key'] = key;
    const c = await fetch(`/api/music/chart-artists?cc=${cc}&country=${enc(countryName(cc))}`, { headers }).then((r) => r.ok ? r.json() : null).catch(() => null);
    return list(c?.artists).filter((a) => a.id && a.name).slice(0, 20).map((a): MusicArtist => ({ id: String(a.id), name: String(a.name), detail: null }));
};

// Artists like this one (ListenBrainz Labs). Empty if the service doesn't answer.
export const similarArtists = async (artistMbid: string): Promise<MusicArtist[]> => list(await lookup({ what: 'similarArtists', id: artistMbid }).catch(() => []));

// Songs played in the same sittings as this one (ListenBrainz Labs), closest first. Empty if the service doesn't answer.
export const similarSongs = async (mbid: string): Promise<MusicTrack[]> => allViaServer<MusicTrack>(await lookup({ what: 'similarSongs', mbid }).catch(() => []));

// More albums by an artist, most played first.
export const moreFrom = async (artistMbid: string): Promise<MusicAlbum[]> => allViaServer<MusicAlbum>((await lookup({ what: 'lbTopAlbums', id: artistMbid }).catch(() => null))?.albums);
