// A title's trailer (a YouTube video) for the Trailer button on the title page. Rules in DESIGN.md "Trailers":
// TMDB first (needs the TMDB key, which comes with the sync passcode), else the trailer the addon gave
// (Cinemeta has one for most titles). It plays in YouTube's own player over the page.

import React, { useEffect, useRef, useState } from 'react';
import { styles } from './components';
import { codioCore } from 'stremio/common/AutoPlay/core';

const API = 'https://api.themoviedb.org/3/';
const cache = new Map<string, string | null>();

const tmdbKey = () => (typeof localStorage !== 'undefined' && localStorage.getItem('codio.tmdbKey')) || '';

const imdbOf = (item: any): string | null => {
    const isImdb = (s: any) => typeof s === 'string' && /^tt\d+$/.test(s);
    if (isImdb(item?.id)) return item.id;
    for (const k of ['imdb_id', 'imdbId']) if (isImdb(item?.[k])) return item[k];
    const link = (Array.isArray(item?.links) ? item.links : []).find((l: any) => l && l.category === 'imdb' && typeof l.url === 'string');
    const m = link ? /tt\d+/.exec(link.url) : null;
    return m ? m[0] : null;
};

// Which TMDB entry, which of its videos, and the addon's trailer as the fallback are picked by Codio's shared core
// (core/src/trailer.rs), the same on every app.
const core = (fn: string, args: unknown): any => {
    const c = codioCore();
    return c ? c.call(fn, args) : null;
};

// TMDB's videos for the title (null without a key or a match).
const tmdbVideos = async (item: any): Promise<any[] | null> => {
    const key = tmdbKey();
    if (!key) return null;
    const get = async (path: string) => {
        const r = await fetch(`${API}${path}${path.includes('?') ? '&' : '?'}api_key=${encodeURIComponent(key)}`);
        if (!r.ok) throw new Error(`TMDB answered ${r.status}`);
        return r.json();
    };
    const imdb = imdbOf(item);
    const found = imdb ? await get(`find/${imdb}?external_source=imdb_id`) : null;
    const path = core('trailerPath', { find: found, series: item?.type !== 'movie', tmdbId: item?.moviedb_id ?? null });
    if (!path) return null;
    const videos = await get(`${path}/videos?include_video_language=en,null`);
    return Array.isArray(videos?.results) ? videos.results : null;
};

// The YouTube id of the title's trailer, or null (also while it's being looked up).
export const useTrailer = (item: any): string | null => {
    const imdb = imdbOf(item);
    const cacheKey = imdb ?? (item?.id ? String(item.id) : null);
    const [id, setId] = useState<string | null>(cacheKey ? cache.get(cacheKey) ?? null : null);
    // The core hands over a new object on every update; only a different title starts a new lookup.
    const itemRef = useRef(item);
    itemRef.current = item;
    useEffect(() => {
        const item = itemRef.current;
        if (!item || !cacheKey) {
            setId(null);
            return;
        }
        if (cache.has(cacheKey)) {
            setId(cache.get(cacheKey) ?? null);
            return;
        }
        let live = true;
        tmdbVideos(item)
            .catch(() => null)
            .then((videos) => {
                let result: string | null = null;
                try {
                    result = core('trailerPick', { videos, meta: item }) ?? null;
                } catch (_e) {
                    result = null;
                }
                cache.set(cacheKey, result);
                if (live) setId(result);
            });
        return () => { live = false; };
    }, [cacheKey]);
    return id;
};

export const TrailerPlayer = ({ id, onClose }: { id: string, onClose: () => void }) => {
    const src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}?autoplay=1&rel=0&modestbranding=1&origin=${encodeURIComponent(window.location.origin)}`;
    return (
        <div className={styles['overlay']} onClick={onClose}>
            <div className={styles['trailer']}>
                <button className={styles['back']} onClick={onClose} aria-label={'Back'} autoFocus />
                <iframe
                    className={styles['trailer-video']}
                    src={src}
                    title={'Trailer'}
                    allow={'autoplay; encrypted-media; fullscreen; picture-in-picture'}
                    referrerPolicy={'strict-origin-when-cross-origin'}
                    allowFullScreen
                />
            </div>
        </div>
    );
};
