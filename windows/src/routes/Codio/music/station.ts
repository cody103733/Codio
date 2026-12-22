// What plays after a song or an artist you picked: an endless line of music like it.
//
// A song: songs people play in the same sittings as that one (ListenBrainz similar recordings), best-known songs by
// artists like its artist (ListenBrainz similar artists), and now and then another one by the same artist.
// An artist: up to 50 of their most played songs (not just the 10 on their page), then music like theirs, as above.
// When the similar artists run out, the line goes on from the artists it has played. No song comes twice, nothing you
// marked Not interested.
//
// The same rules are in android/src/com/codio/tv/music/Station.java and ios/Codio/Music/Station.swift.

import type { MusicArtist, MusicTrack } from './types';
import { norm } from './dailymix';
import { similarArtists, similarSongs } from './discovery';
import { artistIdByName, getTopTracks, lookupSong } from './musicbrainz';
import { getTaste, isHiddenArtist, isHiddenTrack } from './taste';

// How many songs of an artist play before similar music, how many songs are added at a time, and how many the first time.
const ARTIST_SONGS = 50;
const BATCH = 20;
const FIRST = 4;

export type Station = {
    // The song it started from; null when it started from an artist.
    song: MusicTrack | null,
    artistId: string | null,
    artistName: string,
    // An artist's own songs, as shown on their page; null once they have been handed out (or for a song).
    own: MusicTrack[] | null,
    mixed: boolean,
    // The songs around the picked one: played when nothing similar can be found (offline, unknown song).
    rest: MusicTrack[],
    // What is left to draw from.
    songs: MusicTrack[],
    artists: MusicArtist[],
    // The similar songs / similar artists have been found.
    asked: boolean,
    ready: boolean,
    // Artists' ids by name: similar songs come with the artist's name only.
    ids: Map<string, string>,
    visited: Set<string>,
    used: Set<string>,
};

const make = (patch: Partial<Station>): Station => ({
    song: null, artistId: null, artistName: '', own: null, mixed: false, rest: [], songs: [], artists: [], asked: false, ready: false,
    ids: new Map<string, string>(), visited: new Set<string>(), used: new Set<string>(), ...patch,
});

export const songStation = (song: MusicTrack, rest: MusicTrack[]): Station =>
    make({ song, artistId: song.artistMbid ?? null, artistName: song.artist, rest });

// mixed: the artist's songs in any order, else most played first.
export const artistStation = (id: string | null, name: string, top: MusicTrack[], mixed: boolean): Station =>
    make({ artistId: id, artistName: name, own: top, mixed });

const shuffled = <T,>(list: T[]): T[] => {
    const copy = list.slice();
    for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
};

// Takes count from the front of the list, not always the same ones: any of the first twice as many.
const draw = <T,>(list: T[], count: number): T[] => {
    const picked = shuffled(list.slice(0, count * 2)).slice(0, count);
    picked.forEach((x) => list.splice(list.indexOf(x), 1));
    return picked;
};

const artistKey = (t: MusicTrack) => t.artistMbid || norm(t.artist);
// The same song can come with another id, or with a guest in the artist's name.
const keys = (t: MusicTrack): string[] => {
    const title = norm(t.title) || t.title.toLowerCase();
    return [`${norm(t.artist)}|${title}`, `${artistKey(t)}|${title}`].concat(t.mbid ? [t.mbid] : []);
};

// The songs that may still play, each once; they count as used from here on.
const claim = (s: Station, list: MusicTrack[], max: number): MusicTrack[] => {
    const taste = getTaste();
    const hidden = Object.keys(taste.hiddenArtists).map((id) => norm(taste.hiddenArtists[id]));
    const out: MusicTrack[] = [];
    list.forEach((x) => {
        const t = x.artistMbid ? x : { ...x, artistMbid: s.ids.get(norm(x.artist)) ?? null };
        if (out.length >= max || !t.title || isHiddenTrack(taste, t) || hidden.indexOf(norm(t.artist)) >= 0 || keys(t).some((k) => s.used.has(k))) return;
        keys(t).forEach((k) => s.used.add(k));
        out.push(t);
    });
    return out;
};

// Artists like this one; their names are remembered.
const like = async (s: Station, id: string): Promise<MusicArtist[]> => {
    const list = await quiet(similarArtists(id));
    list.forEach((a) => s.ids.set(norm(a.name), a.id));
    return list;
};

const quiet = <T,>(job: Promise<T[]>): Promise<T[]> => job.catch(() => []);

// The songs like the picked one, once.
const findSongs = async (s: Station) => {
    const song = s.song;
    if (!song || s.asked) return;
    if (song.mbid) s.songs = await quiet(similarSongs(song.mbid));
    if (s.songs.length === 0 || !s.artistId) {
        // the id may be of a version nobody plays, or missing: ask by name
        const known = await lookupSong(song.artist, song.title).catch(() => null);
        if (!s.artistId) s.artistId = known?.artistMbid ?? null;
        if (s.songs.length === 0 && known && known.mbid !== song.mbid) s.songs = await quiet(similarSongs(known.mbid));
    }
    // Nothing found (no connection?): look again next time.
    s.asked = s.songs.length > 0;
};

// The artists like the one it started from, once.
const findArtists = async (s: Station) => {
    if (s.ready) return;
    if (!s.artistId) s.artistId = await artistIdByName(s.artistName).catch(() => null);
    if (!s.artistId) return;
    s.visited.add(s.artistId);
    s.ids.set(norm(s.artistName), s.artistId);
    s.artists = await like(s, s.artistId);
    s.ready = s.artists.length > 0;
};

// Artists like the ones already played, once the closest ones have all had their turn.
const widen = async (s: Station) => {
    const from = shuffled(Array.from(s.visited));
    for (let i = 0; i < Math.min(3, from.length) && s.artists.length === 0; i++) {
        s.artists = (await like(s, from[i])).filter((a) => !s.visited.has(a.id));
    }
};

// The next songs of the line; empty when nothing (more) could be found. queue = what is in the queue already.
export const nextSongs = async (s: Station, queue: MusicTrack[]): Promise<MusicTrack[]> => {
    queue.forEach((t) => keys(t).forEach((k) => s.used.add(k)));
    if (s.own) {
        if (!s.artistId) s.artistId = await artistIdByName(s.artistName).catch(() => null);
        const all = await quiet(getTopTracks(s.artistId, s.artistName, ARTIST_SONGS * 3));
        const mine = claim(s, s.own.concat(all), Math.max(1, ARTIST_SONGS - queue.length));
        s.own = null;
        if (mine.length > 0) return s.mixed ? shuffled(mine) : mine;
    }
    const first = !s.asked;
    await findSongs(s);
    if (first && s.songs.length > 0) {
        // A few right away, so there is something to skip to; the rest takes several more requests.
        const quick = claim(s, draw(s.songs, FIRST), FIRST);
        if (quick.length > 0) return quick;
    }
    await findArtists(s);
    const taste = getTaste();
    s.artists = s.artists.filter((a) => !s.visited.has(a.id) && !isHiddenArtist(taste, a));
    if (s.artists.length === 0) await widen(s);
    const artists = draw(s.artists, 6);
    artists.forEach((a) => s.visited.add(a.id));
    const [own, ...lists] = await Promise.all(
        [s.song ? quiet(getTopTracks(s.artistId, s.artistName, 30)) : Promise.resolve([] as MusicTrack[])]
            .concat(artists.map((a) => quiet(getTopTracks(a.id, a.name, 15)))));
    const songs = claim(s, draw(s.songs, 8), 8);
    const byArtist = lists.map((l) => claim(s, shuffled(l), 2));
    const others = byArtist.map((l) => l[0]).concat(byArtist.map((l) => l[1])).filter(Boolean);
    const more = claim(s, shuffled(own), 2);
    // A similar song, a song by a similar artist, and so on; the same artist again halfway and at the end.
    const out: MusicTrack[] = [];
    while (out.length < BATCH && (songs.length > 0 || others.length > 0)) {
        if (songs.length > 0) out.push(songs.shift() as MusicTrack);
        if (others.length > 0) out.push(others.shift() as MusicTrack);
        if (out.length >= 8 && more.length === 2) out.push(more.shift() as MusicTrack);
    }
    out.push(...more);
    // Spread out the same artist.
    for (let i = 1; i < out.length; i++) {
        if (norm(out[i].artist) !== norm(out[i - 1].artist)) continue;
        const j = out.findIndex((t, k) => k > i && norm(t.artist) !== norm(out[i].artist));
        if (j > i) [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
};
