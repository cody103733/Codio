// Podcasts (DESIGN.md "Podcasts"), opened from Music: Continue listening, New episodes from the shows you follow, Your
// shows and Top podcasts, and a search for shows. A show's page has Follow, Play latest and its episodes, newest first.

import React, { useEffect, useRef, useState } from 'react';
import classnames from 'classnames';
import { useLocation, useNavigate, useParams } from 'react-router';
import { NavBar, CodioButton, Spinner, Strip, styles } from '../components';
import { musicStyles as m, Cover, Tile } from './parts';
import { addToQueue, pause, playNext, playQueue, resume, usePlayer } from './player';
import type { MusicTrack } from './types';
import {
    episodeLine, episodeNotes, episodeShow, fraction, inProgress, isFollowed, isPlayed, loadFeed, newEpisodes, searchPodcasts,
    setFollowed, setPlayed, topPodcasts, usePodcasts, type PodcastFeed, type PodcastShow,
} from './podcastData';

export const openShow = (navigate: (to: string, o?: any) => void, s: PodcastShow) =>
    navigate(`/music/podcast/${encodeURIComponent(s.id)}`, { state: { show: s } });

// An episode in a list. Click plays it (or pauses it while it plays).
const EpisodeRow = ({ track, withShow }: { track: MusicTrack, withShow?: boolean }) => {
    usePodcasts();
    const player = usePlayer();
    const navigate = useNavigate();
    const [open, setOpen] = useState(false);
    const now = player.queue[player.index];
    const current = !!now && now.id === track.id;
    const f = fraction(track);
    const notes = episodeNotes(track);
    const show = episodeShow(track);
    const play = () => {
        if (current) { if (player.playing) pause(); else resume(); return; }
        playQueue([track], 0, false);
    };
    return (
        <div>
            <div
                className={classnames(m['track'], m['episode'], { [m['current']]: current, [m['played']]: isPlayed(track) })}
                role={'button'} tabIndex={0} onClick={play}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); play(); } }}
            >
                {withShow ? <Cover src={track.artworkURL} label={track.artist} /> : null}
                <div className={m['track-text']}>
                    {withShow ? <div className={m['track-sub']}>{track.artist}</div> : null}
                    <div className={m['track-title']}>{track.title}</div>
                    <div className={m['track-sub']}>{(current ? (player.playing ? 'Playing · ' : 'Paused · ') : '') + episodeLine(track)}</div>
                    {f !== null && f > 0 && f < 1 ? <div className={m['episode-bar']}><div style={{ width: `${f * 100}%` }} /></div> : null}
                </div>
                <div className={m['track-actions']}>
                    <button className={m['mini-button']} onClick={(e) => { e.stopPropagation(); setPlayed(track, !isPlayed(track)); }}>{isPlayed(track) ? 'Mark as not played' : 'Mark as played'}</button>
                    <button className={m['mini-button']} onClick={(e) => { e.stopPropagation(); playNext(track); }}>Play next</button>
                    <button className={m['mini-button']} onClick={(e) => { e.stopPropagation(); addToQueue(track); }}>Add to queue</button>
                    {notes ? <button className={m['mini-button']} onClick={(e) => { e.stopPropagation(); setOpen(!open); }}>{open ? 'Hide notes' : 'Notes'}</button> : null}
                    {withShow && show ? <button className={m['mini-button']} onClick={(e) => { e.stopPropagation(); openShow(navigate, show); }}>Go to show</button> : null}
                </div>
            </div>
            {open && notes ? <div className={m['episode-notes']}>{notes}</div> : null}
        </div>
    );
};

const ShowTiles = ({ list }: { list: PodcastShow[] }) => {
    const navigate = useNavigate();
    return (
        <Strip className={m['row-strip']}>
            {list.map((s) => <Tile key={s.id} title={s.title} sub={s.author} art={s.artworkURL} onClick={() => openShow(navigate, s)} />)}
        </Strip>
    );
};

// Kept for the rest of the run, so coming back is instant.
let topCache: PodcastShow[] | null = null;
let freshCache: { key: string, at: number, list: MusicTrack[] } | null = null;

export const Podcasts = () => {
    const navigate = useNavigate();
    const store = usePodcasts();
    const [query, setQuery] = useState('');
    const [results, setResults] = useState<PodcastShow[] | null>(null);
    const [searching, setSearching] = useState(false);
    const [failed, setFailed] = useState(false);
    const [top, setTop] = useState<PodcastShow[] | null>(topCache);
    const [fresh, setFresh] = useState<MusicTrack[] | null>(freshCache ? freshCache.list : null);
    const request = useRef(0);
    const input = useRef<HTMLInputElement>(null);
    const followKey = store.follows.map((s) => s.id).join(',');

    useEffect(() => { input.current?.focus(); }, []);
    useEffect(() => {
        if (topCache) return;
        topPodcasts().then((l) => { if (l.length > 0) topCache = l; setTop(l); });
    }, []);
    useEffect(() => {
        if (freshCache && freshCache.key === followKey && Date.now() - freshCache.at < 30 * 60 * 1000) { setFresh(freshCache.list); return; }
        let cancelled = false;
        newEpisodes().then((list) => {
            freshCache = { key: followKey, at: Date.now(), list };
            if (!cancelled) setFresh(list);
        });
        return () => { cancelled = true; };
    }, [followKey]);
    useEffect(() => {
        const q = query.trim();
        const timer = setTimeout(() => {
            const id = ++request.current;
            if (!q) { setResults(null); setSearching(false); return; }
            setSearching(true);
            searchPodcasts(q).then((l) => { if (id === request.current) { setResults(l); setFailed(false); setSearching(false); } },
                () => { if (id === request.current) { setResults([]); setFailed(true); setSearching(false); } });
        }, 400);
        return () => clearTimeout(timer);
    }, [query]);

    const going = inProgress(store);
    return (
        <div className={classnames(styles['codio'], styles['flat'])}>
            <div className={styles['page-scroll']}>
                <div className={m['music']}>
                    <button className={m['back']} onClick={() => navigate('/music')}>‹ Music</button>
                    <div className={m['head']}>
                        <div className={m['title']}>Podcasts</div>
                        <input
                            ref={input} className={m['search-input']} value={query} placeholder={'Search podcasts'} spellCheck={false} maxLength={120}
                            onChange={(e) => setQuery(e.target.value)}
                        />
                    </div>
                    {query.trim() ? (
                        <>
                            {searching && !results ? <div className={m['center']}><Spinner /></div> : null}
                            {results && results.length === 0 && !searching ?
                                <div className={m['note']}>{failed ? 'Couldn\'t reach the podcast directory. Check your connection.' : `No shows found for “${query.trim()}”.`}</div> : null}
                            {results && results.length > 0 ? (
                                <div className={m['tracks']}>
                                    {results.map((s) => (
                                        <div key={s.id} className={m['track']} role={'button'} tabIndex={0} onClick={() => openShow(navigate, s)}
                                            onKeyDown={(e) => { if (e.key === 'Enter') openShow(navigate, s); }}>
                                            <Cover src={s.artworkURL} label={s.title} />
                                            <div className={m['track-text']}>
                                                <div className={m['track-title']}>{s.title}</div>
                                                <div className={m['track-sub']}>{s.author}</div>
                                            </div>
                                            {isFollowed(s) ? <span className={m['track-time']}>Following</span> : null}
                                        </div>
                                    ))}
                                </div>
                            ) : null}
                        </>
                    ) : (
                        <>
                            {going.length > 0 ? (
                                <>
                                    <div className={m['section-title']}>Continue listening</div>
                                    <div className={m['tracks']}>{going.slice(0, 5).map((t) => <EpisodeRow key={t.id} track={t} withShow />)}</div>
                                </>
                            ) : null}
                            {store.follows.length > 0 ? (
                                <>
                                    <div className={m['section-title']}>New episodes</div>
                                    {fresh === null ? <div className={m['center']}><Spinner /></div> : null}
                                    {fresh !== null && fresh.length === 0 ? <div className={m['note']}>Nothing new in the last two months.</div> : null}
                                    {fresh && fresh.length > 0 ? <div className={m['tracks']}>{fresh.slice(0, 12).map((t) => <EpisodeRow key={t.id} track={t} withShow />)}</div> : null}
                                    <div className={m['section-title']}>Your shows</div>
                                    <ShowTiles list={store.follows} />
                                </>
                            ) : <div className={m['note']}>Follow a show and its new episodes show up here. Podcasts are free: they come straight from each show's own feed.</div>}
                            <div className={m['section-title']}>Top podcasts</div>
                            {top === null ? <div className={m['center']}><Spinner /></div> : null}
                            {top !== null && top.length === 0 ? <div className={m['note']}>Couldn't load the top podcasts (no connection?). Search for a show to start.</div> : null}
                            {top && top.length > 0 ? <ShowTiles list={top} /> : null}
                        </>
                    )}
                </div>
            </div>
            <NavBar current={4} solid />
        </div>
    );
};

export const PodcastShowPage = () => {
    const { id = '' } = useParams();
    const location = useLocation();
    const navigate = useNavigate();
    const store = usePodcasts();
    const given: PodcastShow = (location.state as any)?.show ?? store.follows.find((s) => s.id === id) ?? { id, title: '', author: '' };
    const [feed, setFeed] = useState<PodcastFeed | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [shown, setShown] = useState(50);
    const [more, setMore] = useState(false);
    useEffect(() => {
        let cancelled = false;
        setFeed(null);
        setError(null);
        loadFeed(given).then((f) => { if (!cancelled) setFeed(f); }, (e) => { if (!cancelled) setError(e instanceof Error ? e.message : 'Couldn\'t load this show\'s episodes'); });
        return () => { cancelled = true; };
    }, [id]);
    const show = feed ? feed.show : given;
    const on = store.follows.some((s) => s.id === show.id);
    const episodes = feed ? feed.episodes : [];
    return (
        <div className={classnames(styles['codio'], styles['flat'])}>
            <div className={styles['page-scroll']}>
                <div className={m['music']}>
                    <button className={m['back']} onClick={() => navigate(-1)}>‹ Back</button>
                    <div className={m['hero']}>
                        <Cover src={show.artworkURL} label={show.title || 'Podcast'} />
                        <div>
                            <div className={m['hero-kind']}>Podcast</div>
                            <div className={m['hero-title']}>{show.title}</div>
                            <div className={m['hero-sub']}>{[show.author, episodes.length > 0 ? `${episodes.length} episodes` : null].filter(Boolean).join(' · ')}</div>
                            <div className={m['hero-actions']}>
                                <CodioButton label={on ? '✓ Following' : '+ Follow'} primary={!on} onClick={() => setFollowed(show, !on)} />
                                {episodes.length > 0 ? <CodioButton label={'Play latest'} play onClick={() => playQueue([episodes[0]], 0, false)} /> : null}
                            </div>
                            {show.about ? <div className={classnames(m['show-about'], { [m['open']]: more })} onClick={() => setMore(!more)}>{show.about}</div> : null}
                        </div>
                    </div>
                    {error ? <div className={m['error']}>{error}</div> : null}
                    {!feed && !error ? <div className={m['center']}><Spinner /></div> : null}
                    {feed && episodes.length === 0 ? <div className={m['note']}>This show has no episodes to play.</div> : null}
                    {episodes.length > 0 ? (
                        <>
                            <div className={m['section-title']}>Episodes</div>
                            <div className={m['tracks']}>{episodes.slice(0, shown).map((t) => <EpisodeRow key={t.id} track={t} />)}</div>
                            {episodes.length > shown ? <button className={m['mini-button']} onClick={() => setShown(shown + 100)}>Show more episodes</button> : null}
                        </>
                    ) : null}
                </div>
            </div>
            <NavBar current={4} solid />
        </div>
    );
};
