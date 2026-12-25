// What addons answer, in the shape the screens and the player read (the same as the web engine gave them).

import { core, type Json } from './engine';

const enc = encodeURIComponent;
const text = (v: unknown): string | null => (typeof v === 'string' && v.length > 0) ? v : typeof v === 'number' ? String(v) : null;
const list = (v: unknown): Json[] => Array.isArray(v) ? v : [];

// ---- A source as part of an address (#/player/<source>/...)

export const encodeStream = (stream: Json): string => {
    const { deepLinks: _links, addonName: _addon, ...rest } = stream;
    const bytes = new TextEncoder().encode(JSON.stringify(rest));
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

/** Null when the address isn't a source: the player then shows nothing instead of failing. */
export const decodeStream = async (encoded: string): Promise<Json | null> => {
    try {
        const binary = atob(encoded.replace(/-/g, '+').replace(/_/g, '/'));
        let bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
        // An address made by the web engine is packed (zlib).
        if (bytes[0] === 0x78) {
            const unpacked = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
            bytes = new Uint8Array(await new Response(unpacked).arrayBuffer());
        }
        const stream = JSON.parse(new TextDecoder().decode(bytes));
        return stream && typeof stream === 'object' ? stream : null;
    } catch (_e) {
        return null;
    }
};

export const withLinks = (stream: Json, player: string | null = null): Json => {
    const url = text(stream.url);
    return {
        ...stream,
        description: text(stream.description) ?? text(stream.title),
        deepLinks: {
            player,
            externalPlayer: {
                download: url, streaming: url, magnet: null, fileName: url ? 'playlist.m3u' : null, openPlayer: null, web: null, androidTv: null,
                playlist: url ? `data:application/octet-stream;charset=utf-8;base64,${btoa(unescape(enc(`#EXTM3U\n#EXTINF:0\n${url}`)))}` : null,
            },
        },
    };
};

export type Place = { streamBase: string, metaBase: string, type: string, id: string, videoId: string };

export const playerLink = (stream: Json, at: Place) =>
    `#/player/${[encodeStream(stream), at.streamBase, at.metaBase, at.type, at.id, at.videoId].map(enc).join('/')}`;

export const videoLink = (type: string, id: string, videoId: string) => `#/detail/${enc(type)}/${enc(id)}/${enc(videoId)}`;

// ---- A title

const number = (v: unknown) => typeof v === 'number' && v >= 0 ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : null;
const date = (v: unknown): string | null => {
    const at = typeof v === 'string' || typeof v === 'number' ? new Date(v) : null;
    return at && !isNaN(at.getTime()) ? at.toISOString() : null;
};

const toVideo = (v: Json): Json => {
    const season = number(v.season), episode = number(v.episode) ?? number(v.number);
    return {
        ...v,
        id: String(v.id),
        title: text(v.title) ?? text(v.name) ?? '',
        released: date(v.released),
        overview: text(v.overview) ?? text(v.description),
        thumbnail: text(v.thumbnail),
        streams: Array.isArray(v.streams) ? v.streams : v.stream ? [v.stream] : [],
        trailerStreams: list(v.trailerStreams),
        ...(season !== null && episode !== null ? { season, episode } : { season: undefined, episode: undefined }),
    };
};

// Episodes in order with the specials last; videos without a number by date (newest first, unless it's a show).
const sortVideos = (videos: Json[]) => {
    const numbered = (v: Json) => typeof v.season === 'number';
    const show = videos.some(numbered);
    const place = (v: Json) => v.season === 0 ? Number.MAX_SAFE_INTEGER : v.season;
    const time = (v: Json) => v.released ? Date.parse(v.released) : NaN;
    return videos.sort((a, b) => {
        if (numbered(a) && numbered(b)) return place(a) - place(b) || a.episode - b.episode;
        if (numbered(a) !== numbered(b)) return numbered(a) ? -1 : 1;
        const [x, y] = [time(a), time(b)];
        if (isNaN(x) || isNaN(y)) return isNaN(x) === isNaN(y) ? 0 : isNaN(x) ? 1 : -1;
        return show ? x - y : y - x;
    });
};

/** A title's page from an addon's answer; throws when there is none in it. */
export const toMetaItem = (answer: Json): Json => {
    const m = answer?.meta;
    if (!m || typeof m !== 'object' || !m.id) throw new Error('The addon has nothing on this title');
    const seen = new Set<string>();
    const videos = list(m.videos).filter((v) => v && typeof v === 'object' && v.id !== undefined && !seen.has(String(v.id)) && seen.add(String(v.id))).map(toVideo);
    const rating = text(m.imdbRating);
    const genres = Array.isArray(m.genres) ? m.genres : list(m.genre);
    return {
        ...m,
        id: String(m.id),
        type: String(m.type ?? ''),
        name: text(m.name) ?? '',
        poster: text(m.poster),
        background: text(m.background),
        logo: text(m.logo),
        description: text(m.description),
        releaseInfo: text(m.releaseInfo) ?? text(m.year),
        runtime: text(m.runtime),
        released: date(m.released),
        posterShape: text(m.posterShape) ?? 'poster',
        links: Array.isArray(m.links) ? m.links : [
            ...(rating ? [{ name: rating, category: 'imdb', url: `https://imdb.com/title/${m.id}` }] : []),
            ...genres.map((g: unknown) => ({ name: String(g), category: 'Genres', url: '' })),
            ...list(m.cast).map((c) => ({ name: String(c), category: 'Cast', url: '' })),
        ],
        trailerStreams: Array.isArray(m.trailerStreams) ? m.trailerStreams :
            list(m.trailers).filter((t) => t?.type === 'Trailer' && t.source).map((t) => ({ ytId: t.source })),
        behaviorHints: { defaultVideoId: null, hasScheduledVideos: false, ...(m.behaviorHints ?? {}) },
        videos: sortVideos(videos),
    };
};

export const isLive = (meta: Json) => meta.behaviorHints?.isLive === true || meta.type === 'tv';

/** What the library keeps of a title. */
export const previewOf = (m: Json): Json => ({
    id: m.id, type: m.type, name: m.name, poster: m.poster, posterShape: m.posterShape, behaviorHints: m.behaviorHints,
});

/** The parts of each video the library's Watched marks need. */
export const videoMarks = (videos: Json[]): Json[] =>
    videos.map((v) => ({ id: v.id, season: v.season, episode: v.episode, released: v.released }));

// The last answers: the player asks each time it draws.
const nextKnown = new WeakMap<Json[], { of: string, at: number, video: Json | null }>();

/** There are episodes after this one, out yet or not (as if it were the year 2096). */
export const hasLater = (meta: Json, videoId: string): boolean =>
    !isLive(meta) && Array.isArray(meta.videos) && typeof core('nextVideo', { videos: videoMarks(meta.videos), videoId, now: 4e12 }) === 'string';

/** The episode after this one, once it is out (the shared core's nextVideo); null after the last one. */
export const nextVideo = (meta: Json, videoId: string): Json | null => {
    if (isLive(meta)) return null;
    const known = nextKnown.get(meta.videos);
    if (known && known.of === videoId && Date.now() - known.at < 60000) return known.video;
    const id = core('nextVideo', { videos: videoMarks(meta.videos), videoId, now: Date.now() });
    const video = meta.videos.find((v: Json) => v.id === id) ?? null;
    nextKnown.set(meta.videos, { of: videoId, at: Date.now(), video });
    return video;
};
