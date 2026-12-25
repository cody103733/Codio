// Codio title page (as on Android TV): artwork, Play / Resume and "Choose a source", seasons and episodes.
// Sources start loading as soon as the page opens (and for the episode you rest on), and the best
// source's link is warmed up, so Play starts with little or no searching.
// Play shows Codio's own "finding the best version" screen; "Choose a source" is Codio's own list.

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import classnames from 'classnames';
import { useLocation, useNavigate, useParams } from 'react-router';
import { useProfile, useMetaDetails, useEngine } from 'codio/engine';
import { limits } from 'codio/engine/limits';
import { useRouteActive } from 'codio/app/routeActive';
import { useAutoPlaySettings, rankStreams, startQueue, clearQueue, toPath, withCap, wantFromVideoId, codioCore, type Candidate } from 'codio/autoplay';
import { notedMeta, backgroundOf, logoOf, infoLine, qualityLabel, type Meta, type Video } from './api';
import { Backdrop, TitleArt, CodioButton, Chip, Spinner, Strip, useEscape, styles, DownloadBadge } from './components';
import {
    QUALITIES, dlKey, formatBytes, optionsFrom, progressOf, queueDownloads, startDownload, useDownloadMap, usePlayDownload,
    type DlOption, type Download,
} from './downloads';
import { useTrailer, TrailerPlayer } from './Trailer';
import { labelOf, menus, type MenuItem } from './menus';
import { Row } from './Home';
import { RateButton } from './Rating';
import { moreLikeThis, type PickRow } from './forYouData';
import { useOpen } from './useCodio';

type Source = {
    link: string,
    addon: string,
    name: string | null,
    description: string | null,
    rank: number,
    quality: string | null,
    cached: boolean,
    mbps: number | null,
};

const metaKnownYet = (details: any, offline: Meta | null) => !!offline || ['Ready', 'Err'].includes(details.metaItem?.content?.type);

const toMeta = (item: any): Meta => {
    const links: any[] = Array.isArray(item?.links) ? item.links : [];
    const byCategory = (category: string) => links.filter((l) => l && l.category === category).map((l) => String(l.name));
    const rating = links.find((l) => l && l.category === 'imdb');
    const videos: Video[] = (Array.isArray(item?.videos) ? item.videos : []).map((v: any) => ({
        id: String(v.id),
        title: typeof v.title === 'string' ? v.title : '',
        thumbnail: typeof v.thumbnail === 'string' && v.thumbnail.length > 0 ? v.thumbnail : null,
        overview: typeof v.overview === 'string' && v.overview.length > 0 ? v.overview : null,
        season: typeof v.season === 'number' ? v.season : 0,
        episode: typeof v.episode === 'number' ? v.episode : 0,
    }));
    videos.sort((a, b) => a.season !== b.season ? a.season - b.season : a.episode - b.episode);
    return {
        id: String(item?.id ?? ''),
        type: String(item?.type ?? 'movie'),
        name: String(item?.name ?? ''),
        poster: item?.poster ?? null,
        background: item?.background ?? null,
        logo: item?.logo ?? null,
        description: item?.description ?? null,
        releaseInfo: item?.releaseInfo ?? null,
        runtime: item?.runtime ?? null,
        imdbRating: rating && rating.name ? String(rating.name) : null,
        genres: byCategory('Genres').slice(0, 4),
        cast: byCategory('Cast').slice(0, 5),
        videos,
    };
};

const warmed = new Set<string>();

// The visits to this page that started playing by themselves (?autoplay=1). Going back to one from the player must not
// start it again: after an episode ran on into the next, Back played the earlier one again.
const autoplayed = new Set<string>();

// An addon's sources with its name on them, made once per answer.
const named = new WeakMap<object, any[]>();
const withAddon = (s: any): any[] => {
    const list = s.content.content;
    let kept = named.get(list);
    if (!kept) {
        kept = list.map((stream: any) => ({ ...stream, addonName: s.addon.manifest.name, addonUrl: s.addon.transportUrl })) as any[];
        named.set(list, kept);
    }
    return kept;
};

// Ask the debrid service for the first bytes of the best source, so the player's request is answered fast.
const warmUp = (url: string | null) => {
    if (!url || !/^https?:/.test(url) || warmed.has(url)) return;
    warmed.add(url);
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = setTimeout(() => controller?.abort(), 20000);
    fetch(url, { mode: 'no-cors', headers: { Range: 'bytes=0-1' }, signal: controller?.signal, cache: 'no-store' })
        .then(() => controller?.abort(), () => { /* best effort */ })
        .finally(() => clearTimeout(timer));
};

type PlayState = null | { videoId: string, phase: 'searching' | 'starting' | 'failed', text: string };

type DlPick = null | { kind: 'one', videoId: string } | { kind: 'season', season: number };

// Without internet the title's page is built from what was saved with its downloads.
const offlineMeta = (list: Download[], type: string, id: string): Meta | null => {
    if (list.length === 0) return null;
    const first = list[0];
    const videos: Video[] = type === 'movie' ? [] : list.map((d) => ({
        id: d.videoId,
        title: d.episodeTitle ?? '',
        thumbnail: d.thumb ?? null,
        overview: null,
        released: null,
        season: d.season ?? 0,
        episode: d.episode ?? 0,
    })).sort((a, b) => a.season !== b.season ? a.season - b.season : a.episode - b.episode);
    return {
        id, type, name: first.name, poster: first.poster ?? null, background: type === 'movie' ? first.thumb ?? null : null, logo: null, description: null,
        releaseInfo: null, runtime: null, imdbRating: null, genres: [], cast: [], videos,
    };
};

const Detail = () => {
    const params = useParams();
    const location = useLocation();
    const navigate = useNavigate();
    const routeActive = useRouteActive();
    const profile = useProfile() as any;
    const [settings] = useAutoPlaySettings();
    const type = params.type ?? 'movie';
    const id = params.id ?? '';
    const urlVideoId = typeof params.videoId === 'string' && params.videoId.length > 0 ? params.videoId : null;
    const search = useMemo(() => new URLSearchParams(location.search), [location.search]);

    // Which video's sources to load: the movie, the episode Play would start, or the episode you rest on.
    const [target, setTarget] = useState<string | null>(urlVideoId ?? (type === 'movie' ? id : null));
    useEffect(() => {
        setTarget(urlVideoId ?? (type === 'movie' ? id : null));
    }, [type, id, urlVideoId]);
    const urlParams = useMemo(() => ({ type, id, videoId: target ?? undefined }), [type, id, target]);
    const loaded = useMetaDetails(urlParams as any) as any;
    // The engine keeps the last title's page until this one has loaded, and this page is reused when you go from one
    // title to another (or come back from the player). Its episodes, progress and name must never stand in for this
    // title's: a Continue Watching press started the old show's episode (Psych played an anime) and saved that episode
    // as Psych's progress, so it happened again on every press.
    const own = loaded?.selected?.metaPath?.id === id && loaded?.selected?.metaPath?.type === type;
    const metaDetails = own ? loaded : { ...loaded, metaItem: null, libraryItem: null, streams: [], selected: null };

    const ready = metaDetails.metaItem?.content?.type === 'Ready' ? metaDetails.metaItem.content.content : null;
    const metaBase: string | null = metaDetails.metaItem?.addon?.transportUrl ?? null;
    const downloads = useDownloadMap();
    const playDownload = usePlayDownload();
    const myDownloads = useMemo(() => downloads.entries.filter((d) => d.type === type && d.metaId === id), [downloads.entries, type, id]);
    const offline = useMemo(() => metaDetails.metaItem?.content?.type === 'Err' ? offlineMeta(myDownloads.filter((d) => d.state === 'done'), type, id) : null, [metaDetails.metaItem?.content?.type, myDownloads, type, id]);
    const metaFailed = metaDetails.metaItem?.content?.type === 'Err' && !offline;
    const meta = useMemo<Meta>(() => ready ? toMeta(ready) : offline ?? {
        id, type, name: '', poster: null, background: null, logo: null, description: null, releaseInfo: null,
        runtime: null, imdbRating: null, genres: [], cast: [], videos: [],
    }, [ready, offline, id, type]);
    // Only for the top of the page while the details load: what the list you came from showed.
    const early = metaKnownYet(metaDetails, offline) ? null : notedMeta(type, id);
    const top = early ?? meta;
    const isSeries = meta.type !== 'movie' && meta.videos.length > 0;
    // An episode in the address that isn't one of this show's (old progress saved by the bug above): play where the
    // show really is instead.
    const badVideoId = isSeries && urlVideoId !== null && urlVideoId !== id && !meta.videos.some((v) => v.id === urlVideoId);
    const metaKnown = !!(ready || offline || metaFailed);
    const goodVideoId = badVideoId ? null : urlVideoId;
    const library = metaDetails.libraryItem;
    const core = useEngine() as any;
    const inList = ready ? !!ready.inLibrary : false;
    const trailer = useTrailer(ready);
    const [showTrailer, setShowTrailer] = useState(false);
    const toggleList = useCallback(() => {
        if (!ready) return;
        core.transport.dispatch({ action: 'Ctx', args: inList ? { action: 'RemoveFromLibrary', args: ready.id } : { action: 'AddToLibrary', args: ready } });
    }, [ready, inList]);

    // What Play plays: the shared core's rule (playTarget), the same on every Codio app. It says to wait while a show's
    // episodes aren't in: the show's own id is never a video to play (another video came, saved over your spot).
    const playTarget = useMemo<{ videoId?: string, wait?: boolean }>(() => {
        const state = library?.state;
        return codioCore()?.call('playTarget', {
            type, id,
            videos: meta.videos.map((v) => ({ id: v.id, season: v.season, episode: v.episode, released: v.released })),
            full: !!(ready || offline),
            now: Date.now(),
            entry: state?.video_id ? { videoId: state.video_id, offset: state.timeOffset ?? 0, duration: state.duration ?? 0, watched: (state.flaggedWatched ?? 0) > 0 } : null,
        }) ?? { wait: true };
    }, [type, id, meta.videos, ready, offline, library]);
    const resumeVideo = useMemo<Video | null>(() => meta.videos.find((v) => v.id === playTarget.videoId) ?? null, [meta.videos, playTarget]);

    // ---- Seasons and episodes
    const seasons = useMemo(() => {
        const list = Array.from(new Set(meta.videos.map((v) => v.season)));
        if (list.length > 1 && list[0] === 0) list.push(list.shift() as number);
        return list;
    }, [meta.videos]);
    const [season, setSeason] = useState<number | null>(null);
    useEffect(() => {
        if (seasons.length === 0) return;
        setSeason((current) => current !== null && seasons.includes(current) ? current : (resumeVideo ? resumeVideo.season : seasons[0]));
    }, [seasons, resumeVideo]);
    const episodes = useMemo(() => meta.videos.filter((v) => v.season === season), [meta.videos, season]);
    const [episodeFocus, setEpisodeFocus] = useState<Video | null>(null);
    const [lifted, setLifted] = useState(false);

    // ---- More like this, at the bottom. Made once the page is drawn: it compares the whole movie list.
    const { open: openTitle, play: playTitle } = useOpen();
    const [more, setMore] = useState<PickRow[]>([]);
    const [atMore, setAtMore] = useState(false);
    useEffect(() => {
        setMore([]);
        setAtMore(false);
        const timer = setTimeout(() => setMore(moreLikeThis(id)), 400);
        return () => clearTimeout(timer);
    }, [id]);
    const movedAt = useRef(0);
    // The wheel moves the page between its parts: the top, the episodes, More like this. One part at a time.
    const onWheel = (e: React.WheelEvent) => {
        if (play || showSources || e.shiftKey || e.deltaY === 0) return;
        if (Date.now() - movedAt.current < 420) return;
        const down = e.deltaY > 0;
        if (down && isSeries && !lifted) setLifted(true);
        else if (down && more.length > 0 && !atMore) setAtMore(true);
        else if (!down && atMore) setAtMore(false);
        else if (!down && lifted) setLifted(false);
        else return;
        movedAt.current = Date.now();
    };

    // ---- Sources, in auto-play's order first
    const runtime = useMemo(() => {
        const v = Array.isArray(ready?.videos) ? ready.videos.find((x: any) => x.id === target) : null;
        return typeof v?.runtime === 'string' ? v.runtime : meta.runtime;
    }, [ready, target, meta.runtime]);
    const streamsFor = metaDetails.selected?.streamPath?.id ?? null;
    const loadingAddons = (metaDetails.streams ?? []).filter((s: any) => s.content.type === 'Loading').length;
    const streamLists = useMemo<any[][]>(() => (metaDetails.streams ?? [])
        .filter((s: any) => s.content.type === 'Ready')
        .map(withAddon), [metaDetails.streams]);
    const allStreams = useMemo(() => streamLists.flat(), [streamLists]);
    // The episode these sources are for: another episode's files never auto-play, another show's go last (AutoPlay/episode.ts).
    const want = useMemo(() => wantFromVideoId(streamsFor, meta.name || null), [streamsFor, meta.name]);
    const ranked = useMemo<Candidate[]>(() => rankStreams(streamLists, withCap(settings), { runtime, audioLanguage: profile?.settings?.audioLanguage, want }), [streamLists, settings, runtime, profile?.settings?.audioLanguage, want]);
    const [showSources, setShowSources] = useState<string | null>(null);
    // The Sources list: its order and badges are the core's (sourceRows). Made only while the list is open, since a
    // popular film has thousands.
    const listOpen = showSources !== null;
    const sources = useMemo<Source[]>(() => {
        const core = codioCore();
        if (!listOpen || !core) return [];
        const byLink = new Map<string, any>();
        const streams = allStreams.map((s: any) => {
            const link = s.deepLinks.player;
            if (!byLink.has(link)) byLink.set(link, s);
            return { href: link, url: s.url, name: s.name, description: s.description ?? s.title };
        });
        try {
            return core.sourceRows(streams, ranked).map(({ href, rank, quality, cached, mbps }) => {
                const s = byLink.get(href);
                return {
                    link: href,
                    addon: s.addonName,
                    name: typeof s.name === 'string' ? s.name : null,
                    description: typeof s.description === 'string' ? s.description : typeof s.title === 'string' ? s.title : null,
                    rank, quality, cached, mbps,
                };
            });
        } catch (e) {
            console.error(e);
            return [];
        }
    }, [listOpen, allStreams, ranked]);
    // What Play would start.
    const best = ranked.length > 0 ? ranked[0] : undefined;
    const bestUrl = useMemo<string | null>(() => best ? allStreams.find((s: any) => s.deepLinks.player === best.link)?.url ?? null : null, [allStreams, best]);
    const sourcesReady = streamsFor !== null && streamsFor === target;
    useEffect(() => {
        if (sourcesReady && settings.enabled && best?.cached) warmUp(bestUrl);
    }, [sourcesReady, best, bestUrl, settings.enabled]);

    // ---- Play
    const [play, setPlay] = useState<PlayState>(null);
    const playKey = (videoId: string) => [type, id, videoId].join('/');
    const preferred = settings.preferredQuality === '2160p' ? '4K' : settings.preferredQuality;

    const downloadOf = useCallback((videoId: string) => downloads.map.get(dlKey(type, id, videoId)) ?? null, [downloads.map, type, id]);
    const startPlay = useCallback((videoId: string) => {
        const local = downloadOf(videoId);
        if (local && local.state === 'done') {
            playDownload(local);
            return;
        }
        const playerType = profile?.settings?.playerType;
        const externalPlayer = typeof playerType === 'string' && playerType.length > 0 && playerType !== 'internal';
        if (!settings.enabled || externalPlayer) {
            setShowSources(videoId);
            setTarget(videoId);
            return;
        }
        setTarget(videoId);
        setPlay({ videoId, phase: 'searching', text: `Finding the best ${preferred} version…` });
    }, [settings.enabled, profile.settings.playerType, preferred, downloadOf, playDownload]);

    // Back from the player: the page is in front again, so drop the loading screen. This must come before the
    // ?autoplay=1 effect below: the next episode replaces the player with this page (?next=1), so both run in the same
    // update, and in the other order this one cancelled the next episode as soon as it started.
    const wasActive = useRef(routeActive);
    useEffect(() => {
        if (routeActive && !wasActive.current) {
            setPlay(null);
            setShowSources(null);
        }
        wasActive.current = routeActive;
    }, [routeActive]);
    // Another title in the same page: nothing of the last one's may carry over.
    const shownId = useRef(`${type}/${id}`);
    useEffect(() => {
        if (shownId.current === `${type}/${id}`) return;
        shownId.current = `${type}/${id}`;
        setPlay(null);
        setShowSources(null);
        setDlPick(null);
        setLifted(false);
        setEpisodeFocus(null);
    }, [type, id]);

    // ?autoplay=1 (Play on Home, an episode, Continue Watching) starts as soon as the page opens. A show waits for its
    // episodes, so an episode id that isn't this show's never plays.
    useEffect(() => {
        if (search.get('autoplay') !== '1') return;
        const handledKey = location.key;
        if (autoplayed.has(handledKey)) return;
        if (type !== 'movie' && !metaKnown) return;
        const videoId = badVideoId ? null : urlVideoId ?? (type === 'movie' ? id : null);
        if (videoId) {
            autoplayed.add(handledKey);
            startPlay(videoId);
        } else if (isSeries && resumeVideo) {
            autoplayed.add(handledKey);
            startPlay(resumeVideo.id);
        }
    }, [search, location.key, urlVideoId, badVideoId, metaKnown, type, id, isSeries, resumeVideo, startPlay]);
    useEffect(() => {
        if (search.get('sources') === '1') setShowSources(goodVideoId ?? (type === 'movie' ? id : resumeVideo?.id ?? null));
    }, [search]);

    // Wait for slow addons, but not forever: the core says when there is enough to pick from (autoplayReady), asked
    // again whenever an addon answers and a few times a second in between.
    const searching = !!play && play.phase === 'searching' && sourcesReady && streamsFor === play.videoId;
    const anySources = allStreams.length > 0;
    const firstSources = useRef(0);
    useEffect(() => {
        firstSources.current = searching && anySources ? performance.now() : 0;
    }, [searching, play?.videoId, anySources]);
    const enough = () => !!codioCore()?.call('autoplayReady', {
        loading: loadingAddons > 0,
        waitedMs: firstSources.current > 0 ? performance.now() - firstSources.current : 0,
        topQuality: ranked[0]?.quality ?? null,
        count: ranked.length,
        settings,
    });
    const enoughNow = useRef(enough);
    enoughNow.current = enough;
    const [waited, setWaited] = useState(false);
    useEffect(() => {
        setWaited(false);
        if (!searching || !anySources) return;
        const timer = setInterval(() => {
            if (!enoughNow.current()) return;
            clearInterval(timer);
            setWaited(true);
        }, 200);
        return () => clearInterval(timer);
    }, [searching, play?.videoId, anySources]);
    // When none of the sources in so far fit (only torrents, say) while a slower addon (debrid) is still answering,
    // keep waiting for it instead of giving up, but no longer than the core's limit.
    const [waitedLong, setWaitedLong] = useState(false);
    useEffect(() => {
        setWaitedLong(false);
        if (!play || play.phase !== 'searching') return;
        const timer = setTimeout(() => setWaitedLong(true), limits().playWaitMaxMs);
        return () => clearTimeout(timer);
    }, [play?.phase, play?.videoId]);

    useEffect(() => {
        if (!play || !searching) return;
        const nothingFits = ranked.length === 0 && (loadingAddons === 0 || waitedLong);
        if (!nothingFits && !enough()) {
            const text = `Checking ${allStreams.length} sources…`;
            // The same text again must stay the same object: this effect follows it, and would run without end.
            if (anySources) setPlay((p) => p && p.phase === 'searching' && p.text !== text ? { ...p, text } : p);
            return;
        }
        if (ranked.length === 0) {
            setPlay({ ...play, phase: 'failed', text: allStreams.length > 0 ? `None of the ${allStreams.length} sources match your auto-play settings.` : 'Couldn\'t find a source.' });
            return;
        }
        startQueue(playKey(play.videoId), ranked);
        const q = qualityLabel(ranked[0].quality);
        setPlay({ ...play, phase: 'starting', text: `Starting${q ? ` in ${q}` : ''}…` });
        // Opened by the player for the next episode (?next=1): the player takes this page's place, so a night of
        // episodes doesn't pile up pages behind it.
        navigate(toPath(ranked[0].link), { replace: search.get('next') === '1' });
    }, [search, play, searching, loadingAddons, ranked, waited, waitedLong, allStreams.length, settings]);

    const playSource = (source: Source, videoId: string) => {
        clearQueue();
        const q = qualityLabel(source.quality);
        setShowSources(null);
        setPlay({ videoId, phase: 'starting', text: `Starting${q ? ` in ${q}` : ''}…` });
        navigate(toPath(source.link));
    };

    const goBack = useCallback(() => {
        if (window.history.state?.idx > 0) navigate(-1);
        else navigate('/', { replace: true });
    }, [navigate]);

    useEscape(() => {
        if (!routeActive) return false;
        if (showTrailer) { setShowTrailer(false); return true; }
        if (play) { setPlay(null); return true; }
        if (showSources) { setShowSources(null); return true; }
        if (dlPick) { setDlPick(null); return true; }
        if (lifted) { setLifted(false); return true; }
        goBack();
        return true;
    }, routeActive);

    // ---- Downloads (debrid / direct links only)
    const [dlPick, setDlPick] = useState<DlPick>(null);
    // Series: load the sources of the episode Play would start, or of the one you rest on for a moment. Never while an
    // episode you picked is starting (or its sources/downloads are open): that pulled the sources back to the Continue
    // Watching episode, so the one you chose never started.
    useEffect(() => {
        if (!isSeries || goodVideoId || play || showSources || dlPick) return;
        const want = lifted && episodeFocus ? episodeFocus.id : resumeVideo?.id ?? null;
        if (!want || want === target) return;
        const timer = setTimeout(() => setTarget(want), lifted ? 900 : 0);
        return () => clearTimeout(timer);
    }, [isSeries, goodVideoId, lifted, episodeFocus, resumeVideo, target, play, showSources, dlPick]);
    const addToLibrary = () => {
        if (ready && !inList) core.transport.dispatch({ action: 'Ctx', args: { action: 'AddToLibrary', args: ready } });
    };
    const entryFor = (videoId: string) => {
        const v = meta.videos.find((x) => x.id === videoId && videoId !== meta.id);
        return {
            key: dlKey(type, id, videoId),
            type,
            metaId: id,
            videoId,
            name: meta.name,
            poster: meta.poster,
            season: v ? v.season : undefined,
            episode: v ? v.episode : undefined,
            episodeTitle: v ? v.title || null : null,
            thumb: v ? v.thumbnail ?? backgroundOf(meta) : backgroundOf(meta),
            metaBase,
        };
    };
    const downloadOne = (videoId: string, option: DlOption) => {
        addToLibrary();
        setDlPick(null);
        startDownload({ ...entryFor(videoId), url: option.url, quality: option.quality, wantQuality: option.quality, bytes: option.bytes, streamBase: option.streamBase });
    };
    const downloadSeason = (seasonNumber: number, quality: string) => {
        addToLibrary();
        setDlPick(null);
        const list = meta.videos.filter((v) => v.season === seasonNumber).map((v) => ({ ...entryFor(v.id), wantQuality: quality }));
        queueDownloads(list);
    };
    const pickOne = (videoId: string) => {
        setTarget(videoId);
        setDlPick({ kind: 'one', videoId });
    };
    const dlOptions = useMemo(() => dlPick?.kind === 'one' && streamsFor === dlPick.videoId ? optionsFrom(allStreams) : [], [dlPick, streamsFor, allStreams]);
    const movieDownload = !isSeries ? downloadOf(urlVideoId ?? id) : null;
    const seasonDownloads = useMemo(() => isSeries && season !== null ? episodes.map((v) => downloadOf(v.id)).filter((d): d is Download => !!d && d.state !== 'failed') : [], [isSeries, season, episodes, downloadOf]);
    const downloadLabel = (d: Download | null) => {
        if (!d || d.state === 'failed') return '⬇ Download';
        if (d.state === 'done') return '✓ Downloaded';
        if (d.state === 'waiting') return 'Finding a source…';
        return `Downloading ${Math.round(progressOf(d) * 100)}%`;
    };
    // The chips below say which season it is, so the button only says what happened to it.
    const seasonLabel = () => {
        if (seasonDownloads.length === 0) return '⬇ Download season';
        const done = seasonDownloads.filter((d) => d.state === 'done').length;
        if (done === episodes.length) return '✓ Season downloaded';
        if (seasonDownloads.length < episodes.length && done === seasonDownloads.length) return '⬇ Download the rest';
        return `Downloading  ${done} of ${seasonDownloads.length}`;
    };
    const onDownloadMain = () => {
        if (!isSeries) {
            if (!movieDownload || movieDownload.state === 'failed') pickOne(urlVideoId ?? id);
            else navigate('/library?downloads=1');
        } else if (season !== null) {
            const pending = seasonDownloads.some((d) => d.state !== 'done');
            if (pending || seasonDownloads.length === episodes.length) navigate('/library?downloads=1');
            else setDlPick({ kind: 'season', season });
        }
    };
    const canDownload = downloads.available && (ready || (!isSeries && movieDownload));

    // ---- Labels
    const playWord = labelOf(menus().titleButtons, 'play') ?? 'Play'; // the core's word; Resume is this app's
    const playLabel = useMemo(() => {
        if (type !== 'movie' && !metaKnown) return playWord;
        if (!isSeries) {
            const offset = library?.state?.timeOffset ?? 0;
            const duration = library?.state?.duration ?? 0;
            return offset > 60000 && duration > 0 && offset / duration < 0.92 ? 'Resume' : playWord;
        }
        if (!resumeVideo) return playWord;
        const resuming = library?.state?.video_id === resumeVideo.id && (library?.state?.timeOffset ?? 0) > 0;
        return `${resuming ? 'Resume' : playWord}  S${resumeVideo.season} E${resumeVideo.episode}`;
    }, [isSeries, resumeVideo, library, type, metaKnown]);

    // Play or Sources pressed on a show before its episodes are in waits for them.
    const [pressed, setPressed] = useState<{ button: 'play' | 'sources', at: string } | null>(null);
    const here = `${type}/${id}`;
    const waitingForEpisodes = !!playTarget.wait && !metaFailed;

    const statusText = pressed && pressed.at === here && waitingForEpisodes ? 'Loading episodes…' : !sourcesReady ? (target ? 'Finding sources…' : '') :
        best ? `${qualityLabel(best.quality) ?? 'Ready'}${best.cached ? '  ·  instant' : ''}` :
            loadingAddons > 0 ? 'Finding sources…' : allStreams.length === 0 ? 'No sources found' : '';

    const onPlayMain = () => {
        if (waitingForEpisodes) {
            setPressed({ button: 'play', at: here });
            return;
        }
        if (type === 'series' && metaFailed) return;
        if (isSeries) {
            if (resumeVideo) startPlay(resumeVideo.id);
        } else {
            startPlay(urlVideoId ?? meta.id ?? id);
        }
    };
    const onChooseSource = () => {
        if (waitingForEpisodes) {
            setPressed({ button: 'sources', at: here });
            return;
        }
        if (type === 'series' && metaFailed) return;
        const videoId = isSeries ? (lifted && episodeFocus ? episodeFocus.id : resumeVideo?.id ?? null) : (urlVideoId ?? id);
        if (videoId) {
            setTarget(videoId);
            setShowSources(videoId);
        }
    };

    useEffect(() => {
        if (!pressed || waitingForEpisodes) return;
        setPressed(null);
        if (pressed.at !== here || !routeActive) return;
        if (pressed.button === 'play') onPlayMain();
        else onChooseSource();
    }, [pressed, waitingForEpisodes, here, routeActive]);

    const episodeLabel = (videoId: string) => {
        const v = meta.videos.find((x) => x.id === videoId);
        return v && videoId !== meta.id ? `S${v.season} E${v.episode}${v.title ? `  ·  ${v.title}` : ''}` : null;
    };

    const moreTop = isSeries ? 1160 : 800;
    const lift = atMore ? 600 - moreTop : lifted && isSeries ? -150 : 0;
    const shownEpisode = lifted && episodeFocus ? episodeFocus : null;

    // The buttons in the core's order and words (menus.ts). Download is Windows' own: it goes just before Sources.
    const titleButtons = menus().titleButtons;
    const buttonOf = (b: MenuItem) => {
        if (b.id === 'play') return <CodioButton key={b.id} label={playLabel} play primary autoFocus onClick={onPlayMain} />;
        if (b.id === 'library') return ready ? <CodioButton key={b.id} label={inList ? b.labelOn ?? b.label : b.label} onClick={toggleList} /> : null;
        if (b.id === 'rate') return ready ? <RateButton key={b.id} id={id} type={type} name={meta.name} /> : null;
        if (b.id === 'trailer') return ready && trailer ? <CodioButton key={b.id} label={b.label} onClick={() => setShowTrailer(true)} /> : null;
        if (b.id === 'sources') return offline ? null : <CodioButton key={b.id} label={b.label} onClick={onChooseSource} />;
        return null;
    };
    const download = canDownload ? <CodioButton key={'download'} label={isSeries ? seasonLabel() : downloadLabel(movieDownload)} onClick={onDownloadMain} /> : null;
    const buttons = titleButtons.flatMap((b) => b.id === 'sources' ? [download, buttonOf(b)] : [buttonOf(b)]);
    if (!titleButtons.some((b) => b.id === 'sources')) buttons.push(download);

    return (
        <div className={classnames(styles['codio'], styles['detail'])} onWheel={onWheel}>
            <Backdrop src={backgroundOf(top)} />
            <div className={styles['detail-body']} style={{ transform: `translateY(calc(var(--u) * ${lift}))` }}>
                <div className={styles['detail-top']}>
                    <button className={styles['back']} onClick={goBack} aria-label={'Back'} tabIndex={-1} />
                    {ready || offline || early ? <TitleArt meta={top} logo={logoOf(top)} width={640} height={200} textSize={72} className={styles['detail-art']} /> : null}
                    <div className={styles['meta-line']}>{ready || early ? infoLine(top) : ''}</div>
                    {
                        shownEpisode ?
                            <div>
                                <div className={styles['episode-heading']}>{`S${shownEpisode.season} E${shownEpisode.episode}${shownEpisode.title ? `  ·  ${shownEpisode.title}` : ''}`}</div>
                                {shownEpisode.overview ? <div className={classnames(styles['body'], styles['lines-3'])}>{shownEpisode.overview}</div> : null}
                            </div>
                            :
                            <div>
                                {top.description ? <div className={classnames(styles['body'], styles['lines-4'])}>{top.description}</div> : null}
                                {meta.cast.length > 0 ? <div className={styles['starring']}>{`Starring ${meta.cast.slice(0, 4).join(', ')}`}</div> : null}
                            </div>
                    }
                </div>
                <div className={styles['detail-buttons']} onFocus={() => { setLifted(false); setAtMore(false); }}>
                    {buttons}
                    <span className={styles['source-status']}>{movieDownload?.state === 'done' ? `Downloaded${movieDownload.quality ? `  ·  ${qualityLabel(movieDownload.quality)}` : ''}  ·  plays without internet` : movieDownload?.state === 'failed' ? `Download failed: ${movieDownload.error ?? ''}` : offline ? 'Offline  ·  showing your downloads' : statusText}</span>
                </div>
                {!ready && !metaFailed ? <div className={styles['detail-spinner']}><Spinner size={22} /></div> : null}
                {metaFailed ? <div className={styles['detail-error']}>Couldn't load this title.</div> : null}
                {
                    isSeries ?
                        <div className={styles['episodes-zone']} onFocus={(e) => { if (e.target.matches(':focus-visible')) { setLifted(true); setAtMore(false); } }}>
                            <Strip className={styles['season-strip']}>
                                {seasons.map((s) => <Chip key={s} label={s === 0 ? 'Specials' : `Season ${s}`} selected={s === season} onClick={() => setSeason(s)} />)}
                            </Strip>
                            <Strip className={styles['episode-strip']} resetKey={String(season)}>
                                {
                                    episodes.map((v) => {
                                        const progress = library?.state?.video_id === v.id && library.state.duration > 0 ? Math.min(1, library.state.timeOffset / library.state.duration) : 0;
                                        const d = downloadOf(v.id);
                                        return (
                                            <button
                                                key={v.id}
                                                className={styles['episode']}
                                                onMouseEnter={() => setEpisodeFocus(v)}
                                                onFocus={() => setEpisodeFocus(v)}
                                                onClick={() => startPlay(v.id)}
                                            >
                                                <div className={styles['episode-thumb']} style={{ backgroundImage: `url("${String(v.thumbnail ?? backgroundOf(meta) ?? '').replace(/"/g, '%22')}")` }}>
                                                    {progress > 0 ? <div className={styles['progress']}><div style={{ width: `${progress * 100}%` }} /></div> : null}
                                                    {
                                                        d && d.state !== 'failed' ?
                                                            <DownloadBadge done={d.state === 'done'} progress={progressOf(d)} className={styles['episode-badge']} />
                                                            : downloads.available && ready ?
                                                                <span
                                                                    className={styles['episode-download']}
                                                                    role={'button'}
                                                                    title={d?.state === 'failed' ? `Download failed: ${d.error ?? ''}. Download again` : 'Download this episode'}
                                                                    onClick={(event) => { event.stopPropagation(); pickOne(v.id); }}
                                                                >⬇</span>
                                                                : null
                                                    }
                                                </div>
                                                <div className={styles['episode-title']}>{`${v.episode}.  ${v.title || `Episode ${v.episode}`}`}</div>
                                            </button>
                                        );
                                    })
                                }
                            </Strip>
                        </div>
                        : null
                }
                {
                    more.length > 0 && metaKnown ?
                        <div className={styles['detail-more']} style={{ top: `calc(var(--u) * ${moreTop})` }} onFocus={(e) => { if (e.target.matches(':focus-visible')) setAtMore(true); }}>
                            {more.map((r) => <Row key={r.id} eager title={r.title} catalog={null} items={r.items} onFocusItem={() => { /* the page keeps its own picture */ }} onOpen={openTitle} onPlay={playTitle} />)}
                        </div>
                        : null
                }
            </div>
            {showTrailer && trailer ? <TrailerPlayer id={trailer} onClose={() => setShowTrailer(false)} /> : null}
            {
                showSources ?
                    <SourcesScreen
                        meta={meta}
                        title={meta.name + (episodeLabel(showSources) ? `  ·  ${episodeLabel(showSources)}` : '')}
                        sources={streamsFor === showSources ? sources : []}
                        loading={streamsFor !== showSources || loadingAddons > 0}
                        onPick={(s) => playSource(s, showSources)}
                        onClose={() => setShowSources(null)}
                    />
                    : null
            }
            {
                dlPick ?
                    <DownloadPicker
                        meta={meta}
                        title={dlPick.kind === 'one' ? meta.name + (episodeLabel(dlPick.videoId) ? `  ·  ${episodeLabel(dlPick.videoId)}` : '') : `${meta.name}  ·  ${dlPick.season === 0 ? 'Specials' : `Season ${dlPick.season}`}  ·  ${episodes.length} episodes`}
                        kind={dlPick.kind}
                        options={dlOptions}
                        loading={dlPick.kind === 'one' && (streamsFor !== dlPick.videoId || loadingAddons > 0)}
                        free={downloads.free}
                        want={settings.preferredQuality}
                        onPick={(o) => { if (dlPick.kind === 'one') downloadOne(dlPick.videoId, o); }}
                        onPickQuality={(q) => { if (dlPick.kind === 'season') downloadSeason(dlPick.season, q); }}
                        onClose={() => setDlPick(null)}
                    />
                    : null
            }
            {
                play ?
                    <LoadingScreen
                        meta={meta}
                        episode={episodeLabel(play.videoId)}
                        state={play}
                        onCancel={() => setPlay(null)}
                        onChoose={() => {
                            const videoId = play.videoId;
                            setPlay(null);
                            setShowSources(videoId);
                        }}
                    />
                    : null
            }
        </div>
    );
};

const SourcesScreen = ({ meta, title, sources, loading, onPick, onClose }: { meta: Meta, title: string, sources: Source[], loading: boolean, onPick: (s: Source) => void, onClose: () => void }) => {
    const first = useRef<HTMLButtonElement>(null);
    const hadSources = useRef(false);
    // A popular film can have thousands of sources (3,554 for Inception): rows are drawn a page at a time as the list
    // scrolls near its end, instead of all at once.
    const [shown, setShown] = useState(limits().listPage);
    const end = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const marker = end.current;
        if (!marker || shown >= sources.length) return;
        const watch = new IntersectionObserver((entries) => {
            if (entries.some((e) => e.isIntersecting)) setShown((n) => n + limits().listPage);
        }, { rootMargin: '800px' });
        watch.observe(marker);
        return () => watch.disconnect();
    }, [shown, sources.length]);
    useEffect(() => {
        if (sources.length > 0 && !hadSources.current) {
            hadSources.current = true;
            first.current?.focus();
        }
    }, [sources.length]);
    const count = sources.length === 0 ? (loading ? 'Looking for sources…' : 'No sources found.') :
        `${sources.length} source${sources.length === 1 ? '' : 's'}${loading ? '  ·  still looking…' : ''}`;
    return (
        <div className={styles['overlay']}>
            <Backdrop src={backgroundOf(meta)} dim={0.8} />
            <div className={styles['sources']}>
                <div className={styles['sources-head']}>
                    <button className={styles['back']} onClick={onClose} aria-label={'Back'} tabIndex={-1} />
                    <div className={styles['sources-title']}>{title}</div>
                    <div className={styles['meta-line']}>{count}</div>
                    {loading ? <Spinner size={22} className={styles['sources-spinner']} /> : null}
                </div>
                <div className={styles['sources-list']}>
                    {
                        sources.slice(0, shown).map((s, index) => {
                            const q = qualityLabel(s.quality);
                            let description = s.description ? s.description.replace(/\r/g, '').replace(/\n+/g, '  ·  ') : '';
                            if (s.mbps !== null && s.mbps > 0) description = `${Math.round(s.mbps)} Mbit/s${description ? `  ·  ${description}` : ''}`;
                            return (
                                <button key={s.link} ref={index === 0 ? first : undefined} className={styles['source']} onClick={() => onPick(s)}>
                                    <div className={styles['source-badges']}>
                                        {q ? <span className={styles['quality']}>{q}</span> : null}
                                        {s.rank === 0 ? <span className={styles['best']}>Best match</span> : s.cached ? <span className={styles['instant']}>Instant</span> : null}
                                    </div>
                                    <div className={styles['source-text']}>
                                        <div className={styles['source-name']}>{[s.addon, s.name ? s.name.replace(/\n/g, ' ') : null].filter(Boolean).join('  ·  ')}</div>
                                        {description ? <div className={styles['source-description']}>{description}</div> : null}
                                    </div>
                                </button>
                            );
                        })
                    }
                    {shown < sources.length ? <div ref={end} style={{ height: 1 }} /> : null}
                </div>
            </div>
        </div>
    );
};

const DownloadPicker = ({ meta, title, kind, options, loading, free, want, onPick, onPickQuality, onClose }: {
    meta: Meta, title: string, kind: 'one' | 'season', options: DlOption[], loading: boolean, free: number | null, want: string,
    onPick: (o: DlOption) => void, onPickQuality: (q: string) => void, onClose: () => void,
}) => {
    const first = useRef<HTMLButtonElement>(null);
    const focused = useRef(false);
    useEffect(() => {
        if (!focused.current && (kind === 'season' || options.length > 0)) {
            focused.current = true;
            first.current?.focus();
        }
    }, [kind, options.length]);
    const space = free !== null ? `${formatBytes(free)} free on this PC` : '';
    const count = kind === 'season' ? 'Pick a quality. Episodes without it get the closest lower one.' :
        options.length === 0 ? (loading ? 'Looking for downloadable sources…' : 'No downloadable source. Only debrid and direct links can be downloaded.') :
            `Pick a quality${loading ? '  ·  still looking…' : ''}`;
    return (
        <div className={styles['overlay']}>
            <Backdrop src={backgroundOf(meta)} dim={0.8} />
            <div className={styles['sources']}>
                <div className={styles['sources-head']}>
                    <button className={styles['back']} onClick={onClose} aria-label={'Back'} tabIndex={-1} />
                    <div className={styles['sources-title']}>{`Download  ·  ${title}`}</div>
                    <div className={styles['meta-line']}>{[count, space].filter(Boolean).join('  ·  ')}</div>
                    {loading ? <Spinner size={22} className={styles['sources-spinner']} /> : null}
                </div>
                <div className={styles['sources-list']}>
                    {
                        kind === 'season' ?
                            QUALITIES.map((q, index) => (
                                <button key={q} ref={index === Math.max(0, QUALITIES.indexOf(want)) ? first : undefined} className={styles['source']} onClick={() => onPickQuality(q)}>
                                    <div className={styles['source-badges']}>
                                        <span className={styles['quality']}>{qualityLabel(q)}</span>
                                        {q === want ? <span className={styles['best']}>Your quality</span> : null}
                                    </div>
                                    <div className={styles['source-text']}>
                                        <div className={styles['source-name']}>{q === '2160p' ? 'Best picture, biggest files' : q === '480p' ? 'Smallest files' : q === '720p' ? 'Small files' : 'Good picture'}</div>
                                    </div>
                                </button>
                            ))
                            :
                            options.map((o, index) => {
                                const size = formatBytes(o.bytes);
                                const tooBig = free !== null && o.bytes > 0 && o.bytes > free;
                                return (
                                    <button key={o.url} ref={index === 0 ? first : undefined} className={styles['source']} onClick={() => onPick(o)}>
                                        <div className={styles['source-badges']}>
                                            <span className={styles['quality']}>{qualityLabel(o.quality) ?? 'Other'}</span>
                                            {o.cached ? <span className={styles['instant']}>Instant</span> : null}
                                        </div>
                                        <div className={styles['source-text']}>
                                            <div className={styles['source-name']}>{size ? `${size}${tooBig ? '  ·  not enough free space' : ''}` : 'Size unknown'}</div>
                                            {o.description ? <div className={styles['source-description']}>{o.description}</div> : null}
                                        </div>
                                    </button>
                                );
                            })
                    }
                </div>
            </div>
        </div>
    );
};

const LoadingScreen = ({ meta, episode, state, onCancel, onChoose }: { meta: Meta, episode: string | null, state: NonNullable<PlayState>, onCancel: () => void, onChoose: () => void }) => (
    <div className={styles['overlay']}>
        <Backdrop src={backgroundOf(meta)} dim={0.5} />
        <div className={styles['loading']}>
            <TitleArt meta={meta} logo={logoOf(meta)} width={640} height={200} textSize={72} />
            {episode ? <div className={styles['meta-line']}>{episode}</div> : <div className={styles['meta-line']} />}
            {
                state.phase !== 'failed' ?
                    <div>
                        <div className={styles['loading-status']}><Spinner size={24} /><span>{state.text}</span></div>
                        <button className={styles['hint-button']} onClick={onCancel}>Esc to cancel</button>
                    </div>
                    :
                    <div>
                        <div className={styles['loading-status']}><span>{state.text}</span></div>
                        <div className={styles['loading-actions']}>
                            <CodioButton label={'Choose a source'} primary autoFocus onClick={onChoose} />
                            <button className={styles['hint-button']} onClick={onCancel}>Esc to return</button>
                        </div>
                    </div>
            }
        </div>
    </div>
);

export default Detail;
